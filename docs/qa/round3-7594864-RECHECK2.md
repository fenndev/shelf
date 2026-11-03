# Shelf recheck 2 — HEAD 7594864 (Mon Nov 2, 2026, PST)

HEAD 7594864e624c475ee1b86a0f51d83d963481f7b9, clean tree (0 `git status` lines) before and after. Real repo, DB and :4173 server (pid 914870) were only read (GETs and smoke). All mutations ran on scratch copies on 127.0.0.1 (git-archive copy plus a DB copy, ports 4191-4194, 4200-4204, 4207). Scratch servers are killed.

Evidence is in this directory:
- auth1/2, backoff1-5, unlock-out: auth probes
- smoke-*.txt, npm-check.txt, semgrep.json
- ui1/ui2.json, ui3.out, tgt2.mjs, sim.txt
- m17-pairs.txt, m13-*.json, twin-removed.txt
- scan scripts in repo/ (m17scan, m13scan, serscan, twinscan)

## Per-finding verdicts

| ID | Claim | Verdict | Evidence |
|---|---|---|---|
| N2 | Cookie Secure only on https ORIGIN / PROTOCOL_HEADER=https; unlock verified via GET /api/admin | PASS | Browser repro on `http://shelf.test:4200` (host-resolver MAP, insecure origin): Chrome stores the cookie (HttpOnly, not Secure, SameSite=Strict). The page shows unlocked, `canAdmin` is true, and it survives reload. No token in URL or HTML. ORIGIN=https → Secure. PROTOCOL_HEADER with `https` → Secure, with `http` → not. A spoofed X-Forwarded-Proto without config → not Secure. |
| N3 | Loopback trusted only without proxy headers and Host localhost / 127.0.0.1 / [::1] / ALLOWED_HOSTS | PASS | Host matrix: `localhost`, `localhost:4200`, `LOCALHOST:4200`, `127.0.0.1`, `[::1]` and `[::1]:port` are loopback. `localhost.`, `127.0.0.1.evil.com`, `localhost.evil.com`, `127.1`, `2130706433`, `[::ffff:127.0.0.1]`, `0.0.0.0`, `localhost,evil.com` and `*` are not. Each of X-Forwarded-For, Forwarded, X-Real-IP and X-Forwarded-Host turns loopback off. Malformed Hosts are 400 from node. A real IPv6 socket (HOST=::1) works. ALLOWED_HOSTS: port ignored, case-insensitive, empty entries ignored, `*` is literal (no wildcard). |
| N4 | Unified exponential backoff, 429 + Retry-After, all gated endpoints | PASS | 3 free wrong guesses, then 429 with Retry-After 1, 2, 4, 8, 16, 32, 60, 60. It applies to the X-Admin-Token header, Bearer and the unlock form. Even the right token gets 429 during the wait. It is released after the wait, and a correct token clears the record. Idle reset after 15 min (code). |
| N5 | Limiter keyed by socket unless ADDRESS_HEADER/XFF_DEPTH; random hashed server sessions; logout; Lock button | PASS (with caveats below) | Session id = 256-bit random hex, stored as sha256 in memory, 30-day expiry, cap 50 (52 logins → first 2 invalid). Cookie `HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000`. Forged cookie, cookie=token and cookie=sha256(token) are rejected. Logout kills the session server-side (replayed cookie → 403, others stay valid). "Lock this browser" works and persists across reload. With ADDRESS_HEADER=x-forwarded-for, keys are per forwarded IP, and a spoofed leftmost XFF is ignored. |
| N1 | Series lists drop same-work twins | PASS (see N10, N11) | /series/73 has 5 entries (Hobbit pos 0, Fellowship, Two Towers, Return, the omnibus) and no "Hobbitus Ille". The Hobbit similar-to list contains no Latin edition (M5 unchanged). |
| N6 | No tracebacks; 422 for refusals; "crawled during the initial import" | PASS | Bad key → 422 `{"message":"key '…' not found on OverDrive: HTTP 404"}`. A stubbed Python ImportError → generic 500 ("background worker could not run this job. Details are in the server log"), with the traceback only in the server log. /libraries shows "crawled during the initial import" ×5 and no "crawled never" or Traceback. |
| N7 | Typo-tolerant author suggest; ISBN note wording | PASS | `tolkein`, `tolken`, `herbet`, `j k rowlng`, `stephen kng`, `brandon sanderon`, `agatha cristie` all resolve. "No book with ISBN … in the indexed libraries." for a valid ISBN not indexed. Bad check digit → "not a valid ISBN (the check digit is wrong). The closest valid number is …". Dune ISBN-10/13 find Dune. Note: "tolkein hobbit" gives books but no author chip. |
| m16 | Chips 25px, back links 28px | PASS | Chips measure 26px tall (25 claimed; ≥24 AA). Back links are 28px. Nothing interactive other than inline text links is under 24px at 375 (the series line on the book page is 17px, which is inline). |
| m13 | Author pages fold other-language editions into one card with "+N languages" | PASS (limited to same title) | Collins (+1 language), Adichie Americanah (+3 languages), Hoover (+2), King, Brown. The `?lang=fr` filter still lists the French editions. It only folds identical title keys: Rowling's "Harry Potter y la piedra filosofal" and "…à l'École des Sorciers" stay separate cards. The catalog has 956 cross-language folds (646 authors); samples were translations, no false friends seen. |
| m17 | Author-spelling variants merge in dedupe | PARTIAL → N9 | 283 distinct author pairs merge. Most are right (Dostoevsky/Dostoyevsky, L.M./Lucy Maud Montgomery, Octavia Butler/Octavia E. Butler, Mary Shelley/Mary W. Shelley). About 12-15 are distinct people, e.g. Mandy Smith / Michael Smith. |
| M5 | Unchanged | PASS | The Hobbit's Latin edition is still excluded from similar-to (Hobbit top 12 has no Hobbitus Ille). It is still findable by search, which is intended. |
| Tests | `npm test` 62/0/1 on :4173; token path 74/0/0 | PASS | I reproduced both: 62/0/1 on :4173 and my scratch :4191, 74/0/0 on scratch :4200 (:4190 is a Fetch "bad port", not a product bug). `npm run check`: "ok — 45 files checked". Semgrep (javascript, nodejs, security-audit): 0 findings. |

## Probes

- **Loopback lockout / DoS.**
  - A loopback user (Host localhost, no proxy header) is never rate-limited. Wrong tokens never block it, and it is never blocked during someone else's backoff.
  - A valid session cookie bypasses the backoff.
  - A garbage cookie, an empty X-Admin-Token header, or no token at all does not count as a failure. An empty unlock token does count (3 free, then 429).
  - **Attack on the token path.** Without ADDRESS_HEADER, the key is the socket address. Behind a same-host reverse proxy, every client shares 127.0.0.1. I demonstrated this: an attacker's 4 wrong guesses made a legit remote admin using the right token (header, Bearer or unlock form) get 429. The cap is 60 s per window, and it can be sustained at about 1 request/min until the record is idle for 15 min. A cookie-session admin and a loopback admin are unaffected. It is documented in the README. **Severity Minor / by design.** Setting ADDRESS_HEADER fixes it.
  - A spoofed leftmost XFF is ignored. Rotating the rightmost value gives an attacker a fresh key only if it can talk to the port directly (trusted-proxy assumption).
- **Host with port / IPv6.** `localhost:4200`, `127.0.0.1:4200`, `[::1]:4200` are accepted. A trailing dot is rejected (fail-closed, fine). A real ::1 socket works.
- **Restart.** Sessions are in memory, so a restart logs everyone out (verified; the UI shows locked and the README documents it). Acceptable for a single-admin app.
- **Logout.** Server-side invalidation is verified. Logout with no cookie or a bogus one returns 200.
- **CSRF.** Cross-origin Origin → 403 on unlock, logout and `/api/libraries`, and a cross-origin logout did not revoke the session. text/plain and form encodings → 403. `Origin: null` → 403. No Origin header with JSON is accepted, which is non-browser only. The Origin check compares host only, so an https Origin on the same host is accepted. This is fine because the cookie is SameSite=Strict.
- **ALLOWED_HOSTS parsing.** `"shelf.test:4192, ,*,LocalHost,[::1]"` parses cleanly (see N3 above). No weirdness found.
- **Add / refresh (req 7, scratch :4191 DB copy).** Adding `visdwa` → ready, 5 ebooks. Refresh → "5 ebooks merged (0 new works, 5 already in catalogue)", bounded. `remove` was never run.

## New findings

| # | Severity | Finding |
|---|---|---|
| **N9** | **Major** | **Multi-volume series and authors collapse to one card.** Pre-existing: `dedupe()` in browse.js and search.js keys on `titleKey(title)|lang`, and `titleKey` strips everything after a colon. Every "Series: Subtitle, Volume N" title therefore becomes one entry. Reproduced on the real :4173, and identical on my scratch copy: **/series/2307 Kaguya-sama: Love Is War shows 1 of 28 volumes** (search "kaguya-sama love is war" returns 1 result, "27 merged"). Noragami 1 of 27, Nisekoi 1 of 25, Mecha-Ude 1 of 4 (also its author page), Kakushigoto 1 of 3, Case File Compendium 1 of 6, Failure Frame 1 of 10, Persona Q 1 of 4, Pokémon Adventures 5 of 63 on its series page. A catalog scan finds **705 series×language combos** where cards < numbered volumes (about 2,300 hidden volumes), and 1,283 same-author same-language title-key groups. This hurts req 5 (reading order) and req 7 (search/author). Fix: include `series_pos` (when non-null) or the full normalised title in the dedupe key. Strip the subtitle only when the full titles are otherwise equal, or when the collision has different `series_pos`. |
| **N10** | Minor | **m17 merges distinct authors with the same title.** The `sameAuthorish` rule needs the same first initial plus a surname of ≥5 letters within Damerau distance 1. Identical surnames with different first names therefore merge. Confirmed on the live search: "cabin fever" shows Mandy Smith and Karen Rose Smith, while Michael Smith's "Cabin Fever" (id 226431) is dropped. Other wrong merges: Skye Warren/Susan May Warren ("Heiress"), Cari Hunter/C. C. Hunter, Julie Miller/John Jackson Miller ("Takedown"), Roy Thomas/Richard Thomas, Joan Johnston/J.A. Johnstone ("Loner"), Catherine/Charlotte Stein, Andrew D./Alan Kaufman. Also about 60 pairs of anonymous pinyin pseudonyms under the generic title "中国经典名著". Only same-title collisions are affected, and it is rare (~12-15 real mismatches of 283). Fix: when both first names are full words, require equal, an initial match, or distance ≤1. |
| N11 | Minor | **The N1 twin-drop also removes some distinct volumes.** Scanning every series gave 65 removals. Most are right (Hobbitus Ille, bundles/box sets, "Nick and Tesla's…" variants, Squirreled Away 6-pack). About 25 are distinct books that share a duplicated `series_pos` + author. Examples: NatGeo Kids Readers (several titles at pos 1), Naruto's Story: Family Day, Small Magics/Magic Slays, Pride Unleashed/Pride's Pursuit, The Dragon Who Loved Me/A Tale of Two Dragons, Noble Satyr/Satyr's Son, DK Super Readers Superman/Ahsoka. List in twin-removed.txt. |
| N8 | Nit | The logout/lock deletion `Set-Cookie` is `Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax`. Over plain-HTTP non-localhost origins (LAN) the browser ignores it, so the stale cookie stays. Harmless, since the server session is revoked and `canAdmin` is false. Fix: reuse the same Secure logic as login. |
| N12 | Nit | With PROTOCOL_HEADER set and the header absent (a direct LAN hit on a proxied deployment), adapter-node reports https, so the cookie is marked Secure and the browser drops it over HTTP. |
| N13 | Nit | A page GET (e.g. /libraries) with a wrong header token counts 2 failures (canAdmin is called twice). |
| N14 | Info | A proxy that sets only X-Forwarded-Proto/Host (no XFF) looks like loopback (documented: the proxy must send XFF). With ADDRESS_HEADER set and no such header, `getClientAddress` fails, so direct local admin loses access (403). |
| N15 | Nit | The few remaining sub-24px targets: 13px native checkboxes inside filter labels and /libraries, desktop "Show N more" buttons (16px tall), "Read more" (20px). |

## Standard sweep (scratch :4191, 7594864)

- `npm run check` ok. Semgrep 0 findings. Smoke 62/0/1 (:4173 and :4191) and 74/0/0 (token).
- axe at 1280 and 375 across 11 pages (home, search, like, like-seed, book, author, series, series-detail, libraries, saved, 404): **0 violations on all 22 runs**.
- No horizontal overflow at 375, 768 or 1280 (28 page/width combos).
- Covers blocked (`/covers/**` 404): zero broken images. Generated SVG covers are on search (120), like (49), author (48), series page (8), series list (48) and book (19).
- Copy: "at your library" on every page. No "library card(s)" and no swipe/Tinder text anywhere.
- /like: autocomplete works (typing "hobit" lists The Hobbit first, ArrowDown/Enter selects it, and `Enter` with no highlight gives "Best match for 'hobit'" = The Hobbit).
- Similar-to, top results:
  - Dune: Messiah, Chapterhouse, Children of Dune, then Foundation ×3, Hyperion, F451, Gideon the Ninth, Memory Called Empire.
  - Hobbit: Fellowship, Return, LOTR, Earthsea, A Snake Falls to Earth, Final Empire, … (same as the earlier baseline).
  - Educated: all memoirs and biography.
  - Gone Girl: thrillers (Verity, Coben, Jewell). Sapiens: History. Hunger Games: Catching Fire, Ballad, Dashner. Pride and Prejudice: Austen and classics.
- Series reading order is correct for HP (#1–7, Cursed Child unnumbered), Dune (#1–8 then the unnumbered Road to Dune) and LOTR.

## Requirements 1–8

| # | Requirement | Status |
|---|---|---|
| 1 | Similar-to | PASS |
| 2 | Covers everywhere (chain and onerror) | PASS |
| 3 | /like page with fuzzy autocomplete | PASS |
| 4 | Clickable authors, deduped | PASS, but see N10 and N9 on author pages |
| 5 | Series pages in reading order, browse and search | **PARTIAL**: fine for classic series, but N9 collapses multi-volume manga/light-novel series ("Title: Subtitle, Volume N") |
| 6 | "at your library" copy | PASS |
| 7 | Regression (ISBN, fuzzy, author, filters, add/refresh) | PASS, except N9 (search merges same-prefix volumes) |
| 8 | No swipe mode | PASS |

## Gaps

- No real TLS or reverse-proxy test (shelf.test over HTTP and header injection were simulated).
- The `clean()` masking of worker tracebacks in job notes was code-read only.
- CORS headers on `/api/admin` were not checked, and SameSite=Strict was not tested across sites in a browser.
- The libraries `+page.svelte`, smoke.mjs and README diffs were only skimmed (README auth section read).
- The m13 and N11 scans were simulated against the DB with the same functions, not through the server.
