#!/usr/bin/env python3
"""One-off / repeatable: fetch OverDrive `detailedSeries` (series id, name, reading order) for every already-enriched
title and write data/enrich/series.jsonl  ({"t": title_id, "ss": [id, name, order]}).  Resumable and polite (2 req/s, 200 ids each).
New enrichments carry the same field (enrich.slim -> "ss"), so this is only needed for data fetched before the Series feature."""
import json, os, sys, time
import requests
from common import *
from enrich import fetch, series_of, log, ENRICH_PATH

OUT = os.path.join(os.path.dirname(ENRICH_PATH), "series.jsonl")


def main(rps=2.0, batch=200):
    tids = [json.loads(l)["t"] for l in open(ENRICH_PATH)]
    done = set()
    if os.path.exists(OUT):
        for l in open(OUT):
            try: done.add(json.loads(l)["t"])
            except Exception: pass
    # a title we already asked about is recorded either with ss or with ss=null so reruns skip it
    todo = [t for t in tids if t not in done]
    log(f"{len(tids)} titles, {len(todo)} to fetch")
    sess = requests.Session(); sess.headers.update({"User-Agent": UA, "Accept-Encoding": "gzip"})
    out = open(OUT, "a"); last = 0; t0 = time.time()
    for i in range(0, len(todo), batch):
        chunk = todo[i:i + batch]
        w = 1.0 / rps - (time.time() - last)
        if w > 0: time.sleep(w)
        last = time.time()
        got = {str(x.get("id")): x for x in fetch(sess, chunk)}
        for t in chunk:
            x = got.get(t)
            out.write(json.dumps({"t": t, "ss": series_of(x) if x else None}) + "\n")
        out.flush()
        if (i // batch) % 20 == 0: log(f"series {min(i+batch,len(todo))}/{len(todo)} {time.time()-t0:.0f}s")
    log("done")


if __name__ == "__main__":
    main()
