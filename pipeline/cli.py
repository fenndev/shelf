#!/usr/bin/env python3
"""Manage the pre-crawled libraries. Visitors pick from these on the site; only this CLI changes the index.

  cli.py find "sno isle"                  search the Libby directory by name, verify candidates live
  cli.py add "Sno-Isle Libraries" [--pick N]   or   cli.py add --key snoisle
  cli.py seed [--dry-run]                 add + crawl every library in libraries.py (by key) that isn't indexed yet
  cli.py update <slug> | --all            titles added since the last crawl (addedDate filter; a few requests); cron it daily
  cli.py availability <slug> | --all      update copies / holds for known titles (fast bulk API); cron it daily
  cli.py refresh <slug> | --all           full re-crawl: also finds withdrawn titles; cron it monthly
  cli.py rebuild [--out PATH]             rebuild books.db from data/archive.db with no network at all
  cli.py remove <slug>
  cli.py details                          backfill reading levels (OverDrive) and page counts (Open Library) for the filters
  cli.py list
  cli.py directory                        re-download the Libby library directory (~550 requests)

Jobs run in the foreground under a file lock, so two crawls never write at once. Every response is kept in the permanent
archive (archive.py, data/archive.db); books.db is an index that `rebuild` can regenerate from it.
"""
import argparse, datetime, fcntl, math, os, sys, traceback
from common import DATA, DB_PATH
from merge import connect, ensure_library, Merger, EnrichStore
from archive import Archive
import libdir
from crawl import Crawler, availability, record, ADDED_WINDOWS

now = lambda: datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
log = lambda *a: print(*a, flush=True)


def lock():
    os.makedirs(DATA, exist_ok=True)
    f = open(os.path.join(DATA, "crawl.lock"), "w")
    try: fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError: sys.exit("another crawl is running")
    return f


def candidates(conn, name, limit=5):
    if conn.execute("SELECT count(*) FROM library_directory").fetchone()[0] == 0:
        log("library directory empty - downloading (one-time, ~3 min)...")
        from directory import refresh_directory; refresh_directory(conn)
    cands = libdir.search(conn, name, limit)
    for c in cands: c["verified"] = libdir.verify(c["key"])
    return cands


def show(cands):
    for i, c in enumerate(cands, 1):
        v = c.get("verified") or {}
        eb = f"{v['ebooks']:,} ebooks" if v.get("ok") and v.get("ebooks") is not None else (v.get("error") or "?")
        log(f"  [{i}] {c['name']}  (key: {c['key']}{', consortium' if c.get('consortium') else ''})  - {eb}")


def resolve(conn, key=None, name=None, pick=None):
    """-> verified {key, name, home, consortium} or None"""
    if key:
        v = libdir.verify(key)
        return {"key": key, "name": v["name"], "home": v.get("home"), "consortium": v.get("consortium")} if v.get("ok") else None
    cands = [c for c in candidates(conn, name) if (c.get("verified") or {}).get("ok")]
    if not cands: return None
    show(cands)
    c = cands[(pick or 1) - 1]
    return {"key": c["key"], "name": c["verified"]["name"] or c["name"], "home": c.get("home"), "consortium": c.get("consortium")}


def post_merge(conn):
    """Authors/series and similar-book vectors for new works. Failures never fail the crawl (the site degrades gracefully)."""
    for step in ("derive", "similar"):
        try:
            if step == "derive":
                import derive; derive.run(conn, log=log)
            else:
                import similar
                if os.path.exists(similar.MODEL_PATH): similar.update_missing(conn, log=log)
                else: conn.commit(); similar.main()                # first library: fit the model on everything
            conn.commit()
        except Exception:
            traceback.print_exc()


RPS = lambda: float(os.environ.get("CRAWL_RPS", "2.0"))
avail_row = lambda r: (r["title_id"], r.get("owned_copies") or 0, r.get("available_copies") or 0, r.get("holds_count") or 0,
                       r.get("wait_days"), 1 if r.get("availability_type") == "always" else 0)


def crawl(conn, a, lid, kind="full", days=None, replace=True):
    """kind full: the whole catalogue (replace=True swaps this library's rows); kind added: only titles added in the last `days`."""
    key, name, home, cons = conn.execute("SELECT key, name, home, is_consortium FROM library WHERE id=?", (lid,)).fetchone()
    a.put_library(key, name, home, cons)
    started = now()
    conn.execute("UPDATE library SET status='crawling' WHERE id=?", (lid,)); conn.commit()
    c = Crawler(key, RPS(), log=log)
    try:
        recs = c.run() if kind == "full" else c.added(days)
        if kind == "full":
            if not recs: raise RuntimeError("no ebooks returned")
            if replace and len(recs) < 0.9 * c.total:   # never let a partial crawl wipe out a library's books
                raise RuntimeError(f"only {len(recs)}/{c.total} ebooks crawled; keeping the previous snapshot")
        # archive first: raw listings (a complete full crawl also marks what it no longer saw as withdrawn) + availability history
        gone = a.put_listings(key, c.raw.values(), full=kind == "full" and len(recs) >= 0.99 * c.total)
        a.put_availability(key, [avail_row(r) for r in recs if r.get("title_id")])
        res = {"new_works": 0, "attached": 0}
        if recs:
            res = Merger(conn, EnrichStore(a)).merge([(lid, r) for r in recs], replace_lib=lid if kind == "full" and replace else None, log=log)
            post_merge(conn)
        col = "crawled_at=?1, avail_at=?1" if kind == "full" else "avail_at=avail_at"
        conn.execute(f"UPDATE library SET status='ready', {col}, note=?2 WHERE id=?3",
                     (now(), f"{kind}: {len(recs)} ebooks; {res['new_works']} new works", lid)); conn.commit()
        a.log_crawl(key, kind, started, len(recs), c.total, c.requests, True)
        log(f"{name}: {kind} crawl, {len(recs)} ebooks ({res['new_works']} new works, {res['attached']} matched existing"
            f"{f', {gone} withdrawn' if gone else ''}), {c.requests} requests")
    except Exception as e:
        traceback.print_exc()
        try: conn.rollback()
        except Exception: pass
        a.log_crawl(key, kind, started, len(c.seen), c.total, c.requests, False)
        conn.execute("UPDATE library SET status=?, note=? WHERE id=?", ("ready" if replace else "error", f"crawl failed: {e}"[:300], lid))
        conn.commit()
        return False
    return True


def update(conn, a, lid):
    """Titles added since the last good crawl. Falls back to a full crawl when that was over 180 days ago (or never)."""
    key, crawled = conn.execute("SELECT key, crawled_at FROM library WHERE id=?", (lid,)).fetchone()
    last = a.last_crawl(key) or crawled
    if not last: return crawl(conn, a, lid, "full")
    since = datetime.datetime.now(datetime.timezone.utc) - datetime.datetime.fromisoformat(last.replace("Z", "+00:00"))
    days = math.ceil(since.total_seconds() / 86400) + 1
    if days > ADDED_WINDOWS[-1]: return crawl(conn, a, lid, "full")
    return crawl(conn, a, lid, "added", days=days)


def update_availability(conn, a, lid):
    key, name = conn.execute("SELECT key, name FROM library WHERE id=?", (lid,)).fetchone()
    keys = {}                                                    # title id -> primary keys of its avail rows
    for bid, rid, tid in conn.execute("SELECT book_id, rid, tid FROM avail WHERE lib_id=? AND tid IS NOT NULL", (lid,)):
        keys.setdefault(tid, []).append((bid, lid, rid))
    tids = list(keys)
    started = now()
    try:
        got = availability(key, tids, RPS(), log=log)
    except Exception as e:
        log(f"{name}: {e}"); a.log_crawl(key, "availability", started, 0, len(tids), 0, False); return False
    state = {tid: (1 if it.get("availabilityType") == "always" else 0, it.get("ownedCopies") if it.get("isOwned", True) else 0,
                   it.get("availableCopies") or 0, it.get("holdsCount") or 0, it.get("estimatedWaitDays")) for tid, it in got.items()}
    changed = a.put_availability(key, [(tid, o, av, h, w, al) for tid, (al, o, av, h, w) in state.items()])
    rows = [(*state[tid], *k) for tid in state for k in keys.get(tid, ())]
    bit = 1 << lid
    conn.execute("BEGIN")
    conn.executemany("UPDATE avail SET atype=?, owned=?, avail=?, holds=?, wait=? WHERE book_id=? AND lib_id=? AND rid=?", rows)
    conn.execute("""UPDATE book SET avail_mask = (avail_mask & ~?1) | CASE WHEN EXISTS (SELECT 1 FROM avail a WHERE a.book_id=book.id
                    AND a.lib_id=?2 AND (a.atype=1 OR a.avail>0)) THEN ?1 ELSE 0 END WHERE id IN (SELECT book_id FROM avail WHERE lib_id=?2)""", (bit, lid))
    conn.execute("INSERT OR REPLACE INTO meta(k,v) VALUES('version', ?)", (str(datetime.datetime.now().timestamp()),))
    conn.execute("UPDATE library SET avail_at=? WHERE id=?", (now(), lid))
    conn.execute("COMMIT")
    a.log_crawl(key, "availability", started, len(state), len(tids), math.ceil(len(tids) / 250), True)
    log(f"{name}: availability updated for {len(rows)}/{len(tids)} titles ({changed} changed since last time)")
    return True


def rebuild(a, out):
    """books.db from the archive alone: listings (latest availability overlaid), archived metadata, derive, details, similar."""
    tmp = out + ".rebuild"
    for ext in ("", "-wal", "-shm"):
        if os.path.exists(tmp + ext): os.remove(tmp + ext)
    old = {}
    if os.path.exists(out):                                         # keep library ids / slugs where the old index had them
        oc = connect(out)
        old = {k: (i, s, site) for i, s, k, site in oc.execute("SELECT id, slug, key, site FROM library")}; oc.close()
    conn = connect(tmp)
    libs = sorted(a.libraries(), key=lambda l: old.get(l["key"], (99,))[0])
    recs, skipped = [], []
    for l in libs:
        live = a.availability(l["key"])
        items = list(a.listings(l["key"]))
        if not items: skipped.append(l["name"]); continue
        _, slug, site = old.get(l["key"], (None, None, None))
        lid = ensure_library(conn, slug or libdir.slug_for(conn, l["key"]), l["key"], l["name"], 0, site=site, home=l["home"], consortium=l["consortium"])
        for it in items:
            r = record(it)
            if not r: continue
            v = live.get(r["title_id"])
            if v: r.update(owned_copies=v["owned"], available_copies=v["avail"], holds_count=v["holds"], wait_days=v["wait"],
                           availability_type="always" if v["always"] else "normal", is_available=v["avail"] > 0 or bool(v["always"]))
            recs.append((lid, r))
        last = a.last_crawl(l["key"], ("full",)); av = a.last_crawl(l["key"], ("full", "added", "availability"))
        conn.execute("UPDATE library SET crawled_at=?, avail_at=? WHERE id=?", (last, av, lid))
    if not recs: sys.exit("the archive has no listings yet: run a full crawl (cli.py refresh --all) once after upgrading")
    log(f"rebuild: {len(recs)} listings from {len(libs) - len(skipped)} libraries")
    conn.commit()
    res = Merger(conn, EnrichStore(a, offline=True)).merge(recs, log=log)
    import derive, details, similar
    derive.run(conn, log=log)
    details.run(conn, offline=True, log=log)
    try:
        from directory import load_directory; load_directory(conn)
    except Exception: traceback.print_exc()
    conn.commit(); conn.close()
    similar.main(tmp)
    for ext in ("-wal", "-shm"):
        if os.path.exists(out + ext): os.remove(out + ext)
    os.replace(tmp, out)
    log(f"rebuilt {out}: {res['new_works']} works" + (f"; not in the archive yet (need one full crawl): {', '.join(skipped)}" if skipped else ""))


def add(conn, lib):
    row = conn.execute("SELECT id FROM library WHERE key=?", (lib["key"],)).fetchone()
    if row: log(f"{lib['name']} is already indexed; use refresh"); return True
    lid = ensure_library(conn, libdir.slug_for(conn, lib["key"]), lib["key"], lib["name"], 0,
                         home=lib.get("home"), consortium=1 if lib.get("consortium") else 0)
    return crawl(conn, Archive(log=log), lid, "full", replace=False)


def main():
    ap = argparse.ArgumentParser(); sp = ap.add_subparsers(dest="cmd", required=True)
    sp.add_parser("find").add_argument("name")
    a = sp.add_parser("add"); a.add_argument("name", nargs="?"); a.add_argument("--key"); a.add_argument("--pick", type=int)
    s = sp.add_parser("seed"); s.add_argument("--dry-run", action="store_true")
    r = sp.add_parser("refresh"); r.add_argument("slug", nargs="?"); r.add_argument("--all", action="store_true")
    v = sp.add_parser("availability"); v.add_argument("slug", nargs="?"); v.add_argument("--all", action="store_true")
    u = sp.add_parser("update"); u.add_argument("slug", nargs="?"); u.add_argument("--all", action="store_true")
    sp.add_parser("rebuild").add_argument("--out", default=DB_PATH)
    sp.add_parser("remove").add_argument("slug")
    sp.add_parser("list"); sp.add_parser("directory"); sp.add_parser("details")
    args = ap.parse_args()
    if args.cmd == "rebuild":
        _l = lock(); return rebuild(Archive(log=log), args.out)
    conn = connect(); conn.execute("PRAGMA busy_timeout=60000")

    if args.cmd == "find":
        show(candidates(conn, args.name))
    elif args.cmd == "list":
        for r in conn.execute("SELECT slug, key, n_titles, status, crawled_at, name FROM library ORDER BY id"):
            log(f"{r[0]:<20}{r[1]:<20}{r[2] or 0:>8,} {r[3]:<9} {r[4] or '':<21}{r[5]}")
    elif args.cmd == "details":
        _l = lock(); import details; details.run(conn, log=log)
    elif args.cmd == "directory":
        from directory import refresh_directory; log(refresh_directory(conn), "libraries")
    else:
        _l = lock()
        if args.cmd == "add":
            lib = resolve(conn, args.key, args.name, args.pick)
            if not lib: sys.exit("library not found or failed live verification")
            sys.exit(0 if add(conn, lib) else 1)
        elif args.cmd == "seed":
            from libraries import WASHINGTON
            failed = []
            for key, name in WASHINGTON:
                log(f"== {name}")
                lib = resolve(conn, key)
                if not lib: log("   not found"); failed.append(name); continue
                if args.dry_run: log(f"   -> {lib['key']}: {lib['name']}"); continue
                if not add(conn, lib): failed.append(name)
            if failed: sys.exit("failed: " + ", ".join(failed))
        elif args.cmd in ("refresh", "availability", "update"):
            rows = conn.execute("SELECT id, slug FROM library" + ("" if args.all else " WHERE slug=?"), () if args.all else (args.slug,)).fetchall()
            if not rows: sys.exit("unknown slug; try `cli.py list`")
            a = Archive(log=log)
            job = {"refresh": lambda lid: crawl(conn, a, lid, "full"), "update": lambda lid: update(conn, a, lid),
                   "availability": lambda lid: update_availability(conn, a, lid)}[args.cmd]
            bad = [slug for lid, slug in rows if not job(lid)]
            if bad: sys.exit("failed: " + ", ".join(bad))
        elif args.cmd == "remove":
            row = conn.execute("SELECT id FROM library WHERE slug=?", (args.slug,)).fetchone()
            if not row: sys.exit("unknown slug; try `cli.py list`")
            res = Merger(conn).merge([], replace_lib=row[0], log=log)
            conn.execute("DELETE FROM library WHERE id=?", (row[0],)); conn.commit()
            post_merge(conn)
            log(f"removed; {res['removed']} works only it held were deleted")


if __name__ == "__main__":
    main()
