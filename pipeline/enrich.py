#!/usr/bin/env python3
"""Fetch rich metadata (description, subjects, BISAC, cover, keywords, popularity) for one representative
edition per work, using OverDrive's public bulk-title endpoint (same unauthenticated 'thunder' API the crawler uses):
    GET https://thunder.api.overdrive.com/v2/media/bulk?titleIds=1,2,3,...   (<=200 ids per request)
The earlier crawl kept only list fields, so this fills in what the search site needs. Metadata is global per title,
so each work is fetched ONCE, ever: the raw response goes into the permanent archive (archive.py), including "not found".
"""
import json, os, time, datetime
import requests
from common import *


def log(*a): print(datetime.datetime.now().strftime("%H:%M:%S"), *a, flush=True)


def series_of(x):
    """[seriesId, name, readingOrder] from OverDrive's detailedSeries (None when the title is not in a series)."""
    d = x.get("detailedSeries") or {}
    if not d.get("seriesName"): return None
    return [d.get("seriesId"), d["seriesName"].strip(), (d.get("readingOrder") or "").strip() or None]


def slim(x):
    covers = x.get("covers") or {}
    c = covers.get("cover300Wide") or covers.get("cover150Wide") or {}
    c150 = covers.get("cover150Wide") or {}
    desc = x.get("fullDescription") or x.get("description") or x.get("shortDescription") or ""
    return {
        "t": str(x.get("id")), "r": (x.get("reserveId") or "").lower(),
        "d": clean_html(desc),
        "k": [k.strip().lower() for k in (x.get("keywords") or []) if isinstance(k, str)][:20],
        "s": [[s["id"], s["name"]] for s in x.get("subjects") or []],
        "b": [[b["code"], b.get("description")] for b in x.get("bisac") or []],
        "c": None if c.get("isPlaceholderImage") else c.get("href"),
        "c1": c150.get("href"),
        "cc": (c.get("primaryColor") or {}).get("hex"),
        "m": ((x.get("ratings") or {}).get("maturityLevel") or {}).get("id"),
        "p": x.get("popularity"),
        "u": x.get("unitsSold"),
        "cr": [[c.get("name"), c.get("role")] for c in x.get("creators") or []][:8],
        "pd": (x.get("publishDate") or "")[:10],
        "sm": (x.get("sample") or {}).get("href"),
        "ss": series_of(x),
        "lv": [{k: l.get(k) for k in ("id", "value")} for l in x.get("levels") or []],
    }


def fetch(sess, ids, tries=6):
    delay = 2
    for a in range(tries):
        try:
            r = sess.get(THUNDER + "/media/bulk", params={"titleIds": ",".join(ids)}, timeout=90)
        except requests.RequestException as e:
            log("net error", type(e).__name__); time.sleep(delay); delay *= 2; continue
        if r.status_code == 200:
            try: j = r.json()
            except ValueError: time.sleep(delay); continue
            return j if isinstance(j, list) else (j or {}).get("items") or []
        if r.status_code == 404: return []                 # none of these titles exist any more (archived as not found)
        if r.status_code in (401, 403, 429):
            if a >= 2: raise SystemExit(f"blocked: HTTP {r.status_code}")
            log("HTTP", r.status_code, "backoff"); time.sleep(delay * 8); delay *= 2; continue
        log("HTTP", r.status_code, r.text[:100]); time.sleep(delay); delay *= 2
    raise SystemExit("too many failures")


def rep_title_ids(groups):
    """one title_id per work (the edition carried by most libraries, preferring ones with an ISBN)."""
    out = {}
    for root, members in groups.items():
        by = {}
        for lib, r in members:
            by.setdefault(r["reserve_id"], []).append(r)
        out[root] = [rs[0]["title_id"] for rs in sorted(by.values(), key=lambda rs: (-len(rs), -bool(rs[0].get("isbns"))))]
    return out


def enrich_ids(tids, archive, rps=2.5, batch=200, progress=None):
    """Fetch metadata for title ids the archive has never seen and store the raw responses. Returns the number found."""
    todo = [t for t in dict.fromkeys(tids) if not archive.has_title(t)]
    sess = requests.Session(); sess.headers.update({"User-Agent": UA, "Accept-Encoding": "gzip"})
    n = 0; last = 0; t0 = time.time()
    for i in range(0, len(todo), batch):
        chunk = todo[i:i + batch]
        w = 1.0 / rps - (time.time() - last)
        if w > 0: time.sleep(w)
        last = time.time()
        got = [x for x in (fetch(sess, chunk) or []) if x]
        archive.put_titles(got, asked=chunk); n += len(got)
        if progress: progress(min(i + batch, len(todo)), len(todo))
        if (i // batch) % 20 == 0: log(f"enrich {min(i + batch, len(todo))}/{len(todo)}  {n} found  {time.time() - t0:.0f}s")
    return n
