/**
 * Cover pipeline: every book gets a cover without hammering anybody.
 *
 *  level 1  OverDrive CDN   (cov/rid on the book row; ~all books)
 *  level 2  Open Library    by ISBN, `?default=false` so a missing cover is a 404, not a 1x1 placeholder
 *  level 3  generated       title/author SVG, rendered client-side (Cover.svelte); nothing stored
 *  (Google Books was tried: its keyless quota answers 429, so it is not part of the chain.)
 *
 * The chain runs once per book, lazily, the first time a browser asks for /covers/<id>.webp:
 *  - the winner is resized (sharp) to a thumbnail (200 px wide) and a detail size (400 px wide) and stored as WebP under
 *    data/covers/ (outside the database, safe to delete: it refills on demand),
 *  - the source/url/time (or the negative result + retry-after) is persisted in table `cover`,
 *  - the disk cache is capped (COVER_CACHE_MB, default 1536) with least-recently-used eviction.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';
import { db, q, ROOT } from './db.js';
import { coverUrl } from './util.js';

export const DIR = process.env.COVER_DIR || path.join(ROOT, 'data/covers');
const CAP = (Number(process.env.COVER_CACHE_MB) || 1536) * 1024 * 1024;
const UA = 'SorenLibraryEbooks/1.0 (personal ebook search; polite lazy cover cache)';
const NEG_TTL = 14 * 86400;            // a book with no cover anywhere is re-checked after two weeks
const ERR_TTL = 15 * 60;               // transient network trouble: try again soon
const OL_GAP_MS = 1500;                // Open Library: at most ~40 requests/min, strictly serial
const SIZES = { s: 200, l: 400 };
const now = () => Math.floor(Date.now() / 1000);

fs.mkdirSync(DIR, { recursive: true });
let ready = false;
function init() {
  if (ready) return; ready = true;
  db().exec(`CREATE TABLE IF NOT EXISTS cover(
    book_id INTEGER PRIMARY KEY, src TEXT NOT NULL,      -- 'od' | 'ol' | 'none'
    url TEXT,                                            -- the remote URL that worked (null when none)
    checked INTEGER NOT NULL, retry_after INTEGER,       -- unix seconds; retry_after only for 'none'
    bytes INTEGER) `);
}

/* ------------------------------------------------------------------ disk cache with LRU eviction */
let total = null;
const seenTouch = new Map();
function scanTotal() {
  total = 0;
  for (const f of fs.readdirSync(DIR)) { try { total += fs.statSync(path.join(DIR, f)).size; } catch {} }
}
export function cacheStats() {
  if (total === null) scanTotal();
  const files = fs.readdirSync(DIR).length;
  return { dir: DIR, files, mb: +(total / 1048576).toFixed(1), capMb: CAP / 1048576 };
}
function evictIfNeeded() {
  if (total === null) scanTotal();
  if (total <= CAP) return;
  const ents = [];
  for (const f of fs.readdirSync(DIR)) { try { const s = fs.statSync(path.join(DIR, f)); ents.push({ f, size: s.size, t: s.atimeMs }); } catch {} }
  ents.sort((a, b) => a.t - b.t);
  const target = CAP * 0.9;
  for (const e of ents) {
    if (total <= target) break;
    try { fs.unlinkSync(path.join(DIR, e.f)); total -= e.size; } catch {}
  }
}
const file = (id, size) => path.join(DIR, `${id}${size === 's' ? '-s' : ''}.webp`);
/** mark as recently used (at most once an hour per file, so hits stay a single read) */
function touch(p) {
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
  return { status: 200, buf };
}

let olNext = 0, olPausedUntil = 0, olPending = 0;
/** serialised, rate-limited Open Library probe. Resolves to a cover URL or null; throws on 429/5xx (not cached as negative). */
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
        if (img.status === 200) return { url, buf: img.buf };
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

async function store(id, buf) {
  const base = sharp(buf, { failOn: 'none' }).rotate();
  let bytes = 0;
  for (const [k, w] of Object.entries(SIZES)) {
    const out = await base.clone().resize({ width: w, withoutEnlargement: true }).webp({ quality: k === 's' ? 74 : 80, effort: 4 }).toBuffer();
    const p = file(id, k), tmp = p + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, out); fs.renameSync(tmp, p); bytes += out.length;
    if (total === null) scanTotal(); else total += out.length;
  }
  evictIfNeeded();
  return bytes;
}

const inflight = new Map();
/** run the fallback chain for one book once; returns 'od' | 'ol' | 'none' | 'error' */
export function resolve(id) {
  let p = inflight.get(id);
  if (!p) { p = doResolve(id).finally(() => inflight.delete(id)); inflight.set(id, p); }
  return p;
}
async function doResolve(id) {
  init();
  const b = q('SELECT cov, rid, isbn FROM book WHERE id=?').get(id);
  if (!b) return 'none';
  const save = (src, url, bytes, retry) => db().prepare('INSERT OR REPLACE INTO cover(book_id,src,url,checked,retry_after,bytes) VALUES(?,?,?,?,?,?)').run(id, src, url, now(), retry ?? null, bytes ?? null);
  try {
    const od = coverUrl(b.cov, b.rid, 400);
    if (od) {
      await slot();
      try {
        const img = await fetchImage(od);
        if (img.status === 200) { save('od', od, await store(id, img.buf)); return 'od'; }
      } finally { release(); }
    }
    const isbns = [...new Set([b.isbn, ...q('SELECT isbn FROM isbn WHERE book_id=? LIMIT 3').all(id).map((r) => r.isbn)].filter(Boolean))];
    if (isbns.length) {
      const ol = await openLibrary(isbns);
      if (ol) { save('ol', ol.url, await store(id, ol.buf)); return 'ol'; }
    }
    save('none', null, 0, now() + NEG_TTL);
    return 'none';
  } catch (e) {
    try { save('none', null, 0, now() + ERR_TTL); } catch {}
    return 'error';
  }
}

/** Serve one image. Returns { status, body?, headers } for the route handler. */
export async function serve(id, size, ifNoneMatch) {
  init();
  const p = file(id, size);
  const hdr = (st) => ({ 'Content-Type': 'image/webp', 'Cache-Control': 'public, max-age=31536000, immutable', ETag: `"c${st.size}-${Math.floor(st.mtimeMs / 1000)}"` });
  const hit = () => { try { return fs.statSync(p); } catch { return null; } };
  let st = hit();
  if (!st) {
    const row = q('SELECT src, retry_after FROM cover WHERE book_id=?').get(id);
    if (row && row.src === 'none' && row.retry_after > now()) return { status: 404, headers: { 'Cache-Control': 'public, max-age=3600' } };
    const done = resolve(id);
    const r = await Promise.race([done, new Promise((res) => setTimeout(() => res('later'), 7000))]);
    if (r === 'later') return { status: 404, headers: { 'Cache-Control': 'no-store' } };   // keeps resolving in the background
    st = hit();
    if (!st) return { status: 404, headers: { 'Cache-Control': r === 'error' ? 'no-store' : 'public, max-age=3600' } };
  }
  const h = hdr(st);
  if (ifNoneMatch && ifNoneMatch === h.ETag) return { status: 304, headers: h };
  touch(p);
  return { status: 200, body: fs.readFileSync(p), headers: { ...h, 'Content-Length': String(st.size) } };
}

/** numbers for the report / README */
export function coverStats() {
  init();
  return { bySource: q('SELECT src, count(*) n FROM cover GROUP BY src').all(), cache: cacheStats(), olQueue: olPending };
}
