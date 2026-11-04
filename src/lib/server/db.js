import Database from 'better-sqlite3';
import path from 'node:path';
import fs from 'node:fs';
import { AsyncLocalStorage } from 'node:async_hooks';

export const ROOT = process.cwd();
export const DB_PATH = process.env.EBOOKS_DB || path.join(ROOT, 'data/books.db');

let _db;
export function db() {
  if (!_db) {
    if (!fs.existsSync(DB_PATH)) throw new Error(`Database not found at ${DB_PATH}. Run: npm run db:build`);
    _db = new Database(DB_PATH, { fileMustExist: true });
    _db.pragma('journal_mode = WAL');
    _db.pragma('busy_timeout = 15000');
    _db.pragma('cache_size = -200000');
    _db.pragma('mmap_size = 2147483648');
    _db.pragma('temp_store = MEMORY');
    _db.pragma('synchronous = NORMAL');
    migrate(_db);
  }
  return _db;
}

/** Columns added after the first release; shelf-crawler (internal/index migrations) adds the same ones. */
const MIGRATIONS = [['library', 'avail_at', 'TEXT'], ['avail', 'wait', 'INTEGER'], ['book', 'pages', 'INTEGER'],
  ['book', 'grade', 'REAL'], ['book', 'lexile', 'INTEGER'], ['book', 'interest', 'TEXT']];
function migrate(d) {
  for (const [t, c, type] of MIGRATIONS)
    if (!d.prepare(`PRAGMA table_info(${t})`).all().some((r) => r.name === c)) d.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${type}`);
}

const stmts = new Map();
/** cached prepared statement */
export function q(sql) {
  let s = stmts.get(sql);
  if (!s) { s = db().prepare(sql); stmts.set(sql, s); }
  return s;
}

/** Everything derived from the DB is cached here and dropped whenever another process (the Python worker) writes. */
export const cache = new Map();
let ver = null;
export function fresh() {
  const v = db().pragma('data_version', { simple: true });
  if (v !== ver) { ver = v; cache.clear(); }
}
export function invalidate() { cache.clear(); }

export function memo(key, fn) {
  if (cache.has(key)) return cache.get(key);
  const v = fn(); cache.set(key, v);
  if (cache.size > 4000) cache.delete(cache.keys().next().value);
  return v;
}

/** Per-request context: the visitor's own library selection (cookie `shelf_libs`), set in hooks.server.js. */
export const request = new AsyncLocalStorage();
export const COOKIE = 'shelf_libs', FMT_COOKIE = 'shelf_fmts';
/** the visitor's usable formats (format codes), [] = no preference */
export const myFormats = () => request.getStore()?.fmts || [];
export function parseFormats(v) {
  const known = new Set(memo('fmtcodes', () => q('SELECT code FROM format').pluck().all()));
  return [...new Set(String(v || '').split(',').filter((c) => known.has(c)))];
}

function baseLibraries() {
  fresh();
  return memo('libs', () => q('SELECT * FROM library ORDER BY n_titles DESC, id').all().map((l) => ({
    id: l.id, slug: l.slug, key: l.key, name: l.name, site: l.site, home: l.home, consortium: !!l.is_consortium, n: l.n_titles,
    crawledAt: l.crawled_at, availAt: l.avail_at ?? l.crawled_at, held: false, bit: 2 ** l.id })));
}
/** Indexed libraries; `held` is true for the ones the current visitor has picked as theirs (never cached across requests). */
export function libraries() {
  const libs = baseLibraries();
  const mine = request.getStore()?.mine;
  if (!mine?.length) return libs;
  return libs.map((l) => ({ ...l, held: mine.includes(l.slug) })).sort((a, b) => Number(b.held) - Number(a.held));
}
/** cookie value -> list of known library slugs */
export function parseMine(v) {
  const known = new Set(baseLibraries().map((l) => l.slug));
  return [...new Set(String(v || '').split(',').map((s) => s.trim()).filter((s) => known.has(s)))];
}
export function libById() { return memo('libById', () => new Map(baseLibraries().map((l) => [l.id, l]))); }
export function totalBooks() { fresh(); return memo('nbooks', () => q('SELECT count(*) c FROM book').get().c); }
