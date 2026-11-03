#!/usr/bin/env python3
"""Content-similarity embeddings for the "similar to this" feature.

Every work gets a small dense vector (EMB_DIM int8 values) stored in table `embed(book_id, v)`.
The web server ranks neighbours at query time (src/lib/server/similar.js): cosine over these vectors, then a re-rank with
exact metadata (shared subjects / BISAC, series, author, audience, popularity) and de-duplication of editions.

How the vector is made (all unsupervised, no network, scikit-learn only):
  block A  TF-IDF of the description (+ title, once)        -> topical / plot words.  Author, series and title words are NOT repeated,
                                                              which is what let "title contains 'dune'" dominate the old index.
  block B  TF-IDF of categorical tokens                     -> OverDrive subjects, every BISAC level ("Fiction / Fantasy / Epic" gives
                                                              three tokens), audience.  Rare, specific labels weigh more (idf).
  hstack(wA*A, wB*B) -> TruncatedSVD(EMB_DIM) -> L2 normalise -> int8.
The fitted vectorizers + SVD are pickled to data/similar_model.pkl so books added later (add / refresh library) are embedded
with the same space (`update_missing`) without a rebuild.  Full rebuild: `python3 pipeline/similar.py` (~3 min).
"""
import os, pickle, re, sys, time, zlib, sqlite3
import numpy as np
from common import *

EMB_DIM = 256
# Block weights (tuned on series-mate recall + hand-checked neighbours): the description block carries the meaning, the categorical
# block (subjects / BISAC / audience) is a gentle nudge.  At W_CATS=1 rare BISAC leaves (e.g. 'Performing Arts / Film') swamp the
# text and The Hobbit's neighbours were Barbie film tie-ins.
W_DESC, W_CATS = 1.0, 0.35
IDF_POW = 0.5   # categorical tokens: binary * idf**0.5, so very rare leaves do not dominate
SVD_POW = 0.5   # embedding = U * S**0.5 (flatter spectrum than plain LSA), then mean-centred
MODEL_PATH = os.path.join(DATA, "similar_model.pkl")
STOP_AUD = {"generalcontent": "adult", "juvenile": "juvenile", "youngadult": "ya", "adultonly": "adult"}


def _ident(x):  # picklable analyzer
    return x.split()


def cat_tokens(subjects, bisac, maturity):
    out = []
    for s in subjects: out.append("s:" + re.sub(r"\W+", "_", fold(s)).strip("_"))
    for b in bisac:
        parts = [re.sub(r"\W+", "_", fold(p)).strip("_") for p in b.split(" / ")]
        for i in range(len(parts)): out.append("b:" + ">".join(parts[: i + 1]))
    if maturity in STOP_AUD: out.append("a:" + STOP_AUD[maturity])
    return " ".join(out)


def iter_docs(conn, ids=None):
    """yield (book_id, text, cat_tokens).  ids=None -> every book."""
    where, args = "", ()
    if ids is not None:
        conn.execute("CREATE TEMP TABLE IF NOT EXISTS _ids(id INTEGER PRIMARY KEY)"); conn.execute("DELETE FROM _ids")
        conn.executemany("INSERT INTO _ids VALUES(?)", [(int(i),) for i in ids])
        where = " WHERE b.id IN (SELECT id FROM _ids)"
    subj, bis = {}, {}
    q1 = "SELECT bs.book_id, s.name FROM book_subject bs JOIN subject s ON s.id=bs.subject_id" + (" WHERE bs.book_id IN (SELECT id FROM _ids)" if ids is not None else "")
    for b, n in conn.execute(q1): subj.setdefault(b, []).append(n)
    q2 = "SELECT bt.book_id, t.name FROM book_tags bt JOIN tag t ON t.id=bt.tag_id WHERE t.type='bisac'" + (" AND bt.book_id IN (SELECT id FROM _ids)" if ids is not None else "")
    for b, n in conn.execute(q2): bis.setdefault(b, []).append(n)
    cur = conn.execute("SELECT b.id, b.title, b.subtitle, b.maturity, t.description FROM book b LEFT JOIN book_text t ON t.book_id=b.id" + where + " ORDER BY b.id")
    for i, ti, st, mat, d in cur:
        desc = zlib.decompress(d).decode() if d else ""
        yield i, f"{ti} {st or ''} {desc}", cat_tokens(subj.get(i, ()), bis.get(i, ()), mat)


def _vecs():
    from sklearn.feature_extraction.text import TfidfVectorizer, CountVectorizer
    va = TfidfVectorizer(min_df=3, max_df=0.08, max_features=150000, sublinear_tf=True, stop_words="english", dtype=np.float32,
                         strip_accents="unicode", token_pattern=r"(?u)\b[^\W\d_]{3,}\b")
    vb = CountVectorizer(min_df=2, max_df=0.6, binary=True, dtype=np.float32, lowercase=False, analyzer=_ident)
    return va, vb


def _stack(model, A, B):
    import scipy.sparse as sp
    from sklearn.preprocessing import normalize
    B = normalize(B.multiply(model["bw"]).tocsr())
    return sp.hstack([A * W_DESC, B * W_CATS], format="csr")


def _finish(model, Zs):
    """Zs = svd.transform(X) -> flatten spectrum, centre, L2-normalise, int8."""
    Z = Zs.astype(np.float32) / model["sdiv"] - model["mean"]
    Z /= np.maximum(np.linalg.norm(Z, axis=1, keepdims=True), 1e-6)
    return np.clip(np.rint(Z * model["scale"]), -127, 127).astype(np.int8)


def fit(conn, dim=EMB_DIM, log=print):
    from sklearn.decomposition import TruncatedSVD
    t0 = time.time(); L = lambda *a: log(f"{time.time()-t0:6.0f}s", *a)
    ids, texts, cats = [], [], []
    for i, t, c in iter_docs(conn): ids.append(i); texts.append(t); cats.append(c)
    L("corpus", len(ids))
    va, vb = _vecs()
    A = va.fit_transform(texts); del texts; L("desc tfidf", A.shape, A.nnz)
    B = vb.fit_transform(cats); del cats; L("cat matrix", B.shape, B.nnz)
    df = np.asarray(B.sum(0)).ravel()
    model = {"va": va, "vb": vb, "bw": (np.log(B.shape[0] / np.maximum(df, 1)) ** IDF_POW).astype(np.float32), "dim": dim}
    X = _stack(model, A, B); del A, B
    svd = TruncatedSVD(dim, algorithm="randomized", n_iter=5, random_state=1)
    Zs = svd.fit_transform(X); del X; L("svd", Zs.shape, "explained", round(float(svd.explained_variance_ratio_.sum()), 3))
    model["svd"] = svd
    model["sdiv"] = (svd.singular_values_ ** SVD_POW).astype(np.float32)
    Z = Zs / model["sdiv"]; model["mean"] = Z.mean(0).astype(np.float32)
    Z -= model["mean"]; Z /= np.maximum(np.linalg.norm(Z, axis=1, keepdims=True), 1e-6)
    model["scale"] = float(127.0 / np.percentile(np.abs(Z), 99.99))
    return model, np.array(ids), _finish(model, Zs)


def save_embeddings(conn, ids, E):
    conn.execute("CREATE TABLE IF NOT EXISTS embed(book_id INTEGER PRIMARY KEY, v BLOB)")
    conn.executemany("INSERT OR REPLACE INTO embed VALUES(?,?)", ((int(i), E[k].tobytes()) for k, i in enumerate(ids)))


def save_model(model, path=MODEL_PATH):
    tmp = path + ".tmp"
    with open(tmp, "wb") as f: pickle.dump(model, f, protocol=4)
    os.replace(tmp, path)


def load_model(path=MODEL_PATH):
    with open(path, "rb") as f: return pickle.load(f)


def embed_docs(model, docs):
    ids = [d[0] for d in docs]
    A = model["va"].transform([d[1] for d in docs]); B = model["vb"].transform([d[2] for d in docs])
    return np.array(ids), _finish(model, model["svd"].transform(_stack(model, A, B)))


def update_missing(conn, log=print):
    """Embed works that have no vector yet (new libraries / refreshes).  Returns the number embedded."""
    conn.execute("CREATE TABLE IF NOT EXISTS embed(book_id INTEGER PRIMARY KEY, v BLOB)")
    ids = [i for (i,) in conn.execute("SELECT id FROM book WHERE id NOT IN (SELECT book_id FROM embed)")]
    if not ids: return 0
    if not os.path.exists(MODEL_PATH):
        log(f"similar: {len(ids)} works need embeddings but {MODEL_PATH} is missing; run `python3 pipeline/similar.py` to rebuild"); return 0
    model = load_model()
    n = 0
    for s in range(0, len(ids), 20000):
        docs = list(iter_docs(conn, ids[s:s + 20000]))
        i2, E = embed_docs(model, docs); save_embeddings(conn, i2, E); n += len(i2)
    conn.execute("INSERT OR REPLACE INTO meta(k,v) VALUES('embed_version', ?)", (str(time.time()),))
    conn.commit(); log(f"similar: embedded {n} new works")
    return n


def main(db=DB_PATH, dim=EMB_DIM):
    conn = sqlite3.connect(db, timeout=120)
    model, ids, E = fit(conn, dim)
    save_model(model)
    conn.execute("BEGIN"); conn.execute("DROP TABLE IF EXISTS embed")
    save_embeddings(conn, ids, E)
    conn.execute("INSERT OR REPLACE INTO meta(k,v) VALUES('embed_version', ?)", (str(time.time()),))
    conn.execute("INSERT OR REPLACE INTO meta(k,v) VALUES('similar_built', datetime('now'))")
    conn.commit(); print("saved", len(ids), "vectors")


if __name__ == "__main__":
    import similar as _m                    # run from the importable module so the pickled model refers to similar._ident, not __main__
    if sys.argv[1:2] == ["--update"]:       # embed only works without a vector (what every add/refresh does)
        c = sqlite3.connect(DB_PATH, timeout=120); print("embedded", _m.update_missing(c))
    else:
        _m.main(*(sys.argv[1:2] or [DB_PATH]))
