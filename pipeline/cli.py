#!/usr/bin/env python3
"""Manage the pre-crawled libraries. Visitors pick from these on the site; only this CLI changes the index.

  cli.py find "sno isle"                  search the Libby directory by name, verify candidates live
  cli.py add "Sno-Isle Libraries" [--pick N]   or   cli.py add --key snoisle
  cli.py seed [--dry-run]                 add + crawl every library in libraries.py (by key) that isn't indexed yet
  cli.py availability <slug> | --all      update copies / holds for known titles (fast bulk API); cron it nightly
  cli.py refresh <slug> | --all           full re-crawl: new and withdrawn titles + availability; cron it weekly
  cli.py remove <slug>
  cli.py details                          backfill reading levels (OverDrive) and page counts (Open Library) for the filters
  cli.py list
  cli.py directory                        re-download the Libby library directory (~550 requests)

Jobs run in the foreground under a file lock, so two crawls never write at once.
"""
import argparse, datetime, fcntl, os, sys, traceback
from common import DATA
from merge import connect, ensure_library, Merger
import libdir
from crawl import Crawler, availability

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


def crawl(conn, lid, replace):
    key, name = conn.execute("SELECT key, name FROM library WHERE id=?", (lid,)).fetchone()
    conn.execute("UPDATE library SET status='crawling' WHERE id=?", (lid,)); conn.commit()
    try:
        c = Crawler(key, float(os.environ.get("CRAWL_RPS", "2.0")), log=log)
        recs = c.run()
        if not recs: raise RuntimeError("no ebooks returned")
        if replace and len(recs) < 0.9 * c.total:   # never let a partial crawl wipe out a library's books
            raise RuntimeError(f"only {len(recs)}/{c.total} ebooks crawled; keeping the previous snapshot")
        res = Merger(conn).merge([(lid, r) for r in recs], replace_lib=lid if replace else None, log=log)
        post_merge(conn)
        conn.execute("UPDATE library SET status='ready', crawled_at=?1, avail_at=?1, note=?2 WHERE id=?3",
                     (now(), f"{len(recs)} ebooks; {res['new_works']} new works", lid)); conn.commit()
        log(f"{name}: {len(recs)} ebooks ({res['new_works']} new works, {res['attached']} matched existing)")
    except Exception as e:
        traceback.print_exc()
        try: conn.rollback()
        except Exception: pass
        conn.execute("UPDATE library SET status=?, note=? WHERE id=?", ("ready" if replace else "error", f"crawl failed: {e}"[:300], lid))
        conn.commit()
        return False
    return True


def update_availability(conn, lid):
    key, name = conn.execute("SELECT key, name FROM library WHERE id=?", (lid,)).fetchone()
    keys = {}                                                    # title id -> primary keys of its avail rows
    for bid, rid, tid in conn.execute("SELECT book_id, rid, tid FROM avail WHERE lib_id=? AND tid IS NOT NULL", (lid,)):
        keys.setdefault(tid, []).append((bid, lid, rid))
    tids = list(keys)
    try:
        got = availability(key, tids, float(os.environ.get("CRAWL_RPS", "2.0")), log=log)
    except Exception as e:
        log(f"{name}: {e}"); return False
    rows = [(1 if it.get("availabilityType") == "always" else 0, it.get("ownedCopies") if it.get("isOwned", True) else 0,
             it.get("availableCopies") or 0, it.get("holdsCount") or 0, it.get("estimatedWaitDays"), *k)
            for tid, it in got.items() for k in keys.get(tid, ())]
    bit = 1 << lid
    conn.execute("BEGIN")
    conn.executemany("UPDATE avail SET atype=?, owned=?, avail=?, holds=?, wait=? WHERE book_id=? AND lib_id=? AND rid=?", rows)
    conn.execute("""UPDATE book SET avail_mask = (avail_mask & ~?1) | CASE WHEN EXISTS (SELECT 1 FROM avail a WHERE a.book_id=book.id
                    AND a.lib_id=?2 AND (a.atype=1 OR a.avail>0)) THEN ?1 ELSE 0 END WHERE id IN (SELECT book_id FROM avail WHERE lib_id=?2)""", (bit, lid))
    conn.execute("INSERT OR REPLACE INTO meta(k,v) VALUES('version', ?)", (str(datetime.datetime.now().timestamp()),))
    conn.execute("UPDATE library SET avail_at=? WHERE id=?", (now(), lid))
    conn.execute("COMMIT")
    log(f"{name}: availability updated for {len(rows)}/{len(tids)} titles")
    return True


def add(conn, lib):
    row = conn.execute("SELECT id FROM library WHERE key=?", (lib["key"],)).fetchone()
    if row: log(f"{lib['name']} is already indexed; use refresh"); return True
    lid = ensure_library(conn, libdir.slug_for(conn, lib["key"]), lib["key"], lib["name"], 0,
                         home=lib.get("home"), consortium=1 if lib.get("consortium") else 0)
    return crawl(conn, lid, replace=False)


def main():
    ap = argparse.ArgumentParser(); sp = ap.add_subparsers(dest="cmd", required=True)
    sp.add_parser("find").add_argument("name")
    a = sp.add_parser("add"); a.add_argument("name", nargs="?"); a.add_argument("--key"); a.add_argument("--pick", type=int)
    s = sp.add_parser("seed"); s.add_argument("--dry-run", action="store_true")
    r = sp.add_parser("refresh"); r.add_argument("slug", nargs="?"); r.add_argument("--all", action="store_true")
    v = sp.add_parser("availability"); v.add_argument("slug", nargs="?"); v.add_argument("--all", action="store_true")
    sp.add_parser("remove").add_argument("slug")
    sp.add_parser("list"); sp.add_parser("directory"); sp.add_parser("details")
    args = ap.parse_args()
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
        elif args.cmd in ("refresh", "availability"):
            rows = conn.execute("SELECT id, slug FROM library" + ("" if args.all else " WHERE slug=?"), () if args.all else (args.slug,)).fetchall()
            if not rows: sys.exit("unknown slug; try `cli.py list`")
            job = (lambda lid: crawl(conn, lid, replace=True)) if args.cmd == "refresh" else (lambda lid: update_availability(conn, lid))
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
