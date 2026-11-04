"""Backfill per-book details that the length / reading-level filters use. Incremental: only books not looked up yet.

  reading level  OverDrive `levels` via /v2/media/bulk (200 titles per request)        -> book.grade / lexile / interest
  page count     Open Library search, work-level `number_of_pages_median` by ISBN      -> book.pages
                 (40 ISBNs per request, 1 request/s; about 45% of titles get a count)

New works already get their reading level from the crawl; page counts only come from here (`cli.py details`).
"""
import time
import requests
from common import UA, parse_levels
import enrich

OL = "https://openlibrary.org/search.json"


def levels(conn, log=print):
    todo = conn.execute("SELECT id, tid FROM book WHERE grade IS NULL AND tid IS NOT NULL").fetchall()
    if not todo: return 0
    sess = requests.Session(); sess.headers.update({"User-Agent": UA, "Accept-Encoding": "gzip"})
    for i in range(0, len(todo), 200):
        chunk = todo[i:i + 200]
        got = {str(x.get("id")): x.get("levels") for x in enrich.fetch(sess, [t for _, t in chunk]) or []}
        conn.executemany("UPDATE book SET grade=?, lexile=?, interest=? WHERE id=?",
                         [(*parse_levels(got.get(tid)), bid) for bid, tid in chunk])
        conn.commit(); time.sleep(0.4)
        if i % 4000 == 0: log(f"levels {i + len(chunk)}/{len(todo)}")
    return len(todo)


def pages(conn, log=print, per=40, gap=1.0):
    conn.execute("UPDATE book SET pages=0 WHERE pages IS NULL AND id NOT IN (SELECT book_id FROM isbn)")
    rows = conn.execute("SELECT book_id, group_concat(isbn) FROM isbn WHERE book_id IN (SELECT id FROM book WHERE pages IS NULL) GROUP BY book_id").fetchall()
    if not rows: conn.commit(); return 0
    sess = requests.Session(); sess.headers.update({"User-Agent": UA})
    batch, n = [], 0
    def flush(batch):
        isb = {i: bid for bid, isbns in batch for i in isbns}
        try:
            r = sess.get(OL, params={"q": " OR ".join(f"isbn:{i}" for i in isb), "fields": "isbn,number_of_pages_median", "limit": 100}, timeout=90)
            if r.status_code != 200: log("open library HTTP", r.status_code); time.sleep(30 if r.status_code == 429 else 5); return
            docs = r.json().get("docs", [])
        except (requests.RequestException, ValueError) as e:
            log("open library", type(e).__name__); time.sleep(5); return     # left NULL: retried next run
        found = {}
        for d in docs:
            p = d.get("number_of_pages_median")
            if p and 10 <= p <= 5000:
                for i in d.get("isbn") or []:
                    if i in isb: found[isb[i]] = p
        conn.executemany("UPDATE book SET pages=? WHERE id=?", [(found.get(bid, 0), bid) for bid, _ in batch]); conn.commit()
        time.sleep(gap)
    count = 0
    for bid, isbns in rows:
        isbns = isbns.split(",")[:2]
        if count + len(isbns) > per: flush(batch); batch, count = [], 0
        batch.append((bid, isbns)); count += len(isbns); n += 1
        if n % 5000 == 0: log(f"pages {n}/{len(rows)}")
    if batch: flush(batch)
    return len(rows)


def run(conn, log=print):
    a = levels(conn, log); b = pages(conn, log)
    conn.execute("INSERT OR REPLACE INTO meta(k,v) VALUES('version', ?)", (str(time.time()),)); conn.commit()
    log(f"details: reading levels for {a} books, page counts for {b} books looked up")
