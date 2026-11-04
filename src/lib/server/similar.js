/**
 * "Similar to": the crawler precomputes each work's list (table `similar`: embeddings, series and author siblings, the
 * popular books of the same shelf, fused and deduplicated; see shelf-crawler internal/export/similar.go). Here the list is
 * only filtered to what the visitor's libraries hold (and the language / format / availability filters), then topped up
 * from the same series, the same author and the seed's genre when a small library leaves too few.
 */
import { q, db, memo, ID_LIST } from './db.js';
import { mineSlugs } from './libraries.js';

/**
 * @param id    seed work id
 * @param filt  parsed filters (search.js parseFilters)
 * @param limit max items
 * @param deps  { COLS, cards, filterSql } from search.js (avoids a circular import)
 */
function computeSimilar(id, filt, limit, { COLS, cards, filterSql }) {
  const t0 = performance.now();
  const base = q(`SELECT ${COLS} FROM work b WHERE b.id=?`).get(id);
  if (!base) return null;
  const fs = filterSql({ ...filt, genre: [], tag: [], author: null, y1: null, y2: null });
  const list = q('SELECT neighbour_id AS id, why FROM similar WHERE work_id=? ORDER BY rank').all(id);
  const why = new Map(list.map((r) => [r.id, r.why]));
  const pick = (ids) => (ids.length ? db().prepare(`SELECT ${COLS} FROM work b WHERE b.id IN (${ID_LIST})${fs.where}`).all(JSON.stringify(ids), ...fs.params) : []);
  const order = new Map(list.map((r, i) => [r.id, i]));
  const rows = pick(list.map((r) => r.id)).sort((a, b) => order.get(a.id) - order.get(b.id)).slice(0, limit);

  if (rows.length < limit) {
    const have = new Set([id, ...rows.map((r) => r.id)]);
    const fam = q('SELECT id FROM work WHERE family_id=?').pluck().all(base.family_id);
    for (const f of fam) have.add(f);
    const perAuthor = new Map();
    for (const r of rows) perAuthor.set(r.author_id, (perAuthor.get(r.author_id) || 0) + 1);
    const add = (cands, reason) => {
      for (const r of cands) {
        if (rows.length >= limit) return;
        if (have.has(r.id)) continue;
        if (r.author_id && (perAuthor.get(r.author_id) || 0) >= 3) continue;
        have.add(r.id); perAuthor.set(r.author_id, (perAuthor.get(r.author_id) || 0) + 1);
        why.set(r.id, reason); rows.push(r);
      }
    };
    const top = (sql, ...params) => db().prepare(`SELECT ${COLS} FROM work b WHERE ${sql}${fs.where} AND b.lang IS ? ORDER BY b.pop DESC LIMIT 60`).all(...params, ...fs.params, base.lang);
    if (base.series_id) add(top('b.series_id=? AND b.twin_of IS NULL', base.series_id), 'Same series');
    if (base.author_id) add(top('b.author_id=?', base.author_id), 'Same author');
    const subj = q('SELECT s.id, s.name FROM work_subject ws JOIN subject s ON s.id=ws.subject_id WHERE ws.work_id=? AND s.n < 100000 ORDER BY s.n ASC LIMIT 2').all(id);
    for (const s of subj) add(top('b.id IN (SELECT work_id FROM work_subject WHERE subject_id=?)', s.id), s.name);
  }
  const items = cards(rows, filt).map((c) => ({ ...c, why: why.get(c.id) || null }));
  return { base: cards([base], filt)[0], items, ms: performance.now() - t0 };
}

/** memoised per (work, filters, limit); dropped with everything else when the index changes */
export function similarBooks(id, filt, limit, deps) {
  const t0 = performance.now();
  const r = memo(`sim:${id}:${limit}:${JSON.stringify(filt)}:${mineSlugs().join(',')}`, () => computeSimilar(id, filt, limit, deps));
  return r && { ...r, ms: performance.now() - t0 };
}

export function warmSimilar() {}
export const similarInfo = () => null;
