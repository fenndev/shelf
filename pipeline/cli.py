#!/usr/bin/env python3
"""Command line for managing libraries.

  cli.py find "sno isle"                  search the directory by name, verify candidates live
  cli.py add "Sno-Isle Libraries" [--pick N] [--yes] [--held] [--bg]
  cli.py add --key snoisle                add by exact OverDrive key (no search)
  cli.py refresh <slug>                   re-crawl and replace that library's availability
  cli.py remove <slug>
  cli.py list | jobs
  cli.py directory                        re-download the Libby library directory (~550 requests)
"""
import argparse, os, subprocess, sys
from common import *
from merge import connect, ensure_library
import libdir, worker


def show(cands):
    for i, c in enumerate(cands, 1):
        v = c.get("verified") or {}
        eb = f"{v['ebooks']:,} ebooks" if v.get("ok") and v.get("ebooks") is not None else (v.get("error") or "?")
        print(f"  [{i}] {c['name']}  (key: {c['key']}{', consortium' if c.get('consortium') else ''})  - {eb}")


def candidates(conn, name, limit=5):
    if conn.execute("SELECT count(*) FROM library_directory").fetchone()[0] == 0:
        print("library directory empty - downloading (one-time, ~3 min)..."); from directory import refresh_directory; refresh_directory(conn)
    cands = libdir.search(conn, name, limit)
    for c in cands: c["verified"] = libdir.verify(c["key"])
    return cands


def add_library(conn, key, name, held, site=None, home=None, consortium=0):
    slug = libdir.slug_for(conn, key) if not conn.execute("SELECT 1 FROM library WHERE key=?", (key,)).fetchone() else \
        conn.execute("SELECT slug FROM library WHERE key=?", (key,)).fetchone()[0]
    lid = ensure_library(conn, slug, key, name, held, site=site, home=home, consortium=consortium)
    conn.execute("UPDATE library SET status='queued' WHERE id=?", (lid,)); conn.commit()
    return lid, slug


def main():
    ap = argparse.ArgumentParser(); sp = ap.add_subparsers(dest="cmd", required=True)
    f = sp.add_parser("find"); f.add_argument("name")
    a = sp.add_parser("add"); a.add_argument("name", nargs="?"); a.add_argument("--key"); a.add_argument("--pick", type=int)
    a.add_argument("--yes", action="store_true"); a.add_argument("--held", action="store_true"); a.add_argument("--bg", action="store_true")
    r = sp.add_parser("refresh"); r.add_argument("slug"); r.add_argument("--bg", action="store_true")
    d = sp.add_parser("remove"); d.add_argument("slug"); d.add_argument("--bg", action="store_true")
    sp.add_parser("list"); sp.add_parser("jobs"); sp.add_parser("directory")
    sp.add_parser("run-worker")
    args = ap.parse_args()
    conn = connect(); conn.execute("PRAGMA busy_timeout=60000")

    if args.cmd == "find":
        show(candidates(conn, args.name))
    elif args.cmd == "add":
        if args.key:
            v = libdir.verify(args.key)
            if not v.get("ok"): sys.exit(f"key {args.key!r} not found on OverDrive: {v.get('error')}")
            pick = {"key": args.key, "name": v["name"], "verified": v, "consortium": v.get("consortium"), "home": v.get("home")}
        else:
            cands = candidates(conn, args.name)
            if not cands: sys.exit("no matching library in the directory")
            show(cands)
            n = args.pick
            if n is None:
                if args.yes: n = 1
                else: n = int(input("Pick a number to add (0 = cancel): ") or 0)
            if n < 1: sys.exit("cancelled")
            pick = cands[n - 1]
        v = pick.get("verified") or {}
        if v and not v.get("ok"): sys.exit("candidate failed live verification")
        lid, slug = add_library(conn, pick["key"], pick["name"], 1 if args.held else 0, home=pick.get("home"),
                                consortium=1 if pick.get("consortium") else 0)
        jid = worker.enqueue(conn, "add", lid, slug, pick["name"])
        print(f"queued job {jid}: add {pick['name']} (slug {slug})")
        run_worker(args.bg)
    elif args.cmd in ("refresh", "remove"):
        row = conn.execute("SELECT id, name FROM library WHERE slug=?", (args.slug,)).fetchone()
        if not row: sys.exit("unknown slug; try `cli.py list`")
        jid = worker.enqueue(conn, args.cmd, row[0], args.slug, row[1]); print("queued job", jid)
        run_worker(getattr(args, "bg", False))
    elif args.cmd == "list":
        for r in conn.execute("SELECT slug,key,name,held,n_titles,status,crawled_at FROM library ORDER BY id"):
            print(f"{r[0]:<18}{r[1]:<18}{'card' if r[3] else '    '} {r[4]:>8,} {r[5]:<9} {r[2]}")
    elif args.cmd == "jobs":
        for r in conn.execute("SELECT id,kind,name,status,phase,done,total,message FROM job ORDER BY id DESC LIMIT 20"): print(r)
    elif args.cmd == "directory":
        from directory import refresh_directory; print(refresh_directory(conn), "libraries")
    elif args.cmd == "run-worker":
        print("jobs processed:", worker.run_queue())


def run_worker(bg):
    if bg:
        subprocess.Popen([sys.executable, os.path.join(HERE, "worker.py")], stdout=open(os.path.join(DATA, "worker.log"), "a"),
                         stderr=subprocess.STDOUT, start_new_session=True)
        print("worker started in background (data/worker.log)")
    else:
        worker.run_queue()


if __name__ == "__main__":
    main()
