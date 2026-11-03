# Shelf — fast ebook search across your Libby / OverDrive libraries

SvelteKit 3 (Svelte 5) + Tailwind v4 front end over a single SQLite file (FTS5 + trigram + spell index + a dense-embedding "similar" engine).
Inspired by library.nomadovernormal.com. Data comes from OverDrive's public, unauthenticated "thunder" API (the one Libby's web app uses).

Default libraries: Tacoma (tpl), Pierce County (pcls), King County (kcls) — "my library" — plus Seattle (spl) and Puyallup / WA Anytime Library.
Any of the ~13,000 OverDrive libraries can be added by name from the UI or CLI.

## Run

```bash
cd web
npm install                    # Node 20+; better-sqlite3 and sharp (cover resizing) ship prebuilt binaries for common platforms
npm run build
PORT=4173 HOST=0.0.0.0 npm start     # -> http://localhost:4173
# dev: npm run dev                   # -> http://localhost:5173
```

The DB is `data/books.db` (override with `EBOOKS_DB=/path/books.db`). It is **not** in the source zip (~0.95 GB); rebuild it (below) or copy it over.
Python side uses a venv with `numpy scipy scikit-learn rapidfuzz` (see `pipeline/requirements.txt`): `python3 -m venv .venv && .venv/bin/pip install -r pipeline/requirements.txt`.
The Node server shells out to `python3 pipeline/cli.py`; set `EBOOKS_PY=/path/to/python` if the venv python is needed.

## Building the database from crawl output

```bash
python3 pipeline/enrich.py            # one-off: fetch description/subjects/BISAC/series/etc for each unique title (thunder /media/bulk) -> data/enrich/enrich.jsonl (resumable)
python3 pipeline/build_db.py          # raw_jsonl -> data/books.db (~5 min for 400k works)
python3 pipeline/directory.py         # mirror the Libby library directory (13k libraries) for name lookup
python3 pipeline/derive.py            # normalise authors + series (data/enrich/series.jsonl -> `series` table, book.series_id/series_pos)
python3 pipeline/similar.py           # TF-IDF + weighted subject/BISAC/tag tokens -> SVD(256) -> int8 vectors in table `embed` (a few minutes)
```

The crawl itself (`../crawl.py`) is the original crawler; it now has a `progress_cb` hook used by the worker.

## Search features

| Feature | How |
|---|---|
| ISBN | 10 or 13, hyphens optional; ISBN-10 converted to 13; indexed lookup (<1 ms) |
| Title fuzzy | FTS5 words (bm25: title 10 / subtitle 4 / author 8 / series 6 / publisher 1) -> if sparse, SymSpell-style delete index + OSA edit-distance, co-occurrence aware ("harry poter sorcerer" -> "harry potter sorcerer"), trigram fallback |
| Author | normalized author index + `in=author` mode |
| Similar to | `/api/similar/:id`, `/like`, "Similar to this" on the book page, "books like X" typed in the search box. Query-time cosine scan over int8 SVD(256) vectors of description + weighted subjects/BISAC/tags (filters apply *inside* the scan, so "at your library" still returns 30 results), then series/author sibling expansion, a rerank, and dedupe of editions / near-identical titles (max 3 per author and per series). Results are memoised (first call ~90 ms, then ~1 ms). New works get vectors automatically in the add/refresh job |
| Find more like it | `/like`: type a title or ISBN, pick from the autocomplete (fuzzy title/ISBN suggestions), see similar books |
| Books by author | author names on cards and detail pages link to `/author/:id` (deduped across editions, filterable, sortable) |
| Series | `/series` (browse/search, A-Z or largest first) and `/series/:id` (reading order by series position, covers, availability). Linked from detail pages and cards ("Dune #1"). Names are normalised so variants merge |
| Covers | every book shows a cover: OverDrive -> Open Library (by ISBN) -> generated SVG title card. See "Covers" below |
| Genre | broad OverDrive subjects (Fantasy, Thriller...) |
| Tags | source data only: BISAC (readable labels), audience, series, language, publisher (`book_tags(book_id, tag_id, source)` with the type on `tag.type`); only tags on >=5 books are shown in the filter UI |
| Filters | language, format, year range, library (multi-select, "my library", "all"), "available now" |
| Sort | best match / popular, newest, oldest, title, author |
| UI | search-as-you-type (debounced), URL state, infinite scroll, faceted counts, dark mode, saved list (localStorage), live availability on the book page |

## Adding / refreshing libraries

**UI:** `/libraries` -> type a name ("Sno-Isle", "Multnomah") -> Find -> pick a candidate (each is verified live against Libby with its ebook count) -> Add.
Progress (crawl -> enrich -> merge) shows in the card and Recent jobs. "One of my libraries" toggles which libraries count as "my library" (shown as "at your library" in results).

**CLI:**
```bash
python3 pipeline/cli.py find "belle isle"        # resolve a name to OverDrive keys (directory + live verification)
python3 pipeline/cli.py add belleislepl [--held] # queue crawl+merge (add --bg to detach)
python3 pipeline/cli.py refresh belleislepl      # re-crawl & replace availability
python3 pipeline/cli.py remove belleislepl
python3 pipeline/cli.py list | jobs
```
Mechanics: `library` registry table in the DB -> detached worker (`worker.py`, single worker via file lock) runs the crawler for just that library, enriches only works not seen before,
merges into the DB incrementally (match on reserve id -> ISBN-13 -> normalized title+author, otherwise new work), updates FTS/spell/term/facet tables for touched books, bumps the data version so the Node server drops its caches. No full rebuild.
Limit: bitmask design supports 52 libraries. After the merge the worker runs `derive` (authors/series) and `similar.update_missing` (embeds only the new works), so new libraries get neighbours automatically; failures there never fail the job (similar-to degrades to series/author/genre).

## Covers

* Resolution chain, run **once per book** and persisted in table `cover` (`book_id, src 'od'|'ol'|'none', url, checked, retry_after`): OverDrive CDN URL from the crawl -> Open Library by ISBN (serial, 1.5 s gap, 60 s pause on 429/5xx) -> none (retry after 14 days). Google Books was tried and rate-limits (HTTP 429) immediately, so it is not used.
* The app serves `/covers/:id-s.webp` (200 px thumbnail) and `/covers/:id.webp` (400 px detail). First request fetches + resizes with sharp and stores a WebP under `data/covers/` (override `COVER_DIR`); later requests are a file read with `Cache-Control: public, max-age=31536000, immutable` and an ETag (304 on revalidation). Nothing is pre-downloaded.
* The cache is capped by `COVER_CACHE_MB` (default 1536) with LRU eviction by access time (trims to 90%). It is just a cache: deleting `data/covers/` is always safe.
* Books with no cover return 404 and the client swaps in a generated SVG (title/author on a coloured card) via `onerror`; nothing is stored for those.
* Deploy note: the server needs a writable `data/covers` volume and outbound HTTPS to the OverDrive CDN and openlibrary.org.

## Deploying

Static hosting (GitHub Pages, Netlify static, S3) **will not work**: search runs server-side against a ~1 GB SQLite file via better-sqlite3 and the add-library flow spawns Python workers.
Mount `data/` (DB) and `data/covers/` (disposable cache) as volumes. Use `@sveltejs/adapter-node` (already configured; output `build/`):
* **VPS:** copy `build/`, `package.json`, `node_modules` (prod), `pipeline/`, `data/books.db`; run under systemd/pm2 behind Caddy/nginx. Needs ~3 GB disk (1 GB DB + up to 1.5 GB cover cache), ~500 MB RAM + page cache (similarity vectors ~100 MB and facet columns ~30 MB are held in memory; both load in ~2 s at start-up and re-warm after a library update).
* **Fly.io:** Dockerfile `FROM node:22-slim` + python3, a 3 GB volume mounted at `/data`, `EBOOKS_DB=/data/books.db`, `PORT=3000`, `fly deploy`. Keep 1 machine (SQLite is single-writer).
* Read-only mirror (no add-library): ship the DB baked into the image and omit python.

## Layout
`src/lib/server/` search.js (queries/ranking/facets), libs.js (book detail, live availability, add-library API), db.js · `src/routes/` pages + `api/*` · `pipeline/` Python ETL and worker · `data/` DB + caches.

Detached restart/rebuild of the production server: `setsid nohup ./restart.sh build &` (omit `build` to just restart; env `HOST`, `PORT`).

## Limitations
* Availability counts are a snapshot from crawl time; the book page fetches live availability per library.
* Facet counts are exact for every browse/filter combination (tallied in memory from compact per-book columns, ~30 ms). For free-text queries the match set is capped at 2,500, so counts are exact up to that size and the UI flags "approximate" beyond it.
* Duplicate editions: merged at import by reserve id -> ISBN-13 -> normalised title+author, and de-duplicated again at query time (author/series pages, similar-to, titleKey). About 2,250 further groups (~2,800 extra rows, 0.7% of works) share title+author+language but can't be told apart from distinct volumes/editions safely (differing subtitles, CJK volume numbers, different series); those still show as two cards in plain search results. A DB-level merge was deliberately not run.
* Hoopla is intentionally not covered: SPL and KCLS license Hoopla only for comics, video and music, not ebooks or audiobooks (those come through OverDrive, already covered). Other non-OverDrive catalogs are not covered either. Only ebooks (no audiobooks) are crawled.
* DB is ~1.03 GB (was 0.97 GB at hand-over): +105 MB for the 256-d embeddings, +series/author/cover tables and exact-facet columns, minus 42 MB for the dropped precomputed `similar` table and a VACUUM. Largest parts: descriptions ~205 MB, FTS ~210 MB, embeddings ~105 MB, work table ~136 MB. Going well under that means dropping descriptions or the similar-to vectors.
* A library can hold several editions (reserve ids) of one work; the detail page shows the most borrowable edition per library ("best of N editions").
* SvelteKit 3 removed the built-in `$lib`; the app imports `#lib/...` via the `imports` map in `package.json` (no deprecation warning).
