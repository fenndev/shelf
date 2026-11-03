#!/usr/bin/env python3
"""Build data/books.db from the existing crawl (data/raw_jsonl/*.jsonl) + enrichment (data/enrich/enrich.jsonl)."""
import argparse, os, sys, time
from common import *
from merge import *
from libraries import LIBRARIES


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=DB_PATH)
    ap.add_argument("--libs", default=",".join(LIBRARIES))
    ap.add_argument("--fresh", action="store_true")
    a = ap.parse_args()
    if a.fresh:
        for ext in ("", "-wal", "-shm"):
            if os.path.exists(a.out + ext): os.remove(a.out + ext)
    os.makedirs(os.path.dirname(a.out), exist_ok=True)
    t0 = time.time()
    conn = connect(a.out)
    recs = []
    for slug in a.libs.split(","):
        info = LIBRARIES[slug]
        site = {"anytime-puyallup": "nwdlc"}.get(info["key"], info["key"])
        lid = ensure_library(conn, slug, info["key"], info["name"], int(info["held"]), site=site,
                             consortium=1 if slug == "puyallup" else 0)
        n = 0
        for r in iter_raw(slug):
            if r.get("type") == "ebook" and r.get("reserve_id"): recs.append((lid, r)); n += 1
        print(slug, lid, n, flush=True)
    print("loaded", len(recs), f"{time.time()-t0:.0f}s", flush=True)
    m = Merger(conn)
    print("enrichment records:", len(m.store.d), flush=True)
    res = m.merge(recs, progress=None)
    print(res, f"{time.time()-t0:.0f}s", flush=True)
    from directory import load_directory
    print('directory rows', load_directory(conn))
    # prune singleton series/publisher tags (kept: bisac/audience/language always)
    conn.execute("BEGIN")
    conn.execute("DELETE FROM book_tags WHERE tag_id IN (SELECT id FROM tag WHERE type IN ('series','publisher') AND n<2)")
    conn.execute("DELETE FROM tag WHERE type IN ('series','publisher') AND n<2")
    conn.execute("COMMIT")
    conn.execute("ANALYZE"); conn.execute("PRAGMA optimize")
    conn.commit()
    conn.execute("VACUUM")
    print("done", f"{time.time()-t0:.0f}s", os.path.getsize(a.out) // 1048576, "MB")


if __name__ == "__main__":
    main()
