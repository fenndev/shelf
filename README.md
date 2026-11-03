# Shelf — fast ebook search across your Libby / OverDrive libraries

SvelteKit 3 (Svelte 5) + Tailwind v4 front end over a single SQLite file (FTS5 + trigram + spell index + kNN "similar" index).
Inspired by library.nomadovernormal.com. Data comes from OverDrive's public, unauthenticated "thunder" API (the one Libby's web app uses).

Default libraries: Tacoma (tpl), Pierce County (pcls), King County (kcls) — "my library" — plus Seattle (spl) and Puyallup / WA Anytime Library.
Any of the ~13,000 OverDrive libraries can be added by name from the UI or CLI.

## Run

```bash
cd web
npm install                    # Node 20+; better-sqlite3 needs a C toolchain only if no prebuilt binary exists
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
python3 pipeline/similar.py           # TF-IDF -> SVD(96) -> chunked kNN(20) "similar to" index (~15 min)
```

The crawl itself (`../crawl.py`) is the original crawler; it now has a `progress_cb` hook used by the worker.

## Search features

| Feature | How |
|---|---|
| ISBN | 10 or 13, hyphens optional; ISBN-10 converted to 13; indexed lookup (<1 ms) |
| Title fuzzy | FTS5 words (bm25: title 10 / subtitle 4 / author 8 / series 6 / publisher 1) -> if sparse, SymSpell-style delete index + OSA edit-distance, co-occurrence aware ("harry poter sorcerer" -> "harry potter sorcerer"), trigram fallback |
| Author | normalized author index + `in=author` mode |
| Similar to | `/api/similar/:id`, precomputed kNN over TF-IDF/SVD of title, subjects, tags, description; also "books like X" typed in the search box |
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
Limit: bitmask design supports 52 libraries. Newly merged works are not in the "similar" index until `similar.py` is re-run (the UI falls back to a FTS-based similar for them).

## Deploying

Static hosting (GitHub Pages, Netlify static, S3) **will not work**: search runs server-side against a ~1 GB SQLite file via better-sqlite3 and the add-library flow spawns Python workers.
Use `@sveltejs/adapter-node` (already configured; output `build/`):
* **VPS:** copy `build/`, `package.json`, `node_modules` (prod), `pipeline/`, `data/books.db`; run under systemd/pm2 behind Caddy/nginx. Needs 1.5 GB disk, ~300 MB RAM + page cache.
* **Fly.io:** Dockerfile `FROM node:22-slim` + python3, a 3 GB volume mounted at `/data`, `EBOOKS_DB=/data/books.db`, `PORT=3000`, `fly deploy`. Keep 1 machine (SQLite is single-writer).
* Read-only mirror (no add-library): ship the DB baked into the image and omit python.

## Layout
`src/lib/server/` search.js (queries/ranking/facets), libs.js (book detail, live availability, add-library API), db.js · `src/routes/` pages + `api/*` · `pipeline/` Python ETL and worker · `data/` DB + caches.

Detached restart/rebuild of the production server: `setsid nohup ./restart.sh build &` (omit `build` to just restart; env `HOST`, `PORT`).

## Limitations
* Availability counts are a snapshot from crawl time; the book page fetches live availability per library.
* Facet counts are exact for unfiltered browse and for text-result sets <=2,500; for filtered browse over large sets they are computed on the top 3,000 matches (UI flags "approximate").
* Duplicate editions of the same title with different ISBNs/reserve ids are only partly merged.
* Hoopla is intentionally not covered: SPL and KCLS license Hoopla only for comics, video and music, not ebooks or audiobooks (those come through OverDrive, already covered). Other non-OverDrive catalogs are not covered either. Only ebooks (no audiobooks) are crawled.
* DB is ~0.95 GB (was 1.12 GB). Breakdown: descriptions + their FTS index ~260 MB, work/edition/availability tables ~330 MB, title/author/subject/extra FTS ~200 MB, similar-neighbour blobs ~42 MB, spell index ~25 MB. Everything except descriptions is ~650 MB, so going under 500 MB would mean dropping features (descriptions, description search or the similar index). Already done: no stored text for FTS (contentless), `prefix='2'` only, trigram index on title+subtitle only, tag type/source not repeated per row, VACUUM.
* A library can hold several editions (reserve ids) of one work; the detail page shows the most borrowable edition per library ("best of N editions").
* SvelteKit 3 removed the built-in `$lib`; the app imports `#lib/...` via the `imports` map in `package.json` (no deprecation warning).
