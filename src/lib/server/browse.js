/** Browse pages: books by one author, one series, the series index. Editions are already one work each (the crawler grouped
 *  them); the same title in several languages shares `family_id`, and series twins (an omnibus or a near-identical edition at
 *  the same position) point at the kept work with `twin_of`. */
import { db, q, fresh, memo, ID_LIST } from './db.js';
import { COLS, cards, parseFilters, filterSql } from './search.js';
import { titleKey } from './util.js';

const PAGE = 48;

/** Same title by the same author in several languages ("Dune" x3) -> one entry: the family's representative when it is in the
 *  list (English if any), else the most-held; the others ride along as _langs for a "+N languages" note. */
function foldLanguages(items) {
  const fam = new Map(), out = [];
  for (const r of items) {
    const g = fam.get(r.family_id);
    if (!g) { const x = { rep: r, rest: [] }; fam.set(r.family_id, x); out.push(x); continue; }
    if (r.id === r.family_id || (g.rep.id !== g.rep.family_id && (r.n_libs > g.rep.n_libs || (r.n_libs === g.rep.n_libs && r.pop > g.rep.pop)))) { g.rest.push(g.rep); g.rep = r; }
    else g.rest.push(r);
  }
  return out.map(({ rep, rest }) => ({ ...rep, _langs: [...new Set(rest.map((x) => x.lang).filter((l) => l && l !== rep.lang))] }));
}

const SORT = {
  popular: (a, b) => b.pop - a.pop || a.id - b.id,
  newest: (a, b) => (b.pub_date || '').localeCompare(a.pub_date || '') || b.pop - a.pop,
  oldest: (a, b) => (a.pub_date || '9').localeCompare(b.pub_date || '9') || b.pop - a.pop,
  title: (a, b) => (a.st || '').localeCompare(b.st || '') || b.pop - a.pop
};

const scopeFilters = (f) => ({ ...f, genre: [], tag: [], author: null });

function toCards(rows, f) {
  const cs = cards(rows, f);
  return cs.map((c, i) => ({ ...c, alsoLangs: rows[i]._langs?.length ? rows[i]._langs : undefined }));
}

export function authorBooks(id, sp) {
  fresh();
  const t0 = performance.now();
  const a = q('SELECT id, name, n FROM author WHERE id=?').get(id);
  if (!a) return null;
  const f = parseFilters(sp);
  const fs = filterSql(scopeFilters(f));
  const sel = (roleSql, w, params) => db().prepare(`SELECT ${COLS()},b.st FROM work b WHERE b.id IN (SELECT work_id FROM work_author WHERE author_id=?${roleSql})${w}`).all(id, ...params);
  let role = " AND role='Author'";
  let rows = sel(role, fs.where, fs.params);
  let all = sel(role, '', []);
  if (!all.length) { role = ''; rows = sel('', fs.where, fs.params); all = sel('', '', []); }   // illustrator / translator / editor only
  const items = f.lang.length ? rows : foldLanguages(rows), allItems = foldLanguages(all);
  const sort = SORT[f.sort] ? f.sort : 'popular';
  items.sort(SORT[sort]);
  const seriesN = new Map();
  for (const r of items) if (r.series_id) seriesN.set(r.series_id, (seriesN.get(r.series_id) || 0) + 1);
  const series = [...seriesN].sort((x, y) => y[1] - x[1]).slice(0, 8).map(([sid, n]) => ({ id: sid, n, name: q('SELECT name FROM series WHERE id=?').get(sid)?.name }));
  const page = Math.min(f.page, Math.max(1, Math.ceil(items.length / PAGE)));
  return {
    author: a, sort, scope: f.scope, slugs: f.slugs, page, pages: Math.max(1, Math.ceil(items.length / PAGE)), per: PAGE,
    total: items.length, totalAll: allItems.length, rawTotal: rows.length, merged: rows.length - items.length,
    names: q('SELECT name FROM author_name WHERE author_id=? ORDER BY name').pluck().all(id),
    series: series.filter((s) => s.name),
    items: toCards(items.slice((page - 1) * PAGE, page * PAGE), f),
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
  const rows = db().prepare(`SELECT ${COLS()},b.st FROM work b WHERE b.series_id=? AND b.twin_of IS NULL${fs.where}`).all(id, ...fs.params);
  const allRows = db().prepare(`SELECT ${COLS()},b.st FROM work b WHERE b.series_id=? AND b.twin_of IS NULL`).all(id);
  // language: the series' main language by default (translations would otherwise appear as extra volumes)
  const langN = new Map();
  for (const r of rows.length ? rows : allRows) langN.set(r.lang, (langN.get(r.lang) || 0) + 1);
  const langs = [...langN].sort((a, b) => b[1] - a[1]);
  // default: an explicit ?lang, else English when the series has an English edition (the reader's language), else the biggest one
  const lang = f.lang[0] || (langN.has('en') ? 'en' : langs[0]?.[0]) || 'en';
  const keep = rows.filter((r) => r.lang === lang);
  // an omnibus (titled like the series itself) sharing a volume number with a real volume is listed unnumbered, after the volumes
  const sk = titleKey(s.name || '');
  for (const r of keep) if (sk && titleKey(r.title) === sk && keep.some((x) => x !== r && x.series_pos === r.series_pos && titleKey(x.title) !== sk)) r.series_pos = null;
  keep.sort((a, b) => (a.series_pos ?? 1e9) - (b.series_pos ?? 1e9) || (a.pub_date || '9').localeCompare(b.pub_date || '9') || b.pop - a.pop);
  const authors = new Map();
  for (const r of keep) if (r.author_id) authors.set(r.author_id, { id: r.author_id, name: r.author, n: (authors.get(r.author_id)?.n || 0) + 1 });
  const totalAll = allRows.filter((r) => r.lang === lang).length;
  return {
    series: s, scope: f.scope, slugs: f.slugs, lang, langs: langs.map(([c, n]) => ({ code: c, n })),
    total: keep.length, totalAll, ordered: keep.filter((r) => r.series_pos != null).length,
    authors: [...authors.values()].sort((a, b) => b.n - a.n).slice(0, 4),
    items: toCards(keep, f), ms: performance.now() - t0
  };
}

function seriesScope(f) {
  const key = 'series-scope:' + JSON.stringify(f.colls);
  return memo(key, () => {
    const rows = f.colls.length
      ? q(`SELECT series_id, count(*) n FROM work WHERE series_id IS NOT NULL AND twin_of IS NULL AND id IN (SELECT work_id FROM holding WHERE lib_id IN (${ID_LIST})) GROUP BY series_id`).all(JSON.stringify(f.colls))
      : q('SELECT series_id, count(*) n FROM work WHERE series_id IS NOT NULL AND twin_of IS NULL GROUP BY series_id').all();
    return new Map(rows.map((r) => [r.series_id, r.n]));
  });
}
const sfold = (s) => (s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

export function seriesIndex(sp) {
  fresh();
  const f = parseFilters(sp);
  const text = (sp.get('q') || '').trim();
  const inScope = seriesScope(f);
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
    const top = db().prepare('SELECT id, title, author, author_id, color FROM work WHERE series_id=? AND twin_of IS NULL ORDER BY (series_pos IS NULL), series_pos, pop DESC LIMIT 1').get(s.id);
    return { id: s.id, name: s.name, n: inScope.get(s.id), total: s.n, author: top?.author, authorId: top?.author_id, cover: top ? { id: top.id, title: top.title, author: top.author, cover: `/covers/${top.id}-s.webp`, color: top.color ? '#' + top.color : null } : null };
  });
  return { q: text, sort, scope: f.scope, slugs: f.slugs, total: list.length, page, pages, items };
}
