/** Browse pages: books by one author, one series, the series index.  Everything is deduped across editions
 *  (same normalised title + language = one entry; the representative is the one in most libraries, then most popular). */
import { db, q, fresh, memo, libraries } from './db.js';
import { COLS, card, parseFilters, filterSql, ID_LIST } from './search.js';
import { titleKey, nearTwin, tw } from './util.js';

const PAGE = 48;

function dedupe(rows) {
  const best = new Map();
  for (const r of rows) {
    const k = titleKey(r.title) + '|' + r.lang;
    const e = best.get(k);
    if (!e) best.set(k, { r, n: 1 });
    else {
      e.n++;
      const better = r.n_libs > e.r.n_libs || (r.n_libs === e.r.n_libs && r.pop > e.r.pop);
      if (better) e.r = r;
    }
  }
  return [...best.values()].map((e) => ({ ...e.r, _eds: e.n }));
}

/** Same title (normalised) by the same author in several languages ("Dune" x3) -> one entry, in English when there is one, else the one
 *  in most libraries; the other languages ride along as _langs for a "+N languages" note. */
function foldLanguages(items) {
  const groups = new Map();
  for (const r of items) { const k = titleKey(r.title); const g = groups.get(k); if (g && k.length > 3) g.push(r); else groups.set(k + (g ? '#' + r.id : ''), [r]); }
  const out = [];
  for (const g of groups.values()) {
    if (g.length === 1) { out.push(g[0]); continue; }
    g.sort((a, b) => (b.lang === 'en') - (a.lang === 'en') || b.n_libs - a.n_libs || b.pop - a.pop);
    const [rep, ...rest] = g;
    out.push({ ...rep, _eds: g.reduce((n, x) => n + x._eds, 0), _langs: [...new Set(rest.map((x) => x.lang).filter((l) => l && l !== rep.lang))] });
  }
  return out;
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
  // same volume number + same author and one title contains the other ("Dune" / "Dune (Deluxe Edition)") -> one entry
  const keep = [];
  items.sort((a, b) => (a.series_pos ?? 1e9) - (b.series_pos ?? 1e9) || b.n_libs - a.n_libs || b.pop - a.pop);
  for (const r of items) {
    const k = titleKey(r.title);
    const twin = r.series_pos != null && keep.find((x) => x.series_pos === r.series_pos && (x.author || '') === (r.author || '') && (titleKey(x.title).includes(k) || k.includes(titleKey(x.title))));
    if (twin) twin._eds += r._eds; else keep.push(r);
  }
  // the same book under a slightly different title (Hobbit / Hobbitus Ille): same position, same first author, near-identical title words
  for (let i = keep.length - 1; i > 0; i--) {
    const r = keep[i], twin = keep.slice(0, i).find((x) => x.series_pos === r.series_pos && x.series_pos != null && x.author_id === r.author_id && nearTwin(tw(x.title), tw(r.title)));
    if (twin) { twin._eds += r._eds; keep.splice(i, 1); }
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
    const top = db().prepare('SELECT id, title, author, author_id, color FROM book WHERE series_id=? ORDER BY (series_pos IS NULL), series_pos, pop DESC LIMIT 1').get(s.id);
    return { id: s.id, name: s.name, n: inScope.get(s.id), total: s.n, author: top?.author, authorId: top?.author_id, cover: top ? { id: top.id, title: top.title, author: top.author, cover: `/covers/${top.id}-s.webp`, color: top.color ? '#' + top.color : null } : null };
  });
  return { q: text, sort, scope: f.scope, slugs: f.slugs, total: list.length, page, pages, items };
}
