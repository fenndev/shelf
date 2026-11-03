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
Progress (crawl -> enrich -> merge) shows in the card and Recent jobs. "Treat as your library" toggles which libraries count as "your library" (shown as "at your library" in results).

### Who may change the index (authorization)

The site is read-only for everyone: search, browse, similar-to, covers and `GET /api/libraries` need no login.
Anything that changes the shared index (add / refresh / remove a library, the "your library" checkbox, and the library lookup/verify endpoints that call out to Libby) is **admin only**:

* A request from **this machine** is allowed: loopback socket (`127.0.0.1` / `::1`), no proxy headers (`X-Forwarded-For` / `Forwarded` / `X-Real-IP` / `X-Forwarded-Host`), **and a `Host` header of `localhost`, `127.0.0.1` or `[::1]`** (anything else, e.g. an attacker's DNS name rebound to 127.0.0.1, is not trusted as "this machine"). Add more names for loopback use with `ALLOWED_HOSTS=shelf.local,mybox` (comma-separated, with or without port).
* A request from anywhere else needs the **`ADMIN_TOKEN`** (environment variable on the server), sent as `X-Admin-Token: <token>`, `Authorization: Bearer <token>`, or the `shelf_admin` session cookie that the **Unlock** form on `/libraries` sets.
  * The cookie is a **random session id**; the server keeps only its hash with an expiry (30 days, at most 50 sessions, **in memory**: a restart signs everyone out). It never contains the token. "Lock" on `/libraries` (or `POST /api/admin {"logout":true}`) deletes the session server-side, so a copied cookie stops working. httpOnly, SameSite=Strict.
  * **`Secure` is only set when the request really is https**: `ORIGIN` starting with `https://`, or `PROTOCOL_HEADER` configured (e.g. `x-forwarded-proto`) **and the header present and reporting https** (configured but absent = not https). The logout `Set-Cookie` uses the same attributes and the same `Secure` rule as the login one. adapter-node reports `https:` for every request when neither is configured, so the app does not trust it; over plain `http://192.168…` the cookie is therefore set without `Secure` and works. After an unlock the form re-reads `GET /api/admin` and only shows the unlocked state if the server really accepted the cookie.
  * **Failed-token backoff** on every gated endpoint (header, Bearer and the unlock form): per client key, the 4th wrong guess waits 1 s, then 2 s, 4 s … up to 60 s (`429` + `Retry-After`); during the wait even the right token is refused, an idle record expires after 15 min. The key is the socket address, or the forwarded address when `ADDRESS_HEADER` (+ `XFF_DEPTH`) is configured for a trusted proxy. There is no global lockout, and a stale cookie does not count as a failure. A request counts at most one failure however many times its handlers ask (`canAdmin` is memoised per request).
* With **no `ADMIN_TOKEN` configured, only loopback is accepted** (the default).
* Mutations must be same-origin `application/json` (a foreign `Origin` header is refused with 403, `text/plain`/form bodies are refused), in addition to SvelteKit's own form CSRF check. Refused requests answer `403 { needsAuth: true }`; malformed JSON answers 400. `/api/libraries/find` and `/verify` are also rate-limited per client (30 / minute). Server errors never show Python tracebacks to the browser: they go to the server log and the API answers with a short message.
* The `/libraries` page shows a read-only state (disabled buttons plus an unlock form, or a "start the server with ADMIN_TOKEN" note) when you are not authorized.
* **Reverse proxy caveat:** behind nginx/Caddy on the same host the socket address is also loopback. Shelf treats any request carrying `X-Forwarded-For` / `Forwarded` / `X-Real-IP` / `X-Forwarded-Host` as *not* loopback, so make sure your proxy sets one of them (nginx `proxy_set_header X-Forwarded-For $remote_addr;`), and set an `ADMIN_TOKEN` for remote administration. If you expose the port directly, bind `HOST=127.0.0.1` unless you want the site public.

```bash
ADMIN_TOKEN='a-long-random-string' HOST=0.0.0.0 PORT=4173 node build
curl -H 'X-Admin-Token: a-long-random-string' -H 'content-type: application/json' \
     -d '{"action":"refresh","slug":"kcls"}' http://host:4173/api/libraries
```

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
* Books with no cover return 404 and every cover surface (cards, series index, detail, saved, similar) swaps in the same generated SVG (title/author on a coloured card, text colour chosen for WCAG AA contrast) via the shared `Cover.svelte`; nothing is stored for those.
* Deploy note: the server needs a writable `data/covers` volume and outbound HTTPS to the OverDrive CDN and openlibrary.org.

## Deploying

Static hosting (GitHub Pages, Netlify static, S3) **will not work**: search runs server-side against a ~1 GB SQLite file via better-sqlite3 and the add-library flow spawns Python workers.
Mount `data/` (DB) and `data/covers/` (disposable cache) as volumes. Use `@sveltejs/adapter-node` (already configured; output `build/`):
* **VPS:** copy `build/`, `package.json`, `node_modules` (prod), `pipeline/`, `data/books.db`; run under systemd/pm2 behind Caddy/nginx. Needs ~3 GB disk (1 GB DB + up to 1.5 GB cover cache), ~500 MB RAM + page cache (similarity vectors ~100 MB and facet columns ~30 MB are held in memory; both load in ~2 s at start-up and re-warm after a library update).
* **Fly.io:** Dockerfile `FROM node:22-slim` + python3, a 3 GB volume mounted at `/data`, `EBOOKS_DB=/data/books.db`, `PORT=3000`, `fly deploy`. Keep 1 machine (SQLite is single-writer).
* Read-only mirror (no add-library): ship the DB baked into the image and omit python.

## Tests

```bash
npm run check    # no extra deps: every .js parses, every .svelte compiles with zero compiler/a11y warnings
npm run smoke    # end-to-end against a RUNNING server (default http://localhost:4173; BASE=… to change)
npm test         # both
```
`smoke` covers: page renders, title/author/typo search, filters, no duplicate list keys on deep pages, ISBN (valid / bad check digit / prefix), similar (incl. limit clamping, no same-work twins for The Hobbit), `/like` (typo seeds, "no confident match"), author and series pages (default language), cover requests, and the library authorization path (relayed request → 403, forged Host → 403, cross-origin → 403, text/plain → refused, malformed JSON → 400; with `SMOKE_ADMIN_TOKEN` matching a server started with that `ADMIN_TOKEN`: header/Bearer token, session cookie without `Secure` over http, logout revocation and the logout cookie's attributes, 429 backoff, one failure per page request), plus regression checks for N9–N11 (Kaguya-sama volumes in search and on its series page, "cabin fever" Mandy vs Michael Smith, Pride Unleashed / Pride's Pursuit and similar twins kept).
If `playwright-core` is installed (or `PLAYWRIGHT_MODULE=/path/to/playwright-core`, `CHROMIUM=/path/to/chrome`) it also checks 375 px overflow, the generated-cover fallback when every cover request fails, and the combobox ARIA wiring. It does not change the index: library requests are only ones that are refused or fail validation.

## Layout
`src/lib/server/` search.js (queries/ranking/facets), libs.js (book detail, live availability, add-library API), db.js · `src/routes/` pages + `api/*` · `pipeline/` Python ETL and worker · `data/` DB + caches.

Detached restart/rebuild of the production server: `setsid nohup ./restart.sh build &` (omit `build` to just restart; env `HOST`, `PORT`).

## Limitations
* Availability counts are a snapshot from crawl time; the book page fetches live availability per library.
* Facet counts are exact for every browse/filter combination (tallied in memory from compact per-book columns, ~30 ms). For free-text queries the match set is capped at 2,500, so counts are exact up to that size and the UI flags "approximate" beyond it.
* Duplicate editions: merged at import by reserve id -> ISBN-13 -> normalised title+author, and de-duplicated again at query time (author/series pages, similar-to, titleKey). Plain text search collapses editions that share title+author+language into the best-ranked one (the count line says how many were merged); two rows are only one work when `sameWork` (util.js) agrees: same normalised title, and not different series positions, not different volume / issue numbers, not different subtitles ("Kaguya-sama: Love Is War, Volume 2" is its own card, 28 volumes show as 28). The same predicate drives search, author pages and series pages. Author-name variants merge only when the first names agree (equal, typo, short form or initial) and the surnames are equal or within one typo ("Mary W. Shelley" / "Mary Shelly", never Mandy / Michael Smith). On a series page two entries at the same position by the same author are dropped as twins only when the titles are really close (`sameTitleLoose`: every word of the shorter title found in the other, at most one extra word) or one is a box set / omnibus / bilingual double title; distinct books that share a duplicated position (Pride Unleashed / Pride's Pursuit) stay. A DB-level merge was deliberately not run.
* Hoopla is intentionally not covered: SPL and KCLS license Hoopla only for comics, video and music, not ebooks or audiobooks (those come through OverDrive, already covered). Other non-OverDrive catalogs are not covered either. Only ebooks (no audiobooks) are crawled.
* DB is ~1.03 GB (was 0.97 GB at hand-over): +105 MB for the 256-d embeddings, +series/author/cover tables and exact-facet columns, minus 42 MB for the dropped precomputed `similar` table and a VACUUM. Largest parts: descriptions ~205 MB, FTS ~210 MB, embeddings ~105 MB, work table ~136 MB. Going well under that means dropping descriptions or the similar-to vectors.
* A library can hold several editions (reserve ids) of one work; the detail page shows the most borrowable edition per library ("best of N editions").
* SvelteKit 3 removed the built-in `$lib`; the app imports `#lib/...` via the `imports` map in `package.json` (no deprecation warning).
