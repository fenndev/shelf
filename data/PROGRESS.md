# Progress notes (times PST)
- 19:49 Rebuilt DB with slimmer schema (book_tags without type col, fts_book prefix=2, fts_tri title+subtitle only, similar recomputed): 963 MB (was 1,116,651,520). Old DB kept at /workspace/exp/books.db.
- 19:50 Server code must be rebuilt (`npm run build`) to match schema; Belle Isle needs re-adding to new DB.
- 19:55 server restarted OK on new schema (restart.sh). Shrink analysis: non-description data = 646 MB, descriptions+index 262 MB, so <500 MB impossible w/o dropping features. Trying VACUUM on /workspace/exp/v.db
- 19:58 VACUUMed DB swapped in (952 MB), server running. Belle Isle re-added via API OK (3012 works, 629 new). Next: refresh test, curl matrix, screenshots, README, zip.
- 20:05 refresh OK, curl matrix + bench OK on 952 MB DB. Next: screenshots recheck, README, zip.
- 20:10 fixed detail page each_key_duplicate (multiple reserve ids per library); rebuilding
- 20:20 detail page fixed (best edition per lib), README updated; remaining: final rebuild, zip, final bench
