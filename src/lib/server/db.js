import Database from 'better-sqlite3';
import path from 'node:path';
import fs from 'node:fs';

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
  }
  return _db;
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

export function libraries() {
  fresh();
  return memo('libs', () => q(`SELECT id, slug, key, name, site, home, held, is_consortium AS consortium, status, n_titles AS n, crawled_at AS crawledAt, note
    FROM library ORDER BY held DESC, n_titles DESC, id`).all().map((l) => ({ ...l, held: !!l.held, consortium: !!l.consortium, bit: 2 ** l.id })));
}
export function libById() { return memo('libById', () => new Map(libraries().map((l) => [l.id, l]))); }
export function totalBooks() { fresh(); return memo('nbooks', () => q('SELECT count(*) c FROM book').get().c); }
