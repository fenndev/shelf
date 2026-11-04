"""Per-book details for the length / reading-level filters, from the permanent archive first (archive.py).

  reading level  OverDrive `levels` in the raw /media/bulk item -> book.grade / lexile / interest. Titles archived before raw
                 responses were kept (imported enrich.jsonl) are fetched once more, 200 per request; never again after that.
  page count     Open Library search by ISBN (40 ISBNs per request, 1 request/s), work-level `number_of_pages_median`.
                 Every ISBN asked is archived, found or not, with a few more fields (first published, ratings, subjects).

offline=True (cli.py rebuild) only reads the archive.
"""
import time
import requests
from common import UA, parse_levels
import enrich
from archive import Archive

OL = "https://openlibrary.org/search.json"
OL_FIELDS = "key,isbn,number_of_pages_median,first_publish_year,edition_count,ratings_average,ratings_count,want_to_read_count,subject,language"


def levels(conn, a, offline=False, log=print):
    todo = conn.execute("SELECT id, tid FROM book WHERE grade IS NULL AND tid IS NOT NULL").fetchall()
    if not todo: return 0
    if not offline:
        raw = {t for (t,) in a.c.execute("SELECT tid FROM title")}
        need = [tid for _, tid in todo if tid not in raw]                     # only in the old trimmed import, or never fetched
        if need:
            log(f"levels: fetching {len(need)} titles once (archive had no raw response)")
            sess = requests.Session(); sess.headers.update({"User-Agent": UA, "Accept-Encoding": "gzip"})
            for i in range(0, len(need), 200):
                chunk = need[i:i + 200]
                a.put_titles([x for x in (enrich.fetch(sess, chunk) or []) if x], asked=chunk); time.sleep(0.4)
    rows = []
    for bid, tid in todo:
        x = a.raw_title(tid)
        rows.append((*parse_levels((x or {}).get("levels")), bid) if x is not None or not offline else (None, None, None, bid))
    conn.executemany("UPDATE book SET grade=?, lexile=?, interest=? WHERE id=?", rows); conn.commit()
    return len(todo)


def _pages(doc):
    p = (doc or {}).get("number_of_pages_median")
    return p if p and 10 <= p <= 5000 else 0


def pages(conn, a, offline=False, log=print, per=40, gap=1.0):
    conn.execute("UPDATE book SET pages=0 WHERE pages IS NULL AND id NOT IN (SELECT book_id FROM isbn)")
    rows = [(b, s.split(",")[:2]) for b, s in conn.execute(
        "SELECT book_id, group_concat(isbn) FROM isbn WHERE book_id IN (SELECT id FROM book WHERE pages IS NULL) GROUP BY book_id")]
    if not rows: conn.commit(); return 0
    known = a.ol_known({i for _, isb in rows for i in isb})
    done, ask = [], []
    for bid, isb in rows:
        if all(i in known for i in isb): done.append((max((_pages(known[i]) for i in isb), default=0), bid))
        else: ask.append((bid, isb))
    conn.executemany("UPDATE book SET pages=? WHERE id=?", done); conn.commit()
    if offline or not ask: return len(rows)
    log(f"pages: {len(done)} from the archive, asking Open Library about {len(ask)} books")
    sess = requests.Session(); sess.headers.update({"User-Agent": UA})

    def flush(batch):
        isbns = [i for _, isb in batch for i in isb if i not in known]
        try:
            r = sess.get(OL, params={"q": " OR ".join(f"isbn:{i}" for i in isbns), "fields": OL_FIELDS, "limit": 100}, timeout=90)
            if r.status_code != 200:
                log("open library HTTP", r.status_code); time.sleep(30 if r.status_code == 429 else 5); return   # retried next run
            docs = r.json().get("docs", [])
        except (requests.RequestException, ValueError) as e:
            log("open library", type(e).__name__); time.sleep(5); return
        by_isbn = {}
        for d in docs:
            slim = {k: v for k, v in d.items() if k != "isbn"}
            if isinstance(slim.get("subject"), list): slim["subject"] = slim["subject"][:30]
            for i in d.get("isbn") or []:
                if i in isbns: by_isbn[i] = slim
        a.put_ol(by_isbn, isbns); known.update({i: by_isbn.get(i) for i in isbns})
        conn.executemany("UPDATE book SET pages=? WHERE id=?", [(max((_pages(known.get(i)) for i in isb), default=0), bid) for bid, isb in batch])
        conn.commit(); time.sleep(gap)

    batch, count = [], 0
    for n, (bid, isb) in enumerate(ask, 1):
        k = sum(1 for i in isb if i not in known)
        if count + k > per: flush(batch); batch, count = [], 0
        batch.append((bid, isb)); count += k
        if n % 5000 == 0: log(f"pages {n}/{len(ask)}")
    if batch: flush(batch)
    return len(rows)


def import_index(conn, a, log=print):
    """One-time: page counts looked up before the archive existed live only in books.db. Archive them per ISBN (found or not)
    so a rebuild keeps them and they are never requested again."""
    if a.c.execute("SELECT 1 FROM meta WHERE k='pages_imported'").fetchone(): return
    rows = conn.execute("""SELECT b.pages, group_concat(i.isbn) FROM book b JOIN isbn i ON i.book_id=b.id
                           WHERE b.pages IS NOT NULL GROUP BY b.id""").fetchall()
    known = a.ol_known({i for _, s in rows for i in s.split(",")})
    docs, asked = {}, []
    for p, s in rows:
        for i in s.split(",")[:2]:
            if i in known: continue
            asked.append(i)
            if p: docs[i] = {"number_of_pages_median": p, "imported": "books.db"}
    a.put_ol(docs, asked)
    a.c.execute("INSERT OR REPLACE INTO meta VALUES('pages_imported', ?)", (f"{len(asked)} isbns",)); a.c.commit()
    if asked: log(f"archive: imported {len(docs)} page counts ({len(asked)} ISBNs looked up before) from books.db")


def run(conn, offline=False, log=print):
    a = Archive(log=log)
    if not offline: import_index(conn, a, log)
    n1 = levels(conn, a, offline, log); n2 = pages(conn, a, offline, log)
    conn.execute("INSERT OR REPLACE INTO meta(k,v) VALUES('version', ?)", (str(time.time()),)); conn.commit()
    log(f"details: reading levels for {n1} books, page counts for {n2} books")
