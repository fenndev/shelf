"""Crawl one library's ebook catalogue from OverDrive's public "thunder" API (the one Libby's web app uses).

    GET {THUNDER}/libraries/{key}/media?mediaTypes=ebook&perPage=100&page=N

Each item already carries per-library availability (owned / available copies, holds), so one pass gives both the catalogue
and an availability snapshot. If plain paging stops short of the reported total (the API may cap deep pages), the crawl
is repeated per subject facet to pick up what was missed. Returns records in the shape merge.py expects.
"""
import time
import requests
from common import THUNDER, UA

PER_PAGE = 100


class Crawler:
    def __init__(self, key, rps=2.0, progress=None, log=print):
        self.key, self.gap, self.progress, self.log = key, 1.0 / rps, progress, log
        self.s = requests.Session(); self.s.headers.update({"User-Agent": UA, "Accept-Encoding": "gzip"})
        self.seen, self.total, self._t = {}, 0, 0.0

    def get(self, params, tries=6):
        delay = 2
        for _ in range(tries):
            wait = self._t + self.gap - time.time()
            if wait > 0: time.sleep(wait)
            self._t = time.time()
            try:
                r = self.s.get(f"{THUNDER}/libraries/{self.key}/media", params={"mediaTypes": "ebook", "perPage": PER_PAGE, **params}, timeout=60)
                if r.status_code == 200: return r.json()
                if r.status_code == 404: return None                     # past the last page the API allows
                self.log("HTTP", r.status_code, "on", params)
            except (requests.RequestException, ValueError) as e:
                self.log("network error", type(e).__name__, "on", params)
            time.sleep(delay); delay = min(delay * 2, 120)
        raise RuntimeError(f"giving up on {self.key} {params}")

    def pages(self, params):
        """All items for one query; returns the first page's JSON (for totals/facets)."""
        first = None; page = 1
        while True:
            j = self.get({**params, "page": page})
            if not j or not j.get("items"): break
            first = first or j
            for it in j["items"]:
                rec = record(it)
                if rec: self.seen[rec["reserve_id"]] = rec
            if self.progress: self.progress(len(self.seen), self.total)
            last = ((j.get("links") or {}).get("last") or {}).get("page") or page
            if page >= last or len(j["items"]) < PER_PAGE: break
            page += 1
        return first

    def run(self):
        first = self.pages({})
        if not first: return []
        self.total = first.get("totalItems") or len(self.seen)
        if len(self.seen) < self.total * 0.99:
            subjects = ((first.get("facets") or {}).get("subjects") or {}).get("items") or []
            self.log(f"{self.key}: plain paging got {len(self.seen)}/{self.total}; slicing by {len(subjects)} subjects")
            for s in subjects: self.pages({"subject": s["id"]})
        self.log(f"{self.key}: {len(self.seen)}/{self.total} ebooks")
        return list(self.seen.values())


def record(it):
    """thunder media item -> flat record used by merge.py"""
    rid = it.get("reserveId")
    if not rid or ((it.get("type") or {}).get("id") or "ebook") != "ebook": return None
    isbns = []
    for f in it.get("formats") or []:
        for i in f.get("identifiers") or []:
            if i.get("type") in ("ISBN", "ISBN13", "ISBN10") and i.get("value") not in isbns: isbns.append(i["value"])
    creators = [c.get("name") for c in it.get("creators") or [] if c.get("name")]
    return {
        "type": "ebook", "reserve_id": rid, "title_id": str(it.get("id") or ""),
        "title": it.get("title"), "subtitle": it.get("subtitle"),
        "author": it.get("firstCreatorName") or (creators[0] if creators else None), "creators": creators,
        "languages": [l.get("id") for l in it.get("languages") or [] if l.get("id")] or ["en"],
        "isbns": isbns, "formats": [f.get("id") for f in it.get("formats") or [] if f.get("id")],
        "series": it.get("series"), "publisher": (it.get("publisher") or {}).get("name"),
        "publish_date": (it.get("publishDate") or it.get("estimatedReleaseDate") or "")[:10] or None,
        "availability_type": it.get("availabilityType"), "is_available": bool(it.get("isAvailable")),
        "owned_copies": it.get("ownedCopies"), "available_copies": it.get("availableCopies"), "holds_count": it.get("holdsCount"),
    }
