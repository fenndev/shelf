import { q, fresh, memo, libraries } from './db.js';
import { libbyUrl, overdriveUrl, coverPath } from './util.js';
import { langName, inflate } from './search.js';

const THUNDER = 'https://thunder.api.overdrive.com/v2';
const UA = 'Shelf/1.0 (ebook search)';

/* ------------------------------------------------------------------ book detail */
const FMT_LABEL = { 'ebook-kindle': 'Kindle', 'ebook-overdrive': 'Libby / OverDrive Read', 'ebook-epub-adobe': 'EPUB', 'ebook-epub-open': 'EPUB (open)',
  'ebook-pdf-adobe': 'PDF', 'ebook-pdf-open': 'PDF (open)', 'ebook-kobo': 'Kobo' };

export function bookDetail(id) {
  fresh();
  const b = q('SELECT * FROM book WHERE id=?').get(id);
  if (!b) return null;
  const t = q('SELECT description FROM book_text WHERE book_id=?').get(id);
  const fmts = memo('formats2', () => q('SELECT id, code, name FROM format').all());
  const libs = new Map(libraries().map((l) => [l.id, l]));
  const av = bestPerLib(q('SELECT lib_id, rid, tid, fmts, atype, owned, avail, holds, wait FROM avail WHERE book_id=?').all(id)).map((a) => {
    const l = libs.get(a.lib_id);
    return {
      lib: l.slug, libName: l.name, held: l.held, key: l.key, rid: a.rid, tid: a.tid,
      formats: fmts.filter((f) => Math.floor(a.fmts / 2 ** f.id) % 2 === 1).map((f) => FMT_LABEL[f.code] || f.name),
      always: !!a.atype, owned: a.owned, available: a.avail, holds: a.holds, waitDays: a.wait ?? null,
      editions: a.editions, libby: libbyUrl(l.key, a.tid), overdrive: overdriveUrl(l.site, a.tid)
    };
  }).sort((x, y) => Number(y.held) - Number(x.held) || (y.available > 0) - (x.available > 0) || x.libName.localeCompare(y.libName));
  return {
    id: b.id, title: b.title, subtitle: b.subtitle, series: b.series, seriesId: b.series_id || null, seriesPos: b.series_pos ?? null, publisher: b.publisher, pubDate: b.pub_date,
    lang: b.lang, langName: langName(b.lang), isbn: b.isbn, cover: coverPath(b.id, b.rid, false), coverSmall: coverPath(b.id, b.rid),
    color: b.color ? '#' + b.color : null, maturity: b.maturity,
    pages: b.pages || null, grade: b.grade >= 0 ? b.grade : null, lexile: b.lexile ?? null, interest: b.interest || null,
    description: t ? inflate(t.description) : '',
    authors: q('SELECT a.id, a.name, ba.role FROM book_author ba JOIN author a ON a.id=ba.author_id WHERE ba.book_id=? ORDER BY (ba.role=\'Author\') DESC, a.id').all(id),
    genres: q('SELECT s.id, s.name FROM book_subject bs JOIN subject s ON s.id=bs.subject_id WHERE bs.book_id=? ORDER BY s.n DESC').all(id),
    tags: q('SELECT t.id, t.type, t.name, t.n FROM book_tags bt JOIN tag t ON t.id=bt.tag_id WHERE bt.book_id=? ORDER BY t.type, t.n DESC').all(id),
    isbns: q('SELECT isbn FROM isbn WHERE book_id=?').all(id).map((r) => r.isbn),
    availability: av
  };
}

/* ------------------------------------------------------------------ live availability (thunder, cached 5 min) */
const live = new Map();
/** A work can have several editions (reserve ids) in one library; show the most borrowable one per library. */
function bestPerLib(rows) {
  const best = new Map();
  for (const r of rows) {
    const b = best.get(r.lib_id);
    r.editions = 1;
    const score = (x) => (x.atype || x.avail > 0 ? 1e6 : 0) + x.owned;
    if (!b) best.set(r.lib_id, r);
    else { const n = b.editions + 1; if (score(r) > score(b)) { r.editions = n; best.set(r.lib_id, r); } else b.editions = n; }
  }
  return [...best.values()];
}

export async function liveAvailability(id) {
  const rows = bestPerLib(q('SELECT lib_id, rid, atype, owned, avail FROM avail WHERE book_id=?').all(id));
  const libs = new Map(libraries().map((l) => [l.id, l]));
  const out = {};
  await Promise.all(rows.map(async (r) => {
    const l = libs.get(r.lib_id);
    const key = l.key + ':' + r.rid;
    const hit = live.get(key);
    if (hit && Date.now() - hit.t < 300000) { out[r.rid] = hit.v; return; }
    try {
      const res = await fetch(`${THUNDER}/libraries/${l.key}/media/${r.rid}/availability`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const j = await res.json();
      const v = { available: j.availableCopies, owned: j.ownedCopies, holds: j.holdsCount, isAvailable: j.isAvailable, waitDays: j.estimatedWaitDays, always: j.availabilityType === 'always', holdable: j.isHoldable, at: new Date().toISOString() };
      live.set(key, { t: Date.now(), v }); out[r.rid] = v;
    } catch (e) { out[r.rid] = { error: String(e.message || e) }; }
  }));
  return out;
}

/* ------------------------------------------------------------------ card badges: status at the libraries in scope */
const bulkCache = new Map();          // `${libKey}:${tid}` -> { t, v }
async function liveBulk(libKey, tids) {
  const out = new Map(), need = [];
  for (const t of tids) { const h = bulkCache.get(libKey + ':' + t); if (h && Date.now() - h.t < 300000) out.set(t, h.v); else need.push(t); }
  for (let i = 0; i < need.length; i += 250) {
    const r = await fetch(`${THUNDER}/libraries/${libKey}/media/availability?titleIds=${need.slice(i, i + 250).join(',')}`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(4000) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    for (const it of (await r.json())?.items || []) {
      if (!it?.id) continue;
      const v = { avail: it.availableCopies ?? 0, owned: it.isOwned === false ? 0 : it.ownedCopies ?? 0, holds: it.holdsCount ?? 0, wait: it.estimatedWaitDays ?? null, always: it.availabilityType === 'always' };
      bulkCache.set(libKey + ':' + it.id, { t: Date.now(), v }); out.set(String(it.id), v);
    }
  }
  if (bulkCache.size > 50000) bulkCache.clear();
  return out;
}

/** {bookId: [{lib, name, held, avail, owned, holds, wait, always, live}]} for your libraries (all libraries when you picked none). */
export async function cardStatus(ids) {
  fresh();
  const all = libraries(), held = all.filter((l) => l.held), scope = held.length ? held : all;
  const byId = new Map(scope.map((l) => [l.id, l]));
  const rows = q('SELECT book_id, lib_id, tid, atype, owned, avail, holds, wait FROM avail WHERE book_id IN (SELECT value FROM json_each(?))').all(JSON.stringify(ids))
    .filter((r) => byId.has(r.lib_id));
  const tidsByLib = new Map();
  for (const r of rows) if (r.tid) (tidsByLib.get(r.lib_id) || tidsByLib.set(r.lib_id, new Set()).get(r.lib_id)).add(r.tid);
  const live = new Map();
  await Promise.all([...tidsByLib].map(async ([lid, tids]) => {
    try { live.set(lid, await liveBulk(byId.get(lid).key, [...tids])); } catch { /* snapshot only for this library */ }
  }));
  const score = (s) => (s.always || s.avail > 0 ? 1e9 : 0) - (s.wait ?? (s.owned ? 7 * Math.ceil((s.holds + 1) / s.owned) * 2 : 999));
  const out = {};
  for (const r of rows) {
    const l = byId.get(r.lib_id), lv = live.get(r.lib_id)?.get(r.tid);
    const s = lv ? { ...lv, live: true } : { avail: r.avail ?? 0, owned: r.owned ?? 0, holds: r.holds ?? 0, wait: r.wait ?? null, always: !!r.atype, live: false };
    const list = (out[r.book_id] ||= []);
    const prev = list.findIndex((x) => x.lib === l.slug);          // several editions in one library: keep the most borrowable
    const entry = { lib: l.slug, name: l.name, held: l.held, ...s };
    if (prev < 0) list.push(entry); else if (score(entry) > score(list[prev])) list[prev] = entry;
  }
  return out;
}
