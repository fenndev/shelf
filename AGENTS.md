# Shelf: handoff guide for AI coding agents

Shelf is a fast ebook search site over the Libby / OverDrive catalogues of US libraries. Visitors pick the libraries they
have cards for and search everything those libraries lend: fuzzy / ISBN / author search, filters and facets, "similar to",
"Find more like it" (`/like`), author pages, series, covers, live availability.

**Two repositories.** This one is the web app (SvelteKit). [shelf-crawler](https://github.com/fenndev/shelf-crawler) (Go)
crawls, keeps the permanent archive, matches editions into works, precomputes similar books, serves covers and live
availability, and publishes the search index. The contract between them is shelf-crawler's `docs/contract.md` (index
schema 2.x + HTTP API v1): read it before touching anything that reads the index.

Detailed reference: `README.md`. QA history: `docs/qa/`.

## Stack
- SvelteKit 3 / Svelte 5, `@sveltejs/adapter-node`, Tailwind v4. Imports use `#lib/...` (the `imports` map in package.json), not `$lib`.
- SQLite via better-sqlite3, opened **read-only** (FTS5, trigram, SymSpell-style spell index, all built by the crawler).
- No Python, no image processing, no outbound requests: covers and live availability come from the crawler's API.

## Install / build / run
```bash
npm install                      # Node 20+
npm run build
EBOOKS_DB=/path/to/data/index/books.db SHELF_CRAWLER_URL=http://localhost:8080 PORT=4173 HOST=0.0.0.0 npm start
```
Env: `EBOOKS_DB` (default `data/index/books.db`), `SHELF_CRAWLER_URL`, `CRAWLER_TOKEN` (the crawler's admin token),
`ADMIN_TOKEN` (remote admin), `ORIGIN`, `PROTOCOL_HEADER`, `ADDRESS_HEADER`, `XFF_DEPTH`, `ALLOWED_HOSTS` (see README).
Deployment: `Dockerfile` + `deploy/docker-compose.yml` (both services, shared `./data`).

## Test
`npm test` = `npm run check` (every .js parses, every .svelte compiles with no warnings) + `npm run smoke` (against a running
server on :4173 with a running crawler). Browser checks: `PLAYWRIGHT_MODULE=/path/to/playwright-core CHROMIUM=/path/to/chrome`.
Token checks: `SMOKE_ADMIN_TOKEN` matching the server's `ADMIN_TOKEN`. The smoke tests never change anything.
For a local index: build shelf-crawler, crawl a library or two (`shelf-crawler add --key tacoma`), `shelf-crawler serve`.

## Architecture
- **Index access** (`db.js`): read-only, refuses an unknown schema major (503), re-opens when the `EBOOKS_DB` symlink points
  at a new generation, drops every cache when `meta.version` changes. Never add writes, tables or migrations here: schema
  changes go into shelf-crawler's `schema.sql` and contract first.
- **Libraries** (`libraries.js`): every US library is a `library` row. The visitor's own libraries are the `shelf_libs`
  cookie (slugs), read per request through AsyncLocalStorage (`hooks.server.js`). A library borrows what it and its
  consortium ancestors hold (`ancestry`, `collections`): always expand before querying `holding`.
- **Search** (`search.js`): queries, ranking, facets. Library scope and "available now" are `holding` subqueries; facets
  are exact via in-memory per-work columns (`csr.js`); card chips come from `chipsFor` (one query per page).
- **One work = one card.** Edition grouping, cross-language families (`family_id`) and series twins (`twin_of`) are decided
  by the crawler. Do not reintroduce query-time dedupe; fix grouping mistakes in shelf-crawler's `internal/match`.
- **Similar** (`similar.js`): the precomputed `similar` list, filtered to the visitor's scope, topped up from series /
  author / genre.
- **Crawler API** (`crawler.js`): availability, covers, status, admin jobs. Everything degrades gracefully when it's down.
- **Admin auth** (`auth.js`): reads are public; admin actions need loopback or `ADMIN_TOKEN` (header, Bearer, or the
  `shelf_admin` session cookie), same-origin JSON, with backoff on wrong tokens. See README.

## Known issues / next steps
1. Work grouping inherits the old rules' mistakes (identical titles with different subtitles merge; volume numbers only in
   the subtitle are missed; CJK volume markers; author first-name rule too strict for nicknames). See shelf-crawler
   `docs/contract.md` §12; fix them there with golden-test updates.
2. Borrowing and holds inside Shelf (OverDrive Circulation API) need OverDrive's approval; `/v1/patron` is reserved.
3. Ratings from open sources (Open Library, BookWyrm) are a planned crawler source; `/v1/ratings` is reserved.

Out of scope: the "Tinder for Books" swipe mode. Hoopla (no ebook catalogue access for the libraries tried).

## Conventions
After changes: `npm run build`, restart, `npm test`. Keep README.md and this file in sync.

## Delegated tasks (Codex and other agents)
Small, well-specified tasks for this repository are queued in shelf-crawler's `handoff/tasks/` (one queue for both
repositories). Read shelf-crawler's `handoff/PROTOCOL.md` first: claim, work on the task's own branch, stay inside its
*Touch* list, run its *Acceptance* commands, and open one pull request per task (draft while working); the owner merges.
