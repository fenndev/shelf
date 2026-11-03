#!/usr/bin/env python3
"""Re-derive book.cov / book.rid from data/enrich/enrich.jsonl with the corrected cover_code() (see merge.py).
Idempotent.  Usage: python3 pipeline/fix_covers.py [db]"""
import json, sqlite3, sys, os
from common import *
from merge import cover_code
from enrich import ENRICH_PATH

def main(db=DB_PATH):
    conn = sqlite3.connect(db, timeout=120)
    by_tid = {t: i for i, t in conn.execute("SELECT id, tid FROM book WHERE tid IS NOT NULL")}   # no index on book.tid
    rows = []
    for l in open(ENRICH_PATH):
        d = json.loads(l); cc = cover_code(d.get("c")); i = by_tid.get(d["t"])
        if cc and i: rows.append((cc[0], cc[1], i))
    n0 = conn.execute("SELECT count(*) FROM book WHERE cov IS NULL OR cov=''").fetchone()[0]
    conn.execute("BEGIN")
    conn.executemany("UPDATE book SET cov=?, rid=? WHERE id=?", rows)
    conn.commit()
    n1 = conn.execute("SELECT count(*) FROM book WHERE cov IS NULL OR cov=''").fetchone()[0]
    print(f"books without OverDrive cover: {n0} -> {n1}")

if __name__ == "__main__":
    main(*(sys.argv[1:2] or [DB_PATH]))
