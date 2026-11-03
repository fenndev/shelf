# Shelf: handoff guide for AI coding agents

Shelf is a fast ebook search site over pre-crawled Libby/OverDrive library catalogs (target set: Washington's OverDrive libraries, `pipeline/libraries.py`). Each visitor picks the libraries they have a card for (cookie, no accounts); books link to Libby to borrow or place a hold. It offers fuzzy/ISBN/author search, filters, facets, "similar to", "Find more like it" (`/like`), author pages (`/author/:id`), series (`/series`, `/series/:id`), and covers. Data comes from OverDrive's public "thunder" API.

Detailed reference: `README.md` (features, your-libraries cookie, covers, CLI). Progress log: `data/PROGRESS.md`. QA reports: `docs/qa/` (round 4 = latest sign-off at a40a8fa).

## Stack
- SvelteKit 3 / Svelte 5, `@sveltejs/adapter-node`, Tailwind v4. Imports use `#lib/...` (the `imports` map in package.json), not `$lib`.
- SQLite via better-sqlite3: FTS5 + trigram + SymSpell-style spell index; `sharp` for covers.
- Python crawler + ETL in `pipeline/` (requests, numpy, scipy, scikit-learn; see `pipeline/requirements.txt`). The web server never runs Python.
- Keep it simple: minimal dependencies, local-first.

## Install / build / run
```bash
npm install                      # Node 20+
python3 -m venv .venv && .venv/bin/pip install -r pipeline/requirements.txt
npm run build
PORT=4173 HOST=0.0.0.0 npm start # http://localhost:4173  (dev: npm run dev -> :5173)
setsid nohup ./restart.sh build &   # detached rebuild + restart (omit "build" to only restart)
```
Env vars: `EBOOKS_DB` (DB path, default data/books.db), `COVER_CACHE_MB` (disk cover cache cap, default 1536), `CRAWL_RPS` (crawler rate, default 2), `NODE_USE_ENV_PROXY=1` if the web server's outbound requests must use `HTTPS_PROXY`.

Crawling: `python3 pipeline/cli.py seed` (add + crawl the list), `availability --all` (nightly cron), `refresh --all` (weekly cron), `add`, `remove`, `list`, `find`. See README.

## Test
`npm test` runs `npm run check` (scripts/check.mjs) and `npm run smoke` (scripts/smoke.mjs) against a running server on :4173. Smoke assumes the full catalogue. For the browser checks (375 px overflow, cover fallback, combobox ARIA), set `PLAYWRIGHT_MODULE=/path/to/playwright-core` and `CHROMIUM=/path/to/chrome`. The smoke tests are read-only.

## Architecture
- **Search:** `src/lib/server/search.js` handles queries, ranking and facets. Facets are exact via an in-memory CSR. Free-text match sets are capped at 2,500, and above that the UI flags counts as "approximate".
- **Book detail, live availability:** `src/lib/server/libs.js`. DB access: `db.js`.
- **Your libraries:** cookie `shelf_libs` (comma-separated slugs), parsed in `hooks.server.js` into an `AsyncLocalStorage` store; `libraries()` in `db.js` marks those `held` per request. Never put `held` into memoised results (facet caches are shared across visitors).
- **Similarity:** `pipeline/similar.py` builds TF-IDF over descriptions plus weighted subject/BISAC/tag/author/series tokens, reduces it with SVD to 256 dims, and stores int8 vectors in table `embed` (about 105 MB). At query time, `src/lib/server/similar.js` runs a brute-force cosine scan with filters applied inside the scan. It then adds series and author sibling candidates, reranks (RRF fusion plus a popularity prior), and dedupes: no other editions or languages of the same work, at most 3 per author or series. Results are memoised. Each crawl embeds new works via `similar.update_missing`.
- **Same-work dedupe:** `sameWork` in `src/lib/server/util.js` checks normalised title, series position, volume/issue numbers and subtitle. Author variants merge only when first names agree. On series pages, `sameTitleLoose` drops near-identical twins and omnibus editions. No DB-level merge was run.
- **Covers:** OverDrive, then Open Library by ISBN (`?default=false`), then a generated SVG. Google Books is excluded because it returns 429s. Lookups run once per book and are stored in table `cover` (src od/ol/none, with a retry-after for negative results). Images are cached lazily as WebP in `data/covers` with LRU eviction capped by COVER_CACHE_MB. The cache is disposable.
- **Crawl:** `pipeline/cli.py` runs jobs in the foreground under `data/crawl.lock`: `crawl.py` (thunder `/libraries/{key}/media`; the API caps a query at 200 pages × 100, so it splits by maturity → language → BISAC → subject), enrich of new works, incremental merge, `derive` (authors/series), then `similar.update_missing`. A refresh under 90% of the reported total is rejected. The bitmask design allows at most 52 libraries.

## Data
- `data/books.db` is about 1.03 GB and is NOT in git. It ships separately as `shelf-data.tar.gz`; extract it with `tar -xzf shelf-data.tar.gz` from the repo root.
- `data/covers/` is not shipped; it rebuilds lazily.
- To rebuild from scratch: `python3 pipeline/cli.py seed` (creates the DB, crawls every library in `libraries.py`).

## Known issues / next steps (priority order)
1. **Crawl cost:** big libraries need ~10–15k requests per full crawl (subject/BISAC slices overlap ~2.3×), so `refresh --all` is weekly and `availability --all` nightly. Sno-Isle has two 27k-title slices that only the sort-order fallback reaches; check its coverage line.
2. **F1:** CJK volume markers (上/中/下, 一…十) and bracketed Roman numerals aren't recognised as volumes. About 52 clusters and 95 hidden volumes, e.g. 天龙八部. Fix in `sameWork`/volume parsing in util.js.
3. **F3:** series dedupe has no author check, giving 68 cross-author clusters.
4. **F4:** the first-name rule splits the same person in 8 cases (V. E. / Victoria Schwab, Frances / Fanny Burney…). Loosen the initials and nickname rules.
5. **F2:** "Title" merges with "Title: other-work subtitle" (one-sided subtitle), about 60 wrong merges.
6. Trivia: [Jack]/[Days] bracket artifacts in titles.
7. Overall, about 4–5% of merged clusters are wrong.
8. The DB didn't shrink (1.03 GB vs 0.97 GB originally; see README "Limitations").
9. Narnia doesn't surface as similar to The Hobbit.

Ruled out: Hoopla (SPL and KCLS license only comics, video and music there, not ebooks; the partner API is for library use only).
Out of scope: the "Tinder for Books" swipe mode. Do not build it.

## Deployment recommendation
Docker on a small VPS (or a home box) behind Cloudflare Tunnel or Tailscale. Mount `data/` as a volume (`data/covers` writable and disposable). Allow outbound HTTPS to the OverDrive API/CDN and openlibrary.org. Cron `cli.py availability --all` nightly and `cli.py refresh --all` weekly (same box, or elsewhere and copy the DB). The `sharp` native module must match the host architecture. Facets need about 30 MB RAM and about 1.5 s for the first build.

## Conventions
After changes, run `npm run build`, restart, and run `npm test`. Keep README.md and this file in sync.
