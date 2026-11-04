import { q, db, fresh, memo, cache, libraries, libById, totalBooks, myFormats } from './db.js';
import { similarBooks } from './similar.js';
import { getCSR, tally, topN } from './csr.js';
import { sameAuthorish, sameWork, words, fold, dl, isbn13, isbnDigits, isbn13Ok, isbn10Ok, isbn13Check, coverUrl, titleKey, setInitialCounter, coverPath } from './util.js';

// "V. E. Schwab" = "Victoria Schwab" only while they are the only spellings with that surname + initial (see util.js sameAuthor1)
setInitialCounter((surname, initial) => memo('initials', () => {
  const m = new Map();
  for (const n of q('SELECT norm FROM author').pluck().all()) { const t = n.split(' '); if (t.length > 1) { const k = t.at(-1) + '|' + t[0][0]; m.set(k, (m.get(k) || 0) + 1); } }
  return m;
}).get(surname + '|' + initial) || 0);

const COLS = 'b.id,b.title,b.subtitle,b.author,b.series,b.pub_date,b.lang,b.cov,b.rid,b.color,b.pop,b.n_libs,b.lib_mask,b.avail_mask,b.fmt_mask,b.isbn,b.author_id,b.series_id,b.series_pos,b.pages,b.grade';
const SORTS = {
  popular: 'b.pop DESC, b.id',
  newest: "b.pub_date DESC, b.pop DESC",
  oldest: "b.pub_date ASC, b.pop DESC",
  title: 'b.st ASC, b.id',
  author: 'b.sa ASC, b.st ASC',
  libraries: 'b.n_libs DESC, b.pop DESC',
  available: null                  // free at the libraries in scope first, then popular (needs the mask: see availOrder)
};
/** page-count and reading-level bands for the `len` / `rl` filters: [from, to) */
export const LENGTHS = { short: [1, 200, 'Under 200 pages'], medium: [200, 400, '200–400 pages'], long: [400, 100000, 'Over 400 pages'] };
export const LEVELS = { k2: [0, 3, 'Grades K–2'], g35: [3, 6, 'Grades 3–5'], g68: [6, 9, 'Grades 6–8'], g912: [9, 13, 'Grades 9–12'] };
const anyBit = (mask, sel) => { for (let i = 0; sel >= 2 ** i; i++) if (hasBit(sel, i) && hasBit(mask, i)) return true; return false; };
const CAP = 2500;
/** "books like X", "similar to X", "more like X", "if you liked X", "read-alikes for X", "what to read after X" ... */
const LIKE_RE = new RegExp('^\\s*(?:(?:some|any|good|great|more|other)?\\s*(?:books?|novels?|titles?|ebooks?|reads?|stories|something|anything|stuff)\\s+)*' +
  '(?:(?:that\\s+(?:are|is)\\s+)?(?:like|similar\\s+(?:books?|novels?|titles?|reads?|ebooks?)\\s+(?:to|as|for)|similar\\s+to|such\\s+as|in\\s+the\\s+(?:style|vein)\\s+of|reminiscent\\s+of)|(?:read-?alikes?|recommendations?)\\s+(?:for|of|to)|' +
  'if\\s+you\\s+(?:liked|loved|enjoyed|enjoy|like|love)|what\\s+to\\s+read\\s+after|(?:more|another)\\s+like)[:\\s]+(.{2,})$', 'i');
const PER_DEFAULT = 24;
const hasBit = (mask, i) => Math.floor(mask / 2 ** i) % 2 === 1;
const ID_LIST = 'SELECT value FROM json_each(?)';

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
  const libs = libraries();
  const held = libs.filter((l) => l.held);
  let scope = g('libs') ?? (held.length ? 'cards' : 'all');
  let slugs = [];
  if (scope === 'cards') slugs = held.map((l) => l.slug);
  else if (scope !== 'all') slugs = csv(scope).filter((s) => libs.some((l) => l.slug === s));
  if (scope !== 'all' && scope !== 'cards' && !slugs.length) scope = 'all';
  const sel = libs.filter((l) => slugs.includes(l.slug));
  const mask = sel.reduce((a, l) => a + l.bit, 0) || 0;
  const nums = (k) => csv(g(k)).map(Number).filter(Number.isFinite);
  // no fmt param -> the visitor's own formats (cookie); fmt=any switches that off
  const fmtRaw = g('fmt'), mine = myFormats();
  return {
    scope, slugs, mask,
    avail: g('avail') === '1',
    lang: csv(g('lang')),
    fmt: fmtRaw === 'any' ? [] : fmtRaw ? csv(fmtRaw) : mine,
    fmtMine: !fmtRaw && mine.length > 0, myFmts: mine,
    genre: nums('genre'), tag: nums('tag'),
    xgenre: nums('xgenre'), xtag: nums('xtag'), xlang: csv(g('xlang')),
    len: csv(g('len')).filter((k) => LENGTHS[k]), rl: csv(g('rl')).filter((k) => LEVELS[k]),
    author: g('author') ? Number(g('author')) : null,
    y1: g('y1') ? Number(g('y1')) : null,
    y2: g('y2') ? Number(g('y2')) : null,
    sort: Object.hasOwn(SORTS, g('sort') || '') ? g('sort') : g('sort') === 'relevance' ? 'relevance' : null,
    page: Math.max(1, parseInt(g('page') || '1', 10) || 1),
    per: Math.min(100, Math.max(1, parseInt(g('per') || PER_DEFAULT, 10) || PER_DEFAULT))
  };
}

function filterSql(f) {
  const base = []; // [clause, ...params]
  const allMask = libraries().reduce((a, l) => a + l.bit, 0);
  if (f.mask) base.push(['(b.lib_mask & ?) != 0', f.mask]);
  if (f.avail) base.push(['(b.avail_mask & ?) != 0', f.mask || allMask]);
  if (f.lang.length) base.push([`b.lang IN (${f.lang.map(() => '?').join(',')})`, ...f.lang]);
  const marks = (a) => a.map(() => '?').join(',');
  if (f.xlang?.length) base.push([`b.lang NOT IN (${marks(f.xlang)})`, ...f.xlang]);
  if (f.xgenre?.length) base.push([`NOT EXISTS (SELECT 1 FROM book_subject z WHERE z.book_id=b.id AND z.subject_id IN (${marks(f.xgenre)}))`, ...f.xgenre]);
  if (f.xtag?.length) base.push([`NOT EXISTS (SELECT 1 FROM book_tags z WHERE z.book_id=b.id AND z.tag_id IN (${marks(f.xtag)}))`, ...f.xtag]);
  const bands = (col, keys, table) => keys.length && base.push([`(${keys.map(() => `(${col} >= ? AND ${col} < ?)`).join(' OR ')})`, ...keys.flatMap((k) => table[k].slice(0, 2))]);
  bands('b.pages', f.len || [], LENGTHS);
  bands('b.grade', f.rl || [], LEVELS);
  if (f.fmt.length) {
    const fm = formats().filter((x) => f.fmt.includes(x.code)).reduce((a, x) => a + 2 ** x.id, 0);
    if (fm) base.push(['(b.fmt_mask & ?) != 0', fm]);
  }
  if (f.y1) base.push(['b.pub_date >= ?', `${f.y1}`]);
  if (f.y2) base.push(['b.pub_date < ?', `${f.y2 + 1}`]);
  // Facet predicates. A rare facet drives the page query through an IN-subquery (index lookup, then sort);
  // common facets use EXISTS so the popularity-ordered scan can stop after one page.
  const facets = [
    ...f.genre.map((id) => ({ id, tbl: 'book_subject', col: 'subject_id', n: memo('sn:' + id, () => q('SELECT n FROM subject WHERE id=?').get(id)?.n ?? 0) })),
    ...f.tag.map((id) => ({ id, tbl: 'book_tags', col: 'tag_id', n: memo('tn:' + id, () => q('SELECT n FROM tag WHERE id=?').get(id)?.n ?? 0) })),
    ...(f.author ? [{ id: f.author, tbl: 'book_author', col: 'author_id', n: memo('an:' + f.author, () => q('SELECT n FROM author WHERE id=?').get(f.author)?.n ?? 0) }] : [])
  ];
  let driver = null;
  for (const x of facets) if (x.n < 8000 && (!driver || x.n < driver.n)) driver = x;
  const exists = (x) => [`EXISTS (SELECT 1 FROM ${x.tbl} z WHERE z.book_id=b.id AND z.${x.col}=?)`, x.id];
  const pageClauses = [...base, ...facets.map((x) => (x === driver ? [`b.id IN (SELECT book_id FROM ${x.tbl} WHERE ${x.col}=?)`, x.id] : exists(x)))];
  const flat = (cl) => ({ where: cl.length ? ' AND ' + cl.map((c) => c[0]).join(' AND ') : '', params: cl.flatMap((c) => c.slice(1)) });
  const out = flat(pageClauses);
  out.any = pageClauses.length > 0;
  out.maskOnly = base.length === 1 && !!f.mask && !facets.length;     // scope is the only filter -> facets can be tallied from in-memory columns
  out.single = facets.length === 1 && pageClauses.length === 1 ? facets[0].n : null;
  if (facets.length) {
    const d = facets.reduce((a, x) => (x.n < a.n ? x : a));
    const cl = [...base, ...facets.filter((x) => x !== d).map(exists)];
    const r = flat(cl);
    out.count = { sql: `SELECT count(*) c FROM ${d.tbl} d0 JOIN book b ON b.id=d0.book_id WHERE d0.${d.col}=?${r.where}`, params: [d.id, ...r.params] };
  }
  else if (base.length === 1 && f.mask && Number.isInteger(Math.log2(f.mask))) {
    out.count = { sql: 'SELECT count(DISTINCT book_id) c FROM avail WHERE lib_id=?', params: [Math.log2(f.mask)] };
  }
  return out;
}

/* ------------------------------------------------------------------ card projection */
export function card(r) {
  const libs = libraries();
  const have = [], av = [];
  for (const l of libs) {
    if (hasBit(r.lib_mask, l.id)) { have.push(l.id); if (hasBit(r.avail_mask, l.id)) av.push(l.id); }
  }
  return {
    id: r.id, title: r.title, subtitle: r.subtitle, author: r.author, authorId: r.author_id || null, series: r.series, seriesId: r.series_id || null, seriesPos: r.series_pos ?? null, year: r.pub_date ? r.pub_date.slice(0, 4) : null,
    lang: r.lang, cover: coverPath(r.id, r.rid), color: r.color ? '#' + r.color : null, isbn: r.isbn, libs: have, av,
    fmts: formats().filter((x) => hasBit(r.fmt_mask || 0, x.id)).map((x) => x.code), pages: r.pages || null
  };
}

/* ------------------------------------------------------------------ ISBN */
/** ISBN-shaped query -> {ids, isbn, kind: exact|fixed|prefix|none, note}.  A valid ISBN-10/13 is looked up as is; a bad check digit is
 *  repaired when that finds a book, and a short number (a prefix, or an ISBN-10 without its check digit) lists the books it starts. */
function isbnLookup(raw, max = 24) {
  const d = isbnDigits(raw);
  if (!d) return null;
  const exact = (i) => q('SELECT book_id FROM isbn WHERE isbn=?').all(i).map((r) => r.book_id);
  const prefix = (p) => q('SELECT i.book_id FROM isbn i JOIN book b ON b.id=i.book_id WHERE i.isbn >= ? AND i.isbn < ? GROUP BY i.book_id ORDER BY b.pop DESC LIMIT ?').all(p, p + '\uffff', max).map((r) => r.book_id);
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
export function facetsFor(ids, f, approx = false) {
  const j = JSON.stringify(ids);
  const libs = libraries();
  const rows = q(`SELECT b.lang, b.lib_mask, b.avail_mask, b.fmt_mask FROM book b WHERE b.id IN (${ID_LIST})`).all(j);
  const lang = new Map(), libN = new Map(), fmtN = new Map();
  for (const r of rows) {
    lang.set(r.lang, (lang.get(r.lang) || 0) + 1);
    for (const l of libs) if (hasBit(r.lib_mask, l.id)) libN.set(l.id, (libN.get(l.id) || 0) + 1);
    for (const x of formats()) if (hasBit(r.fmt_mask, x.id)) fmtN.set(x.code, (fmtN.get(x.code) || 0) + 1);
  }
  const genres = q(`SELECT s.id, s.name, count(*) n FROM book_subject bs JOIN subject s ON s.id=bs.subject_id WHERE bs.book_id IN (${ID_LIST}) GROUP BY s.id ORDER BY n DESC LIMIT 60`).all(j);
  const tagRows = q(`SELECT t.id, t.type, t.name, count(*) n FROM book_tags bt JOIN tag t ON t.id=bt.tag_id WHERE bt.book_id IN (${ID_LIST}) AND t.n >= 5 GROUP BY t.id ORDER BY n DESC`).all(j);
  const tags = { audience: [], bisac: [], series: [], publisher: [] };
  for (const t of tagRows) if (tags[t.type] && tags[t.type].length < (t.type === 'bisac' ? 40 : 20)) tags[t.type].push(t);
  return packFacets({ lang, libN, fmtN, genres, tags, approx, f });
}
/** Exact facets over every book matching a browse filter (no 3,000-row cap): group-by for language/library/format, typed-array tally for genres and tags. */
function exactFacets(fs, f) {
  const csr = getCSR();
  const libs = libraries(), fmts = formats();
  const lang = new Map(), libN = new Map(), fmtN = new Map();
  let ids;
  if (fs.maskOnly) {                                   // pure in-memory pass over the columns
    const mask = f.mask, out = [], lc = new Map(), libC = new Int32Array(libs.length), fmC = new Int32Array(fmts.length);
    const lbit = libs.map((l) => 2 ** l.id), fbit = fmts.map((x) => 2 ** x.id);
    const small = lbit.concat(fbit).every((b) => b < 2 ** 30);       // bit ops are safe (and fast) while every bit fits in 30 bits
    for (let id = 1; id <= csr.maxBook; id++) {
      if (!csr.have[id] || (csr.lib[id] & mask) === 0) continue;
      out.push(id);
      const lg = csr.lang[id]; lc.set(lg, (lc.get(lg) || 0) + 1);
      const lm = csr.lib[id], fm = csr.fmt[id];
      if (small) {
        for (let i = 0; i < lbit.length; i++) if ((lm & lbit[i]) !== 0) libC[i]++;
        for (let i = 0; i < fbit.length; i++) if ((fm & fbit[i]) !== 0) fmC[i]++;
      } else {
        for (let i = 0; i < libs.length; i++) if (hasBit(lm, libs[i].id)) libC[i]++;
        for (let i = 0; i < fmts.length; i++) if (hasBit(fm, fmts[i].id)) fmC[i]++;
      }
    }
    ids = Int32Array.from(out);
    cache.set('cnt:' + fs.where + JSON.stringify(fs.params), ids.length);   // the exact total falls out of the same pass
    for (const [k, n] of lc) lang.set(csr.langs[k], n);
    libs.forEach((l, i) => libC[i] && libN.set(l.id, libC[i]));
    fmts.forEach((x, i) => fmC[i] && fmtN.set(x.code, fmC[i]));
  } else {
    ids = Int32Array.from(q(`SELECT b.id FROM book b WHERE 1=1${fs.where}`).pluck().all(...fs.params));
    for (const r of q(`SELECT b.lang, b.lib_mask, b.fmt_mask, count(*) c FROM book b WHERE 1=1${fs.where} GROUP BY b.lang, b.lib_mask, b.fmt_mask`).all(...fs.params)) {
      lang.set(r.lang, (lang.get(r.lang) || 0) + r.c);
      for (const l of libs) if (hasBit(r.lib_mask, l.id)) libN.set(l.id, (libN.get(l.id) || 0) + r.c);
      for (const x of fmts) if (hasBit(r.fmt_mask, x.id)) fmtN.set(x.code, (fmtN.get(x.code) || 0) + r.c);
    }
  }
  const sc = tally(csr.subj, ids, csr.maxS);
  const top = topN(sc, 60);
  const names = new Map(db().prepare(`SELECT id, name FROM subject WHERE id IN (${ID_LIST})`).all(JSON.stringify(top.map((x) => x[0]))).map((r) => [r.id, r.name]));
  const genres = top.map(([id, n]) => ({ id, name: names.get(id), n }));
  const tm = memo('tagmeta', () => new Map(q("SELECT id, type, name FROM tag WHERE n >= 5 AND type IN ('audience','bisac','series','publisher')").all().map((r) => [r.id, r])));
  const tc = tally(csr.tag, ids, csr.maxT);
  const tags = { audience: [], bisac: [], series: [], publisher: [] };
  for (const [id, n] of topN(tc, 20000)) { const m = tm.get(id); if (m && tags[m.type].length < (m.type === 'bisac' ? 40 : 20)) tags[m.type].push({ id, type: m.type, name: m.name, n }); }
  return packFacets({ lang, libN, fmtN, genres, tags, approx: false, f });
}
function packFacets({ lang, libN, fmtN, genres, tags, approx, f }) {
  const libs = libraries();
  return {
    approx,
    genres,
    tags,
    languages: [...lang].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([code, n]) => ({ code, name: langName(code), n })),
    formats: formats().filter((x) => fmtN.get(x.code)).map((x) => ({ code: x.code, name: fmtName(x), n: fmtN.get(x.code) })).sort((a, b) => b.n - a.n),
    libraries: libs.map((l) => ({ slug: l.slug, name: l.name, n: libN.get(l.id) || 0 })),
    // share of books with a page count / reading level, so the UI can say how much a length or level filter can see
    known: memo('known', () => q('SELECT avg(coalesce(pages, 0) > 0) AS pages, avg(coalesce(grade, -1) >= 0) AS grade FROM book').get())
  };
}
function globalFacets() {
  return memo('gfacets', () => {
    const libs = libraries();
    const lang = new Map(q('SELECT lang, count(*) c FROM book GROUP BY lang').all().map((r) => [r.lang, r.c]));
    const libN = new Map(libs.map((l) => [l.id, l.n]));
    const fmtN = new Map();
    for (const r of q('SELECT fmt_mask, count(*) c FROM book GROUP BY fmt_mask').all())
      for (const x of formats()) if (hasBit(r.fmt_mask, x.id)) fmtN.set(x.code, (fmtN.get(x.code) || 0) + r.c);
    const genres = q('SELECT id, name, n FROM subject ORDER BY n DESC LIMIT 60').all();
    const tags = { audience: [], bisac: [], series: [], publisher: [] };
    for (const t of q('SELECT id, type, name, n FROM tag WHERE n >= 5 ORDER BY n DESC').all())
      if (tags[t.type] && tags[t.type].length < (t.type === 'bisac' ? 40 : 20)) tags[t.type].push(t);
    return packFacets({ lang, libN, fmtN, genres, tags, approx: false });
  });
}
function selectedInfo(f) {
  const out = { genres: [], tags: [], author: null, xgenres: [], xtags: [] };
  if (f.xgenre?.length) out.xgenres = q(`SELECT id, name FROM subject WHERE id IN (${f.xgenre.map(() => '?').join(',')})`).all(...f.xgenre);
  if (f.xtag?.length) out.xtags = q(`SELECT id, type, name FROM tag WHERE id IN (${f.xtag.map(() => '?').join(',')})`).all(...f.xtag);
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
  const nlib = Math.max(1, libraries().length);

  // ---- ISBN
  const ib = isbnLookup(raw);
  if (ib) {
    const rows = ib.ids.length ? db().prepare(`SELECT ${COLS} FROM book b WHERE b.id IN (${ID_LIST})`).all(JSON.stringify(ib.ids)) : [];
    res.via = 'isbn'; res.isbn = ib.isbn; res.isbnKind = ib.kind;
    res.items = rows.map(card); res.total = rows.length;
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
  const rows = db().prepare(`SELECT ${COLS} FROM book b WHERE b.id IN (${ID_LIST})${fs2.where}`).all(JSON.stringify(ids), ...fs2.params);
  const qw = info.all.length ? info.all : wordsA(raw);
  rank(rows, cand, qw, nlib);
  if (rows.length && /fuzzy/.test(res.via) && Math.max(...rows.map((r) => r.tmin)) < 0.5) res.weak = true;   // only trigram look-alikes, nothing really matches
  const sort = f.sort && f.sort !== 'relevance' ? f.sort : 'relevance';
  if (sort === 'relevance') rows.sort((a, b) => b.score - a.score);
  else sortRows(rows, sort, f);
  // collapse other editions of the same title by the same author in the same language ("frankenstein" had 7 in the first 48); the best-ranked one stays
  { const seen = new Map(); let w = 0;
    for (const r of rows) {
      const k = titleKey(r.title) + '|' + r.lang;
      const list = seen.get(k) || [];
      // same work (not another volume: "Kaguya-sama: Love Is War, Volume 2") by the same author, also under a spelling variant ("Mary W. Shelley" / "Mary Shelly")
      if (k.length > 6 && list.some((a) => sameAuthorish(a.author, r.author) && sameWork(a, r))) continue;
      list.push(r); seen.set(k, list); rows[w++] = r;
    }
    if (w < rows.length) { res.merged = rows.length - w; rows.length = w; } }
  res.total = rows.length; res.capped = ids.length >= CAP;
  res.sort = sort;
  const start = (f.page - 1) * f.per;
  res.items = rows.slice(start, start + f.per).map(card);
  res.facets = facetsFor(rows.map((r) => r.id), f, res.capped);
  res.ms = performance.now() - t0;
  return res;
}

function sortRows(rows, sort, f) {
  const m = f?.mask || libraries().reduce((a, l) => a + l.bit, 0);
  const cmp = {
    available: (a, b) => Number(anyBit(b.avail_mask, m)) - Number(anyBit(a.avail_mask, m)) || (b.score ?? 0) - (a.score ?? 0) || b.pop - a.pop,
    popular: (a, b) => b.pop - a.pop,
    newest: (a, b) => (b.pub_date || '').localeCompare(a.pub_date || '') || b.pop - a.pop,
    oldest: (a, b) => (a.pub_date || '9').localeCompare(b.pub_date || '9') || b.pop - a.pop,
    title: (a, b) => (a.title || '').localeCompare(b.title || ''),
    author: (a, b) => (a.author || '').localeCompare(b.author || ''),
    libraries: (a, b) => b.n_libs - a.n_libs || b.pop - a.pop
  }[sort];
  rows.sort(cmp);
}

/** "available first": books with a free copy at the libraries in scope, then by popularity. The mask is a computed integer, never user text. */
function availOrder(f) {
  const m = f.mask || libraries().reduce((a, l) => a + l.bit, 0);
  return `((b.avail_mask & ${Math.trunc(m)}) != 0) DESC, b.pop DESC, b.id`;
}

function browse(res, f, fs, t0) {
  const sort = f.sort && f.sort !== 'relevance' ? f.sort : 'popular';
  res.sort = sort; res.via = 'browse';
  const start = (f.page - 1) * f.per;
  const order = sort === 'available' ? availOrder(f) : SORTS[sort];
  const sql = `SELECT ${COLS} FROM b_view b WHERE 1=1${fs.where} ORDER BY ${order} LIMIT ? OFFSET ?`.replace('b_view', 'book');
  const rows = q(sql).all(...fs.params, f.per, start);
  res.items = rows.map(card);
  const key = 'cnt:' + fs.where + JSON.stringify(fs.params);
  if (fs.maskOnly) memo('fac:' + key, () => exactFacets(fs, f));   // fills the total as a side effect (cheaper than a COUNT(*))
  res.total = fs.single != null ? fs.single : fs.count ? memo(key, () => q(fs.count.sql).get(...fs.count.params).c)
    : fs.any ? memo(key, () => q(`SELECT count(*) c FROM book b WHERE 1=1${fs.where}`).get(...fs.params).c) : totalBooks();
  if (!fs.any) res.facets = globalFacets();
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
    if (ib.ids.length) out.books = db().prepare(`SELECT ${COLS} FROM book b WHERE b.id IN (${ID_LIST})`).all(JSON.stringify(ib.ids.slice(0, limit))).map(card);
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
    const rows = db().prepare(`SELECT ${COLS} FROM book b WHERE b.id IN (${ID_LIST})`).all(JSON.stringify([...cand.keys()]));
    rank(rows, cand, qw, libraries().length);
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
    out.books = rows.slice(0, limit).map(card);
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
          const top = db().prepare(`SELECT ${COLS} FROM book b WHERE b.author_id=? AND b.lang='en' ORDER BY b.pop DESC, b.n_libs DESC LIMIT ?`).all(near[0].id, limit);
          if (top.length) out.books = top.map(card);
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
  return similarBooks(id, parseFilters(sp || new URLSearchParams()), limit, { COLS, card, filterSql });
}

import zlib from 'node:zlib';
function require_inflate(buf) { try { return zlib.inflateSync(buf).toString('utf8'); } catch { return ''; } }
export { require_inflate as inflate };

export function cardsByIds(ids) {
  fresh();
  if (!ids.length) return [];
  const rows = db().prepare(`SELECT ${COLS} FROM book b WHERE b.id IN (${ID_LIST})`).all(JSON.stringify(ids));
  const m = new Map(rows.map((r) => [r.id, card(r)]));
  return ids.map((i) => m.get(i)).filter(Boolean);
}
export function homeStats() {
  fresh();
  return memo('stats', () => ({ books: totalBooks(), libraries: libraries().length, authors: q('SELECT count(*) c FROM author').get().c }));
}

export { COLS, filterSql, ID_LIST };

/** build the in-memory facet columns and the default-scope facets right after start-up so the first library-filter request is fast */
export function warmFacets() {
  try { fresh(); getCSR(); search(new URLSearchParams()); } catch (e) { console.error('warmFacets', e.message); }
}
