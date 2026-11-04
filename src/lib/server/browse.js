/** Browse pages: books by one author, one series, the series index.  Everything is deduped across editions
 *  (same normalised title + language = one entry; the representative is the one in most libraries, then most popular). */
import { db, q, fresh, memo, libraries } from './db.js';
import { COLS, card, parseFilters, filterSql, ID_LIST } from './search.js';
import { titleKey, clusterWorks, sameWork, sameTitleLoose, isCombo, coverPath } from './util.js';

const PAGE = 48;

function dedupe(rows) {
  return clusterWorks(rows, (r) => titleKey(r.title) + '|' + r.lang).map((cl) => {
    let best = cl[0];
    for (const r of cl) if (r.n_libs > best.n_libs || (r.n_libs === best.n_libs && r.pop > best.pop)) best = r;
    return { ...best, _eds: cl.length };
  });
}

/** Same title (normalised) by the same author in several languages ("Dune" x3) -> one entry, in English when there is one, else the one
 *  in most libraries; the other languages ride along as _langs for a "+N languages" note. */
function foldLanguages(items) {
  return clusterWorks(items, (r) => { const k = titleKey(r.title); return k.length > 3 ? k : k + '#' + r.id; }).map((g) => {
    if (g.length === 1) return g[0];
    g = [...g].sort((a, b) => (b.lang === 'en') - (a.lang === 'en') || b.n_libs - a.n_libs || b.pop - a.pop);
    const [rep, ...rest] = g;
    return { ...rep, _eds: g.reduce((n, x) => n + x._eds, 0), _langs: [...new Set(rest.map((x) => x.lang).filter((l) => l && l !== rep.lang))] };
  });
}

const SORT = {
  popular: (a, b) => b.pop - a.pop || a.id - b.id,
  newest: (a, b) => (b.pub_date || '').localeCompare(a.pub_date || '') || b.pop - a.pop,
  oldest: (a, b) => (a.pub_date || '9').localeCompare(b.pub_date || '9') || b.pop - a.pop,
  title: (a, b) => (a.st || '').localeCompare(b.st || '') || b.pop - a.pop
};

const scopeFilters = (f) => ({ ...f, genre: [], tag: [], author: null });

export function authorBooks(id, sp) {
  fresh();
  const t0 = performance.now();
  const a = q('SELECT id, name, n FROM author WHERE id=?').get(id);
  if (!a) return null;
  const f = parseFilters(sp);
  const fs = filterSql(scopeFilters(f));
  const sel = (roleSql, w, params) => db().prepare(`SELECT ${COLS},b.st FROM book b WHERE b.id IN (SELECT book_id FROM book_author WHERE author_id=?${roleSql})${w}`).all(id, ...params);
  let role = " AND role='Author'";
  let rows = sel(role, fs.where, fs.params);
  let all = sel(role, '', []);
  if (!all.length) { role = ''; rows = sel('', fs.where, fs.params); all = sel('', '', []); }   // illustrator / translator / editor only
  const items = f.lang.length ? dedupe(rows) : foldLanguages(dedupe(rows)), allItems = foldLanguages(dedupe(all));
  const sort = SORT[f.sort] ? f.sort : 'popular';
  items.sort(SORT[sort]);
  const seriesN = new Map();
  for (const r of items) if (r.series_id) seriesN.set(r.series_id, (seriesN.get(r.series_id) || 0) + 1);
  const series = [...seriesN].sort((x, y) => y[1] - x[1]).slice(0, 8).map(([sid, n]) => ({ id: sid, n, name: q('SELECT name FROM series WHERE id=?').get(sid)?.name }));
  const page = Math.min(f.page, Math.max(1, Math.ceil(items.length / PAGE)));
  return {
    author: a, sort, scope: f.scope, slugs: f.slugs, page, pages: Math.max(1, Math.ceil(items.length / PAGE)), per: PAGE,
    total: items.length, totalAll: allItems.length, rawTotal: rows.length, merged: rows.length - items.length,
    series: series.filter((s) => s.name),
    items: items.slice((page - 1) * PAGE, page * PAGE).map((r) => ({ ...card(r), editions: r._eds, alsoLangs: r._langs?.length ? r._langs : undefined })),
    ms: performance.now() - t0
  };
}

/* ------------------------------------------------------------------ series */
export function seriesBooks(id, sp) {
  fresh();
  const t0 = performance.now();
  const s = q('SELECT id, name, n FROM series WHERE id=?').get(id);
  if (!s) return null;
  const f = parseFilters(sp);
  const fs = filterSql({ ...scopeFilters(f), lang: [], fmt: f.fmt });
  const rows = db().prepare(`SELECT ${COLS},b.st FROM book b WHERE b.series_id=?${fs.where}`).all(id, ...fs.params);
  const allRows = db().prepare(`SELECT ${COLS},b.st FROM book b WHERE b.series_id=?`).all(id);
  // language: the series' main language by default (translations would otherwise appear as extra volumes)
  const langN = new Map();
  for (const r of rows.length ? rows : allRows) langN.set(r.lang, (langN.get(r.lang) || 0) + 1);
  const langs = [...langN].sort((a, b) => b[1] - a[1]);
  // default: an explicit ?lang, else English when the series has an English edition (the reader's language), else the biggest one
  const lang = f.lang[0] || (langN.has('en') ? 'en' : langs[0]?.[0]) || 'en';
  let items = dedupe(rows.filter((r) => r.lang === lang));
  // the same book at the same position under a slightly different title ("Hobbit" / "Hobbitus Ille", a bundle containing it): only when the titles really
  // are close (see sameTitleLoose); distinct books that happen to share a duplicated position + author stay separate
  const keep = [];
  items.sort((a, b) => (a.series_pos ?? 1e9) - (b.series_pos ?? 1e9) || b.n_libs - a.n_libs || b.pop - a.pop);
  const sameAuthor = (x, y) => (x.author_id ?? x.author) === (y.author_id ?? y.author);
  for (const r of items) {
    const i = r.series_pos == null ? -1 : keep.findIndex((x) => x.series_pos === r.series_pos && sameAuthor(x, r) && (sameWork(x, r) || sameTitleLoose(x, r)));
    if (i < 0) { keep.push(r); continue; }
    const x = keep[i];
    if (isCombo(x.title) && !isCombo(r.title)) { r._eds += x._eds; keep[i] = r; } else x._eds += r._eds;   // a bundle folds into the book it contains, not the other way round
  }
  // an omnibus (titled like the series itself) sharing a volume number with a real volume is listed unnumbered, after the volumes
  const sk = titleKey(s.name || '');
  for (const r of keep) if (sk && titleKey(r.title) === sk && keep.some((x) => x !== r && x.series_pos === r.series_pos && titleKey(x.title) !== sk)) r.series_pos = null;
  keep.sort((a, b) => (a.series_pos ?? 1e9) - (b.series_pos ?? 1e9) || (a.pub_date || '9').localeCompare(b.pub_date || '9') || b.pop - a.pop);
  const authors = new Map();
  for (const r of keep) if (r.author_id) authors.set(r.author_id, { id: r.author_id, name: r.author, n: (authors.get(r.author_id)?.n || 0) + 1 });
  const totalAll = dedupe(allRows.filter((r) => r.lang === lang)).length;
  return {
    series: s, scope: f.scope, slugs: f.slugs, lang, langs: langs.map(([c, n]) => ({ code: c, n })),
    total: keep.length, totalAll, ordered: keep.filter((r) => r.series_pos != null).length,
    authors: [...authors.values()].sort((a, b) => b.n - a.n).slice(0, 4),
    items: keep.map((r) => ({ ...card(r), editions: r._eds })), ms: performance.now() - t0
  };
}

function seriesScope(mask) {
  return memo('series-scope:' + mask, () => {
    const rows = mask
      ? q('SELECT series_id, count(*) n FROM book WHERE series_id IS NOT NULL AND (lib_mask & ?) != 0 GROUP BY series_id').all(mask)
      : q('SELECT series_id, count(*) n FROM book WHERE series_id IS NOT NULL GROUP BY series_id').all();
    return new Map(rows.map((r) => [r.series_id, r.n]));
  });
}
const sfold = (s) => (s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

export function seriesIndex(sp) {
  fresh();
  const f = parseFilters(sp);
  const text = (sp.get('q') || '').trim();
  const inScope = seriesScope(f.mask || 0);
  const all = memo('series-all', () => q('SELECT id, name, n FROM series').all().map((s) => ({ ...s, k: sfold(s.name) })));
  const ws = sfold(text).split(' ').filter(Boolean);
  let list = all.filter((s) => inScope.has(s.id) && ws.every((w) => s.k.includes(w)));
  const first = sfold(text);
  const rank = (s) => (first && s.k === first ? 0 : first && s.k.startsWith(first) ? 1 : 2);
  const sort = sp.get('sort') === 'name' ? 'name' : 'size';
  list.sort((a, b) => (text ? rank(a) - rank(b) : 0) || (sort === 'name' ? a.k.localeCompare(b.k) : inScope.get(b.id) - inScope.get(a.id) || a.k.localeCompare(b.k)));
  const per = 48, pages = Math.max(1, Math.ceil(list.length / per));
  const page = Math.min(f.page, pages);
  const items = list.slice((page - 1) * per, page * per).map((s) => {
    const top = db().prepare('SELECT id, title, author, author_id, color, rid FROM book WHERE series_id=? ORDER BY (series_pos IS NULL), series_pos, pop DESC LIMIT 1').get(s.id);
    return { id: s.id, name: s.name, n: inScope.get(s.id), total: s.n, author: top?.author, authorId: top?.author_id, cover: top ? { id: top.id, title: top.title, author: top.author, cover: coverPath(top.id, top.rid), color: top.color ? '#' + top.color : null } : null };
  });
  return { q: text, sort, scope: f.scope, slugs: f.slugs, total: list.length, page, pages, items };
}
