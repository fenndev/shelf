/**
 * Cover pipeline: every book gets a cover, and every image is fetched once, ever.
 *
 *  level 1  OverDrive CDN   (cov/rid on the book row; ~all books)
 *  level 2  Open Library    by ISBN, `?default=false` so a missing cover is a 404, not a 1x1 placeholder
 *  level 3  generated       title/author SVG, rendered client-side (Cover.svelte); nothing stored
 *  (Google Books was tried: its keyless quota answers 429, so it is not part of the chain.)
 *
 * Files under data/covers/ are keyed by the cover's OverDrive reserve id (else the ISBN), not the book id, so they survive a
 * rebuild of books.db (`shelf-crawler rebuild` can renumber books):
 *   orig/<key>.<ext>     the image as downloaded: kept forever, never evicted
 *   <key>.webp, <key>-s.webp   400 px / 200 px renders, made from the original on demand
 *   none/<key>           "no cover anywhere", re-checked after NEG_DAYS (default a year)
 * COVER_CACHE_MB (default 0 = no limit) only caps the renders; they are rebuilt from the originals without any request.
 */
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { q, ROOT } from './db.js';
import { coverUrl } from './util.js';

export const DIR = process.env.COVER_DIR || path.join(ROOT, 'data/covers');
const ORIG = path.join(DIR, 'orig'), NONE = path.join(DIR, 'none');
const CAP = (Number(process.env.COVER_CACHE_MB) || 0) * 1024 * 1024;
const UA = 'Shelf/1.0 (ebook search; permanent cover cache)';
const NEG_TTL = (Number(process.env.COVER_NEG_DAYS) || 365) * 86400;
const ERR_TTL = 15 * 60;               // transient network trouble: try again soon (kept in memory only)
const OL_GAP_MS = 1500;                // Open Library: at most ~40 requests/min, strictly serial
const SIZES = { s: 200, l: 400 };
const now = () => Math.floor(Date.now() / 1000);
for (const d of [DIR, ORIG, NONE]) fs.mkdirSync(d, { recursive: true });

/** stable file key for a book's cover */
const keyOf = (b) => (b.rid ? b.rid.toLowerCase() : b.isbn ? 'isbn' + b.isbn : null);
const render = (key, size) => path.join(DIR, `${key}${size === 's' ? '-s' : ''}.webp`);
const stat = (p) => { try { return fs.statSync(p); } catch { return null; } };
function original(key) {
  for (const ext of ['jpg', 'png', 'webp', 'img']) { const p = path.join(ORIG, `${key}.${ext}`); if (stat(p)) return p; }
  return null;
}

/* ------------------------------------------------------------------ optional cap on the renders (originals are never evicted) */
let total = null;
const seenTouch = new Map();
const renders = () => fs.readdirSync(DIR).filter((f) => f.endsWith('.webp'));
function scanTotal() { total = 0; for (const f of renders()) total += stat(path.join(DIR, f))?.size || 0; }
export function cacheStats() {
  if (total === null) scanTotal();
  return { dir: DIR, renders: renders().length, originals: fs.readdirSync(ORIG).length, none: fs.readdirSync(NONE).length, renderMb: +(total / 1048576).toFixed(1), capMb: CAP / 1048576 || null };
}
function evictIfNeeded() {
  if (!CAP) return;
  if (total === null) scanTotal();
  if (total <= CAP) return;
  const ents = renders().map((f) => { const s = stat(path.join(DIR, f)); return s && { f, size: s.size, t: s.atimeMs }; }).filter(Boolean).sort((a, b) => a.t - b.t);
  for (const e of ents) { if (total <= CAP * 0.9) break; try { fs.unlinkSync(path.join(DIR, e.f)); total -= e.size; } catch {} }
}
function touch(p) {
  if (!CAP) return;
  const t = Date.now();
  if ((seenTouch.get(p) || 0) > t - 3600e3) return;
  seenTouch.set(p, t); if (seenTouch.size > 20000) seenTouch.clear();
  const d = new Date(); fs.utimes(p, d, d, () => {});
}

/* ------------------------------------------------------------------ fetching */
async function fetchImage(url) {
  const r = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(12000) });
  if (!r.ok) return { status: r.status };
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length < 1500) return { status: 204 };               // 1x1 / "no cover" placeholders are a few hundred bytes
  return { status: 200, buf, type: r.headers.get('content-type') || '' };
}

let olNext = 0, olPausedUntil = 0, olPending = 0;
/** serialised, rate-limited Open Library probe. Resolves to an image or null; throws on 429/5xx (not remembered as negative). */
function openLibrary(isbns) {
  olPending++;
  const run = async () => {
    try {
      for (const isbn of isbns) {
        const wait = Math.max(olNext, olPausedUntil) - Date.now();
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
        olNext = Date.now() + OL_GAP_MS;
        const url = `https://covers.openlibrary.org/b/isbn/${isbn}-L.jpg?default=false`;
        const r = await fetch(url, { headers: { 'User-Agent': UA }, redirect: 'manual', signal: AbortSignal.timeout(12000) });
        if (r.status === 429 || r.status >= 500) { olPausedUntil = Date.now() + 60000; throw new Error('openlibrary ' + r.status); }
        if (r.status === 404) continue;
        const img = await fetchImage(url);
        if (img.status === 200) return img;
      }
      return null;
    } finally { olPending--; }
  };
  return olChain = (olChain || Promise.resolve()).catch(() => {}).then(run);
}
let olChain = null;

let active = 0; const waiters = [];
async function slot() { if (active >= 6) await new Promise((r) => waiters.push(r)); active++; }
function release() { active--; waiters.shift()?.(); }

function keep(key, img) {
  const ext = /png/.test(img.type) ? 'png' : /webp/.test(img.type) ? 'webp' : /jpe?g/.test(img.type) ? 'jpg' : 'img';
  const p = path.join(ORIG, `${key}.${ext}`), tmp = p + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, img.buf); fs.renameSync(tmp, p);
  return p;
}
async function renderAll(key, src) {
  const base = sharp(src, { failOn: 'none' }).rotate();
  for (const [k, w] of Object.entries(SIZES)) {
    const out = await base.clone().resize({ width: w, withoutEnlargement: true }).webp({ quality: k === 's' ? 74 : 80, effort: 4 }).toBuffer();
    const p = render(key, k), tmp = p + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, out); fs.renameSync(tmp, p);
    if (total !== null) total += out.length;
  }
  evictIfNeeded();
}

const inflight = new Map(), errors = new Map();
/** make the renders for one book: from the kept original, else walk the chain once. 'ok' | 'none' | 'error' */
function resolve(b, key) {
  let p = inflight.get(key);
  if (!p) { p = doResolve(b, key).finally(() => inflight.delete(key)); inflight.set(key, p); }
  return p;
}
async function doResolve(b, key) {
  try {
    const have = original(key);
    if (have) { await renderAll(key, have); return 'ok'; }                // no request at all
    const od = coverUrl(b.cov, b.rid, 400);
    if (od) {
      await slot();
      try { const img = await fetchImage(od); if (img.status === 200) { await renderAll(key, keep(key, img)); return 'ok'; } }
      finally { release(); }
    }
    const isbns = [...new Set([b.isbn, ...q('SELECT isbn FROM isbn WHERE book_id=? LIMIT 3').all(b.id).map((r) => r.isbn)].filter(Boolean))];
    if (isbns.length) {
      const img = await openLibrary(isbns);
      if (img) { await renderAll(key, keep(key, img)); return 'ok'; }
    }
    fs.writeFileSync(path.join(NONE, key), String(now() + NEG_TTL));
    return 'none';
  } catch {
    errors.set(key, now() + ERR_TTL);
    return 'error';
  }
}
const negative = (key) => {
  const e = errors.get(key); if (e && e > now()) return true;
  try { return Number(fs.readFileSync(path.join(NONE, key), 'utf8')) > now(); } catch { return false; }
};

/** One-time move of the old id-named cache (data/covers/<id>.webp + table `cover`) to the stable keys: the 400 px render becomes the
 *  kept original, so nothing is downloaded again. */
let migrated = false;
function migrateLegacy() {
  if (migrated) return; migrated = true;
  const old = fs.readdirSync(DIR).filter((f) => /^\d+(-s)?\.webp$/.test(f));
  let moved = 0;
  for (const f of old) {
    const [, id, s] = /^(\d+)(-s)?\.webp$/.exec(f);
    const b = q('SELECT rid, isbn FROM book WHERE id=?').get(Number(id)), key = b && keyOf(b), from = path.join(DIR, f);
    try {
      if (key) {
        if (!s && !original(key)) fs.copyFileSync(from, path.join(ORIG, `${key}.webp`));
        if (!stat(render(key, s ? 's' : 'l'))) { fs.renameSync(from, render(key, s ? 's' : 'l')); moved++; continue; }
      }
      fs.unlinkSync(from);
    } catch {}
  }
  try {
    for (const r of q("SELECT b.rid, b.isbn, c.retry_after FROM cover c JOIN book b ON b.id=c.book_id WHERE c.src='none' AND c.retry_after > ?").all(now())) {
      const key = keyOf(r); if (key && !stat(path.join(NONE, key))) fs.writeFileSync(path.join(NONE, key), String(now() + NEG_TTL));
    }
  } catch {}       // no legacy table
  if (old.length) console.log(`[shelf] covers: moved ${moved} cached images to stable names (no downloads)`);
}

/** Serve one image. Returns { status, body?, headers } for the route handler. */
export async function serve(id, size, ifNoneMatch) {
  migrateLegacy();
  const b = q('SELECT id, cov, rid, isbn FROM book WHERE id=?').get(id);
  const key = b && keyOf(b);
  if (!key) return { status: 404, headers: { 'Cache-Control': 'public, max-age=3600' } };
  const p = render(key, size);
  const hdr = (st) => ({ 'Content-Type': 'image/webp', 'Cache-Control': 'public, max-age=31536000, immutable', ETag: `"c${st.size}-${Math.floor(st.mtimeMs / 1000)}"` });
  let st = stat(p);
  if (!st) {
    if (!original(key) && negative(key)) return { status: 404, headers: { 'Cache-Control': 'public, max-age=3600' } };
    const r = await Promise.race([resolve(b, key), new Promise((res) => setTimeout(() => res('later'), 7000))]);
    if (r === 'later') return { status: 404, headers: { 'Cache-Control': 'no-store' } };   // keeps resolving in the background
    st = stat(p);
    if (!st) return { status: 404, headers: { 'Cache-Control': r === 'error' ? 'no-store' : 'public, max-age=3600' } };
  }
  const h = hdr(st);
  if (ifNoneMatch && ifNoneMatch === h.ETag) return { status: 304, headers: h };
  touch(p);
  return { status: 200, body: fs.readFileSync(p), headers: { ...h, 'Content-Length': String(st.size) } };
}

export function coverStats() { return { cache: cacheStats(), olQueue: olPending }; }
