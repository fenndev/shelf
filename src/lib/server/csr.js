/**
 * Compact in-memory book -> (genre | tag) lists, used to make facet counts exact for any result-set size.
 * ~3.4M (book, id) pairs as two Int32Arrays per kind (~30 MB), rebuilt only when meta.version changes (a merge happened).
 * Counting a 330k-book result set is a tight typed-array loop (~10 ms), versus a 3M-row SQL join.
 */
import { q } from './db.js';

let CSR = null;
const metaVer = () => q("SELECT v FROM meta WHERE k='version'").pluck().get() ?? '0';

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
  const v = metaVer();
  if (CSR && CSR.v === v) return CSR;
  const t0 = performance.now();
  const maxBook = q('SELECT max(id) FROM book').pluck().get();
  const subj = build('SELECT book_id, subject_id FROM book_subject ORDER BY book_id', maxBook);
  const tag = build(`SELECT bt.book_id, bt.tag_id FROM book_tags bt JOIN tag t ON t.id=bt.tag_id WHERE t.n >= 5 AND t.type IN ('audience','bisac','series','publisher') ORDER BY bt.book_id`, maxBook);
  const maxS = q('SELECT max(id) FROM subject').pluck().get(), maxT = q('SELECT max(id) FROM tag').pluck().get();
  // per-book scalars for the "scope only" fast path (no other filters): one pass over `book`
  const lang = new Uint8Array(maxBook + 1), lib = new Float64Array(maxBook + 1), fmt = new Float64Array(maxBook + 1), have = new Uint8Array(maxBook + 1);
  const langs = [''], langIx = new Map([['', 0]]);
  for (const [id, l, lm, fm] of q('SELECT id, lang, lib_mask, fmt_mask FROM book').raw().all()) {
    let k = langIx.get(l ?? ''); if (k === undefined) { k = langs.length; langs.push(l ?? ''); langIx.set(l ?? '', k); }
    lang[id] = k; lib[id] = lm; fmt[id] = fm; have[id] = 1;
  }
  CSR = { v, subj, tag, maxS, maxT, maxBook, lang, lib, fmt, have, langs, ms: performance.now() - t0 };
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
