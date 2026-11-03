# Shelf — recheck of fixes at a3100fc (QA, 2026-11-02, America/Los_Angeles)

Real repo /workspace/library-ebooks/web: HEAD a3100fc, `git status --porcelain` = 0 lines before and after. Real :4173 server (pid 893129) untouched apart from read-only GETs and the smoke suite (whose mutation requests are refusals/validation failures only).
Scratch: `git archive` copy + sqlite-backup DB copy in this directory. Instances on 127.0.0.1:4180 (ADMIN_TOKEN set) and :4181 (no token). Both killed. No library was removed by me.
Note: the scratch copy needed `crawl.py` + `libraries.py` beside it (the real layout has them one level above web/). Without them add fails (see N6).

## Tests
- `npm run check` ok (45 files). `npm run smoke`: :4173 59 pass/0 fail/1 skip (token path); :4181 same; :4180 with SMOKE_ADMIN_TOKEN 63/0/0.
- Semgrep CLI (p/javascript, p/nodejs, p/security-audit, 45 files): 0 findings (same as phase 1).
- axe (wcag2a/2aa/21aa/best-practice) at 1280 and 375 on home, search, like, like-seed, book, author, series, series-detail, libraries, saved, 404: 0 violations.
- scrollWidth == clientWidth at 375/768/1280 on all pages. 2162 cover requests in crawl: 5 non-200 (known m10), each followed by the generated cover.

## Per-finding table
| ID | Verdict | Evidence |
|---|---|---|
| M1 /like typos, suggest | PASS | /like?q= seeds the right book for hobit, educatd, enders game, gone grl, the girl on the trian, harry poter, hobbit tolkein, lord of rings, ISBN-13/10/hyphenated, "1984". Gibberish -> "No confident match" + helper text (shots/like-q7.png). Bad check digit (9780061952840, 0061952843) -> note "not a valid ISBN… closest valid number" + Hobbit candidate (like-q11.png). <9-digit 978 prefix -> generic no-match; >=9 digits lists matches via /api/search. Nits: bad-ISBN note says "Showing ISBN…" but nothing is seeded; "the" seeds Call of the Wild; /api/suggest "tolkein" has no author suggestion and shows a junk "NK3" title first. |
| M2 /series blank covers | PASS | Covers blocked: /series 48 generated SVGs, 0 broken; search 120/120, like 49, author 48, series page 8, book 19 (shots/blocked-*.png). Baseline had 2 broken on /series. |
| M3 375px overflow | PASS | no overflow at 375/768/1280 (baseline 459 at 375). |
| M4 combobox ARIA | PASS | combobox/listbox/option ids, aria-expanded, aria-controls, aria-autocomplete=list, activedescendant after ArrowDown, live-region count; axe clean. |
| M5 Hobbit similar | PARTIAL/PASS | Hobbit top 12: Fellowship, Return of the King, LOTR, Earthsea, A Snake Falls to Earth, Final Empire, Water of the Wondrous Isles, Name of the Wind, Hollow Land, ACOTAR, Rise of Kyoshi, Gunslinger. Latin twin gone; Morris x3 -> x2; Narnia still absent; two weak picks (Snake Falls to Earth, ACOTAR). Dune: Messiah, Chapterhouse, Children, Foundation x3, Hyperion, F451, Gideon, Memory Called Empire, Left Hand of Darkness. Educated: all memoirs. Gone Girl: Verity, None of This Is True… (Project Hail Mary at 9 odd). Cosmos no longer Tyson-first. Niche seeds (7) still return niche items (nlibs 1-3): no popularity-prior regression found. See sim-after.txt, sim-niche.txt. |
| M6 unauthenticated mutations | PASS (with caveats N2-N5) | See "M6 matrix" below. |
| m1 page=3 crash | PASS | /?q=history&page=3 (+libs=all): 0 console errors. |
| m2 limit unbounded | PASS | /api/similar/1?limit= 0->30, -1->1, abc->30, 5->5, 100->100, 100000->100; ~0.11 s. |
| m3 HP series Russian | PASS | defaults to English (8 books), language chips present. |
| m4 verifyKey empty | PASS | smoke + add with ""/number/90-char/../ keys -> 400. |
| m5 /like bad id | PASS | `There is no book “999999999” in the catalog. Search for a title instead.` (HTTP 200); /book|author|series bad ids -> 404. |
| m6 Escape clears input | PASS | value kept, aria-expanded=false. |
| m7 "#0" labels | PASS | no "#0" ("Harry Potter | Cursed Child"). |
| m8 malformed JSON 500 | PASS | malformed/empty -> 400 "Malformed JSON body."; array/null -> 400 "Expected a JSON object." |
| m9 copy | PASS | only "at your library"/"Treat as your library"/"YOUR LIBRARY" on every page; no "library cards", "Tinder", "swipe". |
| m10 404 console noise | NOT FIXED (deliberate) | 5/2162 cover 404s. Acceptable. |
| m11 ISBN-10 check digit | PASS | valid 0061952842 exact; 0061952843 -> repaired w/ hint. |
| m12 cover text contrast | PASS | sampled generated covers legible on light colours (shots/blocked-search.png). Tiny text on /series thumbnails is cosmetic. |
| m13 same-title translations on author page | PARTIAL | Herbert still has 3 "Dune" cards, now with language badges; not grouped (deliberate). |
| m14 contrast | PASS | axe clean. |
| m15 heading order/landmarks | PASS | axe clean. |
| m16 touch targets | PARTIAL | <24px targets at 375: 58/48/105/41/100 -> 26/16/35/15/30. Remaining: stretched card title links (19px, but `::before inset-0` makes whole card the target), home quick-search chips 23px (1px under WCAG 2.5.8), "← Search" 20px. |
| m17 duplicate editions in search | PASS (residual) | same title+author+language collapsed (merged=3 for frankenstein). Distinct authors kept ("the road": McCarthy/London/Grossman; "it": King/Chung; "home"). Translations kept (en/fr/es). Residual: author-spelling variants ("Mary W. Shelley", "Mary Shelly") remain. |

## M6 matrix (curl against scratch, 127.0.0.1 loopback socket)
| Case | Result |
|---|---|
| loopback, no token | passes gate (400 Unknown action) |
| X-Forwarded-For / Forwarded / X-Real-IP / X-Forwarded-Host (even XFF: 127.0.0.1) | 403 needsAuth, not treated as loopback |
| GET /api/libraries/find with XFF, no token | 403 |
| x-admin-token correct / Bearer correct | passes (400) |
| wrong, empty or ?token= query token | 403 |
| no ADMIN_TOKEN configured + any token | 403 "only accepted from the machine running Shelf" |
| cross-origin Origin, Origin: null | 403 |
| text/plain, urlencoded, no content-type | 403 (SvelteKit CSRF "Cross-site POST form submissions are forbidden") |
| unlock: POST /api/admin {token} | 200 + cookie `shelf_admin=…; Max-Age=2592000; Path=/; HttpOnly; Secure; SameSite=Strict`; GET ?token no effect; evil Origin -> 403 |
| unlock rate limit | 8 wrong -> 8x 403 then 429; correct token during lockout is also 429; key is socket address (XFF cannot dodge it) |
| bad JSON / non-object / unknown action / bad add key | 400 |
| token in logs / page HTML / URLs | none (log, /libraries HTML, browser request URLs) |
| compare: sha256 + timingSafeEqual | yes |
| held on unknown slug | 200 {ok:true} (no row created); refresh/remove unknown -> 404 |

## Add-by-name / refresh (scratch DB copy)
- find: tacoma -> Tacoma Public Library (added), "king cty libary" -> KCLS, NYPL -> New York Public Library, "seattle public" -> SPL, "zzzzqq" -> []. Dozens of candidates for "a" and "<script>" are escaped.
- add visdwa (Vashon Island School District, 5 ebooks): queued -> crawling -> merge -> ready, 5 works; refresh visdwa: done in ~10 s (bounded, no large crawl); held toggle works. No large crawl started; no worker left running. Never ran remove against a real library (one `remove` of the non-existent slug "nope-nope" returned 404; a remove job for visdwa was queued by the server itself when my first add failed to spawn, scratch only).

## New findings
| # | Sev | Finding |
|---|---|---|
| N1 | Minor | LOTR series page (/series/73, English filter) lists "Hobbitus Ille" (Latin edition tagged en) and "#1" twice (Fellowship + omnibus). Same Latin book is filtered out of Hobbit similar but not series lists. |
| N2 | **Major** | Unlock cookie is always `Secure`. adapter-node reports `url.protocol = https:` when no ORIGIN/PROTOCOL_HEADER env is set, so `secure: event.url.protocol === 'https:'` is always true. Over plain HTTP from a non-localhost origin (e.g. http://192.168.x.x:4173 — what 0.0.0.0 binding invites) the browser drops the cookie: the form says "unlocked", the UI enables Refresh/Remove, but a reload re-locks and the actions 403. Repro: chromium `--host-resolver-rules="MAP shelf.test 127.0.0.1"` + XFF header, http://shelf.test:4180/libraries -> shots/unlock-http-insecure-origin-2after.png (looks unlocked) vs -3reload.png (locked); cookies [] (script unlock.mjs; results: lockedAfterReload=1, cookies=[] on the shelf.test origin vs cookie stored on 127.0.0.1). Header/Bearer token still works. Fix: set secure from `x-forwarded-proto`/ORIGIN or document HTTPS/ORIGIN+PROTOCOL_HEADER; and have the UI re-check /api/admin after unlock. |
| N3 | Minor (Moderate if exposed) | DNS rebinding: loopback socket + attacker `Host: evil.example:4180` + matching `Origin` passes originGuard and isLoopback, so a web page the user visits can add/refresh/remove libraries on a machine running Shelf. Fix: allowlist Host (localhost/127.0.0.1/[::1] + configured names) for the loopback-trust path. |
| N4 | Minor | Token brute force via header on /api/libraries is not rate-limited (40 wrong guesses in a row, all plain 403s); only the unlock endpoint is limited. Fine with a long random token. |
| N5 | Minor | Unlock limiter keys on socket address: behind a same-host reverse proxy all users share one bucket, so 8 wrong guesses lock the admin out of the unlock form (header token still works). Cookie value is a static sha256 of the token: logout only deletes it in the browser, a stolen cookie works until the token changes. |
| N6 | Minor | When the worker cannot start, the API returns the raw Python traceback tail as the error message ("File …/worker.py … ModuleNotFoundError: No module named 'crawl'") — only seen because the scratch copy lacked ../crawl.py. Also "crawled never" shown for seeded libraries. |
| N7 | Nit | /api/suggest: author typo "tolkein" yields no author suggestion; bad-ISBN note says "Showing" but doesn't seed. |

## Deliberately not fixed — opinions
- Narnia low for Hobbit: acceptable. Similarity is thematic; Earthsea/Name of the Wind/Fellowship are sensible and req 1 does not name Narnia. Two weak picks remain.
- Stretched card title link target: acceptable; the whole card is the click target. Raise the 23px home chips to 24px (trivial).
- m10 404 console noise: acceptable; a generated cover always replaces it.
- Translation grouping beyond same-work filter: acceptable for Soren's use; language badges label editions. Only partial vs req 4 "deduped across editions" for same-title translations (Herbert x3 Dune).

## Per-requirement table
| # | Requirement | Status |
|---|---|---|
| 1 | Similar-to (Dune, Hobbit, Educated + 3+) | PASS (Hobbit has 2 weak picks, Morris x2) |
| 2 | Covers everywhere incl. onerror fallback | PASS (search, like, author, series list, series page, book) |
| 3 | /like fuzzy title/ISBN autocomplete | PASS |
| 4 | Clickable authors, deduped across editions | PASS with the translation caveat (m13) |
| 5 | Series pages in order, browse, search | PASS (N1 Minor on LOTR) |
| 6 | "at your library" copy | PASS |
| 7 | Regression: ISBN-10/13, fuzzy, author, genre/tag, library filter, my cards, add-by-name, refresh | PASS (add/refresh verified on a DB copy; N2 breaks remote unlock over plain HTTP) |
| 8 | No Tinder/swipe | PASS |

## Verification gaps
- Never ran mutation flows against the real server/DB (by instruction). Add/refresh only for a 5-ebook library on a DB copy; large-library refresh not run. Crawl hit the live OverDrive/Libby public API for verification and the 5-book crawl.
- Non-loopback client was simulated (XFF headers; host-resolver mapping), not a real second machine, no real HTTPS/proxy.
- Real build vs scratch build compared by diff of build output (identical apart from hashes/manifest), not byte-identical.
- Charlotte's Web: the catalog search has no E.B. White title in the top results, so that seed wasn't evaluated.
- Web Dev's screenshots in web/screenshots/ not relied on.
- Did not test Retina/touch devices, Safari/Firefox, or screen readers.
