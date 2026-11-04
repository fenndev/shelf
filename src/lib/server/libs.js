import { q, fresh, memo } from './db.js';
import { libbyUrl, overdriveUrl } from './util.js';
import { langName } from './search.js';
import { crawler } from './crawler.js';
import { mineSlugs, libBySlug, libById, ancestry, indexedLibraries } from './libraries.js';
import zlib from 'node:zlib';

/* ------------------------------------------------------------------ book detail */
const FMT_LABEL = { 'ebook-kindle': 'Kindle', 'ebook-overdrive': 'Libby / OverDrive Read', 'ebook-epub-adobe': 'EPUB', 'ebook-epub-open': 'EPUB (open)',
  'ebook-pdf-adobe': 'PDF', 'ebook-pdf-open': 'PDF (open)', 'ebook-kobo': 'Kobo' };
const SHOW_LIBS = 40;
export const inflate = (buf) => { try { return zlib.inflateSync(buf).toString('utf8'); } catch { return ''; } };

/** holdings of one work, the visitor's libraries first (a holding at a consortium is listed under the member they picked) */
function holdings(id) {
  const fmts = memo('formats2', () => q('SELECT id, code, name FROM format').all());
  const mine = mineSlugs().map(libBySlug).filter(Boolean);
  const viaMine = new Map();   // holding library id -> the visitor's libraries that borrow through it
  for (const m of mine) for (const a of ancestry(m)) { const l = viaMine.get(a.id) || []; l.push(m); viaMine.set(a.id, l); }
  return q(`SELECT h.lib_id, h.editions, h.fmts, h.owned, h.avail, h.holds, h.wait, h.always, h.avail_at, e.rid, e.tid
    FROM holding h JOIN edition e ON e.id=h.edition_id WHERE h.work_id=?`).all(id).map((a) => {
    const l = libById(a.lib_id);
    if (!l) return null;
    const yours = viaMine.get(a.lib_id) || [];
    return {
      lib: l.slug, libName: yours.length ? yours[0].name : l.name, via: yours.length && yours[0].id !== l.id ? l.name : null,
      held: yours.length > 0, key: l.key, rid: a.rid, tid: a.tid,
      formats: fmts.filter((f) => Math.floor(a.fmts / 2 ** f.id) % 2 === 1).map((f) => FMT_LABEL[f.code] || f.name),
      always: !!a.always, owned: a.owned, available: a.avail, holds: a.holds, waitDays: a.wait, at: a.avail_at,
      editions: a.editions, libby: libbyUrl(l.key, a.tid), overdrive: overdriveUrl(l.key, a.tid)
    };
  }).filter(Boolean).sort((x, y) => Number(y.held) - Number(x.held) || Number(y.always || y.available > 0) - Number(x.always || x.available > 0) || x.libName.localeCompare(y.libName));
}

export function bookDetail(id) {
  fresh();
  let b = q('SELECT * FROM work WHERE id=?').get(id);
  if (!b) {
    const a = q('SELECT work_id FROM work_alias WHERE old_id=?').get(id);
    if (a) return { moved: a.work_id };   // merged into another work (null: no library holds it any more)
    return null;
  }
  const t = q('SELECT description FROM work_text WHERE work_id=?').get(id);
  const av = holdings(id);
  const langs = q('SELECT id, lang FROM work WHERE family_id=? AND id!=? ORDER BY n_libs DESC').all(b.family_id, id);
  return {
    id: b.id, title: b.title, subtitle: b.subtitle, series: b.series, seriesId: b.series_id || null, seriesPos: b.series_pos ?? null, publisher: b.publisher, pubDate: b.pub_date,
    lang: b.lang, langName: langName(b.lang), isbn: b.isbn, cover: `/covers/${b.id}.webp`, coverSmall: `/covers/${b.id}-s.webp`,
    color: b.color ? '#' + b.color : null, maturity: b.maturity, editions: b.n_editions,
    // Open Library's readers (schema 2.2+): shown with its count, and only once a few people have rated it
    rating: b.rating_n > 0 ? { avg: b.rating, n: b.rating_n } : null, wantToRead: b.want_to_read || null,
    openLibrary: b.ol_key ? 'https://openlibrary.org' + b.ol_key : null,
    otherLanguages: langs.map((x) => ({ id: x.id, lang: x.lang, name: langName(x.lang) })),
    description: t ? inflate(t.description) : '',
    authors: q('SELECT a.id, a.name, ba.role FROM work_author ba JOIN author a ON a.id=ba.author_id WHERE ba.work_id=? ORDER BY (ba.role=\'Author\') DESC, a.id').all(id),
    genres: q('SELECT s.id, s.name FROM work_subject bs JOIN subject s ON s.id=bs.subject_id WHERE bs.work_id=? ORDER BY s.n DESC').all(id),
    tags: q('SELECT t.id, t.type, t.name, t.n FROM work_tag bt JOIN tag t ON t.id=bt.tag_id WHERE bt.work_id=? ORDER BY t.type, t.n DESC').all(id),
    isbns: q('SELECT isbn FROM isbn WHERE work_id=?').all(id).map((r) => r.isbn),
    availability: av.slice(0, SHOW_LIBS), moreLibraries: Math.max(0, av.length - SHOW_LIBS), nLibraries: av.length
  };
}

/** live status from the crawler (cached there for 5 minutes) for the visitor's libraries and the first few others.
 *  Keyed "<library slug>|<reserve id>". */
export async function liveAvailability(id) {
  fresh();
  const rows = holdings(id).slice(0, 10);
  const byLib = new Map();
  for (const r of rows) { const l = byLib.get(r.lib) || []; l.push(r.rid); byLib.set(r.lib, l); }
  const out = {};
  await Promise.all([...byLib].map(async ([lib, rids]) => {
    const r = await crawler(`/v1/availability?lib=${encodeURIComponent(lib)}&titles=${rids.map(encodeURIComponent).join(',')}`);
    for (const rid of rids) {
      const it = r.status === 200 ? (r.body.items || []).find((x) => x.title === rid) : null;
      out[lib + '|' + rid] = it && !it.error
        ? { available: it.available, owned: it.owned, holds: it.holds, waitDays: it.waitDays, always: it.always, holdable: it.holdable, at: it.at, stale: it.stale }
        : { error: it?.error || r.body?.error?.code || 'unavailable' };
    }
  }));
  return out;
}

/* ------------------------------------------------------------------ libraries page: status and admin (through the crawler) */
/** never show an internal message (stack trace, path) in the UI */
const clean = (m) => (m && /Traceback|goroutine|\.go:\d|\/[a-z]+\/[a-z]/i.test(m) ? 'The job failed; details are in the crawler log.' : m);

export async function libraryStatus(withJobs = false) {
  fresh();
  const libs = indexedLibraries().map((l) => ({ slug: l.slug, key: l.key, name: l.name, kind: l.kind, city: l.city, state: l.state, n: l.n, crawledAt: l.crawledAt, availAt: l.availAt }))
    .sort((a, b) => (b.n || 0) - (a.n || 0));
  const st = await crawler('/v1/status', { timeout: 3000 });
  let jobs = st.status === 200 ? st.body.jobs || [] : [];
  if (withJobs) { const j = await crawler('/v1/jobs', { admin: true, timeout: 3000 }); if (j.status === 200) jobs = j.body.jobs || []; }
  return {
    libraries: libs, total: q('SELECT count(*) c FROM work').get().c, known: q('SELECT count(*) c FROM library').get().c,
    builtAt: q("SELECT v FROM meta WHERE k='built_at'").pluck().get() || null,
    crawler: st.status === 200 ? { ok: true, current: st.body.current || '', budget: st.body.budget || null, crawls: (st.body.crawls || []).slice(0, 8) } : { ok: false },
    jobs: [...jobs].reverse().slice(0, 12).map((j) => ({ ...j, message: clean(j.message) }))
  };
}

const failure = (r) => Object.assign(new Error(r.body?.error?.message || 'The crawler refused the request.'), { status: r.status === 401 ? 503 : r.status });

/** queue a crawl of a library that has its own OverDrive collection */
export async function addLibrary(key) {
  const r = await crawler('/v1/libraries', { method: 'POST', body: { key }, admin: true });
  if (r.status !== 202) throw failure(r);
  return r.body;
}
export async function queueAction(slug, action) {
  const r = action === 'remove'
    ? await crawler(`/v1/libraries/${encodeURIComponent(slug)}`, { method: 'DELETE', admin: true })
    : await crawler(`/v1/libraries/${encodeURIComponent(slug)}/${action}`, { method: 'POST', admin: true });
  if (r.status !== 202) throw failure(r);
  return r.body;
}
