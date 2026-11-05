/**
 * Compact in-memory work -> (genre | tag) lists and per-work language / formats, used to make facet counts exact for any
 * result-set size. Rebuilt for each index generation (meta.built_at): everything here (subjects, tags, language, format, the
 * set of works) changes only with a full build. In-place availability updates and the crawler's live write-back change
 * meta.version but never these, so they do not trigger a rebuild (contract section 8).
 * Counting a 330k-book result set is a tight typed-array loop (~10 ms), versus a 3M-row SQL join.
 */
import { q } from './db.js';

let CSR = null;
const generation = () => q("SELECT v FROM meta WHERE k='built_at'").pluck().get() ?? q("SELECT v FROM meta WHERE k='version'").pluck().get() ?? '0';

function build(sql, maxBook) {
  const off = new Int32Array(maxBook + 2);
  const rows = q(sql).raw().all();                  // [[book_id, x_id], ...] ordered by book_id
  const data = new Int32Array(rows.length);
  let i = 0;
  for (const [b, x] of rows) { off[b + 1]++; data[i++] = x; }
  for (let k = 1; k < off.length; k++) off[k] += off[k - 1];
  return { off, data };
}

export function getCSR() {
  const v = generation();
  if (CSR && CSR.v === v) return CSR;
  const t0 = performance.now();
  const maxBook = q('SELECT max(id) FROM work').pluck().get() || 0;
  const subj = build('SELECT work_id, subject_id FROM work_subject ORDER BY work_id', maxBook);
  const tag = build(`SELECT bt.work_id, bt.tag_id FROM work_tag bt JOIN tag t ON t.id=bt.tag_id WHERE t.n >= 5 AND t.type IN ('audience','bisac','series','publisher') ORDER BY bt.work_id`, maxBook);
  const maxS = q('SELECT max(id) FROM subject').pluck().get(), maxT = q('SELECT max(id) FROM tag').pluck().get();
  // per-work scalars: one pass over `work`
  const lang = new Uint16Array(maxBook + 1), fmt = new Float64Array(maxBook + 1), have = new Uint8Array(maxBook + 1);
  const langs = [''], langIx = new Map([['', 0]]);
  for (const [id, l, fm] of q('SELECT id, lang, fmt_mask FROM work').raw().all()) {
    let k = langIx.get(l ?? ''); if (k === undefined) { k = langs.length; langs.push(l ?? ''); langIx.set(l ?? '', k); }
    lang[id] = k; fmt[id] = fm; have[id] = 1;
  }
  CSR = { v, subj, tag, maxS, maxT, maxBook, lang, fmt, have, langs, ms: performance.now() - t0 };
  return CSR;
}

/** counts[x] = number of books in `ids` carrying x */
export function tally(kind, ids, size) {
  const { off, data } = kind, c = new Int32Array(size + 1), lim = off.length - 1;
  for (let k = 0; k < ids.length; k++) {
    const b = ids[k]; if (b >= lim) continue;
    for (let j = off[b], e = off[b + 1]; j < e; j++) c[data[j]]++;
  }
  return c;
}

export const topN = (c, n) => {
  const out = [];
  for (let i = 1; i < c.length; i++) if (c[i] > 0) out.push([i, c[i]]);
  return out.sort((a, b) => b[1] - a[1]).slice(0, n);
};
