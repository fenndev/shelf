"""Incremental merge of crawled records into the search DB.

Works for the initial build (empty DB) and for adding/refreshing a library later:
 * records are matched to existing works by reserve id, then ISBN-13 (title-compatible), then language|title|author key;
 * unmatched records are grouped into new works (common.load_groups), metadata is fetched (enrich.py) and inserted;
 * per-library availability rows, masks, authors, subjects, tags, FTS + fuzzy-spelling vocabulary are updated in place.
"""
import html
import json, re, sqlite3, time, zlib, math, datetime
from collections import Counter, defaultdict
from common import *
import enrich as enr
from schema import SCHEMA

TOKEN = re.compile(r"[^\W_]+")
def toks(s): return TOKEN.findall(fold(s))

LANGS = {"en": "English", "es": "Spanish", "fr": "French", "de": "German", "it": "Italian", "pt": "Portuguese", "ru": "Russian",
         "ko": "Korean", "zh": "Chinese", "ja": "Japanese", "ar": "Arabic", "uk": "Ukrainian", "fa": "Persian", "nl": "Dutch",
         "pl": "Polish", "tr": "Turkish", "vi": "Vietnamese", "hi": "Hindi", "sv": "Swedish", "da": "Danish", "no": "Norwegian",
         "fi": "Finnish", "el": "Greek", "he": "Hebrew", "la": "Latin", "tl": "Tagalog", "id": "Indonesian", "cs": "Czech",
         "hu": "Hungarian", "ro": "Romanian", "th": "Thai", "xx": "Other / undetermined"}
AUDIENCE = {"generalcontent": "General adult", "juvenile": "Juvenile", "youngadult": "Young adult", "adultonly": "Adult only"}


def norm_key(s):
    return re.sub(r"[^a-z0-9]+", " ", fold(s)).strip()


def nice_bisac(d):
    parts = []
    for p in (d or "").split(" / "):
        p = p.strip()
        if p.isupper(): p = p.title()
        parts.append(p)
    return " / ".join(parts)


def trim_desc(d, cap=1100):
    if len(d) <= cap: return d
    cut = d[:cap]
    m = max(cut.rfind(". "), cut.rfind("! "), cut.rfind("? "))
    return cut[:m + 1] if m > cap * 0.6 else cut.rsplit(" ", 1)[0] + "…"


def deletes(t):
    out = {t}
    if len(t) >= 4:
        for i in range(len(t)): out.add(t[:i] + t[i + 1:])
    return out


def sort_title(t):
    s = norm_key(t); s = re.sub(r"^(the|a|an) ", "", s); return s[:80]


def sort_author(a):
    t = norm_author(a).split()
    return (t[-1] + " " + " ".join(t[:-1])).strip()[:60] if t else ""


class EnrichStore:
    """title id -> trimmed metadata, backed by the permanent archive (archive.py). A title is fetched from OverDrive at most once,
    ever; offline=True (cli.py rebuild) never fetches at all."""
    def __init__(self, archive=None, offline=False):
        from archive import Archive
        self.a = archive or Archive(); self.offline = offline
        self.known = self.a.known_titles()                     # answered before, found or not
        self.found = {t for (t,) in self.a.c.execute("SELECT tid FROM title WHERE found=1 UNION SELECT tid FROM slim")}
        self.bisac = {code: nice_bisac(name) for code, name in self.a.bisac_names().items()}

    def ensure(self, tids, progress=None):
        missing = list(dict.fromkeys(t for t in tids if t and t not in self.known))
        if not missing or self.offline: return 0
        n = enr.enrich_ids(missing, self.a, progress=progress)
        self.known.update(missing)
        self.found |= {t for (t,) in self.a.c.execute(f"SELECT tid FROM title WHERE found=1 AND tid IN ({','.join('?' * len(missing))})", missing)} if len(missing) < 900 else self.a.known_titles()
        self.bisac = {code: nice_bisac(name) for code, name in self.a.bisac_names().items()}
        return n

    def get(self, tid):
        return self.a.slim_title(tid) if tid in self.found else None

    def bisac_name(self, code):
        return self.bisac.get(code, code)


MIGRATIONS = [("library", "avail_at", "TEXT"), ("avail", "wait", "INTEGER"), ("book", "pages", "INTEGER"),
              ("book", "grade", "REAL"), ("book", "lexile", "INTEGER"), ("book", "interest", "TEXT")]


def migrate(conn):
    """Columns added after the first release (CREATE TABLE IF NOT EXISTS doesn't add them to an existing DB)."""
    for table, col, typ in MIGRATIONS:
        if col not in {r[1] for r in conn.execute(f"PRAGMA table_info({table})")}:
            conn.execute(f"ALTER TABLE {table} ADD COLUMN {col} {typ}")
    conn.commit()


def connect(path=DB_PATH):
    conn = sqlite3.connect(path, timeout=60)
    conn.executescript(SCHEMA)
    migrate(conn)
    conn.execute("PRAGMA synchronous=NORMAL")
    return conn


def compat(a, b):
    return a == b or a.startswith(b) or b.startswith(a)


COVER_RE = re.compile(r"ImageType-\d+/([\w-]+)/((?:\w{3}/\w{3}/\w{2}/)?)\{([0-9A-Fa-f-]+)\}img", re.I)


def cover_code(url):
    """OverDrive cover URL -> (cov, rid).  cov is the image-bucket id ('4951-1'), suffixed with '!' when the CDN path has the nested
    'EE5/06A/A4/' folders (about half of all titles; the old regex only understood the flat form so ~199k books lost their cover).
    src/lib/server/util.js coverUrl() rebuilds the URL from (cov, rid)."""
    m = COVER_RE.search(url or "")
    return (m.group(1) + ("!" if m.group(2) else ""), m.group(3).lower()) if m else None


AVAIL_INSERT = "INSERT OR REPLACE INTO avail(book_id,lib_id,rid,tid,fmts,atype,owned,avail,holds,wait) VALUES(?,?,?,?,?,?,?,?,?,?)"


class Merger:
    def __init__(self, conn, store=None):
        self.c = conn; self.store = store or EnrichStore()
        c = conn
        self.rid_map = dict(c.execute("SELECT rid, book_id FROM edition"))
        self.isbn_map = defaultdict(list)
        for i, b in c.execute("SELECT isbn, book_id FROM isbn"): self.isbn_map[i].append(b)
        self.wk_map = dict((w, i) for i, w in c.execute("SELECT id, wk FROM book WHERE wk IS NOT NULL"))
        self.book_wk = {i: w for w, i in self.wk_map.items()}
        self.next_id = (c.execute("SELECT max(id) FROM book").fetchone()[0] or 0) + 1
        self.fmt = {code: i for i, code in c.execute("SELECT id, code FROM format")}
        self.author_ids = dict((n, i) for i, n in c.execute("SELECT id, norm FROM author"))
        self.next_author = (c.execute("SELECT max(id) FROM author").fetchone()[0] or 0) + 1
        self.subjects = set(i for (i,) in c.execute("SELECT id FROM subject"))
        self.tag_ids = dict(((t, n), i) for i, t, n in c.execute("SELECT id, type, norm FROM tag"))
        self.next_tag = (c.execute("SELECT max(id) FROM tag").fetchone()[0] or 0) + 1
        self.terms = {t: (i, df) for i, t, df in c.execute("SELECT id, term, df FROM term")}
        self.next_term = (c.execute("SELECT max(id) FROM term").fetchone()[0] or 0) + 1
        self.term_delta = Counter()

    # ---------------------------------------------------------------- helpers
    def fmt_bit(self, code):
        if code not in self.fmt:
            i = len(self.fmt)
            self.fmt[code] = i
            name = code.replace("ebook-", "").replace("-", " ").title()
            self.c.execute("INSERT INTO format(id, code, name) VALUES(?,?,?)", (i, code, name))
        return 1 << self.fmt[code]

    def find_book(self, rec):
        rid = rec["reserve_id"]
        b = self.rid_map.get(rid)
        if b: return b
        wk = work_key(rec); nt = norm_work_title(rec.get("title"), rec.get("subtitle"))
        for i in rec.get("isbns") or []:
            i13 = isbn13(i)
            for b in self.isbn_map.get(i13, ()):
                w = self.book_wk.get(b)
                if w and compat(w.split("|")[1] if "|" in w else w, nt): return b
        if wk and wk in self.wk_map: return self.wk_map[wk]
        return None

    # ---------------------------------------------------------------- main entry
    def merge(self, recs, replace_lib=None, progress=None, log=print):
        """recs: list of (lib_id, rec). replace_lib: lib_id whose existing availability should be replaced."""
        c = self.c
        affected_old = set()
        if replace_lib is not None:
            affected_old = set(b for (b,) in c.execute("SELECT DISTINCT book_id FROM avail WHERE lib_id=?", (replace_lib,)))
        matched, unmatched = defaultdict(list), []
        for lib, r in recs:
            b = self.find_book(r)
            if b: matched[b].append((lib, r))
            else: unmatched.append((lib, r))
        log(f"merge: {len(recs)} records -> {len(matched)} existing works, {len(unmatched)} unmatched records")
        groups = load_groups(unmatched) if unmatched else {}
        log(f"merge: {len(groups)} new works")
        # enrichment for new works (representative edition first, alternates as fallback)
        reps = {}
        for root, members in groups.items():
            reps[root] = enr.rep_title_ids({root: members})[root]
        self.store.ensure([v[0] for v in reps.values()],
                          progress=(lambda d, t: progress("enrich", d, t)) if progress else None)
        missing = [v[1] for v in reps.values() if v[0] not in self.store.found and len(v) > 1]
        if missing: self.store.ensure(missing)
        # --- write
        c.execute("BEGIN")
        if replace_lib is not None:
            c.execute("DELETE FROM avail WHERE lib_id=?", (replace_lib,))
        touched = set(matched)
        new_ids = []
        for n, (root, members) in enumerate(groups.items()):
            bid = self.add_book(members, reps[root])
            new_ids.append(bid)
        for bid, members in matched.items():
            self.attach(bid, members)
        if progress: progress("merge", len(groups), len(groups))
        self.flush_terms()
        # recompute masks for existing books
        redo = (touched | affected_old) - set(new_ids)
        gone = []
        for bid in redo:
            if not self.recompute(bid): gone.append(bid)
        if gone: self.delete_books(gone)
        self.recount()
        c.execute("INSERT OR REPLACE INTO meta(k,v) VALUES('version', ?)", (str(time.time()),))
        c.execute("COMMIT")
        return {"new_works": len(new_ids), "attached": len(matched), "removed": len(gone)}

    # ---------------------------------------------------------------- per-work writers
    def avail_rows(self, bid, members):
        rows, lib_mask, avail_mask, fmt_mask = [], 0, 0, 0
        seen = set()
        for lib, r in members:
            fm = 0
            for f in r.get("formats") or []: fm |= self.fmt_bit(f)
            at = 1 if r.get("availability_type") == "always" else 0
            k = (lib, r["reserve_id"])
            if k in seen: continue
            seen.add(k)
            rows.append((bid, lib, r["reserve_id"], r.get("title_id"), fm, at, r.get("owned_copies"),
                         r.get("available_copies"), r.get("holds_count"), r.get("wait_days")))
            lib_mask |= 1 << lib; fmt_mask |= fm
            if at or r.get("is_available") or (r.get("available_copies") or 0) > 0: avail_mask |= 1 << lib
        return rows, lib_mask, avail_mask, fmt_mask

    def add_editions(self, bid, members):
        for lib, r in members:
            rid = r["reserve_id"]
            if rid in self.rid_map: continue
            self.rid_map[rid] = bid
            i13s = [x for x in (isbn13(i) for i in r.get("isbns") or []) if x]
            self.c.execute("INSERT OR IGNORE INTO edition(rid, book_id, tid, isbn) VALUES(?,?,?,?)",
                           (rid, bid, r.get("title_id"), i13s[0] if i13s else None))
            for i in set(i13s):
                if bid not in self.isbn_map[i]:
                    self.isbn_map[i].append(bid)
                    self.c.execute("INSERT OR IGNORE INTO isbn(isbn, book_id) VALUES(?,?)", (i, bid))

    def attach(self, bid, members):
        self.add_editions(bid, members)
        rows, *_ = self.avail_rows(bid, members)
        self.c.executemany(AVAIL_INSERT, rows)

    def recompute(self, bid):
        rows = self.c.execute("SELECT lib_id, fmts, atype, avail FROM avail WHERE book_id=?", (bid,)).fetchall()
        if not rows: return False
        lm = am = fm = 0
        for lib, f, at, av in rows:
            lm |= 1 << lib; fm |= f or 0
            if at or (av or 0) > 0: am |= 1 << lib
        self.c.execute("UPDATE book SET lib_mask=?, avail_mask=?, fmt_mask=?, n_libs=? WHERE id=?",
                       (lm, am, fm, bin(lm).count("1"), bid))
        return True

    def add_book(self, members, tids):
        c = self.c
        bid = self.next_id; self.next_id += 1
        # representative record: edition carried by most libraries
        by = defaultdict(list)
        for lib, r in members: by[r["reserve_id"]].append((lib, r))
        rep = max(by.values(), key=lambda m: (len({l for l, _ in m}), bool(m[0][1].get("isbns")), m[0][1].get("owned_copies") or 0))[0][1]
        e = None
        for t in tids:
            e = self.store.get(t)
            if e: break
        if not e:
            for lib, r in members:
                e = self.store.get(r.get("title_id"))
                if e: break
        title = html.unescape((rep.get("title") or "").strip()); sub = html.unescape((rep.get("subtitle") or "").strip()) or None
        author = rep.get("author") or (rep.get("creators") or [None])[0]
        if author: author = html.unescape(author)
        wk = work_key(rep)
        if wk in self.wk_map or wk is None and False: wk = None
        rows, lm, am, fm = self.avail_rows(bid, members)
        # pop score
        holds = max([(r.get("holds_count") or 0) for _, r in members] + [0])
        owned = max([(r.get("owned_copies") or 0) for _, r in members] + [0])
        p = (e or {}).get("p")
        pop = int(100 * math.log1p(p)) if p else int(100 * math.log1p(holds * 40 + owned * 3))
        cov = color = None; erid = rep["reserve_id"]
        if e:
            if e.get("c"):
                cc_ = cover_code(e["c"])
                if cc_: cov, erid = cc_
            color = (e.get("cc") or "").lstrip("#") or None
        pub = (rep.get("publish_date") or (e or {}).get("pd") or "")[:10] or None
        lang = (rep.get("languages") or ["en"])[0]
        isbns = [x for x in (isbn13(i) for i in rep.get("isbns") or []) if x]
        desc = trim_desc((e or {}).get("d") or "")
        # creators
        creators = []
        if e and e.get("cr"):
            creators = [(n, rl) for n, rl in e["cr"] if n]
        if not creators:
            creators = [(n, "Author") for n in rep.get("creators") or [] if n] or ([(author, "Author")] if author else [])
        subj = [(int(i), n) for i, n in (e or {}).get("s", [])]
        bisac = [(code, self.store.bisac_name(code)) for code, _ in (e or {}).get("b", [])]
        kws = (e or {}).get("k", [])
        c.execute("INSERT INTO book(id,title,subtitle,author,series,publisher,pub_date,lang,isbn,maturity,cov,rid,tid,color,"
                  "pop,n_libs,lib_mask,avail_mask,fmt_mask,wk,st,sa,has_desc) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                  (bid, title, sub, author, rep.get("series"), rep.get("publisher"), pub, lang, isbns[0] if isbns else None,
                   (e or {}).get("m"), cov, erid, rep.get("title_id"), color, pop, bin(lm).count("1"), lm, am, fm, wk,
                   sort_title(title), sort_author(author or ""), 1 if desc else 0))
        grade, lexile, interest = parse_levels((e or {}).get("lv") or rep.get("levels"))
        c.execute("UPDATE book SET grade=?, lexile=?, interest=? WHERE id=?", (grade, lexile, interest, bid))
        if wk: self.wk_map[wk] = bid; self.book_wk[bid] = wk
        self.add_editions(bid, members)
        c.executemany(AVAIL_INSERT, rows)
        if desc:
            c.execute("INSERT INTO book_text VALUES(?,?)", (bid, zlib.compress(desc.encode(), 6)))
            c.execute("INSERT INTO fts_desc(rowid, description) VALUES(?,?)", (bid, desc))
        # authors
        seen = set(); lead_aid = None
        for name, role in creators:
            name = html.unescape(name)
            nk = norm_author(name)
            if not nk or nk in seen: continue
            seen.add(nk)
            aid = self.author_ids.get(nk)
            if aid is None:
                aid = self.next_author; self.next_author += 1; self.author_ids[nk] = aid
                c.execute("INSERT INTO author(id,name,norm) VALUES(?,?,?)", (aid, name, nk))
                c.execute("INSERT INTO fts_author(rowid,name) VALUES(?,?)", (aid, name))
            c.execute("INSERT OR IGNORE INTO book_author VALUES(?,?,?)", (aid, bid, role))
            if role == "Author" and (lead_aid is None or nk == norm_author(author or "")): lead_aid = aid
        if lead_aid is not None: c.execute("UPDATE book SET author_id=? WHERE id=?", (lead_aid, bid))
        # subjects (genres)
        for sid, sname in subj:
            if sid not in self.subjects:
                self.subjects.add(sid); c.execute("INSERT INTO subject(id,name) VALUES(?,?)", (sid, sname))
            c.execute("INSERT OR IGNORE INTO book_subject VALUES(?,?)", (bid, sid))
        # tags (finer-grained, from source metadata only)
        tags = [("bisac", name, code) for code, name in bisac]
        if (e or {}).get("m") in AUDIENCE: tags.append(("audience", AUDIENCE[e["m"]], None))
        if rep.get("series"): tags.append(("series", rep["series"].strip(), None))
        tags.append(("language", LANGS.get(lang, lang), lang))
        if rep.get("publisher"): tags.append(("publisher", rep["publisher"].strip(), None))
        for typ, name, code in tags:
            nk = norm_key(name)
            if not nk: continue
            tid_ = self.tag_ids.get((typ, nk))
            if tid_ is None:
                tid_ = self.next_tag; self.next_tag += 1; self.tag_ids[(typ, nk)] = tid_
                c.execute("INSERT INTO tag(id,type,name,norm,code) VALUES(?,?,?,?,?)", (tid_, typ, name, nk, code))
            c.execute("INSERT OR IGNORE INTO book_tags(book_id,tag_id,source) VALUES(?,?,0)", (bid, tid_))
        # full text
        extra = " ".join([n for _, n in subj] + [n for _, n in bisac] + ([rep["publisher"]] if rep.get("publisher") else []) + kws[:12])
        allauth = ", ".join(n for n, _ in creators)
        c.execute("INSERT INTO fts_book(rowid,title,subtitle,author,series,extra) VALUES(?,?,?,?,?,?)",
                  (bid, title, sub or "", allauth, rep.get("series") or "", extra))
        c.execute("INSERT INTO fts_tri(rowid,name) VALUES(?,?)", (bid, fold(f"{title} {sub or ''}")))
        for t in set(toks(f"{title} {sub or ''} {allauth} {rep.get('series') or ''}")):
            if len(t) <= 30: self.term_delta[t] += 1
        return bid

    def flush_terms(self):
        c = self.c; new_spell = []
        for t, d in self.term_delta.items():
            if t in self.terms:
                i, df = self.terms[t]; self.terms[t] = (i, df + d)
                c.execute("UPDATE term SET df=df+? WHERE id=?", (d, i))
            else:
                i = self.next_term; self.next_term += 1; self.terms[t] = (i, d)
                c.execute("INSERT INTO term(id,term,df) VALUES(?,?,?)", (i, t, d))
                if len(t) >= 4: new_spell.extend((x, i) for x in deletes(t))
        c.executemany("INSERT OR IGNORE INTO spell VALUES(?,?)", new_spell)
        self.term_delta.clear()

    def delete_books(self, ids):
        c = self.c
        for i in ids:
            c.execute("DELETE FROM fts_book WHERE rowid=?", (i,)); c.execute("DELETE FROM fts_tri WHERE rowid=?", (i,))
            c.execute("DELETE FROM fts_desc WHERE rowid=?", (i,))
            for t in ("book_text", "embed"): c.execute(f"DELETE FROM {t} WHERE book_id=?", (i,))
            for t in ("edition", "isbn", "avail", "book_author", "book_subject", "book_tags"):
                c.execute(f"DELETE FROM {t} WHERE book_id=?", (i,))
            w = self.book_wk.pop(i, None)
            if w: self.wk_map.pop(w, None)
            c.execute("DELETE FROM book WHERE id=?", (i,))
        self.rid_map = {k: v for k, v in self.rid_map.items() if v not in set(ids)}

    def recount(self):
        c = self.c
        c.execute("UPDATE subject SET n=(SELECT count(*) FROM book_subject WHERE subject_id=subject.id)")
        c.execute("UPDATE tag SET n=(SELECT count(*) FROM book_tags WHERE tag_id=tag.id)")
        c.execute("UPDATE author SET n=(SELECT count(*) FROM book_author WHERE author_id=author.id)")
        for lid, in c.execute("SELECT id FROM library").fetchall():
            n = c.execute("SELECT count(DISTINCT book_id) FROM avail WHERE lib_id=?", (lid,)).fetchone()[0]
            c.execute("UPDATE library SET n_titles=? WHERE id=?", (n, lid))
        c.execute("INSERT OR REPLACE INTO meta(k,v) VALUES('n_books', (SELECT count(*) FROM book))")


def ensure_library(conn, slug, key, name, held=0, site=None, home=None, consortium=0):
    r = conn.execute("SELECT id FROM library WHERE slug=?", (slug,)).fetchone()
    if r: return r[0]
    ids = [i for (i,) in conn.execute("SELECT id FROM library")]
    nid = next(i for i in range(52) if i not in ids)  # lib_mask bit index
    conn.execute("INSERT INTO library(id,slug,key,name,site,home,held,is_consortium,status,added_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
                 (nid, slug, key, name, site or key, home, held, consortium, "ready",
                  datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")))
    conn.commit()
    return nid
