# Shelf: handoff guide for AI coding agents

Shelf is a fast ebook search site over Libby/OverDrive library catalogs (Tacoma, Pierce County, King County, Seattle, Puyallup/WA Anytime, Belle Isle; any OverDrive library can be added). It offers fuzzy/ISBN/author search, filters, facets, "similar to", "Find more like it" (`/like`), author pages (`/author/:id`), series (`/series`, `/series/:id`), and covers. Data comes from OverDrive's public "thunder" API.

Detailed reference: `README.md` (features, auth, covers, CLI). Progress log: `data/PROGRESS.md`. QA reports: `docs/qa/` (round 4 = latest sign-off at a40a8fa).

## Stack
- SvelteKit 3 / Svelte 5, `@sveltejs/adapter-node`, Tailwind v4. Imports use `#lib/...` (the `imports` map in package.json), not `$lib`.
- SQLite via better-sqlite3: FTS5 + trigram + SymSpell-style spell index; `sharp` for covers.
- Python ETL + worker in `pipeline/` (numpy, scipy, scikit-learn, rapidfuzz; see `pipeline/requirements.txt`).
- Keep it simple: minimal dependencies, local-first.

## Install / build / run
```bash
npm install                      # Node 20+
python3 -m venv .venv && .venv/bin/pip install -r pipeline/requirements.txt
npm run build
PORT=4173 HOST=0.0.0.0 npm start # http://localhost:4173  (dev: npm run dev -> :5173)
setsid nohup ./restart.sh build &   # detached rebuild + restart (omit "build" to only restart)
```
Env vars:
- `ADMIN_TOKEN`: enables remote admin. Without it, only loopback can change libraries.
- `ALLOWED_HOSTS`: extra Host names trusted as loopback.
- `ORIGIN`, `PROTOCOL_HEADER` (e.g. x-forwarded-proto): decide whether the cookie is `Secure`.
- `ADDRESS_HEADER`, `XFF_DEPTH`: client key behind a trusted proxy.
- `COVER_CACHE_MB`: disk cover cache cap (default 1536).
- `EBOOKS_DB`: DB path (default data/books.db). `EBOOKS_PY`: Python interpreter for the worker.

## Test
`npm test` runs `npm run check` (scripts/check.mjs) and `npm run smoke` (scripts/smoke.mjs) against a running server on :4173. For the browser checks (375 px overflow, cover fallback, combobox ARIA), set `PLAYWRIGHT_MODULE=/path/to/playwright-core` and `CHROMIUM=/path/to/chrome`. For the token/cookie/backoff tests, set `SMOKE_ADMIN_TOKEN` to match a server started with that `ADMIN_TOKEN` (use a scratch instance on another port with a DB copy). The smoke tests never change the index.

## Architecture
- **Search:** `src/lib/server/search.js` handles queries, ranking and facets. Facets are exact via an in-memory CSR. Free-text match sets are capped at 2,500, and above that the UI flags counts as "approximate".
- **Library detail, live availability, add-library API:** `src/lib/server/libs.js`. DB access: `db.js`.
- **Similarity:** `pipeline/similar.py` builds TF-IDF over descriptions plus weighted subject/BISAC/tag/author/series tokens, reduces it with SVD to 256 dims, and stores int8 vectors in table `embed` (about 105 MB). At query time, `src/lib/server/similar.js` runs a brute-force cosine scan with filters applied inside the scan. It then adds series and author sibling candidates, reranks (RRF fusion plus a popularity prior), and dedupes: no other editions or languages of the same work, at most 3 per author or series. Results are memoised. The worker embeds new works via `similar.update_missing`.
- **Same-work dedupe:** `sameWork` in `src/lib/util.js` checks normalised title, series position, volume/issue numbers and subtitle. Author variants merge only when first names agree. On series pages, `sameTitleLoose` drops near-identical twins and omnibus editions. No DB-level merge was run.
- **Covers:** OverDrive, then Open Library by ISBN (`?default=false`), then a generated SVG. Google Books is excluded because it returns 429s. Lookups run once per book and are stored in table `cover` (src od/ol/none, with a retry-after for negative results). Images are cached lazily as WebP in `data/covers` with LRU eviction capped by COVER_CACHE_MB. The cache is disposable.
- **Admin auth:** reads are public. Library mutations require either (a) a loopback request with an allowlisted Host and no proxy headers, or (b) `ADMIN_TOKEN`, sent as the X-Admin-Token header, as a Bearer token, or via the httpOnly SameSite=Strict `shelf_admin` session cookie. Sessions are random, stored hashed and in memory, and last 30 days. Mutations must be same-origin JSON. Wrong tokens trigger exponential backoff with 429. See README.
- **Add-library worker:** `pipeline/worker.py` (with a file lock) runs crawl, enrich of new works, incremental merge, `derive` (authors/series), then `similar.update_missing`. The bitmask design allows at most 52 libraries.

## Data
- `data/books.db` is about 1.03 GB and is NOT in git. It ships separately as `shelf-data.tar.gz`; extract it with `tar -xzf shelf-data.tar.gz` from the repo root.
- `data/covers/` is not shipped; it rebuilds lazily.
- To rebuild from scratch: run the crawl (`../crawl.py`, the original crawler, also not in this repo), then `pipeline/enrich.py`, `build_db.py`, `directory.py`, `derive.py` and `similar.py` (README has details).

## Known issues / next steps (priority order)
1. **F1:** CJK volume markers (上/中/下, 一…十) and bracketed Roman numerals aren't recognised as volumes. About 52 clusters and 95 hidden volumes, e.g. 天龙八部. Fix in `sameWork`/volume parsing in util.js.
2. **F3:** series dedupe has no author check, giving 68 cross-author clusters.
3. **F4:** the first-name rule splits the same person in 8 cases (V. E. / Victoria Schwab, Frances / Fanny Burney…). Loosen the initials and nickname rules.
4. **F2:** "Title" merges with "Title: other-work subtitle" (one-sided subtitle), about 60 wrong merges.
5. Trivia: [Jack]/[Days] bracket artifacts in titles; `PROTOCOL_HEADER` with value "https, http" returns 400 (it should take the first value).
6. Overall, about 4–5% of merged clusters are wrong. Add/refresh wasn't re-run in the final QA round, and there's been no real TLS or proxy test.
7. The DB didn't shrink (1.03 GB vs 0.97 GB originally; see README "Limitations").
8. Narnia doesn't surface as similar to The Hobbit.

Ruled out: Hoopla (SPL and KCLS license only comics, video and music there, not ebooks; the partner API is for library use only).
Out of scope: the "Tinder for Books" swipe mode. Do not build it.

## Deployment recommendation
Docker on a small VPS (or a home box) behind Cloudflare Tunnel or Tailscale. Mount `data/` as a volume (`data/covers` writable and disposable). Allow outbound HTTPS to the OverDrive CDN and openlibrary.org. Set `ADMIN_TOKEN` and `ORIGIN=https://...`, and set `PROTOCOL_HEADER`/`ADDRESS_HEADER` if behind a proxy. The `sharp` native module must match the host architecture. Facets need about 30 MB RAM and about 1.5 s for the first build.

## Conventions
After changes, run `npm run build`, restart, and run `npm test`. Keep README.md and this file in sync.
