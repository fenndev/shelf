#!/usr/bin/env python3
"""Download Libby's public library directory (all OverDrive libraries/consortia) into table library_directory.

Endpoint (public, unauthenticated; the same one Libby/OverDrive sites use):
    GET https://thunder.api.overdrive.com/v2/libraries?page=N      (24 per page; ~13k libraries)
It has no server-side name search, so we mirror the list once (about 550 requests) and search it locally.
Single library by key: GET /v2/libraries/{key}.  Verify a candidate's ebook count: GET /v2/libraries/{key}/media?perPage=1
"""
import sys, time, re, json
import requests
from common import *
from merge import connect, norm_key
import os
DIR_JSON = os.path.join(DATA, 'directory.json')


def fetch_page(sess, n, tries=5):
    for a in range(tries):
        try:
            r = sess.get(THUNDER + "/libraries", params={"page": n}, timeout=60)
            if r.status_code == 200: return r.json()
            if r.status_code in (401, 403, 429): time.sleep(10 * (a + 1)); continue
        except requests.RequestException: pass
        time.sleep(2 ** a)
    raise RuntimeError(f"directory page {n} failed")


def refresh_directory(conn=None, rps=4.0, progress=None):
    sess = requests.Session(); sess.headers.update({"User-Agent": UA, "Accept-Encoding": "gzip"})
    first = fetch_page(sess, 1); last = first["links"]["last"]["page"]
    rows = {}
    def take(d):
        for i in d["items"]:
            key = i.get("preferredKey") or i.get("id")
            home = ((i.get("links") or {}).get("libraryHome") or {}).get("href")
            rows[key] = (key, i["name"], i.get("fulfillmentId"), i.get("websiteId"), 1 if i.get("isConsortium") else 0, home,
                         norm_key(i["name"]))
    take(first)
    for n in range(2, last + 1):
        time.sleep(1 / rps); take(fetch_page(sess, n))
        if progress: progress(n, last)
        elif n % 50 == 0: print("directory page", n, "/", last, flush=True)
    json.dump(list(rows.values()), open(DIR_JSON, "w"))
    if conn is not None: load_directory(conn)
    return len(rows)


def load_directory(conn):
    if not os.path.exists(DIR_JSON): return 0
    rows = json.load(open(DIR_JSON))
    conn.execute("BEGIN"); conn.execute("DELETE FROM library_directory")
    conn.executemany("INSERT OR REPLACE INTO library_directory VALUES(?,?,?,?,?,?,?)", rows)
    conn.execute("INSERT OR REPLACE INTO meta(k,v) VALUES('directory_updated', datetime('now'))")
    conn.execute("COMMIT")
    return len(rows)


if __name__ == "__main__":
    print(refresh_directory(), "libraries")
