import { q, db, fresh, memo, cache, totalBooks, ID_LIST, hasColumn } from './db.js';
import { similarBooks } from './similar.js';
import { getCSR, tally, topN } from './csr.js';
import { words, fold, dl, isbn13, isbnDigits, isbn13Ok, isbn10Ok, isbn13Check } from './util.js';
import { mineSlugs, collections, chipsFor, libBySlug, ancestry, indexedLibraries } from './libraries.js';

const BASE_COLS = 'b.id,b.title,b.subtitle,b.author,b.series,b.pub_date,b.lang,b.color,b.pop,b.n_libs,b.n_editions,b.family_id,b.fmt_mask,b.isbn,b.author_id,b.series_id,b.series_pos';
/** the columns cards read; the Open Library rating ones only when the index has them (schema 2.2+) */
const COLS_FN = () => (hasColumn('work', 'rating') ? BASE_COLS + ',b.rating,b.rating_n' : BASE_COLS);
const SORTS = {
  popular: 'b.pop DESC, b.id',
  newest: "b.pub_date DESC, b.pop DESC",
  oldest: "b.pub_date ASC, b.pop DESC",
  title: 'b.st ASC, b.id',
  author: 'b.sa ASC, b.st ASC',
  libraries: 'b.n_libs DESC, b.pop DESC',
  // weighted average: a few ratings are pulled toward a typical 3.8 until about 10 readers agree; unrated books last
  rated: 'b.rating IS NULL, (b.rating * b.rating_n + 38.0) / (b.rating_n + 10) DESC, b.pop DESC'
};
/** the ORDER BY for a sort, falling back to popular on an index without ratings */
const orderFor = (sort) => (sort === 'rated' && !hasColumn('work', 'rating') ? SORTS.popular : SORTS[sort]);
const CAP = 2500;
/** "books like X", "similar to X", "more like X", "if you liked X", "read-alikes for X", "what to read after X" ... */
const LIKE_RE = new RegExp('^\\s*(?:(?:some|any|good|great|more|other)?\\s*(?:books?|novels?|titles?|ebooks?|reads?|stories|something|anything|stuff)\\s+)*' +
  '(?:(?:that\\s+(?:are|is)\\s+)?(?:like|similar\\s+(?:books?|novels?|titles?|reads?|ebooks?)\\s+(?:to|as|for)|similar\\s+to|such\\s+as|in\\s+the\\s+(?:style|vein)\\s+of|reminiscent\\s+of)|(?:read-?alikes?|recommendations?)\\s+(?:for|of|to)|' +
  'if\\s+you\\s+(?:liked|loved|enjoyed|enjoy|like|love)|what\\s+to\\s+read\\s+after|(?:more|another)\\s+like)[:\\s]+(.{2,})$', 'i');
const PER_DEFAULT = 24;
const hasBit = (mask, i) => Math.floor(mask / 2 ** i) % 2 === 1;

/* ------------------------------------------------------------------ formats / labels */
function formats() { return memo('formats', () => q('SELECT id, code, name FROM format ORDER BY id').all()); }
const FMT_LABEL = { 'ebook-kindle': 'Kindle', 'ebook-overdrive': 'Libby (OverDrive Read)', 'ebook-epub-adobe': 'EPUB (Adobe DRM)', 'ebook-epub-open': 'EPUB (open)',
  'ebook-pdf-adobe': 'PDF (Adobe DRM)', 'ebook-pdf-open': 'PDF (open)', 'ebook-kobo': 'Kobo', 'ebook-overdrive-provisional': 'OverDrive (provisional)', 'ebook-media-do': 'Media Do', 'ebook-google': 'Google Play Books' };
const fmtName = (f) => FMT_LABEL[f.code] || f.name;
const LANGS = { en: 'English', es: 'Spanish', fr: 'French', de: 'German', it: 'Italian', pt: 'Portuguese', ru: 'Russian', ko: 'Korean', zh: 'Chinese', ja: 'Japanese', ar: 'Arabic', uk: 'Ukrainian', fa: 'Persian', nl: 'Dutch', pl: 'Polish', tr: 'Turkish', vi: 'Vietnamese', hi: 'Hindi', sv: 'Swedish', da: 'Danish', no: 'Norwegian', fi: 'Finnish', el: 'Greek', he: 'Hebrew', la: 'Latin', tl: 'Tagalog', id: 'Indonesian', cs: 'Czech', hu: 'Hungarian', ro: 'Romanian', th: 'Thai', af: 'Afrikaans' };
export const langName = (c) => LANGS[c] || c;

/* ------------------------------------------------------------------ filters */
const csv = (v) => (v ? String(v).split(',').map((s) => s.trim()).filter(Boolean) : []);

export function parseFilters(sp) {
  const g = (k) => (sp.get ? sp.get(k) : sp[k]);
  // scope: 'mine' (the visitor's libraries, from the cookie; 'cards' is the old name), 'all', or a list of library slugs
  const mine = mineSlugs();
  let scope = g('libs') || (mine.length ? 'mine' : 'all');
  if (scope === 'cards') scope = 'mine';
  let slugs = [];
  if (scope === 'mine') slugs = mine;
  else if (scope !== 'all') slugs = csv(scope).filter((s) => libBySlug(s)).slice(0, 40);
  if (scope !== 'all' && !slugs.length) scope = 'all';
  const colls = scope === 'all' ? [] : collections(slugs);
  return {
    scope, slugs, colls,
    avail: g('avail') === '1',
    lang: csv(g('lang')),
    fmt: csv(g('fmt')),
    genre: csv(g('genre')).map(Number).filter(Number.isFinite),
    tag: csv(g('tag')).map(Number).filter(Number.isFinite),
    author: g('author') ? Number(g('author')) : null,
    y1: g('y1') ? Number(g('y1')) : null,
    y2: g('y2') ? Number(g('y2')) : null,
    sort: SORTS[g('sort')] ? g('sort') : g('sort') === 'relevance' ? 'relevance' : null,
    page: Math.max(1, parseInt(g('page') || '1', 10) || 1),
    per: Math.min(100, Math.max(1, parseInt(g('per') || PER_DEFAULT, 10) || PER_DEFAULT))
  };
}

function filterSql(f) {
  const base = []; // [clause, ...params]
  const cj = JSON.stringify(f.colls);
  if (f.colls.length) base.push([`b.id IN (SELECT work_id FROM holding WHERE lib_id IN (${ID_LIST}))`, cj]);
  if (f.avail) base.push(f.colls.length ? [`b.id IN (SELECT work_id FROM holding WHERE lib_id IN (${ID_LIST}) AND (always=1 OR avail>0))`, cj]
    // all libraries: EXISTS walks each candidate work's own holdings and stops at the first one free (1.5 s at half the
    // national size); IN built the set of every available holding in the country first (45 s)
    : ['EXISTS (SELECT 1 FROM holding h WHERE h.work_id=b.id AND (h.always=1 OR h.avail>0))']);
  if (f.lang.length) base.push([`b.lang IN (${f.lang.map(() => '?').join(',')})`, ...f.lang]);
  if (f.fmt.length) {
    const fm = formats().filter((x) => f.fmt.includes(x.code)).reduce((a, x) => a + 2 ** x.id, 0);
    if (fm) base.push(['(b.fmt_mask & ?) != 0', fm]);
  }
  if (f.y1) base.push(['b.pub_date >= ?', `${f.y1}`]);
  if (f.y2) base.push(['b.pub_date < ?', `${f.y2 + 1}`]);
  // Facet predicates. A rare facet drives the page query through an IN-subquery (index lookup, then sort);
  // common facets use EXISTS so the popularity-ordered scan can stop after one page.
  const facets = [
    ...f.genre.map((id) => ({ id, tbl: 'work_subject', col: 'subject_id', n: memo('sn:' + id, () => q('SELECT n FROM subject WHERE id=?').get(id)?.n ?? 0) })),
    ...f.tag.map((id) => ({ id, tbl: 'work_tag', col: 'tag_id', n: memo('tn:' + id, () => q('SELECT n FROM tag WHERE id=?').get(id)?.n ?? 0) })),
    ...(f.author ? [{ id: f.author, tbl: 'work_author', col: 'author_id', n: memo('an:' + f.author, () => q('SELECT n FROM author WHERE id=?').get(f.author)?.n ?? 0) }] : [])
  ];
  let driver = null;
  for (const x of facets) if (x.n < 8000 && (!driver || x.n < driver.n)) driver = x;
  const exists = (x) => [`EXISTS (SELECT 1 FROM ${x.tbl} z WHERE z.work_id=b.id AND z.${x.col}=?)`, x.id];
  const pageClauses = [...base, ...facets.map((x) => (x === driver ? [`b.id IN (SELECT work_id FROM ${x.tbl} WHERE ${x.col}=?)`, x.id] : exists(x)))];
  const flat = (cl) => ({ where: cl.length ? ' AND ' + cl.map((c) => c[0]).join(' AND ') : '', params: cl.flatMap((c) => c.slice(1)) });
  const out = flat(pageClauses);
  out.any = pageClauses.length > 0;
  out.scopeOnly = base.length === 1 && f.colls.length > 0 && !f.avail && !facets.length;     // scope is the only filter -> facets can be tallied from in-memory columns
  out.single = facets.length === 1 && pageClauses.length === 1 ? facets[0].n : null;
  if (facets.length) {
    const d = facets.reduce((a, x) => (x.n < a.n ? x : a));
    const cl = [...base, ...facets.filter((x) => x !== d).map(exists)];
    const r = flat(cl);
    out.count = { sql: `SELECT count(*) c FROM ${d.tbl} d0 JOIN work b ON b.id=d0.work_id WHERE d0.${d.col}=?${r.where}`, params: [d.id, ...r.params] };
  }
  else if (out.scopeOnly) {
    out.count = { sql: `SELECT count(DISTINCT work_id) c FROM holding WHERE lib_id IN (${ID_LIST})`, params: [cj] };
  }
  return out;
}

/* ------------------------------------------------------------------ card projection */
/** a result card; `chips` = the libraries (the visitor's, or the selected ones) that can lend it, from chipsFor */
export function card(r, chips = []) {
  return {
    id: r.id, title: r.title, subtitle: r.subtitle, author: r.author, authorId: r.author_id || null, series: r.series, seriesId: r.series_id || null, seriesPos: r.series_pos ?? null, year: r.pub_date ? r.pub_date.slice(0, 4) : null,
    lang: r.lang, cover: `/covers/${r.id}-s.webp`, color: r.color ? '#' + r.color : null, isbn: r.isbn, nLibs: r.n_libs || 0, rating: r.rating_n >= 5 ? { avg: r.rating, n: r.rating_n } : undefined, editions: r.n_editions > 1 ? r.n_editions : undefined, chips
  };
}
/** cards for a page of rows, with their library chips (one query) */
export function cards(rows, f = null) {
  const sel = f && f.scope !== 'all' && f.scope !== 'mine' ? f.slugs : [];
  const ch = chipsFor(rows.map((r) => r.id), sel);
  return rows.map((r) => card(r, ch.get(r.id) || []));
}

/* ------------------------------------------------------------------ ISBN */
/** ISBN-shaped query -> {ids, isbn, kind: exact|fixed|prefix|none, note}.  A valid ISBN-10/13 is looked up as is; a bad check digit is
 *  repaired when that finds a book, and a short number (a prefix, or an ISBN-10 without its check digit) lists the books it starts. */
function isbnLookup(raw, max = 24) {
  const d = isbnDigits(raw);
  if (!d) return null;
  const exact = (i) => q('SELECT work_id FROM isbn WHERE isbn=?').all(i).map((r) => r.work_id);
  const prefix = (p) => q('SELECT i.work_id FROM isbn i JOIN work b ON b.id=i.work_id WHERE i.isbn >= ? AND i.isbn < ? GROUP BY i.work_id ORDER BY b.pop DESC LIMIT ?').all(p, p + '\uffff', max).map((r) => r.work_id);
  if ((d.length === 13 && isbn13Ok(d)) || (d.length === 10 && isbn10Ok(d))) {
    const i13 = isbn13(d), ids = exact(i13);
    return { ids, isbn: i13, kind: 'exact', note: ids.length ? null : `No book with ISBN ${i13} in the indexed libraries.` };
  }
  const tries = [];
  if (d.length === 13) { const f = d.slice(0, 12) + isbn13Check(d.slice(0, 12)); tries.push(['fixed', () => exact(f), f], ['prefix', () => prefix(d.slice(0, 12)), d.slice(0, 12)]); }
  else {
    if (/^97[89]/.test(d) && d.length >= 9) tries.push(['prefix', () => prefix(d), d]);
    if (d.length === 10) { const f = isbn13(d); tries.push(['fixed', () => exact(f), f]); }
    if (d.length === 9 || d.length === 10) tries.push(['prefix', () => prefix('978' + d.slice(0, 9)), '978' + d.slice(0, 9)]);
  }
  for (const [kind, fn, val] of tries) {
    const ids = fn();
    if (!ids.length) continue;
    const note = kind === 'fixed'
      ? `“${d}” is not a valid ISBN (the check digit is wrong). The closest valid number is ${val}.`
      : `“${d}” is not a complete ISBN. ${ids.length === max ? 'At least ' : ''}${ids.length} ${ids.length === 1 ? 'book has an ISBN' : 'books have an ISBN'} starting with ${val}.`;
    return { ids, isbn: kind === 'fixed' ? val : null, kind, note };
  }
  return { ids: [], isbn: null, kind: 'none', note: d.length >= 10 ? `“${d}” is not a valid ISBN (check digit mismatch) and no book matches it. Check the number on the back cover.` : `“${d}” looks like part of an ISBN, but no book's ISBN starts with it.` };
}

/* ------------------------------------------------------------------ spelling + match building */
/** words() that glues apostrophes ("Ender's" -> "enders") so a typed "enders game" and the title agree */
const wordsA = (s) => words((s || '').replace(/['’‘`]/g, ''));
const STOPW = new Set(['the', 'a', 'an', 'of', 'and', 'or', 'on', 'in', 'to', 'for', 'at', 'by', 'is', 'it', 'my', 'with', 'from', 'i']);

function termInfo(t) {
  return memo('t:' + t, () => q('SELECT id, df FROM term WHERE term=?').get(t) || null);
}
function corrections(t) {
  return memo('c:' + t, () => {
    if (t.length < 3) return [];
    const dels = new Set([t]);
    for (let i = 0; i < t.length; i++) dels.add(t.slice(0, i) + t.slice(i + 1));
    const arr = [...dels];
    const rows = db().prepare(`SELECT DISTINCT tm.term, tm.df FROM spell s JOIN term tm ON tm.id=s.term_id WHERE s.del IN (${arr.map(() => '?').join(',')})`).all(...arr);
    const maxd = t.length >= 9 ? 2 : 1;
    const short = t.length === 3;                       // 3-letter typos ("grl"): one edit, same first letter, common words only
    const out = [];
    for (const r of rows) {
      if (r.term === t) continue;
      const d = dl(t, r.term, maxd);
      if (d <= maxd && (d === 1 || r.term[0] === t[0]) && (!short || (r.term[0] === t[0] && r.df >= 200))) out.push({ term: r.term, df: r.df, d });
    }
    out.sort((a, b) => a.d - b.d || b.df - a.df);
    return out.slice(0, 4);
  });
}
function prefixCount(t) {
  return memo('p:' + t, () => {
    const r = q('SELECT count(*) c FROM term WHERE term >= ? AND term < ?').get(t, t + '\uffff');
    return r.c;
  });
}

const qt = (s) => '"' + s.replace(/"/g, '') + '"';

/**
 * Parse a user query into field groups, then build an FTS5 MATCH string:
 *  - last token also matches as a prefix (search-as-you-type)
 *  - tokens with no / rare exact hits are replaced / augmented by spelling candidates (deletes-1 index + Damerau distance)
 *  - very common words are dropped when other words exist; unknown words are dropped (reported)
 */
export function parseQuery(raw, mode = 'all') {
  let text = (raw || '').trim();
  const groups = [];
  const fieldRe = /\b(title|author|by|series|desc|genre|subject)\s*:\s*(?:"([^"]+)"|(\S+))/gi;
  const filters = [];
  text = text.replace(fieldRe, (_, f, a, b) => {
    f = f.toLowerCase(); const v = a || b;
    if (f === 'genre' || f === 'subject') filters.push(v);
    else groups.push({ field: f === 'by' ? 'author' : f, text: v });
    return ' ';
  }).trim();
  const phrases = [];
  text = text.replace(/"([^"]+)"/g, (_, p) => { phrases.push(p); return ' '; }).trim();
  for (const p of phrases) groups.push({ field: mode === 'all' ? 'all' : mode, text: p, phrase: true });
  if (text) groups.push({ field: mode, text });
  const typing = !/\s$/.test(raw || '');
  return { groups, genreWords: filters, typing, raw: (raw || '').trim() };
}

function buildMatch(pq) {
  const N = totalBooks();
  const exprs = [], info = { tokens: [], dropped: [], corrected: [], fuzzy: false, all: [] };
  const colFilter = { title: '{title subtitle}', author: '{author}', series: '{series}' };
  let gi = 0;
  for (const g of pq.groups) {
    if (g.field === 'desc') continue;
    const ws = wordsA(g.text).filter((w) => w.length > 1 || /\d/.test(w));
    if (!ws.length) continue;
    const isLast = gi === pq.groups.length - 1 || false;
    gi++;
    if (g.phrase) { const e = qt(ws.join(' ')); exprs.push(colFilter[g.field] ? `${colFilter[g.field]} : ${e}` : e); info.all.push(...ws); continue; }
    const parts = [];
    const ti = ws.map((w) => ({ w, info: termInfo(w) }));
    const hasContent = ti.some((x) => !x.info || x.info.df <= N * 0.08);
    ti.forEach((x, i) => {
      const last = i === ti.length - 1 && pq.typing && isLast;
      const df = x.info ? x.info.df : 0;
      info.all.push(x.w);
      if (hasContent && df > N * 0.08 && ti.length > 1 && !last) { info.dropped.push(x.w); return; }  // stop word
      const alts = [];
      const exactOk = df >= 3;
      if (df > 0) alts.push(qt(x.w));
      if (x.w.length >= 4 && x.w.endsWith('s') && !/\d/.test(x.w)) alts.push(qt(x.w.slice(0, -1) + ' s'));   // enders -> "ender s" (the FTS tokenizer splits Ender's)
      if (last && x.w.length >= 2 && (x.w.length >= 3 || df === 0 || ws.length === 1)) alts.push(qt(x.w) + '*');
      let cor = [];
      if (!exactOk && !(last && df > 0 && prefixCount(x.w) >= 3)) cor = corrections(x.w);   // a typed-so-far word that is not itself a word may still be a typo
      if (cor.length > 1 && ti.length > 1) {
        // choose between equally-plausible spellings by how well they co-occur with the other (known) words
        const others = ti.filter((o) => o !== x).map((o) => (o.info && o.info.df >= 3 ? o.w : (corrections(o.w)[0] || {}).term)).filter(Boolean).map(qt);
        if (others.length) {
          cor = cor.map((c) => ({ ...c, co: memo('co:' + c.term + '|' + others.join(), () => {
            try { return q(`SELECT count(*) c FROM (SELECT rowid FROM fts_book WHERE fts_book MATCH ? LIMIT 200)`).get(qt(c.term) + ' AND ' + others.join(' AND ')).c; } catch { return 0; }
          }) }));
          cor.sort((a, b) => b.co - a.co || a.d - b.d || b.df - a.df);
        }
      }
      if (cor.length) {
        // only keep corrections that are clearly more plausible than the literal term
        const keep = cor.filter((c) => c.d <= 1 || df === 0).slice(0, 3);
        for (const c of keep) alts.push(qt(c.term));
        if (keep.length && df < 3) { info.fuzzy = true; info.corrected.push([x.w, keep[0].term]); }
      }
      if (!alts.length) { info.dropped.push(x.w); info.unknown = (info.unknown || 0) + 1; return; }
      parts.push(alts.length > 1 ? '(' + alts.join(' OR ') + ')' : alts[0]);
    });
    if (parts.length) { const e = parts.join(' AND '); exprs.push(colFilter[g.field] ? `${colFilter[g.field]} : (${e})` : `(${e})`); }
  }
  info.match = exprs.join(' AND ');
  return info;
}

function trigramCandidates(rawq, limit = 400) {
  const text = fold(rawq).replace(/[^\p{L}\p{N} ]+/gu, ' ').replace(/\s+/g, ' ').trim();
  if (text.length < 3) return [];
  const grams = new Set();
  for (const w of text.split(' ')) for (let i = 0; i + 3 <= w.length; i++) grams.add(w.slice(i, i + 3));
  if (!grams.size) return [];
  const arr = [...grams];
  const counts = db().prepare(`SELECT term, doc FROM fts_tri_v WHERE term IN (${arr.map(() => '?').join(',')})`).all(...arr);
  const df = new Map(counts.map((c) => [c.term, c.doc]));
  const ranked = arr.map((g) => [g, df.get(g) ?? 0]).filter((x) => x[1] > 0).sort((a, b) => a[1] - b[1]).slice(0, 7);
  if (!ranked.length) return [];
  const m = ranked.map((x) => qt(x[0])).join(' OR ');
  try {
    return q(`SELECT rowid AS id, bm25(fts_tri) AS s FROM fts_tri WHERE fts_tri MATCH ? ORDER BY s LIMIT ?`).all(m, limit);
  } catch { return []; }
}

/* ------------------------------------------------------------------ ranking */
function tokenSim(t, cand, last) {
  if (t === cand) return 1;
  if (last && cand.startsWith(t)) return 0.92;
  if (t.length >= 3 && Math.abs(t.length - cand.length) <= 2) {
    const d = dl(t, cand, t.length >= 4 ? 2 : 1);
    if (d <= (t.length >= 4 ? 2 : 1)) return Math.max(0, 1 - d / Math.max(t.length, cand.length) - 0.05 - (t[0] !== cand[0] ? 0.12 : 0));   // a wrong first letter is a rarer typo
  }
  return 0;
}
/** scores every row; also leaves r.tmin (weakest content word of the query) and r.tsim (mean) for the confidence test */
function rank(rows, scores, qw, nlib) {
  const maxS = Math.max(1e-9, ...rows.map((r) => scores.get(r.id) || 0));
  const qj = qw.join(' ');
  for (const r of rows) {
    const tw = wordsA(`${r.title} ${r.subtitle || ''}`), aw = wordsA(r.author || ''), sw = wordsA(r.series || '');
    let sum = 0, min = 1, content = 0;
    const used = new Set();
    qw.forEach((t, i) => {
      const last = i === qw.length - 1;
      let best = 0;
      for (const w of tw) { const s = tokenSim(t, w, last); if (s > best) { best = s; if (s >= 0.7) used.add(w); } if (best === 1) break; }
      if (best < 1) for (const w of aw) { const s = 0.9 * tokenSim(t, w, last); if (s > best) best = s; }
      if (best < 1) for (const w of sw) { const s = 0.7 * tokenSim(t, w, last); if (s > best) best = s; }
      sum += best;
      if (!STOPW.has(t) || qw.length === 1) { content++; if (best < min) min = best; }
    });
    r.tsim = qw.length ? sum / qw.length : 0;
    r.tmin = content ? min : r.tsim;
    // how much of the title the query accounts for ("Educated" beats "How to Educate a Citizen" for "educatd")
    const tc = wordsA(r.title).filter((w) => !STOPW.has(w));
    const cover = tc.length ? tc.filter((w) => used.has(w)).length / tc.length : 0;
    const tj = wordsA(r.title).join(' ');
    let bonus = 0;
    if (tj === qj) bonus = 0.35; else if (tj.startsWith(qj)) bonus = 0.18; else if (tj.includes(qj)) bonus = 0.08;
    r.score = 0.30 * ((scores.get(r.id) || 0) / maxS) + 0.46 * r.tsim + 0.10 * cover + 0.14 * Math.min(1, r.pop / 1500) + 0.04 * (r.n_libs / Math.max(1, nlib)) + bonus;
  }
}

/* ------------------------------------------------------------------ facets */
/** the libraries listed in the filter panel: the visitor's own, then any others selected */
function shownLibs(f) {
  return [...new Set([...mineSlugs(), ...(f?.slugs || [])])].map(libBySlug).filter(Boolean);
}
/** per shown library, how many of `ids` it can lend (holdings at it or its consortium) */
function libCounts(ids, f) {
  const show = shownLibs(f), out = new Map();
  if (!show.length || !ids.length) return out;
  const anc = show.map((l) => ({ l, ids: ancestry(l).map((a) => a.id) }));
  const all = [...new Set(anc.flatMap((x) => x.ids))];
  const per = new Map();
  for (const r of q(`SELECT work_id, lib_id FROM holding WHERE work_id IN (${ID_LIST}) AND lib_id IN (${ID_LIST})`).all(JSON.stringify([...ids]), JSON.stringify(all))) {
    let s = per.get(r.lib_id); if (!s) per.set(r.lib_id, (s = new Set())); s.add(r.work_id);
  }
  for (const { l, ids: a } of anc) {
    const u = new Set(); for (const x of a) for (const w of per.get(x) || []) u.add(w);
    out.set(l.slug, u.size);
  }
  return out;
}
/** the same per library, over every work matching a browse filter (SQL, no id list) */
function libCountsWhere(fs, f) {
  const out = new Map();
  for (const l of shownLibs(f)) {
    const ids = JSON.stringify(ancestry(l).map((a) => a.id));
    out.set(l.slug, memo(`lc:${l.slug}:${fs.where}:${JSON.stringify(fs.params)}`, () =>
      q(`SELECT count(DISTINCT h.work_id) c FROM holding h JOIN work b ON b.id=h.work_id WHERE h.lib_id IN (${ID_LIST})${fs.where}`).get(ids, ...fs.params).c));
  }
  return out;
}

export function facetsFor(ids, f, approx = false) {
  const j = JSON.stringify(ids);
  const rows = q(`SELECT b.lang, b.fmt_mask FROM work b WHERE b.id IN (${ID_LIST})`).all(j);
  const lang = new Map(), fmtN = new Map();
  for (const r of rows) {
    lang.set(r.lang, (lang.get(r.lang) || 0) + 1);
    for (const x of formats()) if (hasBit(r.fmt_mask, x.id)) fmtN.set(x.code, (fmtN.get(x.code) || 0) + 1);
  }
  const genres = q(`SELECT s.id, s.name, count(*) n FROM work_subject bs JOIN subject s ON s.id=bs.subject_id WHERE bs.work_id IN (${ID_LIST}) GROUP BY s.id ORDER BY n DESC LIMIT 60`).all(j);
  const tagRows = q(`SELECT t.id, t.type, t.name, count(*) n FROM work_tag bt JOIN tag t ON t.id=bt.tag_id WHERE bt.work_id IN (${ID_LIST}) AND t.n >= 5 GROUP BY t.id ORDER BY n DESC`).all(j);
  const tags = { audience: [], bisac: [], series: [], publisher: [] };
  for (const t of tagRows) if (tags[t.type] && tags[t.type].length < (t.type === 'bisac' ? 40 : 20)) tags[t.type].push(t);
  return packFacets({ lang, libN: libCounts(ids, f), fmtN, genres, tags, approx, f });
}
/** Exact facets over every work matching a browse filter (no 2,500-row cap): typed-array tallies for language, format, genres and tags. */
function exactFacets(fs, f) {
  const csr = getCSR();
  const fmts = formats();
  const lang = new Map(), fmtN = new Map();
  const ids = Int32Array.from(fs.scopeOnly
    ? q(`SELECT DISTINCT work_id FROM holding WHERE lib_id IN (${ID_LIST})`).pluck().all(JSON.stringify(f.colls))
    : q(`SELECT b.id FROM work b WHERE 1=1${fs.where}`).pluck().all(...fs.params));
  if (fs.scopeOnly) cache.set('cnt:' + fs.where + JSON.stringify(fs.params), ids.length);   // the exact total falls out of the same pass
  const lc = new Map(), fmC = new Int32Array(fmts.length);
  const fbit = fmts.map((x) => 2 ** x.id), small = fbit.every((b) => b < 2 ** 30);
  for (const id of ids) {
    if (id > csr.maxBook || !csr.have[id]) continue;
    const lg = csr.lang[id]; lc.set(lg, (lc.get(lg) || 0) + 1);
    const fm = csr.fmt[id];
    for (let i = 0; i < fmts.length; i++) if (small ? (fm & fbit[i]) !== 0 : hasBit(fm, fmts[i].id)) fmC[i]++;
  }
  for (const [k, n] of lc) lang.set(csr.langs[k], n);
  fmts.forEach((x, i) => fmC[i] && fmtN.set(x.code, fmC[i]));
  const sc = tally(csr.subj, ids, csr.maxS);
  const top = topN(sc, 60);
  const names = new Map(db().prepare(`SELECT id, name FROM subject WHERE id IN (${ID_LIST})`).all(JSON.stringify(top.map((x) => x[0]))).map((r) => [r.id, r.name]));
  const genres = top.map(([id, n]) => ({ id, name: names.get(id), n }));
  const tm = memo('tagmeta', () => new Map(q("SELECT id, type, name FROM tag WHERE n >= 5 AND type IN ('audience','bisac','series','publisher')").all().map((r) => [r.id, r])));
  const tc = tally(csr.tag, ids, csr.maxT);
  const tags = { audience: [], bisac: [], series: [], publisher: [] };
  for (const [id, n] of topN(tc, 20000)) { const m = tm.get(id); if (m && tags[m.type].length < (m.type === 'bisac' ? 40 : 20)) tags[m.type].push({ id, type: m.type, name: m.name, n }); }
  return packFacets({ lang, libN: libCountsWhere(fs, f), fmtN, genres, tags, approx: false, f });
}
function packFacets({ lang, libN, fmtN, genres, tags, approx, f }) {
  const mine = mineSlugs();
  return {
    approx,
    genres,
    tags,
    languages: [...lang].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([code, n]) => ({ code, name: langName(code), n })),
    formats: formats().filter((x) => fmtN.get(x.code)).map((x) => ({ code: x.code, name: fmtName(x), n: fmtN.get(x.code) })).sort((a, b) => b.n - a.n),
    libraries: shownLibs(f).map((l) => ({ slug: l.slug, name: l.name, mine: mine.includes(l.slug), n: libN.get(l.slug) || 0 }))
  };
}
function globalFacets(f) {
  const base = memo('gfacets', () => {
    const lang = new Map(q('SELECT lang, count(*) c FROM work GROUP BY lang').all().map((r) => [r.lang, r.c]));
    const fmtN = new Map();
    for (const r of q('SELECT fmt_mask, count(*) c FROM work GROUP BY fmt_mask').all())
      for (const x of formats()) if (hasBit(r.fmt_mask, x.id)) fmtN.set(x.code, (fmtN.get(x.code) || 0) + r.c);
    const genres = q('SELECT id, name, n FROM subject ORDER BY n DESC LIMIT 60').all();
    const tags = { audience: [], bisac: [], series: [], publisher: [] };
    for (const t of q('SELECT id, type, name, n FROM tag WHERE n >= 5 ORDER BY n DESC').all())
      if (tags[t.type] && tags[t.type].length < (t.type === 'bisac' ? 40 : 20)) tags[t.type].push(t);
    return { lang, fmtN, genres, tags };
  });
  return packFacets({ ...base, libN: libCountsWhere({ where: '', params: [] }, f), approx: false, f });
}
function selectedInfo(f) {
  const out = { genres: [], tags: [], author: null };
  if (f.genre.length) out.genres = q(`SELECT id, name, n FROM subject WHERE id IN (${f.genre.map(() => '?').join(',')})`).all(...f.genre);
  if (f.tag.length) out.tags = q(`SELECT id, type, name, n FROM tag WHERE id IN (${f.tag.map(() => '?').join(',')})`).all(...f.tag);
  if (f.author) out.author = q('SELECT id, name, n FROM author WHERE id=?').get(f.author) || null;
  return out;
}

/* ------------------------------------------------------------------ main search */
export function search(sp, { mode = 'all' } = {}) {
  const t0 = performance.now();
  fresh();
  const f = parseFilters(sp);
  const raw = (sp.get ? sp.get('q') : sp.q) || '';
  mode = (sp.get ? sp.get('in') : sp.in) || mode;
  if (!['all', 'title', 'author', 'series', 'desc'].includes(mode)) mode = 'all';
  const fs = filterSql(f);
  const res = { q: raw, mode, filters: f, sel: selectedInfo(f), items: [], total: 0, page: f.page, per: f.per, via: 'browse', ms: 0 };
  const nlib = memo('maxlibs', () => Math.max(1, q('SELECT max(n_libs) FROM work').pluck().get() || 1));

  // ---- ISBN
  const ib = isbnLookup(raw);
  if (ib) {
    const rows = ib.ids.length ? db().prepare(`SELECT ${COLS_FN()} FROM work b WHERE b.id IN (${ID_LIST})`).all(JSON.stringify(ib.ids)) : [];
    res.via = 'isbn'; res.isbn = ib.isbn; res.isbnKind = ib.kind;
    res.items = cards(rows, f); res.total = rows.length;
    res.facets = null; res.ms = performance.now() - t0;
    if (ib.note) res.note = ib.note;
    return res;
  }

  // ---- "books like X" / "similar to X" / "if you liked X" -> resolve X by ISBN or fuzzy title, return its neighbours
  const lk = LIKE_RE.exec(raw);
  if (lk && !/^[a-z]+:/i.test(lk[1])) {
    let want = lk[1].trim().replace(/^["“'‘]|["”'’?.!]+$/g, ''), hint = null;
    const by = /^(.+?)\s+by\s+(.+)$/i.exec(want);
    if (by) { want = by[1]; hint = words(by[2]); }
    let hit = null;
    const isb = isbnLookup(want, 1);
    if (isb) { if (isb.ids.length) hit = { id: isb.ids[0] }; }
    else {
      const sp2 = new URLSearchParams(); sp2.set('q', want); sp2.set('in', 'title'); sp2.set('libs', 'all'); sp2.set('per', '6');
      const items = search(sp2).items;
      hit = (hint && items.find((x) => hint.every((w) => words(x.author).includes(w)))) || items[0];
    }
    if (hit) {
      const sm = similar(hit.id, sp, 60);
      if (sm) {
        const per = f.per, off = (f.page - 1) * per;
        res.via = 'similar'; res.like = sm.base; res.items = sm.items.slice(off, off + per); res.total = sm.items.length;
        res.note = `Books similar to “${sm.base.title}”`; res.facets = null; res.ms = performance.now() - t0;
        return res;
      }
    }
  }

  const pq = parseQuery(raw, mode);
  // genre:xxx typed in the box -> resolve into filter
  for (const gw of pq.genreWords) {
    const s = q('SELECT id FROM subject WHERE lower(name) = ? OR lower(name) LIKE ? ORDER BY n DESC LIMIT 1').get(gw.toLowerCase(), gw.toLowerCase() + '%');
    if (s && !f.genre.includes(s.id)) f.genre.push(s.id);
  }
  const fs2 = pq.genreWords.length ? filterSql(f) : fs;

  const textGroups = pq.groups.filter((g) => g.text && words(g.text).length);
  if (!textGroups.length) return browse(res, f, fs2, t0);

  // ---- text search
  let cand = new Map(); // id -> bm25 positive score
  let info = { all: [], corrected: [], dropped: [] };
  const descGroups = textGroups.filter((g) => g.field === 'desc');
  if (descGroups.length === textGroups.length) {
    res.via = 'description';
    const m = descGroups.flatMap((g) => words(g.text)).map(qt).join(' AND ');
    try { for (const r of q('SELECT rowid AS id, rank AS s FROM fts_desc WHERE fts_desc MATCH ? ORDER BY rank LIMIT ?').all(m, CAP)) cand.set(r.id, -r.s); } catch {}
    info.all = descGroups.flatMap((g) => words(g.text));
  } else {
    info = buildMatch(pq);
    res.via = 'fts';
    if (info.match) {
      try {
        for (const r of q(`SELECT rowid AS id, bm25(fts_book, 10, 4, 8, 6, 1) AS s FROM fts_book WHERE fts_book MATCH ? ORDER BY s LIMIT ?`).all(info.match, CAP)) cand.set(r.id, -r.s);
      } catch (e) { res.matchError = String(e.message || e); }
    }
    if (cand.size < 6 && mode !== 'author' && pq.groups.every((g) => !g.phrase)) {
      const tri = trigramCandidates(info.all.join(' ') || raw);
      if (tri.length) {
        let added = 0;
        for (const r of tri) if (!cand.has(r.id)) { cand.set(r.id, -r.s * 0.6); added++; }
        if (added) res.via = cand.size === added ? 'fuzzy' : 'fts+fuzzy';
      }
    }
    if (cand.size < 6 && mode === 'all' && info.all.length) {
      const m = info.all.filter((w) => w.length > 2).map(qt).join(' OR ');
      if (m) try { for (const r of q('SELECT rowid AS id, rank AS s FROM fts_desc WHERE fts_desc MATCH ? ORDER BY rank LIMIT 300').all(m)) if (!cand.has(r.id)) cand.set(r.id, -r.s * 0.15); res.via += '+desc'; } catch {}
    }
  }
  if (info.corrected && info.corrected.length) {
    let dym = raw; for (const [a, b] of info.corrected) dym = dym.replace(new RegExp('\\b' + a + '\\b', 'i'), b);
    if (dym.toLowerCase() !== raw.toLowerCase()) res.didYouMean = dym;
  }
  const ids = [...cand.keys()];
  if (!ids.length) { res.facets = null; res.ms = performance.now() - t0; return res; }
  const rows = db().prepare(`SELECT ${COLS_FN()} FROM work b WHERE b.id IN (${ID_LIST})${fs2.where}`).all(JSON.stringify(ids), ...fs2.params);
  const qw = info.all.length ? info.all : wordsA(raw);
  rank(rows, cand, qw, nlib);
  if (rows.length && /fuzzy/.test(res.via) && Math.max(...rows.map((r) => r.tmin)) < 0.5) res.weak = true;   // only trigram look-alikes, nothing really matches
  const sort = f.sort && f.sort !== 'relevance' ? f.sort : 'relevance';
  if (sort === 'relevance') rows.sort((a, b) => b.score - a.score);
  else sortRows(rows, sort);
  // one row of `work` is one card: editions were grouped by the crawler (shelf-crawler internal/match)
  res.total = rows.length; res.capped = ids.length >= CAP;
  res.sort = sort;
  const start = (f.page - 1) * f.per;
  res.items = cards(rows.slice(start, start + f.per), f);
  res.facets = facetsFor(rows.map((r) => r.id), f, res.capped);
  res.ms = performance.now() - t0;
  return res;
}

const weighted = (r) => (r.rating == null ? 0 : (r.rating * r.rating_n + 38) / (r.rating_n + 10));
function sortRows(rows, sort) {
  const cmp = {
    popular: (a, b) => b.pop - a.pop,
    newest: (a, b) => (b.pub_date || '').localeCompare(a.pub_date || '') || b.pop - a.pop,
    oldest: (a, b) => (a.pub_date || '9').localeCompare(b.pub_date || '9') || b.pop - a.pop,
    title: (a, b) => (a.title || '').localeCompare(b.title || ''),
    author: (a, b) => (a.author || '').localeCompare(b.author || ''),
    libraries: (a, b) => b.n_libs - a.n_libs || b.pop - a.pop,
    rated: (a, b) => Number(a.rating == null) - Number(b.rating == null) || weighted(b) - weighted(a) || b.pop - a.pop
  }[sort];
  rows.sort(cmp);
}

function browse(res, f, fs, t0) {
  const sort = f.sort && f.sort !== 'relevance' ? f.sort : 'popular';
  res.sort = sort; res.via = 'browse';
  const start = (f.page - 1) * f.per;
  const order = orderFor(sort);
  const sql = `SELECT ${COLS_FN()} FROM work b WHERE 1=1${fs.where} ORDER BY ${order} LIMIT ? OFFSET ?`;
  const rows = q(sql).all(...fs.params, f.per, start);
  res.items = cards(rows, f);
  const key = 'cnt:' + fs.where + JSON.stringify(fs.params) + mineSlugs().join(',');
  if (fs.scopeOnly) memo('fac:' + key, () => exactFacets(fs, f));   // fills the total as a side effect (cheaper than a COUNT(*))
  res.total = fs.single != null ? fs.single : fs.count ? memo(key, () => q(fs.count.sql).get(...fs.count.params).c)
    : fs.any ? memo(key, () => q(`SELECT count(*) c FROM work b WHERE 1=1${fs.where}`).get(...fs.params).c) : totalBooks();
  if (!fs.any) res.facets = globalFacets(f);
  else {
    res.facets = memo('fac:' + key, () => exactFacets(fs, f));
  }
  res.ms = performance.now() - t0;
  return res;
}

/* ------------------------------------------------------------------ suggestions */
/** authors (3+ books) whose name has a near-spelling of every query word; best-known first */
function fuzzyAuthors(ws) {
  const list = memo('author-words', () => q('SELECT id, name, n FROM author WHERE n >= 3 ORDER BY n DESC').all().map((a) => ({ ...a, w: wordsA(a.name) })));
  const out = [];
  for (const a of list) {
    let sum = 0;
    for (let i = 0; i < ws.length; i++) {
      let best = 0;
      for (const w of a.w) { const sc = tokenSim(ws[i], w, i === ws.length - 1); if (sc > best) best = sc; if (best === 1) break; }
      if (best < 0.7) { sum = -1; break; }
      sum += best;
    }
    if (sum > 0) { out.push({ id: a.id, name: a.name, n: a.n, s: sum / ws.length + Math.min(0.2, a.n / 5000) }); }
  }
  return out.sort((x, y) => y.s - x.s).slice(0, 4).map(({ s, ...r }) => r);
}
export function suggest(raw, limit = 6) {
  fresh();
  const t0 = performance.now();
  const text = (raw || '').trim();
  const out = { q: text, books: [], authors: [], genres: [], ms: 0 };
  if (text.length < 2) return out;
  const ib = isbnLookup(text, limit);
  if (ib) {
    if (ib.ids.length) out.books = cards(db().prepare(`SELECT ${COLS_FN()} FROM work b WHERE b.id IN (${ID_LIST})`).all(JSON.stringify(ib.ids.slice(0, limit))));
    out.confident = ib.kind === 'exact' && out.books.length > 0; out.note = ib.note || null;
    out.ms = performance.now() - t0; return out;
  }
  const pq = parseQuery(text, 'all');
  const info = buildMatch(pq);
  const cand = new Map();
  if (info.match) try { for (const r of q('SELECT rowid AS id, bm25(fts_book, 10, 4, 8, 6, 1) AS s FROM fts_book WHERE fts_book MATCH ? ORDER BY s LIMIT 400').all(info.match)) cand.set(r.id, -r.s); } catch {}
  const qw = info.all.length ? info.all : wordsA(text);
  const score = () => {
    if (!cand.size) return [];
    const rows = db().prepare(`SELECT ${COLS_FN()} FROM work b WHERE b.id IN (${ID_LIST})`).all(JSON.stringify([...cand.keys()]));
    rank(rows, cand, qw, memo('maxlibs', () => Math.max(1, q('SELECT max(n_libs) FROM work').pluck().get() || 1)));
    return rows.sort((a, b) => b.score - a.score);
  };
  if (cand.size < 3) for (const r of trigramCandidates(text, 60)) cand.set(r.id, -r.s * 0.6);
  let rows = score();
  if (cand.size && rows[0] && rows[0].tmin < 0.65) {                 // nothing close by words: widen with trigram look-alikes and rank again
    let added = 0;
    for (const r of trigramCandidates(info.all.join(' ') || text, 300)) if (!cand.has(r.id)) { cand.set(r.id, -r.s * 0.6); added++; }
    if (added) rows = score();
  }
  if (rows.length) {
    out.books = cards(rows.slice(0, limit));
    out.top = { tmin: +rows[0].tmin.toFixed(2), tsim: +rows[0].tsim.toFixed(2) };
    out.confident = rows[0].tmin >= 0.65;
  } else out.confident = false;
  // authors
  const ws = words(text).filter((w) => w.length > 1);
  if (ws.length) {
    const m = ws.map((w, i) => (i === ws.length - 1 ? qt(w) + '*' : qt(w))).join(' AND ');
    try {
      const ids = q('SELECT rowid AS id FROM fts_author WHERE fts_author MATCH ? LIMIT 80').all(m).map((r) => r.id);
      if (ids.length) out.authors = db().prepare(`SELECT id, name, n FROM author WHERE id IN (${ID_LIST}) ORDER BY n DESC LIMIT 4`).all(JSON.stringify(ids));
    } catch {}
    if (!out.authors.length && ws.length <= 3 && ws.join('').length >= 4) {         // typo in a name ("tolkein"): fuzzy-match author words
      const near = fuzzyAuthors(ws);
      if (near.length) {
        out.authors = near;
        if (!out.confident || (out.top?.tmin ?? 0) < 0.9) {                           // the title matches are look-alikes; show the author's best-known books instead
          const top = db().prepare(`SELECT ${COLS_FN()} FROM work b WHERE b.author_id=? AND b.lang='en' ORDER BY b.pop DESC, b.n_libs DESC LIMIT ?`).all(near[0].id, limit);
          if (top.length) out.books = cards(top);
        }
      }
    }
  }
  const tl = fold(text);
  out.genres = memo('subjects', () => q('SELECT id, name, n FROM subject ORDER BY n DESC').all()).filter((s) => fold(s.name).includes(tl)).slice(0, 3);
  out.ms = performance.now() - t0;
  return out;
}

/* ------------------------------------------------------------------ similar */
/** Neighbours of one book. Engine lives in similar.js (embedding scan + series/author candidates + rerank). */
export function similar(id, sp, limit = 30) {
  fresh();
  return similarBooks(id, parseFilters(sp || new URLSearchParams()), limit, { COLS: COLS_FN(), cards, filterSql });
}


export function cardsByIds(ids) {
  fresh();
  if (!ids.length) return [];
  const rows = db().prepare(`SELECT ${COLS_FN()} FROM work b WHERE b.id IN (${ID_LIST})`).all(JSON.stringify(ids));
  const cs = cards(rows);
  const m = new Map(cs.map((c) => [c.id, c]));
  return ids.map((i) => m.get(i)).filter(Boolean);
}
export function homeStats() {
  fresh();
  return memo('stats', () => ({ books: totalBooks(), libraries: indexedLibraries().length, authors: q('SELECT count(*) c FROM author').get().c }));
}

/** The home page's "Try" chips: the index's most popular titles (short, distinct, single books), each checked to find
 *  itself with the real search. Cached until the index changes. */
export function trySuggestions(n = 6) {
  fresh();
  return memo('try', () => {
    const out = [], seen = new Set();
    const rows = q(`SELECT id, title FROM work WHERE twin_of IS NULL AND bundle = 0 AND length(title) <= 32
      ORDER BY pop DESC LIMIT 80`).all();
    for (const w of rows) {
      const k = w.title.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      try { if (!search(new URLSearchParams({ q: w.title })).items.slice(0, 5).some((x) => x.id === w.id)) continue; } catch { continue; }
      out.push(w.title);
      if (out.length >= n) break;
    }
    return out;
  });
}

/** The "How to search" guide's examples, picked from the open index and each checked to find books, so the guide never
 *  shows a search that comes back empty here. Keys: phrase, author, title, series, genre, desc, like; a missing key means no
 *  working example was found (the guide then words that line without one). Cached until the index changes. */
export function guideExamples() {
  fresh();
  return memo('guide', () => {
    const total = (query) => { try { return search(new URLSearchParams({ q: query })).total; } catch { return 0; } };
    const first = (cands, ok = (x) => total(x) > 0) => { for (const c of cands) if (c && ok(c)) return c; return null; };
    const chips = new Set(trySuggestions().map((t) => t.toLowerCase()));   // show other books than the "Try" row
    const top = q(`SELECT id, title, author FROM work WHERE twin_of IS NULL AND bundle = 0 AND lang = 'en' ORDER BY pop DESC LIMIT 120`).all()
      .filter((w) => !chips.has(w.title.toLowerCase()));
    const lc = (x) => x.toLowerCase().replace(/[“”"]/g, '');
    const out = {};
    out.phrase = first(top.filter((w) => w.title.split(/\s+/).length >= 3 && w.title.length <= 28).map((w) => `"${lc(w.title)}"`));
    out.author = first(q(`SELECT a.name FROM work w JOIN author a ON a.id=w.author_id WHERE a.n >= 3 GROUP BY a.id ORDER BY max(w.pop) DESC LIMIT 30`)
      .pluck().all().filter((n) => n && n.includes(' ') && !/anonymous|various|staff|editors?/i.test(n)).map((n) => 'author: ' + lc(n.split(/\s+/).pop())));
    out.title = first(top.filter((w) => /^[A-Za-z]{3,14}$/.test(w.title)).map((w) => 'title: ' + lc(w.title)));
    out.series = first(q(`SELECT s.name FROM work w JOIN series s ON s.id=w.series_id WHERE s.n >= 3 AND length(s.name) <= 24 GROUP BY s.id
      ORDER BY max(w.pop) DESC LIMIT 30`).pluck().all().map((n) => 'series: ' + lc(n)));
    out.genre = first(q(`SELECT name FROM subject WHERE n >= 20 AND length(name) <= 20 ORDER BY n DESC LIMIT 15`).pluck().all()
      .filter((n) => !/^(fiction|nonfiction|literature)$/i.test(n)).map((n) => 'genre: ' + lc(n)));
    out.desc = first(['dragons', 'murder', 'wedding', 'pandemic', 'detective', 'magic', 'island'].map((w) => 'desc: ' + w), (x) => total(x) >= 3);
    out.like = first(top.filter((w) => w.title.length <= 24).map((w) => 'books like ' + lc(w.title)),
      (x) => { try { return search(new URLSearchParams({ q: x })).items.length > 0; } catch { return false; } });
    for (const k of Object.keys(out)) if (!out[k]) delete out[k];
    return out;
  });
}

export { COLS_FN as COLS, filterSql };

/** Synchronous startup work, awaited by the server init hook before adapter-node accepts requests. */
export function warmFacets() {
  try { fresh(); getCSR(); search(new URLSearchParams()); return true; }
  catch (e) { console.error('warmFacets', e.body?.message ?? e.message); return false; }
}
