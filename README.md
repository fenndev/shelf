# Shelf — fast ebook search across your Libby / OverDrive libraries

SvelteKit 3 (Svelte 5) + Tailwind v4 front end over a single SQLite file (FTS5 + trigram + spell index + a dense-embedding "similar" engine).
Inspired by library.nomadovernormal.com. Data comes from OverDrive's public, unauthenticated "thunder" API (the one Libby's web app uses).

Libraries are **pre-crawled** by [shelf-crawler](https://github.com/fenndev/shelf-crawler), a separate Go service that writes the index this site reads (default set: Washington's OverDrive libraries).
Each visitor ticks the ones they have a card for on **My libraries**; that choice is a cookie in their browser (no accounts), and search, filters,
"available now" and the borrow buttons then default to those libraries. Every book links straight to Libby to borrow it or place a hold.

## Run

```bash
npm install                    # Node 20+; better-sqlite3 and sharp (cover resizing) ship prebuilt binaries for common platforms
npm run build
PORT=4173 HOST=0.0.0.0 npm start     # -> http://localhost:4173
# dev: npm run dev                   # -> http://localhost:5173
```

The DB is `data/books.db` (override with `EBOOKS_DB=/path/books.db`). It is **not** in git (~1 GB); extract `shelf-data.tar.gz` or build it (below).

## The index (shelf-crawler)

This repository is only the website. It opens `data/books.db` (`EBOOKS_DB` to move it) and never crawls, merges or calls the
catalogue APIs to build it. [shelf-crawler](https://github.com/fenndev/shelf-crawler) does all of that: crawling (full and
"added since"), the permanent archive of every response (`data/archive.db`), merging editions into works, authors and series,
reading levels and page counts, similar-book vectors, and an offline `rebuild`. Both share one data directory.
The `books.db` schema is the contract between the two (`internal/index/schema.sql` there; `src/lib/server/*.js` here).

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
| Filters | language, format (defaults to your saved formats; "Any format" overrides), year range, library (multi-select, "my libraries", "all"), "available now", length (under 200 / 200–400 / over 400 pages), reading level (grades K–2, 3–5, 6–8, 9–12) |
| Exclude | the "−" beside any genre, tag or language chip hides it (`xgenre`, `xtag`, `xlang`), e.g. no graphic novels or no other languages |
| Sort | best match / popular, available now first (free at the libraries in scope, then popular), newest, oldest, title, author |
| UI | search-as-you-type (debounced), URL state, infinite scroll, faceted counts, dark mode, saved list (localStorage), live availability on the book page |

## Your libraries, availability and borrowing

* `/libraries` lists the indexed libraries; ticking one stores its slug in the `shelf_libs` cookie (400 days, not httpOnly, no secrets).
  `hooks.server.js` reads it per request (`AsyncLocalStorage` in `db.js`), so server-rendered pages and the APIs mark those libraries `held`
  and the default search scope (`libs=cards`, shown as "My libraries") is the visitor's own. No cookie = all libraries plus a prompt to pick.
* Lists show the crawl-time snapshot (green chip = a copy was free at the last refresh). The book page asks Libby live
  (`/api/book/:id/live`, cached 5 min) and its main button is **Borrow in Libby** at one of your libraries with a free copy, else
  **Place a hold** at your library, else any library with a free copy. Each library row links to Libby and the library's OverDrive site.
* **Badges:** every book card (search, author, series, similar, saved) shows one status for your libraries: **Available now · TPL**,
  **∞ Always available** (unlimited simultaneous loans), **Waitlist ~3 weeks · EPL** (OverDrive's estimate, else the hold count) or
  **Not at your libraries · at 2 others**. Cards render from the snapshot, then `/api/status?ids=` (batched per screen) refreshes them
  live from Libby's bulk availability endpoint (5-minute cache, snapshot if Libby takes over 4 s). With no libraries picked, all count.
  The named library is the best place to borrow: a free copy (always-available first, then most copies), else the shortest wait;
  the book page's main button uses the same rule.
* **Formats:** "Formats you can read" on `/libraries` stores format codes in the `shelf_fmts` cookie; with no `fmt` param, search
  (and author / series / similar pages) only shows books offered in one of them. Cards show Kindle / EPUB / PDF / Kobo badges.
* **Length and reading level:** `book.pages` comes from Open Library (work-level median page count by ISBN; roughly 25–45% of
  books get one), `book.grade` / `lexile` / `interest` from OverDrive's levels (ATOS, else the reading-level grade range; about a
  quarter of books, mostly children's and teen titles). Books without the value are left out while that filter is on, and the
  filter says how many books have it. `shelf-crawler details` backfills both incrementally after each crawl.
* The site is read-only: there are no admin endpoints, logins or tokens. Changing the index is the CLI's job.
* The web server itself calls out for covers (OverDrive CDN, Open Library) and live availability. Node's built-in `fetch` ignores
  `HTTPS_PROXY`; if the server must go through a proxy, start it with `NODE_USE_ENV_PROXY=1` (Node 22.21+).

## Covers

* Resolution chain, run **once per cover, ever**: OverDrive CDN URL from the crawl -> Open Library by ISBN (serial, 1.5 s gap, 60 s pause
  on 429/5xx) -> none (re-checked after `COVER_NEG_DAYS`, default 365). Google Books rate-limits (HTTP 429) immediately, so it is not used.
* Files are keyed by the cover's OverDrive reserve id (else the ISBN), not the book id, so they survive `rebuild`: the downloaded
  image is kept in `data/covers/orig/` forever; `/covers/:id-s.webp` (200 px) and `/covers/:id.webp` (400 px) are rendered from it
  with sharp. URLs carry `?v=<reserve id>` so a book id reused after a rebuild never shows a browser-cached cover of another book.
  Responses: `Cache-Control: public, max-age=31536000, immutable` + ETag.
* `COVER_CACHE_MB` (default 0 = no limit) caps only the renders, LRU by access time; they are re-rendered from the originals without
  any request. A cache from before this change (id-named files) is moved to the new names on first use, with no downloads.
* Books with no cover return 404 and every cover surface swaps in the same generated SVG (title/author, WCAG AA text colour) via the shared `Cover.svelte`.
* Deploy note: the server needs a writable `data/covers` volume and outbound HTTPS to the OverDrive CDN and openlibrary.org.

## Deploying

Two containers share one data directory: the crawler writes `books.db` (and `archive.db`), the site reads it and keeps
`covers/`. The site answers errors until the crawler has written its first index (Tacoma: about 5 minutes).

```yaml
services:
  shelf-crawler:
    build: ../shelf-crawler          # github.com/fenndev/shelf-crawler
    restart: unless-stopped
    environment:
      - SEED_KEYS=tacoma,everett,anytime-puyallup   # "all" = every Washington library (hours)
      - TZ=America/Los_Angeles                      # RUN_AT (default 03:30) is local time
    volumes: [ "./data:/data" ]
  shelf:
    build: .
    restart: unless-stopped
    environment:
      - ORIGIN=https://shelf.example.com
    volumes: [ "./data:/app/data" ]
    ports: [ "3000:3000" ]            # or join your reverse proxy's network instead
```

Static hosting cannot work (search runs server-side against SQLite). The image is Debian 13 based because the FTS index needs
SQLite >= 3.43. Outbound HTTPS: the OverDrive API and cover CDN, openlibrary.org (covers and live availability are fetched by the site).

## Tests

```bash
npm run check    # no extra deps: every .js parses, every .svelte compiles with zero compiler/a11y warnings
npm run unit     # same-work / same-author rules (util.js), no server needed
npm run smoke    # end-to-end against a RUNNING server (default http://localhost:4173; BASE=… to change)
npm test         # both
```
`smoke` covers: page renders, title/author/typo search, filters, no duplicate list keys on deep pages, ISBN (valid / bad check digit / prefix), similar (incl. limit clamping, no same-work twins for The Hobbit), `/like` (typo seeds, "no confident match"), author and series pages (default language), cover requests, the per-visitor library cookie (unknown slugs ignored, default scope), plus regression checks for N9–N11. Several checks assume the full Washington catalogue (e.g. The Name of the Wind, Gone Girl).
If `playwright-core` is installed (or `PLAYWRIGHT_MODULE=/path/to/playwright-core`, `CHROMIUM=/path/to/chrome`) it also checks 375 px overflow, the generated-cover fallback when every cover request fails, and the combobox ARIA wiring.

## Layout
`src/lib/server/` search.js (queries/ranking/facets), libs.js (book detail, live availability), db.js (DB + per-visitor libraries) · `src/routes/` pages + `api/*` · `data/` index (from shelf-crawler) + cover cache.
Detached restart/rebuild of the production server: `setsid nohup ./restart.sh build &` (omit `build` to just restart; env `HOST`, `PORT`).

## Limitations
* Availability counts are a snapshot from crawl time; the book page fetches live availability per library.
* Facet counts are exact for every browse/filter combination (tallied in memory from compact per-book columns, ~30 ms). For free-text queries the match set is capped at 2,500, so counts are exact up to that size and the UI flags "approximate" beyond it.
* Duplicate editions: merged at import by reserve id -> ISBN-13 -> normalised title+author, and de-duplicated again at query time (author/series pages, similar-to, titleKey). Plain text search collapses editions that share title+author+language into the best-ranked one (the count line says how many were merged); two rows are only one work when `sameWork` (util.js) agrees: same normalised title, and not different series positions, not different volume / issue numbers, not different subtitles ("Kaguya-sama: Love Is War, Volume 2" is its own card, 28 volumes show as 28). The same predicate drives search, author pages and series pages. Author-name variants merge only when the first names agree (equal, typo, short form or initial) and the surnames are equal or within one typo ("Mary W. Shelley" / "Mary Shelly", never Mandy / Michael Smith). On a series page two entries at the same position by the same author are dropped as twins only when the titles are really close (`sameTitleLoose`: every word of the shorter title found in the other, at most one extra word) or one is a box set / omnibus / bilingual double title; distinct books that share a duplicated position (Pride Unleashed / Pride's Pursuit) stay. A DB-level merge was deliberately not run.
* Hoopla is intentionally not covered: SPL and KCLS license Hoopla only for comics, video and music, not ebooks or audiobooks (those come through OverDrive, already covered). Other non-OverDrive catalogs are not covered either. Only ebooks (no audiobooks) are crawled.
* DB is ~1.03 GB (was 0.97 GB at hand-over): +105 MB for the 256-d embeddings, +series/author/cover tables and exact-facet columns, minus 42 MB for the dropped precomputed `similar` table and a VACUUM. Largest parts: descriptions ~205 MB, FTS ~210 MB, embeddings ~105 MB, work table ~136 MB. Going well under that means dropping descriptions or the similar-to vectors.
* A library can hold several editions (reserve ids) of one work; the detail page shows the most borrowable edition per library ("best of N editions").
* SvelteKit 3 removed the built-in `$lib`; the app imports `#lib/...` via the `imports` map in `package.json` (no deprecation warning).
