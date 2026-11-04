# Shelf: every free ebook your libraries have, in one search

SvelteKit 3 (Svelte 5) + Tailwind v4 site over a read-only SQLite search index. The index, covers and live availability come
from **[shelf-crawler](https://github.com/fenndev/shelf-crawler)**, a separate Go service that crawls OverDrive / Libby
catalogues, keeps everything it fetched in a permanent archive and publishes the index. The two talk through a written
contract: shelf-crawler's `docs/contract.md` (index schema 2.x plus a small HTTP API).

Visitors pick the libraries they have cards for (any of ~3,500 US libraries on OverDrive / Libby, found by name, city, zip
code or "near me"); the choice lives in a cookie in their browser. Members of a consortium (Washington Anytime, C/W MARS...)
automatically borrow its shared collection.

## Run

```bash
npm install                    # Node 20+; better-sqlite3 ships prebuilt binaries for common platforms
npm run build
EBOOKS_DB=../shelf-crawler/data/index/books.db SHELF_CRAWLER_URL=http://localhost:8080 PORT=4173 HOST=0.0.0.0 npm start
# dev: npm run dev                   # -> http://localhost:5173
```

| Variable | Default | |
|---|---|---|
| `EBOOKS_DB` | `data/index/books.db` | the published index (a symlink the crawler swaps; Shelf re-opens it by itself) |
| `SHELF_CRAWLER_URL` | `http://127.0.0.1:8080` | the crawler's API: covers, live availability, status, admin jobs |
| `CRAWLER_TOKEN` | | the crawler's admin token, so admin actions on `/libraries` reach it |
| `ADMIN_TOKEN` | | enables remote administration (below) |
| `ORIGIN`, `PROTOCOL_HEADER`, `ADDRESS_HEADER`, `XFF_DEPTH`, `ALLOWED_HOSTS` | | proxy and cookie settings (below) |

Shelf never writes to the index, never runs migrations and makes no upstream request: no OverDrive, no Open Library. If the
index has a schema major it does not know, it answers 503 with a message rather than guessing. If the crawler is down, pages
still render from the index (availability "as of" the last crawl) and covers fall back to the generated cover.

## Search features

| Feature | How |
|---|---|
| ISBN | 10 or 13, hyphens optional; ISBN-10 converted to 13; indexed lookup (<1 ms); bad check digits and prefixes get a hint |
| Title fuzzy | FTS5 words (bm25: title 10 / subtitle 4 / author 8 / series 6 / extra 1) -> if sparse, SymSpell-style delete index + OSA edit distance, co-occurrence aware ("harry poter sorcerer"), trigram fallback |
| One card per book | the crawler groups editions into works (same title, volume, subtitle and author, spelling variants included); a work is one card everywhere, with its edition count |
| Similar to | `/api/similar/:id`, `/like`, "Similar to this", "books like X" in the search box. The crawler precomputes each work's list (embeddings + series/author siblings + popular books of the same shelf, max 3 per author and series); Shelf keeps what your libraries hold and tops up from the same series, author and genre |
| Books by author / series | `/author/:id` (languages folded, "+N languages"), `/series`, `/series/:id` (reading order; omnibus twins hidden by the crawler) |
| Covers | `/covers/:id.webp` and `-s.webp`, passed through from the crawler (OverDrive, then Open Library by ISBN, resized and cached there); a 404 draws a generated title card (WCAG AA contrast) |
| My libraries | cookie `shelf_libs` (library slugs); "My libraries" / "All libraries" scope; cards show which of your libraries lend a book and whether a copy is free now |
| Filters | language, format, year range, genre, tags (BISAC, audience, series, publisher), libraries, "available now"; exact facet counts for every browse filter |
| Book page | every library that lends it (yours first, "through" the consortium when that's where the copy is), live status from the crawler, Libby and OverDrive links, other languages |
| UI | search-as-you-type, URL state, infinite scroll, dark mode, saved list (localStorage) |

## Libraries

**Visitors:** `/libraries` -> type a library, city or zip code (or "Near me") -> "This is mine". Kept in the browser only.

**Admins:** the same page shows an "Index it" button on libraries with their own collection that are not crawled yet, and
Update / Full re-crawl / Remove on indexed ones. These become crawler jobs (`POST /v1/libraries` ... on the crawler, with
`CRAWLER_TOKEN`); each ends with a new index the site picks up by itself. What the crawler indexes on its own (by state, by
kind, within a daily request budget) is configured on the crawler: see its README.

### Who may change the index (authorization)

The site is read-only for everyone: search, browse, similar-to, covers and `GET /api/libraries` need no login.
Anything that changes what is indexed (index / update / re-crawl / remove a library, which the web app passes on to the crawler) is **admin only**. Choosing *your* libraries is not: that is a cookie in the visitor's browser.

* A request from **this machine** is allowed: loopback socket (`127.0.0.1` / `::1`), no proxy headers (`X-Forwarded-For` / `Forwarded` / `X-Real-IP` / `X-Forwarded-Host`), **and a `Host` header of `localhost`, `127.0.0.1` or `[::1]`** (anything else, e.g. an attacker's DNS name rebound to 127.0.0.1, is not trusted as "this machine"). Add more names for loopback use with `ALLOWED_HOSTS=shelf.local,mybox` (comma-separated, with or without port).
* A request from anywhere else needs the **`ADMIN_TOKEN`** (environment variable on the server), sent as `X-Admin-Token: <token>`, `Authorization: Bearer <token>`, or the `shelf_admin` session cookie that the **Unlock** form on `/libraries` sets.
  * The cookie is a **random session id**; the server keeps only its hash with an expiry (30 days, at most 50 sessions, **in memory**: a restart signs everyone out). It never contains the token. "Lock" on `/libraries` (or `POST /api/admin {"logout":true}`) deletes the session server-side, so a copied cookie stops working. httpOnly, SameSite=Strict.
  * **`Secure` is only set when the request really is https**: `ORIGIN` starting with `https://`, or `PROTOCOL_HEADER` configured (e.g. `x-forwarded-proto`) **and the header present and reporting https** (configured but absent = not https). The logout `Set-Cookie` uses the same attributes and the same `Secure` rule as the login one. adapter-node reports `https:` for every request when neither is configured, so the app does not trust it; over plain `http://192.168…` the cookie is therefore set without `Secure` and works. After an unlock the form re-reads `GET /api/admin` and only shows the unlocked state if the server really accepted the cookie.
  * **Failed-token backoff** on every gated endpoint (header, Bearer and the unlock form): per client key, the 4th wrong guess waits 1 s, then 2 s, 4 s … up to 60 s (`429` + `Retry-After`); during the wait even the right token is refused, an idle record expires after 15 min. The key is the socket address, or the forwarded address when `ADDRESS_HEADER` (+ `XFF_DEPTH`) is configured for a trusted proxy. There is no global lockout, and a stale cookie does not count as a failure. A request counts at most one failure however many times its handlers ask (`canAdmin` is memoised per request).
* With **no `ADMIN_TOKEN` configured, only loopback is accepted** (the default).
* Mutations must be same-origin `application/json` (a foreign `Origin` header is refused with 403, `text/plain`/form bodies are refused), in addition to SvelteKit's own form CSRF check. Refused requests answer `403 { needsAuth: true }`; malformed JSON answers 400. `/api/libraries/find` (the public library search) is rate-limited per client (120 / minute). Server errors never show internals to the browser: they go to the server log and the API answers with a short message.
* The `/libraries` page shows a read-only state (disabled buttons plus an unlock form, or a "start the server with ADMIN_TOKEN" note) when you are not authorized.
* **Reverse proxy caveat:** behind nginx/Caddy on the same host the socket address is also loopback. Shelf treats any request carrying `X-Forwarded-For` / `Forwarded` / `X-Real-IP` / `X-Forwarded-Host` as *not* loopback, so make sure your proxy sets one of them (nginx `proxy_set_header X-Forwarded-For $remote_addr;`), and set an `ADMIN_TOKEN` for remote administration. If you expose the port directly, bind `HOST=127.0.0.1` unless you want the site public.

```bash
ADMIN_TOKEN='a-long-random-string' HOST=0.0.0.0 PORT=4173 node build
curl -H 'X-Admin-Token: a-long-random-string' -H 'content-type: application/json' \
     -d '{"action":"update","slug":"kcls"}' http://host:4173/api/libraries
```

## Deploying

Shelf and shelf-crawler run side by side and share one data directory. `deploy/docker-compose.yml` is a complete example
(both services, Caddy network, shared `./data`, tokens in a `.env` file); `Dockerfile` builds this site (Node only).
* The site needs read access to `data/index/` (plus write access to that directory: SQLite readers of a WAL file need the
  `-shm` file), about 300 MB of RAM and no outbound network.
* The crawler needs outbound HTTPS to OverDrive and Open Library, and the disk for `data/` (archive, working index, published
  index, cover cache).
* Static hosting will not work: search runs server-side against SQLite.

## Tests

```bash
npm run check    # no extra deps: every .js parses, every .svelte compiles with zero compiler/a11y warnings
npm run smoke    # end-to-end against a RUNNING server (default http://localhost:4173; BASE=… to change)
npm test         # both
```
`smoke` needs a running crawler too (covers, live availability). It covers page renders, title/author/typo search, filters,
"my libraries" (cookie scope, chips, facets, a consortium member borrowing its consortium's collection, the public library
search), ISBN, similar (limits, no same-work twins), `/like`, author and series pages, covers, and the library authorization
path (relayed / forged-Host / cross-origin / text/plain refusals; with `SMOKE_ADMIN_TOKEN` the token, session-cookie and
backoff checks). Checks that need particular books (Kaguya-sama volumes, two "Cabin Fever" Smiths...) are skipped when the
index doesn't hold them. With `playwright-core` (`PLAYWRIGHT_MODULE=…`, `CHROMIUM=…`) it also checks 375 px overflow, the
generated-cover fallback, combobox ARIA and 24 px targets.

## Layout
`src/lib/server/` db.js (read-only index, schema check, re-open on publish) · search.js (queries, ranking, facets) ·
libraries.js (US libraries, the visitor's cookie, consortia, card chips, library search) · similar.js · browse.js · libs.js
(book detail, live availability, admin) · crawler.js (the crawler API) · covers.js · auth.js — `src/routes/` pages + `api/*`.

## Limitations
* Availability on cards is the last crawl's; the book page asks the crawler for live status (cached there for 5 minutes).
* Facet counts are exact for every browse filter; free-text match sets are capped at 2,500 and flagged "approximate" beyond.
* Work grouping follows the crawler's rules, which keep the web app's old ones and their known mistakes (shelf-crawler
  `docs/contract.md` section 12).
* Ebooks only; OverDrive / Libby only (Hoopla and other platforms are not crawled).
