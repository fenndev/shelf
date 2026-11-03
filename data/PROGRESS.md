# Progress notes (times PST)
- 19:49 Rebuilt DB with slimmer schema (book_tags without type col, fts_book prefix=2, fts_tri title+subtitle only, similar recomputed): 963 MB (was 1,116,651,520). Old DB kept at /workspace/exp/books.db.
- 19:50 Server code must be rebuilt (`npm run build`) to match schema; Belle Isle needs re-adding to new DB.
- 19:55 server restarted OK on new schema (restart.sh). Shrink analysis: non-description data = 646 MB, descriptions+index 262 MB, so <500 MB impossible w/o dropping features. Trying VACUUM on /workspace/exp/v.db
- 19:58 VACUUMed DB swapped in (952 MB), server running. Belle Isle re-added via API OK (3012 works, 629 new). Next: refresh test, curl matrix, screenshots, README, zip.
- 20:05 refresh OK, curl matrix + bench OK on 952 MB DB. Next: screenshots recheck, README, zip.
- 20:10 fixed detail page each_key_duplicate (multiple reserve ids per library); rebuilding
- 20:20 detail page fixed (best edition per lib), README updated; remaining: final rebuild, zip, final bench
- 2026-11-02 (PST) Shelf rework: similar-to rebuilt (embedding engine in `embed` table, 105 MB; embeds new works after merge); series table (normalised, 33k series); author pages; cover table + lazy WebP disk cache (data/covers, cap COVER_CACHE_MB=1536, LRU); exact facets via in-memory CSR (warm at start + every 15 s); `similar` table dropped + VACUUM (DB 1,115,742,208 -> 1,033,093,120 B; original 971 MB, net +62 MB for embeddings/series/covers/facet columns).
- Deployment notes: data/covers must be a writable (disposable) volume; outbound HTTPS to OverDrive CDN and openlibrary.org; sharp native module must match the host arch; CSR facets need ~30 MB RAM + ~1.5 s first build; worker order is merge -> derive.run -> similar.update_missing; `#lib/*` imports are defined in package.json `imports` (no `$lib`). Google Books is NOT used (429s).
