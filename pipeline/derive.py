#!/usr/bin/env python3
"""Derived columns that need the whole DB, idempotent and cheap to re-run (the worker calls it after every merge):
   * book.author_id    - the lead author's id (clickable author names -> /author/<id>)
   * HTML entities in titles / names (&#233; &amp; ...) are decoded
   * series tables and book.series_id / series_pos  (see series_* below)
Usage:  ../.venv/bin/python pipeline/derive.py [--all]"""
import html, re, sqlite3, sys, os, json, collections
from common import *

DB = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data", "books.db")


def ensure(conn):
    have = {r[1] for r in conn.execute("PRAGMA table_info(book)")}
    for col, typ in (("author_id", "INTEGER"), ("series_id", "INTEGER"), ("series_pos", "REAL")):
        if col not in have: conn.execute(f"ALTER TABLE book ADD COLUMN {col} {typ}")
    conn.execute("CREATE INDEX IF NOT EXISTS book_author_id ON book(author_id) WHERE author_id IS NOT NULL")
    conn.execute("CREATE INDEX IF NOT EXISTS book_series_id ON book(series_id, series_pos) WHERE series_id IS NOT NULL")


def decode_entities(conn):
    n = 0
    for tbl, cols in (("book", ("title", "subtitle", "author", "series", "publisher")), ("author", ("name",))):
        like = " OR ".join(f"{c} LIKE '%&%;%'" for c in cols)
        for row in conn.execute(f"SELECT rowid, {','.join(cols)} FROM {tbl} WHERE {like}").fetchall():
            new = [html.unescape(v) if v else v for v in row[1:]]
            if new != list(row[1:]):
                conn.execute(f"UPDATE {tbl} SET " + ",".join(f"{c}=?" for c in cols) + " WHERE rowid=?", (*new, row[0])); n += 1
    return n


def author_ids(conn):
    """lead author = author whose normalised name equals the book's display author, else the first 'Author'-role creator."""
    norm = {n: i for i, n in conn.execute("SELECT id, norm FROM author")}
    first = {}
    for b, a in conn.execute("SELECT ba.book_id, ba.author_id FROM book_author ba JOIN book b ON b.id=ba.book_id "
                             "WHERE b.author_id IS NULL AND ba.role='Author'"):
        first.setdefault(b, a)
    rows = []
    for b, name in conn.execute("SELECT id, author FROM book WHERE author_id IS NULL"):
        a = norm.get(norm_author(name or "")) or first.get(b)
        if a: rows.append((a, b))
    conn.executemany("UPDATE book SET author_id=? WHERE id=?", rows)
    return len(rows)


# ---------------------------------------------------------------------------------------------- series
import unicodedata
ENRICH_DIR = os.path.join(os.path.dirname(DB), "enrich")
SERIES_TAIL = re.compile(r"\s+(series|saga|trilogy|novels?|books?|cycle|quartet|quintet|duology|universe|collection|chronicles? series)$")


def series_norm(name):
    """Fold variants ("Discworld", "The Discworld Series", "Discworld Novels", "Discworld (Series)") to one key."""
    s = html.unescape(name or "")
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode().lower()
    s = re.sub(r"\((?:the\s+)?(?:series|saga|trilogy)\)", " ", s)
    s = s.replace("&", " and ")
    s = re.sub(r"[^a-z0-9]+", " ", s).strip()
    s = re.sub(r"^(the|a|an) ", "", s)
    for _ in range(2): s = SERIES_TAIL.sub("", s)
    s = re.sub(r"\s+(the)$", "", s)
    return s


NUM = re.compile(r"(\d+(?:\.\d+)?)")
WORDS = {w: i + 1 for i, w in enumerate("one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen".split())}


def parse_pos(order, title=""):
    """reading order string ("3", "3.5", "1-3" omnibus, "Volume 2") -> first number; falls back to '#3' / 'Book 3' in the title."""
    if order:
        m = NUM.search(str(order))
        if m: return float(m.group(1))
    t = title or ""
    m = re.search(r"(?:#|\bbook\s+|\bvol(?:ume|\.)?\s+)(\d+(?:\.\d+)?)\b", t, re.I)
    if m and float(m.group(1)) < 200: return float(m.group(1))
    m = re.search(r"\bbook\s+(" + "|".join(WORDS) + r")\b", t, re.I)
    return float(WORDS[m.group(1).lower()]) if m else None


def load_ss():
    ss = {}
    for fn in ("series.jsonl", "enrich.jsonl"):
        p = os.path.join(ENRICH_DIR, fn)
        if not os.path.exists(p): continue
        with open(p) as f:
            for line in f:
                if '"ss"' not in line: continue
                try: d = json.loads(line)
                except Exception: continue
                v = d.get("ss")
                if v: ss[str(d.get("t"))] = v
                elif fn == "series.jsonl" and str(d.get("t")) not in ss: ss[str(d.get("t"))] = None
    return ss


def series(conn, log=print, rebuild=False):
    """book.series_id / series_pos / book.series (canonical display name) from OverDrive detailedSeries, falling back to the
    library-supplied series text.  Series with a single work are dropped (nothing to browse)."""
    ensure(conn)
    conn.execute("CREATE TABLE IF NOT EXISTS series(id INTEGER PRIMARY KEY, norm TEXT UNIQUE, name TEXT NOT NULL, n INTEGER DEFAULT 0)")
    if rebuild: conn.execute("UPDATE book SET series_id=NULL, series_pos=NULL")
    ss = load_ss()
    eds = collections.defaultdict(list)
    for b, t in conn.execute("SELECT book_id, tid FROM edition WHERE tid IS NOT NULL"): eds[b].append(str(t))
    ids = {n: i for i, n in conn.execute("SELECT id, norm FROM series")}
    nxt = (max(ids.values()) if ids else 0) + 1
    names = collections.defaultdict(collections.Counter)   # norm -> raw spellings (for the display name)
    todo = []
    for b, tid, raw, title in conn.execute("SELECT id, tid, series, title FROM book WHERE series_id IS NULL").fetchall():
        v = ss.get(str(tid))
        if not v:
            for t in eds.get(b, ()):
                if ss.get(t): v = ss[t]; break
        if v: name, order = v[1], v[2]
        elif raw and raw.strip(): name, order = raw.strip(), None
        else: continue
        k = series_norm(name)
        if len(k) < 2: continue
        names[k][html.unescape(name).strip()] += 1
        todo.append((b, k, parse_pos(order, title)))
    cnt = collections.Counter(k for _, k, _ in todo)
    rows = []
    for b, k, pos in todo:
        if k not in ids and cnt[k] < 2: continue          # singleton series: nothing to browse
        if k not in ids:
            ids[k] = nxt; nxt += 1
            conn.execute("INSERT INTO series(id, norm, name) VALUES(?,?,?)", (ids[k], k, names[k].most_common(1)[0][0]))
        rows.append((ids[k], pos, b))
    conn.executemany("UPDATE book SET series_id=?, series_pos=? WHERE id=?", rows)
    conn.execute("UPDATE book SET series=(SELECT name FROM series WHERE series.id=book.series_id) WHERE series_id IS NOT NULL")
    conn.execute("UPDATE series SET n=(SELECT count(*) FROM book WHERE series_id=series.id)")
    conn.execute("DELETE FROM series WHERE n=0")
    return len(rows), len(ids)


def run(conn, log=print):
    ensure(conn)
    log(f"entities decoded: {decode_entities(conn)}")
    log(f"author_id set: {author_ids(conn)}")
    log("series linked (books, series): %s" % (series(conn),))
    conn.commit()


if __name__ == "__main__":
    c = sqlite3.connect(DB, timeout=120); c.execute("PRAGMA journal_mode=WAL")
    run(c)
