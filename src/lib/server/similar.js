/**
 * "Similar to" engine.
 *
 *  1. dense neighbours: brute-force cosine over the int8 embeddings in table `embed` (built by pipeline/similar.py:
 *     TF-IDF of description+title and idf-weighted subject/BISAC/audience tokens, reduced with SVD).  ~400k x 256 int8,
 *     scanned in a few tens of ms; the library/language filter is applied *inside* the scan so small libraries still get neighbours.
 *  2. candidates injected from the same series and the same author (cheap, high precision).
 *  3. rerank = cosine + series/author boosts + subject & BISAC overlap, then drop other editions / near-identical titles
 *     of the seed and of each other, and cap how many results one author or series may take.
 *
 * The index is cached in memory and keyed on meta.embed_version (bumped whenever embeddings are written), NOT on SQLite's
 * data_version, which changes constantly while the crawler writes.
 */
import { q, db, libraries, memo } from './db.js';
import { titleKey } from './util.js';

const D = 256;
const TWO32 = 2 ** 32;
let IDX = null, LOADING = null;
let MASKS = null, MASKS_VER = null;

const metaVal = (k) => q('SELECT v FROM meta WHERE k=?').get(k)?.v ?? null;

function loadIndex() {
  const ver = metaVal('embed_version');
  if (IDX && IDX.ver === ver) return IDX;
  const t0 = performance.now();
  const n = q('SELECT count(*) c FROM embed').get().c;
  const ids = new Int32Array(n), E = new Int8Array(n * D), norm = new Float32Array(n);
  let k = 0;
  for (const r of db().prepare('SELECT book_id, v FROM embed ORDER BY book_id').iterate()) {
    if (r.v.length !== D || k >= n) continue;
    ids[k] = r.book_id;
    const o = k * D; let s = 0;
    for (let j = 0; j < D; j++) { const x = (E[o + j] = (r.v[j] << 24) >> 24); s += x * x; }
    norm[k] = Math.sqrt(s) || 1; k++;
  }
  IDX = { ver, n: k, ids, E, norm, ms: performance.now() - t0 };
  MASKS = null;
  return IDX;
}

/** per-vector library mask + language, refreshed when merge bumps meta.version (cheap: one pass over book) */
function loadMasks(ix) {
  const ver = metaVal('version') + '/' + ix.ver;
  if (MASKS && MASKS_VER === ver) return MASKS;
  const lo = new Uint32Array(ix.n), hi = new Uint32Array(ix.n), lang = new Uint8Array(ix.n);
  const langs = new Map(); let k = 0;
  for (const r of q('SELECT id, lib_mask, lang FROM book ORDER BY id').iterate()) {
    while (k < ix.n && ix.ids[k] < r.id) k++;
    if (k >= ix.n) break;
    if (ix.ids[k] !== r.id) continue;
    lo[k] = r.lib_mask % TWO32; hi[k] = Math.floor(r.lib_mask / TWO32);
    let c = langs.get(r.lang); if (c === undefined) { c = langs.size + 1; langs.set(r.lang, c); }
    lang[k] = c;
  }
  MASKS = { lo, hi, lang, langs }; MASKS_VER = ver;
  return MASKS;
}

function rowOf(ix, id) {
  let a = 0, b = ix.n - 1;
  while (a <= b) { const m = (a + b) >> 1, v = ix.ids[m]; if (v === id) return m; if (v < id) a = m + 1; else b = m - 1; }
  return -1;
}

/** top-k rows by cosine with `row`, restricted to mask/lang. returns [{row, cos}] */
function scan(ix, mk, qv, qn, skip, k, mask, langCode) {
  const { E, norm, n } = ix;
  const mlo = mask % TWO32, mhi = Math.floor(mask / TWO32), useMask = mask > 0;
  const { lo, hi, lang } = mk;
  let thr = -2, buf = [];
  const cap = k * 4;
  for (let i = 0; i < n; i++) {
    if (i === skip) continue;
    if (useMask && !((lo[i] & mlo) | (hi[i] & mhi))) continue;
    if (langCode && lang[i] !== langCode) continue;
    const p = i * D; let s = 0;
    for (let j = 0; j < D; j += 4) s += qv[j] * E[p + j] + qv[j + 1] * E[p + j + 1] + qv[j + 2] * E[p + j + 2] + qv[j + 3] * E[p + j + 3];
    const c = s / (qn * norm[i]);
    if (c > thr) {
      buf.push(i, c);
      if (buf.length >= cap * 2) { buf = trim(buf, k); thr = buf[buf.length - 1]; }  // k-th best cosine
    }
  }
  buf = trim(buf, k, true);
  const out = [];
  for (let i = 0; i < buf.length; i += 2) out.push({ row: buf[i], cos: buf[i + 1] });
  return out;
}
/** keep best k of a flat [row,cos,row,cos..] list. Returns flat list sorted desc (last element = k-th best cosine). */
function trim(buf, k, final = false) {
  const idx = []; for (let i = 0; i < buf.length; i += 2) idx.push(i);
  idx.sort((a, b) => buf[b + 1] - buf[a + 1]);
  const out = []; for (const i of idx.slice(0, k)) out.push(buf[i], buf[i + 1]);
  return out;
}

/** query vector = seed + (weighted) mean of its series / author siblings: a lone book's own metadata can be skewed
 *  (The Hobbit is tagged Young Adult), its series-mates pull the query towards the right neighbourhood. */
function queryVec(ix, row, sibRows, w) {
  const v = new Float32Array(D), o = row * D, inv = 1 / ix.norm[row];
  for (let j = 0; j < D; j++) v[j] = ix.E[o + j] * inv;
  if (sibRows.length) {
    const ws = w / sibRows.length;
    for (const r of sibRows) { const p = r * D, f = ws / ix.norm[r]; for (let j = 0; j < D; j++) v[j] += ix.E[p + j] * f; }
  }
  let s = 0; for (let j = 0; j < D; j++) s += v[j] * v[j];
  return { v, n: Math.sqrt(s) || 1 };
}

let SCOLS = null;
const hasCol = (c) => (SCOLS ??= new Set(db().pragma('table_info(book)').map((x) => x.name))).has(c);

const jac = (a, set) => { if (!a || !a.length || !set.size) return 0; let i = 0; for (const x of a) if (set.has(x)) i++; return i / (a.length + set.size - i); };
const ID_LIST = 'SELECT value FROM json_each(?)';
const GENERIC_NAME = /\b(guides?|notes|dummies|idiot|literature|classics?|library|eyewitness|handbooks?|companions?|readers?|for beginners|quick ?review|made easy)\b/i;
/** A "series" that is really a publisher's line or a family of study guides (CliffsNotes, Exploring Literature, Idiot's Guides):
 *  its members are about unrelated things, so being in it says nothing about similarity.  Generic = a guide-like name,
 *  or (3+ books and) mostly different authors. */
function isGenericSeries(seriesId, name) {
  if (!seriesId) return false;
  return memo(`gseries:${seriesId}`, () => {
    const r = q("SELECT count(*) n, count(DISTINCT ba.author_id) a FROM book b LEFT JOIN book_author ba ON ba.book_id=b.id AND ba.role='Author' WHERE b.series_id=?").get(seriesId);
    if (r.n >= 3 && r.a / r.n >= 0.6) return true;
    return r.n >= 3 && GENERIC_NAME.test(name || '') && r.a >= 2;
  });
}
/** another edition of the seed under a slightly different title (Hobbit / Hobbitus Ille): a >=5-letter title word within 2 edits of one of
 *  the seed's words, sharing its first 4 letters, while not being the same word */
function nearTwin(seedWords, title) {
  for (const w of title) for (const t of seedWords) {
    if (w === t || w.length < 5 || t.length < 5 || w.slice(0, 4) !== t.slice(0, 4)) continue;
    if (Math.abs(w.length - t.length) <= 3 && (w.startsWith(t) || t.startsWith(w) || editLe2(w, t))) return true;
  }
  return false;
}
function editLe2(a, b) {
  if (Math.abs(a.length - b.length) > 2) return false;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]; let m = i;
    for (let j = 1; j <= b.length; j++) { const v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); cur.push(v); if (v < m) m = v; }
    if (m > 2) return false; prev = cur;
  }
  return prev[b.length] <= 2;
}
const tw = (t) => (t || '').toLowerCase().replace(/['’]/g, '').split(/[^\p{L}\p{N}]+/u).filter((x) => x.length > 1);

/**
 * @param id    seed book id
 * @param filt  parsed filters (parseFilters)
 * @param limit max items
 * @param helpers { COLS, card, filterSql }  passed in by search.js (avoids a circular import)
 */
function computeSimilar(id, filt, limit, { COLS, card, filterSql }) {
  const t0 = performance.now();
  const base = q(`SELECT ${COLS} FROM book b WHERE b.id=?`).get(id);
  if (!base) return null;
  const ix = loadIndex();
  const mk = loadMasks(ix);
  const row = rowOf(ix, id);
  const langCode = mk.langs.get(base.lang) || 0;

  const cos = new Map();                      // book id -> cosine
  const why = new Map();
  const note = (b, r) => { const a = why.get(b) || why.set(b, []).get(b); if (!a.includes(r)) a.push(r); };

  // same series / same author candidates (their cosine is computed against the seed so they still compete on similarity)
  const generic = isGenericSeries(base.series_id, base.series);
  const seriesIds = generic ? [] : base.series_id ? q('SELECT id FROM book WHERE series_id=? AND id!=? LIMIT 80').all(base.series_id, id).map((r) => r.id)
    : base.series ? q('SELECT id FROM book WHERE series=? AND id!=? LIMIT 80').all(base.series, id).map((r) => r.id) : [];
  const authorIds = new Set();
  // only people credited as author count: a foreword writer or illustrator is not "the same author" (Cosmos / Neil deGrasse Tyson)
  let authors = q("SELECT author_id FROM book_author WHERE book_id=? AND role='Author'").all(id).map((r) => r.author_id);
  if (!authors.length) authors = q('SELECT author_id FROM book_author WHERE book_id=?').all(id).map((r) => r.author_id);
  for (const a of authors) for (const r of q("SELECT book_id FROM book_author WHERE author_id=? AND role='Author' LIMIT 80").all(a)) if (r.book_id !== id) authorIds.add(r.book_id);
  let qq = null;
  if (row >= 0) {
    const sibs = (seriesIds.length ? seriesIds : [...authorIds].slice(0, 6)).slice(0, 12).map((b) => rowOf(ix, b)).filter((r) => r >= 0);
    qq = queryVec(ix, row, sibs, seriesIds.length ? 1.5 : 0.5);
    for (const c of scan(ix, mk, qq.v, qq.n, row, Math.max(300, limit * 6), filt.mask, langCode)) cos.set(ix.ids[c.row], c.cos);
  }
  const dot = (r2) => {
    let s = 0; const o1 = row * D, o2 = r2 * D;
    for (let j = 0; j < D; j++) s += ix.E[o1 + j] * ix.E[o2 + j];
    return s / (ix.norm[row] * ix.norm[r2]);
  };
  const seriesSet = new Set(seriesIds), authorSet = authorIds;
  for (const b of [...seriesSet, ...authorSet]) {
    if (cos.has(b)) continue;
    const r2 = row >= 0 ? rowOf(ix, b) : -1;
    cos.set(b, r2 >= 0 ? dot(r2) : 0);
  }
  const subj = new Set(q('SELECT subject_id FROM book_subject WHERE book_id=?').all(id).map((r) => r.subject_id));
  const bisac = new Set(q("SELECT bt.tag_id FROM book_tags bt JOIN tag t ON t.id=bt.tag_id WHERE bt.book_id=? AND t.type='bisac'").all(id).map((r) => r.tag_id));
  if (row < 0) {
    // no embedding yet (book added since the last pipeline run): fall back to the rarest shared BISAC heading / subject
    const tags = [...bisac]; const rare = tags.length ? q(`SELECT id FROM tag WHERE id IN (${tags.map(() => '?').join(',')}) ORDER BY n ASC LIMIT 1`).get(...tags) : null;
    if (rare) for (const r of q('SELECT b.id FROM book_tags t JOIN book b ON b.id=t.book_id WHERE t.tag_id=? ORDER BY b.pop DESC LIMIT 300').all(rare.id)) if (r.id !== id && !cos.has(r.id)) cos.set(r.id, 0);
  }

  // pool B: the popular books of the seed's own shelf.  Embedding neighbours skew to obscure public-domain titles (the SVD space
  // rewards rare vocabulary), so also pull the best-known same-language books under the seed's BISAC "profile" headings and let
  // popularity (copies/holds across libraries) act as a prior.  The two ranked lists are fused below.
  const poolB = new Map();
  if (row >= 0) {
    const mates = seriesIds.length ? db().prepare(`SELECT id FROM book WHERE id IN (${ID_LIST}) AND lang IS ? ORDER BY pop DESC LIMIT 11`).all(JSON.stringify(seriesIds), base.lang).map((r) => r.id) : [];
    const group = [id, ...mates];
    const need = Math.max(1, Math.ceil(group.length * 0.25));
    // the shelf = BISAC genre path shared by the seed and its (same-language) series-mates, audience-neutral: "Fantasy / Epic" covers
    // Fiction, Young Adult Fiction and Juvenile Fiction (The Hobbit is only catalogued as Young Adult)
    const cnt = new Map();
    const perBook = new Map();
    for (const r of db().prepare(`SELECT bt.book_id, t.name FROM book_tags bt JOIN tag t ON t.id=bt.tag_id WHERE t.type='bisac' AND t.n < 30000 AND bt.book_id IN (${ID_LIST})`).all(JSON.stringify(group))) {
      const parts = r.name.split(' / '), suf = parts.length > 1 ? parts.slice(1).join(' / ') : r.name;
      (perBook.get(r.book_id) || perBook.set(r.book_id, new Set()).get(r.book_id)).add(suf);
    }
    for (const set of perBook.values()) for (const suf of set) cnt.set(suf, (cnt.get(suf) || 0) + 1);
    const ranked = [...cnt].filter(([, c]) => c >= need).sort((x, y) => y[1] - x[1]);
    const sufs = ranked.filter(([, c]) => c >= 0.75 * ranked[0][1]).slice(0, 2).map(([x]) => x);
    let tagIds = [];
    for (const suf of [...new Set(sufs.flatMap((x) => (x.includes(' / ') && !x.endsWith(' / General') ? [x, x.split(' / ')[0] + ' / General'] : [x])))]) tagIds.push(...db().prepare("SELECT id FROM tag WHERE type='bisac' AND n < 60000 AND (name = ? OR name LIKE ?)").all(suf, '% / ' + suf).map((r) => r.id));
    if (process.env.SIMDEBUG) console.error('GROUP', group.length, need, 'SHELF', sufs.join(' ; '), tagIds.length);
    let table = 'book_tags', col = 'tag_id';
    if (!tagIds.length) {                                     // no usable BISAC: use the two most specific subjects
      table = 'book_subject'; col = 'subject_id';
      tagIds = db().prepare('SELECT s.id FROM book_subject bs JOIN subject s ON s.id=bs.subject_id WHERE bs.book_id=? AND s.n BETWEEN 300 AND 100000 ORDER BY s.n ASC LIMIT 2').all(id).map((r) => r.id);
    }
    const sqlP = `SELECT b.id, b.pop FROM ${table} t JOIN book b ON b.id=t.book_id WHERE t.${col} IN (${ID_LIST}) AND b.lang IS ? AND b.id!=? ${filt.mask > 0 ? 'AND (b.lib_mask & ?) != 0' : ''} GROUP BY b.id ORDER BY b.pop DESC LIMIT 400`;
    const qv = qq.v, qn = qq.n;
    if (tagIds.length) for (const r of db().prepare(sqlP).all(JSON.stringify(tagIds), base.lang, id, ...(filt.mask > 0 ? [filt.mask] : []))) {
      const r2 = rowOf(ix, r.id); if (r2 < 0 || poolB.has(r.id)) continue;
      let sdot = 0; const o2 = r2 * D; for (let j = 0; j < D; j++) sdot += qv[j] * ix.E[o2 + j];
      const c = sdot / (qn * ix.norm[r2]);
      if (c >= 0.05) { poolB.set(r.id, { cos: c, pop: r.pop || 0 }); if (!cos.has(r.id)) cos.set(r.id, c); }
    }
  }

  const ids = [...cos.keys()];
  if (!ids.length) return { base: card(base), items: [], ms: performance.now() - t0 };
  const fs = filterSql({ ...filt, genre: [], tag: [], author: null, y1: null, y2: null });
  const rows = db().prepare(`SELECT ${COLS} FROM book b WHERE b.id IN (${ID_LIST}) AND (b.lang IS ? OR b.lang = ?)${fs.where}`).all(JSON.stringify(ids), base.lang, base.lang, ...fs.params);
  const jj = JSON.stringify(rows.map((r) => r.id));
  const sj = new Map(), bt = new Map(), au = new Map();
  for (const r of db().prepare(`SELECT book_id, subject_id FROM book_subject WHERE book_id IN (${ID_LIST})`).all(jj)) (sj.get(r.book_id) || sj.set(r.book_id, []).get(r.book_id)).push(r.subject_id);
  for (const r of db().prepare(`SELECT bt.book_id, bt.tag_id FROM book_tags bt JOIN tag t ON t.id=bt.tag_id WHERE t.type='bisac' AND bt.book_id IN (${ID_LIST})`).all(jj)) (bt.get(r.book_id) || bt.set(r.book_id, []).get(r.book_id)).push(r.tag_id);
  for (const r of db().prepare(`SELECT book_id, author_id FROM book_author WHERE role='Author' AND book_id IN (${ID_LIST})`).all(jj)) (au.get(r.book_id) || au.set(r.book_id, []).get(r.book_id)).push(r.author_id);

  const seedKey = titleKey(base.title), seedWords = tw(base.title);
  const seedAuthors = new Set(authors);
  const cands = [];
  for (const r of rows) {
    const key = titleKey(r.title);
    if (key && key === seedKey) continue;                                   // another edition / translation of the seed itself
    const js = jac(sj.get(r.id), subj), jb = jac(bt.get(r.id), bisac);
    const sameSeries = !generic && (base.series_id ? r.series_id === base.series_id : (!!base.series && r.series === base.series));
    const sameAuthor = (au.get(r.id) || []).some((a) => seedAuthors.has(a));
    if (sameAuthor && nearTwin(seedWords, tw(r.title))) continue;            // same author, same title in another language/edition (Hobbitus Ille)
    const c = cos.get(r.id) ?? 0;
    r.score = c + 0.12 * js + 0.12 * jb + (sameSeries ? 0.12 : 0) + (sameAuthor ? 0.06 : 0) + 0.015 * Math.log10(1 + Math.max(0, r.pop || 0)) + 0.10 * Math.min(1, Math.max(0, r.pop || 0) / 1100);   // popularity prior: lets well-known books beat obscure look-alikes
    r.key = key; r.sameSeries = sameSeries; r.sameAuthor = sameAuthor; r.cos = c; r.js = js; r.jb = jb;
    cands.push(r);
  }
  // fuse two ranked lists (reciprocal rank): A = content score, B = popular books of the seed's shelf ordered by popularity prior + cosine
  cands.sort((a, b) => b.score - a.score);
  cands.forEach((r, i) => { r.rA = i; });
  const bl = cands.filter((r) => poolB.has(r.id));
  for (const r of bl) r.bs = 1.0 * Math.min(1, (r.pop || 0) / 1100) + poolB.get(r.id).cos;
  bl.sort((a, b) => b.bs - a.bs).forEach((r, i) => { r.rB = i; });
  for (const r of cands) r.fused = 1 / (10 + r.rA) + (r.rB === undefined ? 0 : 1.0 / (10 + r.rB));
  cands.sort((a, b) => b.fused - a.fused);
  if (process.env.SIMDEBUG) { console.error('PROFILE', poolB.size); if (process.env.SIMFIND) bl.forEach((r, i) => { if (r.title.includes(process.env.SIMFIND)) console.error('FIND B#' + i, r.bs.toFixed(3), poolB.get(r.id).cos.toFixed(3), r.pop, r.title, 'rA', r.rA); }); for (const r of bl.slice(0, 25)) console.error('B', r.bs.toFixed(3), poolB.get(r.id).cos.toFixed(3), r.pop, r.title, '|', r.author); }
  if (process.env.SIMDEBUG) for (const r of cands.slice(0, 30)) console.error(r.score.toFixed(3), r.cos.toFixed(3), r.js.toFixed(2), r.jb.toFixed(2), r.title, '|', r.author);

  // dedupe near-identical titles and cap per author / per series
  const seen = new Set(), perAuthor = new Map(), perSeries = new Map(), out = [];
  const authorCap = 3, seriesCap = 3;
  for (const r of cands) {
    const k2 = r.key + '|' + (r.author || '').toLowerCase();
    if (seen.has(r.key) || seen.has(k2)) continue;
    const ak = (r.author || '').toLowerCase(), sk = r.series_id || r.series || null;
    if (ak && (perAuthor.get(ak) || 0) >= authorCap) continue;
    if (sk && (perSeries.get(sk) || 0) >= seriesCap) continue;
    seen.add(r.key); seen.add(k2);
    if (ak) perAuthor.set(ak, (perAuthor.get(ak) || 0) + 1);
    if (sk) perSeries.set(sk, (perSeries.get(sk) || 0) + 1);
    out.push(r);
    if (out.length >= limit) break;
  }

  // short explanations
  const names = new Map();
  const shared = out.map((r) => (sj.get(r.id) || []).filter((s) => subj.has(s)));
  const want = [...new Set(shared.flat())];
  if (want.length) for (const r of db().prepare(`SELECT id, name, n FROM subject WHERE id IN (${ID_LIST})`).all(JSON.stringify(want))) names.set(r.id, r);
  out.forEach((r, i) => {
    const w = [];
    if (r.sameSeries) w.push('Same series');
    if (r.sameAuthor) w.push('Same author');
    const sh = shared[i].map((s) => names.get(s)).filter((x) => x && x.n < 100000).sort((a, b) => b.n - a.n)[0];   // most specific-but-not-rare shared genre
    if (sh) w.push(sh.name); else if (!w.length) w.push('Similar description');
    r.why = w.slice(0, 2).join(' · ');
  });
  return { base: card(base), items: out.map((r) => ({ ...card(r), why: r.why, score: +(r.fused * 10).toFixed(3) })), ms: performance.now() - t0 };
}

/** memoised per (book, filters, limit); dropped with everything else in db.cache whenever the DB changes (availability, new works) */
export function similarBooks(id, filt, limit, deps) {
  const t0 = performance.now();
  const r = memo(`sim:${id}:${limit}:${JSON.stringify(filt)}`, () => computeSimilar(id, filt, limit, deps));
  return r && { ...r, ms: performance.now() - t0 };
}

/** warm the in-memory index right after server start so the first request isn't slow */
export function warmSimilar() {
  if (LOADING) return LOADING;
  LOADING = Promise.resolve().then(() => { try { const ix = loadIndex(); loadMasks(ix); } catch (e) { console.error('similar warm failed', e.message); } });
  return LOADING;
}
export const similarInfo = () => (IDX ? { vectors: IDX.n, loadMs: Math.round(IDX.ms), version: IDX.ver } : null);
