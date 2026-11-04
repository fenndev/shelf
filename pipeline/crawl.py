"""Crawl one library's ebook catalogue from OverDrive's public "thunder" API (the one Libby's web app uses).

    GET {THUNDER}/libraries/{key}/media?mediaTypes=ebook&perPage=100&page=N

Each item already carries per-library availability (owned / available copies, holds), so one pass gives both the catalogue
and an availability snapshot. Returns records in the shape merge.py expects.

The API serves at most 200 pages of 100 (later pages repeat page 200), so a query matching more than 20,000 titles is split
by facet, recursively: maturity level -> language -> BISAC code -> subject (filters combine; facet counts follow the other
active filters). A slice still over the cap after that is paged once per sort order. BISAC before subject halves the
overlap: about 10,900 requests for KCLS (258k ebooks), 14,000 for Sno-Isle (329k), 300 for Tacoma (27k).

That is the monthly `full` crawl. Day to day, `added(days)` asks only for titles the library added in the last 7 / 14 / 30 / 90 /
180 days (the API's addedDate filter): KCLS adds ~1,200 ebooks a month, so about 15 requests. Every raw item is kept in
`self.raw` for the archive.
"""
import time
import requests
from common import THUNDER, UA

PER_PAGE = 100
MAX_PAGES = 200                     # the API repeats page 200 for anything deeper
CAP = PER_PAGE * MAX_PAGES
SPLITS = [("maturityLevel", "maturityLevels"), ("language", "languages"), ("bisacCode", "bisacCodes"), ("subject", "subjects")]
SORTS = ["title", "author", "releasedate", "newlyadded", "mostpopular"]
ADDED_WINDOWS = [7, 14, 30, 90, 180]           # the addedDate facet values the API accepts: days-0-N


class Crawler:
    def __init__(self, key, rps=2.0, progress=None, log=print):
        self.key, self.gap, self.progress, self.log = key, 1.0 / rps, progress, log
        self.s = requests.Session(); self.s.headers.update({"User-Agent": UA, "Accept-Encoding": "gzip"})
        self.seen, self.raw, self.total, self._t, self.failed, self.requests = {}, {}, 0, 0.0, 0, 0

    def get(self, params, tries=6):
        delay = 2
        for _ in range(tries):
            wait = self._t + self.gap - time.time()
            if wait > 0: time.sleep(wait)
            self._t = time.time(); self.requests += 1
            try:
                r = self.s.get(f"{THUNDER}/libraries/{self.key}/media", params={"mediaTypes": "ebook", "perPage": PER_PAGE, **params}, timeout=60)
                if r.status_code == 200: return r.json()
                if r.status_code == 404: return None                     # past the last page the API allows
                self.log("HTTP", r.status_code, "on", params)
            except (requests.RequestException, ValueError) as e:
                self.log("network error", type(e).__name__, "on", params)
            time.sleep(delay); delay = min(delay * 2, 120)
        raise RuntimeError(f"giving up on {self.key} {params}")

    def pages(self, params, first=None):
        """Fetch every reachable page of one query."""
        page = 1
        while page <= MAX_PAGES:
            try:
                j = first if page == 1 and first else self.get({**params, "page": page})
            except RuntimeError as e:                              # one bad page: skip it, the coverage check decides later
                self.failed += 1
                if self.failed > 25: raise
                self.log(e); page += 1; continue
            if not j or not j.get("items"): break
            for it in j["items"]:
                rec = record(it)
                if rec: self.seen[rec["reserve_id"]] = rec; self.raw[rec["reserve_id"]] = it
            if self.progress: self.progress(len(self.seen), self.total)
            last = min(((j.get("links") or {}).get("last") or {}).get("page") or page, MAX_PAGES)
            if page >= last or len(j["items"]) < PER_PAGE: break
            page += 1

    def cover(self, params, j, depth=0):
        """Collect every title matching params (j = its first page). Splits queries the page cap would truncate."""
        if (j.get("totalItems") or 0) <= CAP: return self.pages(params, j)
        for name, facet in SPLITS[depth:]:
            depth += 1
            vals = ((j.get("facets") or {}).get(facet) or {}).get("items") or []
            vals = [v for v in vals if v.get("totalItems")]
            if len(vals) < 2: continue                           # this dimension doesn't divide the slice
            for v in vals:
                sub = {**params, name: v["id"]}
                self.cover(sub, self.get({**sub, "page": 1}) or {}, depth)
            return
        self.log(f"  {params}: {j.get('totalItems')} titles in one slice; paging by {len(SORTS)} sort orders")
        for srt in SORTS: self.pages({**params, "sortBy": srt})

    def run(self):
        """full crawl"""
        first = self.get({"page": 1})
        if not first or not first.get("items"): return []
        self.total = first.get("totalItems") or 0
        self.cover({}, first)
        self.log(f"{self.key}: {len(self.seen)}/{self.total} ebooks ({self.requests} requests)")
        return list(self.seen.values())

    def added(self, days):
        """titles added in the last `days` (rounded up to an addedDate window)"""
        w = next(x for x in ADDED_WINDOWS if x >= days)
        params = {"addedDate": f"days-0-{w}"}
        first = self.get({**params, "page": 1})
        if not first or not first.get("items"): return []
        self.total = first.get("totalItems") or 0
        self.cover(params, first)
        self.log(f"{self.key}: {len(self.seen)}/{self.total} ebooks added in the last {w} days ({self.requests} requests)")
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
        "wait_days": it.get("estimatedWaitDays"), "levels": [{k: l.get(k) for k in ("id", "value")} for l in it.get("levels") or []],
    }


def availability(key, tids, rps=2.0, batch=250, log=print):
    """Current availability for known titles: {title_id: item}. Bulk endpoint, `batch` ids per request (much cheaper than a crawl)."""
    c = Crawler(key, rps, log=log); out = {}
    for i in range(0, len(tids), batch):
        delay = 2
        for _ in range(6):
            wait = c._t + c.gap - time.time()
            if wait > 0: time.sleep(wait)
            c._t = time.time()
            try:
                r = c.s.get(f"{THUNDER}/libraries/{key}/media/availability", params={"titleIds": ",".join(tids[i:i + batch])}, timeout=60)
                if r.status_code == 200:
                    for it in (r.json() or {}).get("items") or []:        # the API sometimes answers a batch with `null`
                        if it and it.get("id"): out[str(it["id"])] = it
                    break
                log("HTTP", r.status_code, "availability batch", i)
            except (requests.RequestException, ValueError) as e:
                log("network error", type(e).__name__)
            time.sleep(delay); delay = min(delay * 2, 120)
        else:
            raise RuntimeError(f"availability for {key} failed at batch {i}")
    return out
