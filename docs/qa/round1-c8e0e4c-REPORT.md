# Shelf QA report — HEAD c8e0e4cf5c6e9ed0074222c47b6dfaf905a29986

- Reviewed: /workspace/library-ebooks/web (local git, tree clean, HEAD == c8e0e4c, no dirty files) running at http://localhost:4173
- Run: 2026-11-02, about 19:00–22:15 America/Los_Angeles (PST)
- Mode: strictly read-only. The repo, git state, DB and running server were not modified. All scratch files are in /workspace/qa/shelf-c8e0e4c/ (scripts *.mjs/*.py, raw JSON *.json, sim*.txt, shots/).
- Tools: playwright-core + system Chrome (installed only under /workspace/qa), axe-core, curl/python urllib, Semgrep (MCP and CLI).
- Screenshots are in /workspace/qa/shelf-c8e0e4c/shots/ (referred to below as `shots/…`).

## Totals
| Severity | Confirmed bugs | Suggestions |
|---|---|---|
| Blocker | 0 | – |
| Major | 6 (M1–M6) | – |
| Minor | 17 (m1–m17) | 7 (S1–S7) |

## Requirement pass/fail

| # | Requirement | Result | Notes |
|---|---|---|---|
| 1 | Similar-to is thematically similar | **PASS with caveat** | Dune and Educated good; Hobbit weak (M5). 7 seeds judged, see §1. |
| 2 | Every book shows a cover (chain + onerror) | **FAIL** | Search, similar, author, series detail and book pages: 0 blank or broken, and onerror works. /series browse list: blank cover on a failed image (M2). |
| 3 | /like page with fuzzy title/ISBN autocomplete | **FAIL (partial)** | The page works for correct input. Typos give wrong or confident-but-wrong seeds (M1) and the combobox ARIA is broken (M4). |
| 4 | Clickable authors → author pages, deduped across editions | **PASS** | Dedupe by title+language works (merged counts shown). Translations/same-title different-language entries are separate by design (m13, S3). |
| 5 | Series pages in reading order; series browse + search | **PASS with minor** | Order correct for Dune, LOTR and HP. Default language on "all libraries" HP is Russian (m3). Blank covers on the browse list are under req 2. |
| 6 | Copy says "at your library", no "library cards" | **PASS (strict) / partial (consistency)** | Zero "library card(s)" strings in source and in 11 rendered pages. Variants "My library", "my libraries", "your libraries" remain (m9). |
| 7 | Regression: ISBN-10/13, fuzzy title, author, genre/tag, library filter/my cards, add-library, refresh | **PASS at API/UI-read level** | Add/refresh/remove were NOT executed (gap G1). Find-by-name was exercised live. |
| 8 | No "Tinder for Books" swipe mode | **PASS** | No swipe, tinder or deck UI or strings in source or rendered pages. |

## Major findings

### M1 — /like and suggest: typo and partial-input handling is weak, and the wrong seed is picked silently (req 3)
- Repro (all at /like?q=…, or typed into the picker and Enter):
  - `hobit` → seed becomes **Obit**, not The Hobbit (`shots/like-enter-hobit-wrongseed.png`; the dropdown lists Obit above The Hobbit, `shots/like-autocomplete-arrowdown.png`, `shots/like-autocomplete-hobit.png`). Plain search for `hobit` also ranks Obit first, with The Hobbit second.
  - Similar misses with `educatd`, `enders game`, `gone grl`, `the girl on the trian` (see sug.txt for the raw suggest outputs).
  - Gibberish gets a confident "best match" instead of a "no match" state. /api/suggest is noticeably weaker than /api/search for the same query.
  - Partial or near-miss ISBN: `9780061952846` (bad check digit) → 0 results, no fallback. `9780061952` (10 digits, a prefix of a real ISBN) → 0 results, treated as an ISBN-10. `006195284` (9 digits) → junk fuzzy hits ("2061", "Journals"). ISBN-10 check digit is not validated (m11).
  - ISBN-10/13 exact lookups work: 9780061952845, 978-0-06-195284-5, 0061952842, 0-06-195284-2 and `isbn:` all resolve to The Hobbit.
- Expected: a typo like "hobit" should offer The Hobbit first (exact/prefix/edit-distance 1 ahead of trigram junk), and low-confidence input should show "did you mean" or a pick list rather than auto-seeding.
- Suspect: src/routes/like/+page.server.js (`suggest(q,1)` top result becomes the seed, `guessed` flag), src/lib/server/search.js suggest ranking, src/lib/BookPicker.svelte (Enter with nothing highlighted).

### M2 — /series browse list shows a blank cover when an image fails (req 2)
- Repro: open /series (any page), block or 404 `/covers/*` (`shots/blocked-serieslist.png`: 48/48 images hidden, 0 SVG fallbacks, blank slots). Without blocking, the live crawl hit 2 of 96 browse covers that 404 (`/covers/2918-s.webp`, `/covers/20837-s.webp`), and both rendered as blank squares. By contrast, search, similar, author, series detail and book pages swap in the generated SVG cover (`shots/blocked-{search,like,author,seriespage,book}.png`: 0 broken everywhere).
- Expected: the same generated-cover fallback as every other page.
- Suspect: src/routes/series/+page.svelte:37 (a raw `<img>` whose onerror sets `visibility='hidden'`, instead of the shared `Cover.svelte`).

### M3 — Horizontal overflow at 375px on every page (responsive)
- Repro: viewport 375×812 on /, /?q=dune, /like, /book/354, /author/212, /series, /series/145, /libraries (`shots/r375-*.png`, e.g. `shots/r375-like.png`). The nav and header exceed the viewport, so the page scrolls sideways. 768 and 1280 are fine.
- Expected: no horizontal scroll at 375px (wrap or collapse the nav).
- Suspect: src/routes/+layout.svelte (header/nav row, around line 15).

### M4 — Autocomplete combobox ARIA is broken (accessibility, req 3)
- Repro: /like, axe-core reports `aria-valid-attr-value` (critical): `aria-controls="pick"` points at no element. Also missing: `aria-activedescendant`, `aria-autocomplete`, option ids and a listbox label. A screen reader gets no feedback when ArrowDown moves the highlight. Data: ui1.json (`activedesc`, `ariaAutocomplete`, `listboxHasLabel`), ui2.json (axe).
- Expected: the WAI-ARIA combobox pattern.
- Suspect: src/lib/BookPicker.svelte (the same pattern is probably in src/lib/SearchBox.svelte).

### M5 — The Hobbit similar-to: off-target and a Latin edition at #2 (req 1; known weakness (a), confirmed and quantified)
- Repro: /api/similar/354?limit=60&libs=all (or the book page "Similar" shelf). Top 10:
  1 Return of the King, **2 Hobbitus Ille (Latin edition)**, 3 Fellowship, 4 The Water of the Wondrous Isles (W. Morris), 5 Silmarillion, 6 The Hollow Land (Morris), 7 The Crater (J. F. Cooper), 8 Psyche (L. Couperus), 9 The Wood Beyond the World (Morris), 10 Journeys of the Catechist (A. D. Foster).
  - 5 of the top 10 are obscure public-domain fantasy (Morris x3, Cooper, Couperus). None of Narnia, Eragon, The Name of the Wind, Mistborn, The Way of Kings or A Game of Thrones appears in the top 60, although all are in the catalog (search finds them).
  - Same output with scope=cards and scope=all, because the held libraries cover almost everything. The scope filter itself is honoured: 48/48 results are in the selected library for 15 seed/scope combos.
- Expected: popular, modern epic fantasy and Tolkien-adjacent titles; same-work translations shouldn't take a top-3 slot.
- Suspect: src/lib/server/similar.js ~L160–205 (rerank, with no popularity prior or language/edition filter). The seed dedupe is by titleKey only.

### M6 — Mutating endpoints are unauthenticated while the server binds 0.0.0.0 (security)
- Repro (code read plus a harmless probe, no write executed): `package.json` start script is `HOST=0.0.0.0 PORT=… node build`. POST /api/libraries accepts action add/refresh/remove/held with no auth. `remove` deletes indexed data, and add/refresh spawn the Python crawler (`execFile`, up to 120 s each). Probe with an unknown action: `application/json` with a cross-origin `Origin:` header → 400 (the request reaches the handler); `text/plain` cross-origin → 403 (SvelteKit's form-type CSRF check). Browsers need a CORS preflight for JSON, and none is answered, so drive-by CSRF is unlikely. Anyone who can reach the port can still wipe or reindex libraries.
- Expected: auth, or a localhost-only bind, or at least an admin token on the mutating routes.
- Suspect: src/routes/api/libraries/+server.js (POST), src/lib/server/libs.js:137 (execFile).

## Minor findings (confirmed bugs)

| id | Title | Req | Repro | Actual vs expected | Suspect |
|---|---|---|---|---|---|
| m1 | /?q=…&page=3 crashes with a duplicate-key error | 7 | Load /?q=history&page=3 (`shots/s-history.png`). Console: `each_key_duplicate`. | Infinite scroll starts pageNo at 1 and appends the page-N slice again, so the keyed `{#each}` sees duplicate ids; the page breaks. Expected: start at the URL's page, or de-dupe by id. | src/routes/+page.svelte:20, 29–45, 147 |
| m2 | /api/similar has an unbounded `limit` | – | /api/similar/354?limit=100000 → ~49 MB response, ~7.2 s. better-sqlite3 is synchronous, so this blocks the Node thread for every user. | Expected: clamp (e.g. ≤60). | src/routes/api/similar/[id]/+server.js:5 |
| m3 | Series page default language is Russian for the Harry Potter series with libs=all | 5 | /series/<HP id> (`shots/series-hp-russian.png`; ui4.mjs). The default is "most frequent language by row count" and picks Russian over English. | Expected: prefer the user's language or English, or show an all-languages default. | src/lib/server/browse.js:72–76 |
| m4 | `verifyKey` with an empty key returns ok:true | 7 | GET /api/libraries/verify?key= → `ok:true`. | Expected: ok:false. | src/lib/server/libs.js:120 |
| m5 | /like with an invalid or unknown book id renders an empty page with no message | 3 | /like?book=99999999 | Expected: a "book not found" message. | src/routes/like/+page.server.js, +page.svelte |
| m6 | Escape in the /like picker clears the typed text | 3 | Type "hob", Escape (ui2.json `esc`). | Expected: Escape closes the list only. | src/lib/BookPicker.svelte |
| m7 | Series labels like "#0" and "View from the Mirror #1" shown raw | 5 | /like results (`shots/blocked-like.png`), The Hobbit shown as pos 0. | Cosmetic: "#0" for prequels. | src/lib/BookCard.svelte (series label) |
| m8 | Malformed JSON to POST /api/libraries returns 500 "Internal Error" | 7 | `curl -X POST -H 'content-type: application/json' -d '{bad'` | Expected: 400. `request.json()` is outside the try. | src/routes/api/libraries/+server.js:5 |
| m9 | Copy is inconsistent: "My library", "my libraries", "your libraries", "at your library(ies)" | 6 | Rendered grep (ui1.json `copy`): "My library" in the filter chip and `my library` stamp; "This is one of my libraries" on /libraries. No "library cards" strings anywhere. | Expected: one phrasing. | src/lib/Filters.svelte:49; src/routes/libraries/+page.svelte:71,83,86; src/lib/client.js:32; src/routes/+page.svelte:77; src/routes/+layout.svelte:15 |
| m10 | The 404 on `/covers/<id>-s.webp` for books with no cover logs a console error and a failed request | 2 | Crawl of 1,884 cover requests: 5 were 404 (0.27%), all on books with no cover, all swapped to a generated cover except the /series list (M2). | Expected: not a bug in itself (by design: 14-day negative cache), but it shows as a "4xx image request" and as console noise. A 200 placeholder would avoid both. | src/lib/server/covers.js `serve()` |
| m11 | ISBN-10 check digit is not validated | 7 | `9780061952846` is accepted as an ISBN-shaped query and returns 0 results with no hint. | Expected: a "check the ISBN" message or a fuzzy fallback. | src/lib/server/search.js ISBN regex |
| m12 | Generated cover text is illegible on light cover colours | 2 | /like Hobbit results: "Harriet Hume", "To Green Angel Tower, Volume 2" are white text on near-white (`shots/blocked-like.png`). | Expected: pick text colour from the background luminance. | src/lib/Cover.svelte |
| m13 | Identical-title translations look like duplicates on author pages | 4 | /author/388 (Herbert, `shots/author-herbert.png`): three "Dune" cards (en/es/fr) with no language badge. | By design (dedupe key = title + lang) but visually reads as a dedupe failure. | src/lib/server/browse.js:1–2,12 |
| m14 | Contrast failures (axe `color-contrast`, serious) | a11y | Home: 64 nodes, search: 30, e.g. #707c7a on #f8f0dd = 3.81:1 in the `opacity-60` chip counts; book page: #be765c on #f2e7cd = 2.87:1 and #b07a10 on #f8f0dd = 3.28:1. | Expected: ≥4.5:1. | chip count `opacity-60`, `.text-star` |
| m15 | Heading-order, missing h1 on search, duplicate landmarks | a11y | axe: `heading-order` on home, like-seed, author, series-detail (h3 after h2/none); `page-has-heading-one` on search; `landmark-unique` on book and author pages. | Expected: fix levels, add an h1 (can be sr-only), label the landmarks. | src/routes/+page.svelte; BookCard h3; book/author pages |
| m16 | Small touch targets and a doubled focus ring | a11y | 375px (`shots/r375-*.png`, ui2.json `resp`): several controls < 44 px; inputs show both an outline and a ring. | Expected: ≥ 24 px at minimum (WCAG 2.2), ideally 44. | Filters.svelte, nav, `.field` |
| m17 | Duplicate editions in plain search heads (known weakness (b), confirmed) | 7 | Edition duplicates are 1–3% of results overall, but concentrated in head queries: e.g. `frankenstein` has 7 duplicates in the first 48 results. | Expected: dedupe like author/series pages. | src/lib/server/search.js (no title+lang collapse) |

Also confirmed (not bugs, by design or inherent): **facet approximation (known weakness (c))**. Free-text facets are built from the top 2,500 matches, and the filter, sort and totals all act on that pool above 2,500 results (year-slice sums ≈ unsplit totals). The UI warns about this (src/lib/Filters.svelte:69), but the true match count behind the cap could not be measured (G4).

## Suggestions (not bugs)
- S1: Fix M1 with a typo-tolerant ranker (edit distance first) plus a visible "Did you mean …" and a no-match state.
- S2: Add a popularity prior and a same-work/translation filter to similar (M5).
- S3: Merge or group translations on author pages (a language chip, or "also in es, fr").
- S4: Collapse editions in plain search (m17), and show "N editions".
- S5: Use the shared `Cover.svelte` everywhere (M2) and add a Playwright test for the onerror path.
- S6: Add a `check` script (svelte-check) and a minimal test suite. Neither exists today (G3).
- S7: Add an admin token plus rate limit on /api/libraries and /api/libraries/find (each find triggers up to 5–6 outbound verification calls).

## Per-requirement detail

1. **Similar-to.** Seeds judged (top 12 recorded in sim1–4.txt; every seed run at scope cards and all): Dune, The Hobbit, Educated, plus 4 more (sim2–4.txt). Dune: Dune Messiah, Chapterhouse, Children of Dune, then Foundation novels, Paul of Dune, Left Hand of Darkness. Good, with some loose picks (A Voyage to Arcturus). Educated: all memoirs (The Woman in Me, Class, Between the World and Me…), good. Hobbit: M5.
2. **Covers.** 1,884 cover requests across ~30 page loads: 5 returned 404 (books with no cover), 2 `naturalWidth==0` (both on /series browse, M2). Blocked-/covers test: search 120/120, like 49/49, author 48/48, series page 8/8 and book 19/19 swap to the generated SVG (`data-testid=generated-cover`); /series browse shows 0 of 48.
3. **/like.** Page loads, seeds from `?book=` and `?q=`, shows results, and the keyboard works (ArrowDown/Enter). Defects: M1, M4, m5, m6.
4. **Authors.** Author links work everywhere. Tolkien: 58 books, 0 duplicate titles; Rowling: 83 books, "3 duplicate editions merged". Herbert: 3 "Dune" cards by language only (m13).
5. **Series.** Dune, LOTR and HP pages are in reading order. The series index (658 pages) paginates, and series search works. m3, m7.
6. **Copy.** See m9.
7. **Regression.** ISBN-10/13 (dashed or plain, `isbn:` prefix) OK. Fuzzy title OK (M1 aside). Author mode (`in=author`) OK. The `genre=26` filter returns 30 results and `tag=361` returns 19, matching the facet counts. The author filter gives 17 for hobbit by Tolkien. The library filter (spl/kcls/pcls/tpl/cards/all/avail) behaves sensibly. Sort (popular/newest/oldest/title) OK. Add-library-by-name `find` was tested live: "tacoma" → Tacoma Public Library; the typo "king cty libary" → KCLS; "NYPL" → New York Public Library; nonsense → empty list; verified ebook counts shown. Add/refresh/remove were not executed (G1).
8. **Tinder.** None.

## Security review
- Semgrep (MCP `semgrep_scan` over 41 files in src/ and the CLI with p/javascript, p/nodejs, p/security-audit, 90 rules on 43 files): **0 findings**. Svelte files may not be fully covered by those rulesets (G2).
- Manual:
  - SQL injection: `q`, `author`, `tag`, `libs`, `limit`, `page`, ids. Parameterised queries throughout, and `'`, `"; DROP`, FTS operators and very long input gave normal 200/400, no 500.
  - XSS: no `{@html}` usage anywhere in src; script payloads in `q` are rendered escaped.
  - Cover route traversal: the route regex is `^(\d+)(-s)?\.webp$`, and `/covers/../x`, `%2e%2e` and non-numeric names return 404.
  - SSRF: outbound fetches use fixed hosts (OverDrive/Thunder, covers.openlibrary.org). The cover URL comes from DB data, and `libs.js` encodes the key with `encodeURIComponent` in verify but interpolates `l.key` (DB value) in live availability. Low risk.
  - Open redirect: no redirect() or Location sinks found.
  - M6 and m8 above.
  - Response headers: HTML is `no-store`, covers are `immutable, max-age=1y`. There is no CSP or other security header (hooks.server.js sets none): a suggestion.

## Verification gaps
- G1: **Add-library, refresh and remove were not executed**, as instructed (they write the DB and trigger crawls). Their code and UI were read (src/routes/libraries/+page.svelte, api/libraries/+server.js, libs.js) and a screenshot was taken (`shots/libraries.png`). The jobs table already shows the developer's earlier runs (visdwa add/refresh/remove finished 2026-11-02 ~21:45–21:47 PST; belleislepl add/refresh ~19:53–19:55 PST). Those are not mine and not re-verified. The `find` endpoint makes read-only outbound calls to the public Libby API.
- G2: Semgrep coverage of `.svelte` files is limited (the MCP lists mostly `.js` and basenames).
- G3: `npm run check` and tests could not be run: package.json has no `check` or `test` script (only dev, build, start, db:build, lib:add) and there is no tests directory. A build or `svelte-kit sync` would write into the repo (.svelte-kit/build), so it was skipped.
- G4: The DB-wide true match count behind the 2,500 facet cap is not measurable from outside.
- G5: Real OverDrive / Open Library cover fetching was not exercised. The onerror test used a mocked 404 on `/covers/*`. I did not probe uncached cover ids in bulk, because each one triggers a server fetch plus a DB cache write and OL rate-limit use.
- G6: Normal browsing triggers the app's own lazy cover-cache writes (cover table, webp files) and some touch-time updates. This is inherent to the app, not a QA write action. Playwright and axe were installed only under /workspace/qa/shelf-c8e0e4c.
- G7: `contrast.mjs` failed (axe needs `browser.newContext()`), so its output is unused. The contrast data comes from ui2.json (axe at 1280 and 375).
- G8: Screen-reader behaviour (real AT) and non-Chrome browsers were not tested.
