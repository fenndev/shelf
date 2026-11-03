"""Resolve a library *name* to its OverDrive/Libby key (fuzzy search over the mirrored public directory)
and verify candidates live against the public thunder API."""
import re, time
import requests
from common import *
from merge import norm_key

ABBR = {"pl": "public library", "lib": "library", "libs": "libraries", "co": "county", "dist": "district", "reg": "regional",
        "univ": "university", "st": "saint"}
STOP = {"the", "of", "and", "library", "libraries", "public", "system", "county"}


def tokens(s):
    out = []
    for t in norm_key(s).split():
        out.extend(ABBR.get(t, t).split())
    return out


def tri(s):
    s = f"  {s} "; return {s[i:i + 3] for i in range(len(s) - 2)}


def search(conn, query, limit=8):
    q = tokens(query); qn = " ".join(q)
    if not q: return []
    qkey = query.strip().lower()
    qt = tri(qn); distinct = [t for t in q if t not in STOP] or q
    res = []
    for key, name, ful, web, cons, home, norm in conn.execute("SELECT key,name,fulfillment,website_id,consortium,home,norm FROM library_directory"):
        nt = norm.split()
        if key == qkey: s = 10
        else:
            hit = 0.0
            for t in distinct:
                if t in nt: hit += 1
                elif any(w.startswith(t) for w in nt): hit += 0.8
                elif len(t) > 4 and any(w.startswith(t[:4]) for w in nt): hit += 0.3
            cov = hit / len(distinct)
            if cov < 0.3 and qn not in norm: continue
            nt3 = tri(norm)
            jac = len(qt & nt3) / len(qt | nt3)
            s = 2 * cov + 1.5 * jac + (1 if qn in norm else 0) + (0.3 if norm.startswith(qn) else 0) - 0.002 * len(nt)
        res.append((s, key, name, ful, web, cons, home))
    res.sort(key=lambda x: (-x[0], len(x[2])))
    return [dict(score=round(s, 3), key=k, name=n, fulfillment=f, website_id=w, consortium=bool(c), home=h)
            for s, k, n, f, w, c, h in res[:limit]]


def verify(key, timeout=30):
    """Live check: does this key exist on OverDrive's public API, and how many ebooks does it hold?"""
    try:
        r = requests.get(f"{THUNDER}/libraries/{key}", headers={"User-Agent": UA}, timeout=timeout)
        if r.status_code != 200: return {"key": key, "ok": False, "error": f"HTTP {r.status_code}"}
        lib = r.json()
        m = requests.get(f"{THUNDER}/libraries/{key}/media", params={"perPage": 1}, headers={"User-Agent": UA}, timeout=timeout)
        ebooks = None
        if m.status_code == 200:
            mt = (m.json().get("facets", {}).get("mediaTypes") or {}).get("items", [])
            ebooks = next((i["totalItems"] for i in mt if i["id"] == "ebook"), 0)
        return {"key": key, "ok": True, "name": lib.get("name"), "ebooks": ebooks, "consortium": bool(lib.get("isConsortium")),
                "website_id": lib.get("websiteId"), "home": ((lib.get("links") or {}).get("libraryHome") or {}).get("href"),
                "site": key}
    except requests.RequestException as e:
        return {"key": key, "ok": False, "error": type(e).__name__}


def slug_for(conn, key):
    s = re.sub(r"[^a-z0-9]+", "-", key.lower()).strip("-")[:30]
    base, n = s, 2
    while conn.execute("SELECT 1 FROM library WHERE slug=?", (s,)).fetchone(): s = f"{base}-{n}"; n += 1
    return s
