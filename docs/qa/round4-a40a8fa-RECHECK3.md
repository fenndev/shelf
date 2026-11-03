# Shelf — recheck 3 at a40a8fa (4 local commits on 7594864)

Run: Mon Nov 2 2026, ~11:35 PM – 12:10 AM America/Los_Angeles (PST). Scratch copy of a40a8fa in `/workspace/qa/shelf-a40a8fa/repo` (own build, DB copy), servers on 127.0.0.1:4211–4215 (all killed). Real repo, DB, git and :4173 touched read-only (GETs / smoke on scratch only).
Real repo: HEAD `a40a8fa…` before and after. `git status --porcelain` was empty at the end (at the start it showed one untracked `data/books.db.box-store-snap-…`; that file was not mine and is gone now). Real :4173 (pid 940987, started 23:32:12) untouched.

## Verdict
**Sign off, with the residuals recorded as known issues.** None of the 8 requirements is broken. The fixes are real and measured independently: N9 hidden volumes 2,325 → 0, flat-different merged clusters 1,400 → 304, plain-search duplicates 0.1 % (phase 1: 1–3 %; frankenstein 0/96, phase 1 was 7/48). The remaining wrong merges are mostly on series/author pages and in Chinese serialised volumes. They hide an edition or a volume, not a whole work or series. One group (Chinese 上/中/下 and 一…十 volumes) is more than a corner case and should be fixed next (see F1).

## Per-claim table (my own scans, not Web Dev's)
| Claim | Result | Evidence |
|---|---|---|
| N9 sameWork keeps different volume/position/subtitle apart; Kaguya 28/28; 705→0 combos, 2,325→0 hidden | **Confirmed** for Latin numerals/positions; **incomplete for CJK numerals** | Full-catalog audit (every series via seriesBooks, every author via authorBooks, libs=all): 0 series×language combos where cards < distinct numbered positions, 0 hidden volumes. Live :4211 /series/2307 = 28 cards, search "kaguya-sama love is war" = 28. HP 8, Dune 11 in order, LOTR 5 (Hobbit pos 0). Not covered: `volNums` ignores 上/中/下, 一…十, Roman numerals in brackets (F1). |
| N10 first names must agree; 283 pairs → 225 merge, 58 rejected incl. the 8 named | **Confirmed numbers; 8 of the 58 are false rejects** | Re-ran the pair scan on the new DB: 283 old-authorish pairs, 58 rejected, 225 still merge (plus 28 new-only pairs that now merge: accent/hyphen/spacing variants, all correct). The 8 named are all rejected. 0 false merges seen in the 253 merged pairs. |
| N11 twins dropped only for same work / near-identical title; 65→23 | **Confirmed in spirit** (no equivalent metric) | 722 twin folds in the catalog: 514 bundle-into-contained-book (by design), 41 Issue/Volume/Book spelling variants, 167 other. About 6–10 are wrong (No Quarter/Three Quarters, Carl and the Puppies/Sick Puppy, If You Love Books/Cooking, 8 Keys workbook, She/Return of She). Hobbitus Ille folds into The Hobbit; no Hobbitus Ille in series 73. |
| N8 same cookie rule on logout | **Confirmed** | Set-Cookie on logout matches login on :4212 (plain), :4213 (https/HTTPS → `Secure`), :4214 (ORIGIN https → `Secure`). |
| N12 header absent = http | **Confirmed** | :4213 with PROTOCOL_HEADER and no header → no `Secure`; `https`/`HTTPS` → Secure; `http` → no Secure. A comma list (`https, http`) gets a 400 from adapter-node itself (not new, noted). |
| N13 memoised per request | **Confirmed** | Non-loopback client (ADDRESS_HEADER server): API wrong-token GETs give 403,403,403,429 (3 free, 1 per request); 2 page GETs + 2 API calls give 403 then 429, so each page request counted once. 3 free failures, then 429 + Retry-After; fresh IP unaffected. |
| N15 24 px targets | **Confirmed**, 2 inline-link exceptions | 375/1280 sweep: no button/checkbox/chip under 24 px. Only two inline text links are 17 px tall (book-page "SERIES · …" eyebrow, /like "The Lord of the Rings"). Inline links are exempt under WCAG 2.5.8; trivial. |
| Tests: npm test 75/0/1, token path 88/0/0 | **Confirmed 75/0/1.** Token path on my scratch :4212 gave 91/0/0 | Different count, no failures. |

## Quantified residual wrong merges
Method: run every `seriesBooks` and `authorBooks` page (libs=all) through the current code, dedupe clusters by id set, classify clusters whose members' flattened titles differ. Baseline = same pages with key-only grouping (`sameWork` off).
* Unique merged clusters: 5,306 (key-only) → 3,935 (a40a8fa).
* Clusters merging flat-different titles: **1,400 → 304 (−78 %)**. CJK 106 → 19, volume-number 316 → 5, Issue/Volume 15 → 5.
* Of the 304, my read of samples puts **~150–180 as wrong (≈4–5 % of merged clusters)**; counts overlap and are approximate:

| Kind | Clusters | Wrong (est.) | Examples |
|---|---|---|---|
| Plain title + "Title: subtitle" that is a different work | ~139 | ~60 | graphic-novel adaptations (Artemis Fowl ×3, Red Pyramid, Throne of Fire, Ted Dekker ×7), companions/novellas (Hunger Games Movie Companion, American Gods: My Ainsel, Uglies: Shay's Story), box sets (Shatter Me Six-Novel Collection, Fablehaven Complete Series, Binti Complete Trilogy), spin-offs |
| Cross-author merge on series pages (`dedupe` has no author check) | 68 | most | Alien: Covenant / Alien (listed), Tokyo Ghoul [Jack] / Days (listed); part is upstream data (series pages mixing authors) |
| Same position, different tails overlapping >50 % | ~46 | ~35 | Dragon Ball Full Color Saiyan/Freeza Arc, Minecraft Bite-Size Builds, Star Wars Prequel/Original, Noragami, NCLEX-PN/RN, Civil War: Captain America |
| Year-range volumes | 11 | ~6 | Popular Culture ×4 decades, Wendell Berry, Gumball 2016/2017. (Poldark "A Novel of Cornwall, 1810-1811" is a legit merge.) |
| Issue vs Volume at same position | ~5 (+41 twin folds) | ~5 | Doctor Who Year One ×3, Dune: House Atreides (these are mostly the same content; Conde Nast "Journeys / Journeys: Volume II" is wrong) |
| Fold groups across languages (~1,004 unique) | 2 wrong | 2 | Magic: The Gathering Issue 1 (en) vs "… 1" (de), Old Man and the Sea (en) vs "(Chinese)" |
| **Chinese/Japanese ordinal volumes (上/中/下, 一…十)** | **~52 clusters, ~95 hidden volumes** | **all** | see F1; found with a direct DB scan, not visible in the series/author audit |

Pair-level scan of `sameWork` itself (all 401,785 rows, title groups with the same author-ish): 5,693 pairs merged and 25,252 kept apart; 1,098 groups keep some pair apart. All sampled kept-apart pairs were distinct works (Dune: House Atreides/Harkonnen/Corrino issues, Plants vs. Zombies parts, Miles Morales volumes), so over-splitting is not a problem.

### The four named by Web Dev, and the "similar" volume merges you asked about
* Alien: Covenant / Alien, Tokyo Ghoul [Jack] / Days: confirmed still merged (author clusters). No Quarter / Three Quarters: confirmed in twin pass. Chinese 上/下: **confirmed, and wider than described** (F1).
* Latin ordinals are **not** widespread. Direct synthetic test of `sameWork`: "(Part One)/(Part Two)", ": Book One/Two", "(Book 1)/(Book 2)", ": Part 1/2", "Volume I,/II,", "(Volume 1)/(Volume 2)", "(Tome 1)/(Tome 2)", "Les Misérables I/II" all stay apart. These **merge**: "(Volume I)/(Volume II)", "(Vol. I)/(Vol. II)", "[Part I]/[Part II]", "(Part A)/(Part B)", "(2019)/(2020)", "[Jack]/[Days]", and the CJK forms 基督山伯爵（上）/（下）, （一）/（二）, 鹿鼎記（上）/（下）. In the catalog, Latin ordinal pairs merged by sameWork number only 21 (Volume vs Issue, "Book N" vs plain title, Conde Nast Journeys). Nothing like the CJK scale.

## New findings
| # | Sev | Finding |
|---|---|---|
| F1 | **Moderate** | CJK ordinal volumes collapse. `volNums` only knows digits<1000, "vol/book/part… N" and bracketed digits, so （上）/（下）, （一）…（十）, Roman numerals in brackets are invisible. Scan: 295 pairs, 67 title stems, 52 clusters (≈95 volumes hidden in plain search). Live: search "天龙八部" returns 1 card (8+ volumes exist), "射雕英雄传" 1, "书剑恩仇录" 1, "基督山伯爵（上/下）" 1. 鹿鼎记 shows all 10 only because its key is ≤6 chars and skips search dedupe. Fix: treat 上中下/一…十/第N卷部册集/Roman numerals as volume numbers in `volNums`. Affects Chinese-language browsing only. |
| F2 | Minor | "Title" vs "Title: Different-work subtitle" still merges (one side has no tail ⇒ merge). ~60 clusters on series/author pages. Hides graphic-novel adaptations, companions, box sets. Fix idea: with a missing tail, require the other tail to be edition noise (Graphic Novel, Complete…, Movie…) or reject on a deny-list. |
| F3 | Minor | `dedupe` in browse.js has no author check, so series pages merge across authors (68 clusters). Cheap fix: add `sameAuthorish` or compare author_id. |
| F4 | Minor | N10 false rejects (same person, now split): V. E. Schwab/Victoria Schwab (The Near Witch shows twice in search), Frances/Fanny Burney (Evelina), Frances/Fanny Trollope, Rokeya Sakhawat Hossain/Roquia Sakhawat Hussain, Tracy/T. L. Higley, A. K./Alexandra Benedict, T. C./Toni LoTempio, J.D./Jonathan Whitelaw (probable), Carole/C. E. Lawrence (probable). 8 of 58 rejects (~14 %); the other 50 are correct (the 8 named, ~25 Chinese pen names, etc.). Cause: initials rule requires the same number of given names, and no nickname table. |
| F5 | Trivial | Year/bracket words ("[Jack]/[Days]", "(2019)/(2020)") are not treated as differentiators. |
| F6 | Info | `PROTOCOL_HEADER` with `https, http` → 400 from adapter-node. |
| F7 | Info | 17 px inline links (see N15). |

No Critical/Major findings. No regressions found in requirements 1–8.

## Regression and duplicate measurement
* Plain search, 40 head queries × 2 pages (2,818 rows), strict dup (same normalised title+author+lang): **3 rows = 0.1 %** (phase 1: 1–3 %). Loose dup (title prefix + surname + lang): 52 = 1.8 %, which are distinct volumes (Attack on Titan, Naruto, Treasure Island parts). The 3 strict ones are distinct (Sherlock Holmes Missing Years: Japan/Timbuktu; Mack 'n' Me books 4/5; "1984" vs "1984년").
* 'frankenstein': 0 dups in 96 rows (phase 1 7/48; phase 2 3 merged). Author-spelling variants (Mary W. Shelley, Mary Shelly) now merge.
* Real duplicate editions: still merged where `sameWork` agrees (5,693 pairs) and now reappear only where the titles really differ (F4 split authors: ~8 pairs; "1984"/"1984년").
* Author pages (Tolkien, Rowling, Herbert): no duplicate titles; "N duplicate editions merged" notes present.

## Standard sweep (scratch :4211)
* `npm run check` ok (45 files); `npm test` 75 passed / 0 failed / 1 skipped; token-path smoke on :4212 91/0/0.
* Semgrep (p/javascript, p/nodejs, p/security-audit) on repo/src: 0 findings, 0 errors.
* axe at 1280 and 375 on home, search, like, like-seed, book, author, series, series-detail, libraries, saved, 404: 0 violations on all 22.
* Horizontal overflow at 375/768/1280: none.
* Covers blocked (all /covers/** → 404): 0 broken imgs, 0 hidden blank imgs; generated SVG covers on search, /like, author, series page, series list, book.
* Copy: "at your library" 23 hits across 16 pages; 0 "library card(s)/your cards/in your library"; 0 swipe/Tinder.
* /like autocomplete: combobox with listbox, ArrowDown selection, Esc, Enter → /like?book=354; "hobit" → The Hobbit first.
* Similar-to (sim.py): Dune → Messiah, Chapterhouse, Children of Dune, Foundation ×3, Hyperion, F451, Gideon the Ninth, A Memory Called Empire (unchanged vs phase 3). Hobbit → Fellowship, Return of the King, LOTR, Earthsea, Snake Falls to Earth, Final Empire. Educated → 12 memoirs. Also Gone Girl (thrillers), Sapiens (history), Hunger Games (series + Maze Runner).
* ISBN-13, hyphenated and ISBN-10 for Dune each return the book; fuzzy "hobit"/"frankenstien" correct; author mode, genre/tag, library filter (kcls) and default "cards" scope work.

## Requirements 1–8
| # | Requirement | Status |
|---|---|---|
| 1 | Similar-to thematically similar (Dune, Hobbit, Educated + 4 more) | Pass |
| 2 | Cover on every page type, with fallback chain | Pass (blocked-cover test 0 broken) |
| 3 | /like with fuzzy title/ISBN autocomplete | Pass |
| 4 | Clickable authors, deduped across editions | Pass; F4 leaves a few same-person authors split |
| 5 | Series in reading order, browse, search | Pass for English/Latin; F1 hides CJK volumes in search; F2/F3 mis-merge some entries on series pages |
| 6 | "at your library" copy | Pass |
| 7 | Regression (ISBN, fuzzy, author, genre/tag, library, my cards, add library, refresh) | Pass; add-library/refresh not re-run this round (covered by npm test; scratch refresh not exercised) |
| 8 | No swipe/Tinder | Pass |

## Sign-off recommendation
Sign off. Residuals do not block the 8 requirements. They hide an edition or a volume, not a work or series, and the English catalog is clean. The N9 criterion that mattered (series pages hide volumes) is met: 0 hidden volumes in 5,000+ series pages. Do not describe the merging as "fixed everywhere". Accurate wording: Latin-numeral volume merges are fixed; CJK ordinals, subtitle-added edge cases and cross-author series entries remain. Recommended follow-ups in order: F1 (small change in `volNums`), F3 (one-line author check), F4 (initials rule), F2.

## Gaps
* The classification of wrong vs right merges is by my reading of samples (counts approximate, overlapping). The 65→23 N11 figure has no equivalent metric on my side.
* foldLanguages "+N languages" counts (Collins +1, Adichie +3, Hoover +2) were not re-measured.
* Add-library by name and refresh not re-run against scratch this round.
* No real TLS/proxy test (header simulation only), CORS and cross-site SameSite untested, clean() masking code-read only (carried from phase 3).
* Scratch-only helper files in repo/src/lib/server (browse-dbg.js, browse-old.js, util-old.js) are not part of the real repo; Semgrep ran over them too.
* Artifacts: `m17b.txt` (N10 pairs), `ord.json` (ordinal pairs), `tagged.json`, `dup-new.txt`, `ui1.json`, `ui2.json`, `ui3.out`, `semgrep.json`, `sim-a40.txt`, `auth3.py`.
