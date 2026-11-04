"""Permanent local archive of everything fetched from OverDrive and Open Library (data/archive.db).

books.db is an index that can be rebuilt from this file with no network (`cli.py rebuild`); the archive itself is only ever
added to. Nothing that is in here is requested again: a title OverDrive answered "not found" for, or an ISBN Open Library
has no page count for, is remembered as such.

  title      raw /v2/media/bulk item per title id, zlib JSON (found=0: OverDrive has no such title)
  slim       records imported from the old enrich.jsonl (only the trimmed fields were kept back then)
  series_of  title id -> OverDrive series (id, name, reading order), so derive.py needn't decompress every title
  bisac      BISAC code -> most common label
  library    every library ever added (key, name, home page, consortium)
  listing    raw catalogue item per (library, reserve id): first / last seen, `gone` when a full crawl no longer finds it
  crawl      one row per crawl (kind full | added | availability), with counts and the request total
  avail_last latest copies / holds / wait per (library, title); avail_hist gets a row whenever those change
  ol         Open Library search doc per ISBN (body NULL: nothing found)
"""
import json, os, sqlite3, time, zlib, datetime
from collections import Counter
from common import DATA

PATH = os.environ.get("SHELF_ARCHIVE", os.path.join(DATA, "archive.db"))
SCHEMA = """
CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS title(tid TEXT PRIMARY KEY, fetched TEXT NOT NULL, found INTEGER NOT NULL, body BLOB) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS slim(tid TEXT PRIMARY KEY, body BLOB NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS series_of(tid TEXT PRIMARY KEY, sid TEXT, name TEXT, ord TEXT) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS bisac(code TEXT NOT NULL, name TEXT NOT NULL, n INTEGER DEFAULT 0, PRIMARY KEY(code, name)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS library(key TEXT PRIMARY KEY, name TEXT, home TEXT, consortium INTEGER, added TEXT) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS listing(lib TEXT NOT NULL, rid TEXT NOT NULL, tid TEXT, first_seen TEXT NOT NULL, last_seen TEXT NOT NULL,
  gone TEXT, body BLOB NOT NULL, PRIMARY KEY(lib, rid)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS crawl(id INTEGER PRIMARY KEY, lib TEXT NOT NULL, kind TEXT NOT NULL, started TEXT, finished TEXT,
  seen INTEGER, total INTEGER, requests INTEGER, ok INTEGER);
CREATE TABLE IF NOT EXISTS avail_last(lib TEXT NOT NULL, tid TEXT NOT NULL, at TEXT, owned INTEGER, avail INTEGER, holds INTEGER,
  wait INTEGER, always INTEGER, PRIMARY KEY(lib, tid)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS avail_hist(lib TEXT NOT NULL, tid TEXT NOT NULL, at TEXT NOT NULL, owned INTEGER, avail INTEGER,
  holds INTEGER, wait INTEGER, always INTEGER);
CREATE INDEX IF NOT EXISTS avail_hist_t ON avail_hist(lib, tid, at);
CREATE TABLE IF NOT EXISTS ol(isbn TEXT PRIMARY KEY, fetched TEXT NOT NULL, body BLOB) WITHOUT ROWID;
"""

now = lambda: datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
pack = lambda o: zlib.compress(json.dumps(o, ensure_ascii=False, separators=(",", ":")).encode(), 6)
unpack = lambda b: json.loads(zlib.decompress(b)) if b else None


class Archive:
    def __init__(self, path=PATH, log=print):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        self.c = sqlite3.connect(path, timeout=120)
        self.c.execute("PRAGMA journal_mode=WAL"); self.c.execute("PRAGMA synchronous=NORMAL")
        self.c.executescript(SCHEMA)
        self.log = log
        self._import_enrich()

    # ------------------------------------------------------------------ titles (OverDrive /media/bulk)
    def has_title(self, tid):
        return self.c.execute("SELECT 1 FROM title WHERE tid=? UNION ALL SELECT 1 FROM slim WHERE tid=? LIMIT 1", (tid, tid)).fetchone() is not None

    def known_titles(self):
        """every title id answered before (found or not)"""
        return {t for (t,) in self.c.execute("SELECT tid FROM title UNION SELECT tid FROM slim")}

    def raw_title(self, tid):
        r = self.c.execute("SELECT body FROM title WHERE tid=? AND found=1", (tid,)).fetchone()
        return unpack(r[0]) if r else None

    def slim_title(self, tid):
        """the trimmed record merge.py uses: from the raw response when we have it, else from the imported enrich.jsonl"""
        raw = self.raw_title(tid)
        if raw is not None:
            import enrich
            return enrich.slim(raw)
        r = self.c.execute("SELECT body FROM slim WHERE tid=?", (tid,)).fetchone()
        return unpack(r[0]) if r else None

    def put_titles(self, items, asked=()):
        """store raw bulk items; ids in `asked` that came back missing are stored as not found"""
        import enrich
        t = now(); got = set()
        rows, ser, bis = [], [], Counter()
        for x in items:
            tid = str(x.get("id")); got.add(tid)
            rows.append((tid, t, 1, pack(x)))
            ss = enrich.series_of(x)
            if ss: ser.append((tid, str(ss[0]) if ss[0] is not None else None, ss[1], ss[2]))
            for b in x.get("bisac") or []:
                if b.get("code") and b.get("description"): bis[(b["code"], b["description"])] += 1
        rows += [(tid, t, 0, None) for tid in asked if tid not in got]
        self.c.executemany("INSERT OR REPLACE INTO title VALUES(?,?,?,?)", rows)
        self.c.executemany("INSERT OR REPLACE INTO series_of VALUES(?,?,?,?)", ser)
        self.c.executemany("INSERT INTO bisac(code, name, n) VALUES(?,?,?) ON CONFLICT(code, name) DO UPDATE SET n = n + excluded.n",
                           [(c, n, k) for (c, n), k in bis.items()])
        self.c.commit()

    def series_map(self):
        return {t: [s, n, o] for t, s, n, o in self.c.execute("SELECT tid, sid, name, ord FROM series_of")}

    def bisac_names(self):
        best = {}
        for code, name, n in self.c.execute("SELECT code, name, n FROM bisac ORDER BY n"): best[code] = name
        return best

    # ------------------------------------------------------------------ libraries and catalogue listings
    def put_library(self, key, name, home=None, consortium=0):
        self.c.execute("INSERT INTO library VALUES(?,?,?,?,?) ON CONFLICT(key) DO UPDATE SET name=excluded.name, home=coalesce(excluded.home, home)",
                       (key, name, home, int(bool(consortium)), now())); self.c.commit()

    def libraries(self):
        return [dict(zip(("key", "name", "home", "consortium", "added"), r)) for r in self.c.execute("SELECT * FROM library ORDER BY added, key")]

    def put_listings(self, lib, items, full=False):
        """raw catalogue items from a crawl. full=True: listings this crawl did not see are marked gone (withdrawn)."""
        t = now()
        self.c.executemany("""INSERT INTO listing(lib, rid, tid, first_seen, last_seen, gone, body) VALUES(?,?,?,?,?,NULL,?)
                              ON CONFLICT(lib, rid) DO UPDATE SET tid=excluded.tid, last_seen=excluded.last_seen, gone=NULL, body=excluded.body""",
                           [(lib, x["reserveId"], str(x.get("id") or ""), t, t, pack(x)) for x in items if x.get("reserveId")])
        gone = 0
        if full:
            gone = self.c.execute("UPDATE listing SET gone=? WHERE lib=? AND gone IS NULL AND last_seen < ?", (t, lib, t)).rowcount
        self.c.commit()
        return gone

    def listings(self, lib):
        """current (not withdrawn) raw items for one library"""
        for (b,) in self.c.execute("SELECT body FROM listing WHERE lib=? AND gone IS NULL", (lib,)): yield unpack(b)

    def log_crawl(self, lib, kind, started, seen, total, requests, ok):
        self.c.execute("INSERT INTO crawl(lib, kind, started, finished, seen, total, requests, ok) VALUES(?,?,?,?,?,?,?,?)",
                       (lib, kind, started, now(), seen, total, requests, int(ok))); self.c.commit()

    def last_crawl(self, lib, kinds=("full", "added")):
        r = self.c.execute(f"SELECT max(started) FROM crawl WHERE lib=? AND ok=1 AND kind IN ({','.join('?' * len(kinds))})", (lib, *kinds)).fetchone()
        return r[0] if r else None

    # ------------------------------------------------------------------ availability (latest + history of changes)
    def put_availability(self, lib, rows, at=None):
        """rows: (tid, owned, avail, holds, wait, always). Appends to avail_hist only when something changed."""
        at = at or now()
        last = {t: v for t, *v in self.c.execute("SELECT tid, owned, avail, holds, wait, always FROM avail_last WHERE lib=?", (lib,))}
        changed = [(lib, r[0], at, *r[1:]) for r in rows if last.get(r[0]) != list(r[1:])]
        self.c.executemany("INSERT INTO avail_hist VALUES(?,?,?,?,?,?,?,?)", changed)
        self.c.executemany("INSERT OR REPLACE INTO avail_last VALUES(?,?,?,?,?,?,?,?)", changed)
        self.c.commit()
        return len(changed)

    def availability(self, lib):
        return {t: dict(zip(("owned", "avail", "holds", "wait", "always", "at"), (*v, a)))
                for t, a, *v in self.c.execute("SELECT tid, at, owned, avail, holds, wait, always FROM avail_last WHERE lib=?", (lib,))}

    # ------------------------------------------------------------------ Open Library
    def ol_known(self, isbns):
        q = list(isbns)
        out = {}
        for i in range(0, len(q), 500):
            part = q[i:i + 500]
            for isbn, body in self.c.execute(f"SELECT isbn, body FROM ol WHERE isbn IN ({','.join('?' * len(part))})", part):
                out[isbn] = unpack(body)
        return out

    def put_ol(self, docs_by_isbn, asked):
        t = now()
        self.c.executemany("INSERT OR REPLACE INTO ol VALUES(?,?,?)", [(i, t, pack(docs_by_isbn[i]) if i in docs_by_isbn else None) for i in asked])
        self.c.commit()

    # ------------------------------------------------------------------ one-time import of the old enrich.jsonl
    def _import_enrich(self):
        if self.c.execute("SELECT v FROM meta WHERE k='enrich_imported'").fetchone(): return
        src = os.path.join(DATA, "enrich", "enrich.jsonl")
        n = 0
        if os.path.exists(src):
            rows, ser, bis = [], [], Counter()
            with open(src) as f:
                for line in f:
                    try: e = json.loads(line)
                    except ValueError: continue
                    rows.append((e["t"], pack(e)))
                    if e.get("ss"): ser.append((e["t"], str(e["ss"][0]) if e["ss"][0] is not None else None, e["ss"][1], e["ss"][2]))
                    for code, desc in e.get("b") or []:
                        if desc: bis[(code, desc)] += 1
            self.c.executemany("INSERT OR IGNORE INTO slim VALUES(?,?)", rows)
            self.c.executemany("INSERT OR IGNORE INTO series_of VALUES(?,?,?,?)", ser)
            self.c.executemany("INSERT INTO bisac(code, name, n) VALUES(?,?,?) ON CONFLICT(code, name) DO UPDATE SET n = n + excluded.n",
                               [(c, d, k) for (c, d), k in bis.items()])
            n = len(rows)
        self.c.execute("INSERT OR REPLACE INTO meta VALUES('enrich_imported', ?)", (f"{now()} ({n} records)",)); self.c.commit()
        if n: self.log(f"archive: imported {n} records from {src}")
