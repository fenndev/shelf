#!/usr/bin/env python3
"""Fetch rich metadata (description, subjects, BISAC, cover, keywords, popularity) for one representative
edition per work, using OverDrive's public bulk-title endpoint (same unauthenticated 'thunder' API the crawler uses):
    GET https://thunder.api.overdrive.com/v2/media/bulk?titleIds=1,2,3,...   (<=200 ids per request)
The earlier crawl kept only list fields, so this fills in what the search site needs. Metadata is global per title,
so each work is fetched ONCE (not once per library). Resumable: appends to data/enrich/enrich.jsonl.
"""
import argparse, json, os, sys, time, datetime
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
    }


def fetch(sess, ids, tries=6):
    delay = 2
    for a in range(tries):
        try:
            r = sess.get(THUNDER + "/media/bulk", params={"titleIds": ",".join(ids)}, timeout=90)
        except requests.RequestException as e:
            log("net error", type(e).__name__); time.sleep(delay); delay *= 2; continue
        if r.status_code == 200:
            try: return r.json()
            except ValueError: time.sleep(delay); continue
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
        best = max(by.values(), key=lambda rs: (len({id(x) for x in rs}), bool(rs[0].get("isbns")), rs[0].get("owned_copies") or 0))
        out[root] = [rs[0]["title_id"] for rs in sorted(by.values(), key=lambda rs: (-len(rs), -bool(rs[0].get("isbns"))))]
    return out


def enrich_ids(tids, rps=2.5, batch=200, out_path=ENRICH_PATH, progress=None):
    """Fetch+append metadata for the given title ids (skipping ones already stored). Returns count fetched."""
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    done = set()
    if os.path.exists(out_path):
        with open(out_path) as f:
            for line in f:
                try: done.add(json.loads(line)["t"])
                except Exception: pass
    todo = [t for t in tids if t not in done]
    sess = requests.Session(); sess.headers.update({"User-Agent": UA, "Accept-Encoding": "gzip"})
    out = open(out_path, "a"); n = 0; last = 0; t0 = time.time()
    for i in range(0, len(todo), batch):
        chunk = todo[i:i + batch]
        w = 1.0 / rps - (time.time() - last)
        if w > 0: time.sleep(w)
        last = time.time()
        got = fetch(sess, chunk)
        for x in got:
            out.write(json.dumps(slim(x), ensure_ascii=False) + "\n"); n += 1
        out.flush()
        if progress: progress(min(i + batch, len(todo)), len(todo))
        if (i // batch) % 20 == 0:
            el = time.time() - t0
            log(f"enrich {min(i+batch,len(todo))}/{len(todo)}  {n} records  {el:.0f}s")
    out.close()
    return n


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--libs", default="tpl,pcls,kcls,spl,puyallup")
    ap.add_argument("--rps", type=float, default=2.5)
    ap.add_argument("--retry-missing", action="store_true", help="try alternate editions for works with no metadata")
    a = ap.parse_args()
    log("grouping raw records ...")
    groups = load_groups(a.libs.split(","))
    reps = rep_title_ids(groups)
    log(f"{len(groups)} works; fetching metadata for {len(reps)} representative editions")
    enrich_ids([v[0] for v in reps.values()], rps=a.rps)
    if a.retry_missing:
        have = set(json.loads(l)["t"] for l in open(ENRICH_PATH))
        alt = [v[1] for v in reps.values() if v[0] not in have and len(v) > 1]
        log(f"{len(alt)} works missing; trying alternate editions")
        enrich_ids(alt, rps=a.rps)
    log("done")


if __name__ == "__main__":
    main()
