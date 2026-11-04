/**
 * Libraries: every US library a visitor can pick (table `library` of the index), the visitor's own choice (cookie
 * `shelf_libs`, a comma-separated list of slugs kept in the browser), and consortia: a library can borrow what its parent
 * consortium holds, so "my libraries" always expands to the libraries plus their ancestors before touching `holding`.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { q, fresh, memo, ID_LIST } from './db.js';
import { fold } from './util.js';

export const COOKIE = 'shelf_libs';
export const MAX_MINE = 20;
/** per-request context: { mine: [slug] } (set in hooks.server.js) */
export const requestStore = new AsyncLocalStorage();

export function allLibraries() {
  fresh();
  return memo('libs', () => {
    const rows = q(`SELECT id, slug, key, name, kind, parent_id AS parent, state, city, zip, lat, lon, indexed, n_works AS n,
      crawled_at AS crawledAt, avail_at AS availAt, home FROM library ORDER BY id`).all();
    const byId = new Map(rows.map((r) => [r.id, r])), bySlug = new Map(rows.map((r) => [r.slug, r]));
    for (const r of rows) { r.indexed = !!r.indexed; r.norm = fold(`${r.name} ${r.city || ''} ${r.state || ''}`).replace(/[^\p{L}\p{N} ]+/gu, ' '); }
    return { rows, byId, bySlug };
  });
}
export const libBySlug = (s) => allLibraries().bySlug.get(s) || null;
export const libById = (id) => allLibraries().byId.get(id) || null;
export function indexedLibraries() { return memo('indexedLibs', () => allLibraries().rows.filter((l) => l.indexed)); }

/** a library and its consortium chain (the collections it borrows from) */
export function ancestry(lib) {
  const out = [];
  for (let l = lib, guard = 0; l && guard < 5; l = libById(l.parent), guard++) out.push(l);
  return out;
}
/** library ids whose holdings the given slugs can borrow */
export function collections(slugs) {
  const ids = new Set();
  for (const s of slugs) { const l = libBySlug(s); if (l) for (const a of ancestry(l)) ids.add(a.id); }
  return [...ids];
}

/** the visitor's own libraries (from the cookie), validated */
export function mineSlugs() {
  const raw = requestStore.getStore()?.mine || [];
  return [...new Set(raw)].filter((s) => libBySlug(s)).slice(0, MAX_MINE);
}
export function parseCookie(v) {
  return String(v || '').split(',').map((s) => s.trim()).filter((s) => /^[a-z0-9-]{1,80}$/.test(s)).slice(0, MAX_MINE);
}

/** where a library's books come from, for people: "Washington Anytime Library" for a member */
export function viaName(lib) {
  const a = ancestry(lib);
  const src = a.find((x) => x.indexed);
  return src && src.id !== lib.id ? src.name : null;
}

export function libSummary(l, mine = mineSlugs()) {
  return { slug: l.slug, key: l.key, name: l.name, city: l.city, state: l.state, kind: l.kind, indexed: l.indexed, n: l.n,
    via: viaName(l), borrows: ancestry(l).some((x) => x.indexed), mine: mine.includes(l.slug) };
}

/**
 * Library chips for cards: for each work id, the visitor's libraries (and any explicitly selected ones) that can lend it,
 * with "available now". With no libraries chosen at all, the four most borrowable holders.
 */
export function chipsFor(ids, selected = []) {
  const out = new Map(ids.map((id) => [id, []]));
  if (!ids.length) return out;
  const mine = mineSlugs();
  const show = [...new Set([...mine, ...selected])].map(libBySlug).filter(Boolean);
  const j = JSON.stringify(ids);
  if (show.length) {
    const anc = show.map((l) => ({ l, ids: new Set(ancestry(l).map((a) => a.id)) }));
    const all = [...new Set(anc.flatMap((x) => [...x.ids]))];
    const rows = q(`SELECT work_id, lib_id, always, avail FROM holding WHERE work_id IN (${ID_LIST}) AND lib_id IN (${ID_LIST})`).all(j, JSON.stringify(all));
    const per = new Map();
    for (const r of rows) { let m = per.get(r.work_id); if (!m) per.set(r.work_id, (m = new Map())); m.set(r.lib_id, r.always === 1 || r.avail > 0); }
    for (const id of ids) {
      const m = per.get(id); if (!m) continue;
      const chips = [];
      for (const { l, ids: a } of anc) {
        let held = false, av = false;
        for (const x of a) if (m.has(x)) { held = true; if (m.get(x)) av = true; }
        if (held) chips.push({ slug: l.slug, name: l.name, avail: av, mine: mine.includes(l.slug) });
      }
      chips.sort((x, y) => Number(y.mine) - Number(x.mine) || Number(y.avail) - Number(x.avail));
      out.set(id, chips);
    }
    return out;
  }
  const rows = q(`SELECT work_id, lib_id, av FROM (SELECT work_id, lib_id, (always=1 OR avail>0) av,
      row_number() OVER (PARTITION BY work_id ORDER BY (always=1 OR avail>0) DESC, owned DESC, lib_id) rn
    FROM holding WHERE work_id IN (${ID_LIST})) WHERE rn <= 4`).all(j);
  for (const r of rows) { const l = libById(r.lib_id); if (l) out.get(r.work_id).push({ slug: l.slug, name: l.name, avail: !!r.av, mine: false }); }
  return out;
}

/* ------------------------------------------------------------------ finding a library */
const ABBR = { pl: 'public library', lib: 'library', libs: 'libraries', co: 'county', dist: 'district', reg: 'regional', univ: 'university', st: 'saint' };
const STOP = new Set(['the', 'of', 'and', 'library', 'libraries', 'public', 'system', 'county']);
const toks = (s) => fold(s).replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').filter(Boolean).flatMap((t) => (ABBR[t] || t).split(' '));
const miles = (a, b) => {
  const R = 3958.8, rad = Math.PI / 180, dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

/**
 * Search the national list by name, city or state ("sno isle", "Bellingham", "portland or"), by zip code (libraries near it),
 * or by coordinates (near me). Libraries that lend nothing in Shelf yet are listed after the ones that do.
 */
export function findLibraries({ text = '', lat = null, lon = null, limit = 20 } = {}) {
  const { rows } = allLibraries();
  const mine = mineSlugs();
  const usable = (l) => ancestry(l).some((x) => x.indexed);
  let scored = [];
  const zip = /^\s*(\d{5})\s*$/.exec(text);
  if (zip) {
    const at = rows.filter((l) => l.zip === zip[1]);
    const c = at.find((l) => l.lat != null);
    if (c) { lat = c.lat; lon = c.lon; }
    else scored = at.map((l) => ({ l, s: 10 }));
  }
  if (lat != null && lon != null && Number.isFinite(+lat) && Number.isFinite(+lon)) {
    const p = { lat: +lat, lon: +lon };
    scored = rows.filter((l) => l.lat != null).map((l) => ({ l, d: miles(p, l) })).filter((x) => x.d <= 60)
      .map((x) => ({ l: x.l, d: x.d, s: 10 - x.d / 10 }));
  } else if (!zip && text.trim().length >= 2) {
    const qt = toks(text), distinct = qt.filter((t) => !STOP.has(t)).length ? qt.filter((t) => !STOP.has(t)) : qt;
    const qn = qt.join(' '), state = qt.find((t) => t.length === 2 && rows.some((l) => (l.state || '').toLowerCase() === t));
    for (const l of rows) {
      const nt = l.norm.split(' ');
      let hit = 0;
      for (const t of distinct) {
        if (nt.includes(t)) hit += 1;
        else if (t.length >= 3 && nt.some((w) => w.startsWith(t))) hit += 0.8;
      }
      const cov = hit / distinct.length;
      if (cov < 0.5) continue;
      let s = 2 * cov + (l.norm.startsWith(qn) ? 0.6 : 0) + (state && (l.state || '').toLowerCase() === state ? 0.3 : 0) - 0.002 * nt.length;
      scored.push({ l, s });
    }
  }
  scored.sort((a, b) => Number(usable(b.l)) - Number(usable(a.l)) || b.s - a.s || (b.l.n || 0) - (a.l.n || 0) || a.l.name.localeCompare(b.l.name));
  return scored.slice(0, limit).map((x) => ({ ...libSummary(x.l, mine), miles: x.d != null ? Math.round(x.d * 10) / 10 : undefined }));
}

/** the visitor's libraries for the UI */
export function mineSummaries() { const m = mineSlugs(); return m.map(libBySlug).filter(Boolean).map((l) => libSummary(l, m)); }
