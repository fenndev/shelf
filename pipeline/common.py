"""Shared helpers for the ebook search pipeline (grouping, normalization, paths)."""
import json, os, re, sys, unicodedata, html

HERE = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.dirname(HERE)
DATA = os.path.join(WEB, "data")
DB_PATH = os.environ.get("EBOOKS_DB", os.path.join(DATA, "books.db"))
ENRICH_PATH = os.path.join(DATA, "enrich", "enrich.jsonl")
UA = "Shelf/1.0 (ebook catalog search; polite crawler)"
THUNDER = "https://thunder.api.overdrive.com/v2"


def fold(s):
    s = unicodedata.normalize("NFKD", s or "")
    return "".join(c for c in s if not unicodedata.combining(c)).lower()


GENERIC_SUB = re.compile(r"^(a |an |the )?(novel|memoir|thriller|mystery|stories|story|short stories|romance|"
                         r"a novel of .*|novella|a novella|essays|poems|a memoir|a thriller|a mystery|a love story|"
                         r"unabridged|illustrated|large print|a gripping .*|a totally .*|an? .*novel)$")


def norm_work_title(title, subtitle=None):
    t = fold(title)
    t = re.sub(r"\s*[\(\[][^\)\]]*[\)\]]", " ", t)               # (Unabridged), [Illustrated]
    st = fold(subtitle).strip()
    if st and not GENERIC_SUB.match(st):
        t = t + " " + re.sub(r"\s*[\(\[][^\)\]]*[\)\]]", " ", st)
    t = t.replace("&", " and ")
    t = re.sub(r"[^a-z0-9 ]+", "", t)
    t = re.sub(r"^(the|a|an) ", "", t.strip())
    return re.sub(r"\s+", " ", t).strip()


def norm_author(a):
    a = fold(a)
    if "," in a:
        last, _, first = a.partition(",")
        a = f"{first.strip()} {last.strip()}"
    a = re.sub(r"[^a-z0-9 ]+", " ", a.replace(".", ""))
    out, buf = [], ""
    for t in a.split():
        if len(t) == 1: buf += t
        else:
            if buf: out.append(buf); buf = ""
            out.append(t)
    if buf: out.append(buf)
    return " ".join(out)


def isbn13(x):
    x = re.sub(r"[^0-9Xx]", "", x or "").upper()
    if len(x) == 13 and x.isdigit(): return x
    if len(x) == 10:
        core = "978" + x[:9]
        if not x[:9].isdigit(): return None
        s = sum(int(c) * (1 if i % 2 == 0 else 3) for i, c in enumerate(core))
        return core + str((10 - s % 10) % 10)
    return None


def work_key(rec):
    a = norm_author(rec.get("author"))
    t = norm_work_title(rec.get("title"), rec.get("subtitle"))
    if not a or not t:
        return None
    lang = (rec.get("languages") or ["en"])[0]
    return f"{lang}|{t}|{a}"


class UF:
    def __init__(self): self.p = {}
    def find(self, x):
        p = self.p; p.setdefault(x, x)
        while p[x] != x:
            p[x] = p[p[x]]; x = p[x]
        return x
    def union(self, a, b):
        ra, rb = self.find(a), self.find(b)
        if ra != rb: self.p[rb] = ra


TAG_RE = re.compile(r"<[^>]+>")
def clean_html(s, cap=2000):
    if not s: return ""
    s = re.sub(r"</(p|div|li|h\d)>|<br\s*/?>", " ", s, flags=re.I)
    s = TAG_RE.sub("", s)
    s = html.unescape(s)
    s = re.sub(r"\s+", " ", s).strip()
    if len(s) > cap:
        s = s[:cap].rsplit(" ", 1)[0] + "…"
    return s


def load_groups(recs):
    """Group raw records into works (union of: same reserve id, shared ISBN-13, same language|title|author key).
    An ISBN is only trusted for merging if the records carrying it have <=2 distinct normalized titles
    (some publishers reuse one ISBN across a whole catalog)."""
    isb = {}
    for lib, r in recs:
        t = norm_work_title(r.get("title"), r.get("subtitle"))
        for i in r.get("isbns") or []:
            i13 = isbn13(i)
            if i13: isb.setdefault(i13, set()).add(t)
    good = {i for i, ts in isb.items() if len(ts) <= 2}
    uf = UF()
    for lib, r in recs:
        rn = "r:" + r["reserve_id"]; uf.find(rn)
        for i in r.get("isbns") or []:
            i13 = isbn13(i)
            if i13 in good: uf.union(rn, "i:" + i13)
        wk = work_key(r)
        if wk: uf.union(rn, "w:" + wk)
    groups = {}
    for lib, r in recs:
        groups.setdefault(uf.find("r:" + r["reserve_id"]), []).append((lib, r))
    return groups


def _grade(g):
    g = (g or "").strip().upper()
    return 0.0 if g in ("K", "PK", "PREK") else float(g) if re.fullmatch(r"\d+(\.\d+)?", g) else None


def parse_levels(levels):
    """OverDrive `levels` -> (grade, lexile, interest). grade: ATOS level, else the middle of the reading-level grade range;
    -1 when the title has no level at all (so it is not looked up again). interest: LG / MG / MG+ / UG (interest level code)."""
    grade = lexile = interest = None
    rl = None
    for lv in levels or []:
        kind, val = lv.get("id"), str(lv.get("value") or "")
        if kind == "atos":
            try: grade = float(val)
            except ValueError: pass
        elif kind == "lexile":
            m = re.search(r"\d+", val); lexile = 0 if val.upper().startswith("BR") else int(m.group()) if m else None   # BR = beginning reader
        elif kind == "interest-level":
            m = re.search(r"\(([A-Z+]+)\)", val); interest = m.group(1) if m else None
        elif kind == "reading-level":
            lo, _, hi = val.partition("-")
            a, b = _grade(lo), _grade(hi or lo)
            if a is not None and b is not None: rl = (a + b) / 2
    if grade is None: grade = rl
    return (grade if grade is not None else -1.0), lexile, interest
