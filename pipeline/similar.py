#!/usr/bin/env python3
"""Precompute 'similar to' neighbours: TF-IDF over title/author/series/subjects/BISAC/description -> SVD(96) -> exact cosine kNN.
Result: table similar(book_id, nb) with nb = 20 x int32 ids + 20 x uint8 (similarity*255).  Run with .venv/bin/python (needs scipy + sklearn).
Books added later (add-library) are handled at query time by an FTS/metadata fallback, or re-run this script (~15-25 min)."""
import sys, os, time, zlib, sqlite3, numpy as np
from common import *

K = 20


def main(db=DB_PATH, dim=96, chunk=256):
    from sklearn.feature_extraction.text import TfidfVectorizer
    from sklearn.decomposition import TruncatedSVD
    t0 = time.time(); log = lambda *a: print(f"{time.time()-t0:6.0f}s", *a, flush=True)
    c = sqlite3.connect(db, timeout=120)
    ids = np.array([i for (i,) in c.execute("SELECT id FROM book ORDER BY id")], dtype=np.int64)
    subj = {}
    for b, n in c.execute("SELECT bs.book_id, s.name FROM book_subject bs JOIN subject s ON s.id=bs.subject_id"): subj.setdefault(b, []).append(n)
    bis = {}
    for b, n in c.execute("SELECT bt.book_id, t.name FROM book_tags bt JOIN tag t ON t.id=bt.tag_id WHERE t.type='bisac'"): bis.setdefault(b, []).append(n)
    log("meta loaded", len(ids))

    def docs():
        cur = c.execute("SELECT b.id, b.title, b.subtitle, b.author, b.series, t.description FROM book b LEFT JOIN book_text t ON t.book_id=b.id ORDER BY b.id")
        for i, ti, st, au, se, d in cur:
            desc = zlib.decompress(d).decode() if d else ""
            sj = " ".join(subj.get(i, [])); bs = " ".join(bis.get(i, []))
            yield f"{ti} {st or ''} {au or ''} {au or ''} {se or ''} {se or ''} {sj} {sj} {sj} {bs} {bs} {desc}"
    vec = TfidfVectorizer(min_df=3, max_df=0.25, max_features=120000, sublinear_tf=True, stop_words="english",
                          dtype=np.float32, strip_accents="unicode", token_pattern=r"(?u)\b[^\W\d_]{2,}\b")
    X = vec.fit_transform(docs()); log("tfidf", X.shape, X.nnz)
    Z = TruncatedSVD(dim, algorithm="randomized", n_iter=3, random_state=1).fit_transform(X).astype(np.float32); del X
    Z /= np.maximum(np.linalg.norm(Z, axis=1, keepdims=True), 1e-6); log("svd done")
    n = len(ids); rows = []
    for s in range(0, n, chunk):
        S = Z[s:s + chunk] @ Z.T
        for j in range(S.shape[0]): S[j, s + j] = -1
        part = np.argpartition(-S, K, axis=1)[:, :K]
        sims = np.take_along_axis(S, part, 1)
        o = np.argsort(-sims, axis=1); part = np.take_along_axis(part, o, 1); sims = np.take_along_axis(sims, o, 1)
        for j in range(S.shape[0]):
            ok = sims[j] > 0.2
            nb = ids[part[j][ok]].astype("<i4").tobytes() + np.clip(sims[j][ok] * 255, 0, 255).astype(np.uint8).tobytes()
            rows.append((int(ids[s + j]), nb if ok.any() else b""))
        if (s // chunk) % 100 == 0:
            log(f"knn {s}/{n}")
        if len(rows) >= 20000:
            c.executemany("INSERT OR REPLACE INTO similar VALUES(?,?)", rows); c.commit(); rows = []
    c.executemany("INSERT OR REPLACE INTO similar VALUES(?,?)", rows)
    c.execute("INSERT OR REPLACE INTO meta(k,v) VALUES('similar_built', datetime('now'))"); c.commit(); log("done")


if __name__ == "__main__":
    main(*(sys.argv[1:2] or [DB_PATH]))
