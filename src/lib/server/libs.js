import { q, db, fresh, memo, libraries, invalidate, ROOT, DB_PATH } from './db.js';
import { words, fold, coverUrl, libbyUrl, overdriveUrl } from './util.js';
import { langName, similar, card, inflate } from './search.js';
import { execFile } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';

const THUNDER = 'https://thunder.api.overdrive.com/v2';
const UA = 'SorenLibraryEbooks/1.0 (personal ebook search)';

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
  const av = bestPerLib(q('SELECT lib_id, rid, tid, fmts, atype, owned, avail, holds FROM avail WHERE book_id=?').all(id)).map((a) => {
    const l = libs.get(a.lib_id);
    return {
      lib: l.slug, libName: l.name, held: l.held, key: l.key, rid: a.rid, tid: a.tid,
      formats: fmts.filter((f) => Math.floor(a.fmts / 2 ** f.id) % 2 === 1).map((f) => FMT_LABEL[f.code] || f.name),
      always: !!a.atype, owned: a.owned, available: a.avail, holds: a.holds,
      editions: a.editions, libby: libbyUrl(l.key, a.tid), overdrive: overdriveUrl(l.site, a.tid)
    };
  }).sort((x, y) => Number(y.held) - Number(x.held) || (y.available > 0) - (x.available > 0) || x.libName.localeCompare(y.libName));
  return {
    id: b.id, title: b.title, subtitle: b.subtitle, series: b.series, seriesId: b.series_id || null, seriesPos: b.series_pos ?? null, publisher: b.publisher, pubDate: b.pub_date,
    lang: b.lang, langName: langName(b.lang), isbn: b.isbn, cover: `/covers/${b.id}.webp`, coverSmall: `/covers/${b.id}-s.webp`,
    color: b.color ? '#' + b.color : null, maturity: b.maturity,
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

/* ------------------------------------------------------------------ library registry / directory search */
const ABBR = { pl: 'public library', lib: 'library', libs: 'libraries', co: 'county', dist: 'district', reg: 'regional', univ: 'university', st: 'saint' };
const STOP = new Set(['the', 'of', 'and', 'library', 'libraries', 'public', 'system', 'county']);
const normKey = (s) => fold(s).replace(/[^a-z0-9]+/g, ' ').trim();
const toks = (s) => normKey(s).split(' ').filter(Boolean).flatMap((t) => (ABBR[t] || t).split(' '));
const tri = (s) => { s = `  ${s} `; const r = new Set(); for (let i = 0; i + 3 <= s.length; i++) r.add(s.slice(i, i + 3)); return r; };

export function directoryCount() { fresh(); return memo('dircount', () => q('SELECT count(*) c FROM library_directory').get().c); }
function directory() {
  return memo('dir', () => q('SELECT key,name,website_id,consortium,home,norm FROM library_directory').all().map((r) => ({ ...r, nt: r.norm.split(' ') })));
}
export function findLibraries(query, limit = 8) {
  fresh();
  const qt = toks(query), qn = qt.join(' ');
  if (!qt.length) return [];
  const have = new Set(libraries().map((l) => l.key));
  const qg = tri(qn), distinct = qt.filter((t) => !STOP.has(t)).length ? qt.filter((t) => !STOP.has(t)) : qt;
  const res = [];
  for (const r of directory()) {
    let s;
    if (r.key === query.trim().toLowerCase()) s = 10;
    else {
      let hit = 0;
      for (const t of distinct) {
        if (r.nt.includes(t)) hit += 1;
        else if (r.nt.some((w) => w.startsWith(t))) hit += 0.8;
        else if (t.length > 4 && r.nt.some((w) => w.startsWith(t.slice(0, 4)))) hit += 0.3;
      }
      const cov = hit / distinct.length;
      if (cov < 0.3 && !r.norm.includes(qn)) continue;
      const g = tri(r.norm); let inter = 0; for (const x of qg) if (g.has(x)) inter++;
      const jac = inter / (qg.size + g.size - inter);
      s = 2 * cov + 1.5 * jac + (r.norm.includes(qn) ? 1 : 0) + (r.norm.startsWith(qn) ? 0.3 : 0) - 0.002 * r.nt.length;
    }
    res.push({ s, key: r.key, name: r.name, consortium: !!r.consortium, home: r.home, added: have.has(r.key) });
  }
  res.sort((a, b) => b.s - a.s || a.name.length - b.name.length);
  return res.slice(0, limit);
}

/** live verification against the public API: the key exists and how many ebooks it holds */
export async function verifyKey(key) {
  if (!key || !/^[a-z0-9][a-z0-9._-]{0,80}$/i.test(key)) return { key, ok: false, error: 'no library key given' };
  try {
    const r = await fetch(`${THUNDER}/libraries/${encodeURIComponent(key)}`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(10000) });
    if (!r.ok) return { key, ok: false, error: 'HTTP ' + r.status };
    const lib = await r.json();
    const m = await fetch(`${THUNDER}/libraries/${encodeURIComponent(key)}/media?perPage=1`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(10000) });
    let ebooks = null;
    if (m.ok) { const j = await m.json(); ebooks = ((j.facets?.mediaTypes?.items || []).find((i) => i.id === 'ebook') || {}).totalItems ?? 0; }
    return { key, ok: true, name: lib.name, ebooks, consortium: !!lib.isConsortium, home: lib.links?.libraryHome?.href || null };
  } catch (e) { return { key, ok: false, error: String(e.message || e) }; }
}

/* ------------------------------------------------------------------ jobs */
/** python for the pipeline: $EBOOKS_PY, else the repo's ../.venv (has numpy/scikit-learn for the similarity vectors), else python3 */
const PY = process.env.EBOOKS_PY || [path.join(ROOT, '../.venv/bin/python'), path.join(ROOT, '.venv/bin/python')].find((p) => fs.existsSync(p)) || 'python3';
function runCli(args) {
  return new Promise((resolve, reject) => {
    execFile(PY, [path.join(ROOT, 'pipeline/cli.py'), ...args], { env: { ...process.env, EBOOKS_DB: DB_PATH }, timeout: 120000 }, (err, stdout, stderr) => {
      if (err) {
        const text = (stderr || stdout || err.message).toString().trim();
        console.error(`[shelf] pipeline ${args.join(' ')} failed:`, text);   // full detail stays in the server log
        const last = text.split('\n').pop().trim();
        if (!/Traceback|File "|\.py\b|Error|Exception/.test(text) && last.length > 3 && last.length < 160)   // a plain one-line refusal from the CLI ("key … not found on OverDrive") is safe to show
          return reject(Object.assign(new Error(last.replace(/^(error|fatal):\s*/i, '')), { status: 422 }));
        reject(Object.assign(new Error('The background worker could not run this job. Details are in the server log.'), { status: 500 }));
      } else resolve(stdout.toString());
    });
  });
}
export async function addLibrary(key, held) {
  fresh();
  if (libraries().some((l) => l.key === key)) throw Object.assign(new Error('Library already added — use Refresh to re-crawl it.'), { status: 409 });
  await runCli(['add', '--key', key, '--bg', ...(held ? ['--held'] : [])]);
  invalidate(); fresh();
  return libraries().find((l) => l.key === key);
}
export async function queueAction(slug, action) {
  const l = libraries().find((x) => x.slug === slug);
  if (!l) throw Object.assign(new Error('unknown library'), { status: 404 });
  const running = q("SELECT 1 FROM job WHERE lib_id=? AND status IN ('queued','running')").get(l.id);
  if (running) throw Object.assign(new Error('A job for this library is already running.'), { status: 409 });
  await runCli([action, slug, '--bg']);
  invalidate();
}
export function setHeld(slug, held) {
  db().prepare('UPDATE library SET held=? WHERE slug=?').run(held ? 1 : 0, slug);
  invalidate();
}
/** never show a Python traceback / file path in the UI or API */
const clean = (m) => (m && /Traceback|File "|\.py\b|Error:/.test(m) ? 'The job failed — see the server log for details.' : m);
export function jobs(limit = 12) {
  fresh();
  return db().prepare('SELECT id, kind, lib_id AS libId, slug, name, status, phase, done, total, message, created, started, finished FROM job ORDER BY id DESC LIMIT ?').all(limit)
    .map((j) => ({ ...j, message: clean(j.message) }));
}
export function libraryStatus() {
  const libs = db().prepare('SELECT id, slug, key, name, site, held, is_consortium AS consortium, status, n_titles AS n, crawled_at AS crawledAt, note FROM library ORDER BY held DESC, n_titles DESC, id').all()
    .map((l) => ({ ...l, held: !!l.held, consortium: !!l.consortium, note: clean(l.note) }));
  return { libraries: libs, jobs: jobs(), directory: directoryCount(), total: db().prepare('SELECT count(*) c FROM book').get().c };
}
