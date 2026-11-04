/**
 * The search index (schema v2, written by shelf-crawler; see its docs/contract.md). Opened read-only: the web app never
 * writes to it, creates tables or runs migrations. The crawler publishes a new generation by swapping the EBOOKS_DB symlink,
 * and changes the current one in place (meta.version); both are picked up here.
 */
import Database from 'better-sqlite3';
import path from 'node:path';
import fs from 'node:fs';
import { error } from '@sveltejs/kit';

export const ROOT = process.cwd();
export const DB_PATH = process.env.EBOOKS_DB || path.join(ROOT, 'data/index/books.db');
/** the schema majors this code understands */
export const SCHEMA_MAJOR = 2;

let _db = null, _target = null, _checked = 0, _refused = null;
const stmts = new Map();

function open(target) {
  const d = new Database(target, { readonly: true, fileMustExist: true });
  d.pragma('busy_timeout = 5000');
  d.pragma('cache_size = -200000');
  d.pragma('mmap_size = 2147483648');
  d.pragma('query_only = 1');
  let v = null;
  try { v = d.prepare("SELECT v FROM meta WHERE k='schema_version'").pluck().get() ?? null; } catch { /* no meta table: a v1 or foreign file */ }
  const major = v == null ? 1 : parseInt(v, 10);
  if (major !== SCHEMA_MAJOR) {
    d.close();
    // an HttpError, so the page answers 503 (a plain Error with .status would still be a 500)
    error(503, `The search index has schema ${v ?? '1.x'}; this version of Shelf reads ${SCHEMA_MAJOR}.x. Update Shelf or shelf-crawler.`);
  }
  return d;
}

function resolveTarget() {
  if (!fs.existsSync(DB_PATH)) {
    console.error(`[shelf] no index at ${DB_PATH}`);
    error(503, 'The search index is not published yet: shelf-crawler publishes it (shelf-crawler export).');
  }
  return fs.realpathSync(DB_PATH);
}

/** the open index; re-opened (at most once a second) when the crawler has published a new generation */
export function db() {
  const now = Date.now();
  if (_db && now - _checked < 1000) return _db;
  _checked = now;
  const target = resolveTarget();
  if (_db && target === _target) return _db;
  let fresh;
  try { fresh = open(target); }
  catch (e) {
    if (!_db) throw e;
    // a generation this version cannot read: keep serving the one already open (contract section 2), say so once
    if (_refused !== target) { _refused = target; console.error(`[shelf] ${target}: ${e.body?.message ?? e.message} Still serving the previous index.`); }
    return _db;
  }
  _refused = null;
  const old = _db;
  _db = fresh; _target = target; stmts.clear(); cache.clear(); ver = null;
  if (old) setTimeout(() => { try { old.close(); } catch {} }, 60000).unref();   // let requests in flight finish
  return _db;
}

/** cached prepared statement */
export function q(sql) {
  const d = db();
  let s = stmts.get(sql);
  if (!s) { s = d.prepare(sql); stmts.set(sql, s); }
  return s;
}

/** Everything derived from the index is cached here, keyed on meta.version (changes on every crawler write). */
export const cache = new Map();
let ver = null, verChecked = 0;
export function fresh() {
  const now = Date.now();
  db();
  if (ver !== null && now - verChecked < 500) return;
  verChecked = now;
  const v = (q('PRAGMA data_version').pluck().get()) + '/' + (q("SELECT v FROM meta WHERE k='version'").pluck().get() ?? '');
  if (v !== ver) { ver = v; cache.clear(); }
}
export const version = () => { fresh(); return ver; };

export function memo(key, fn) {
  if (cache.has(key)) return cache.get(key);
  const v = fn(); cache.set(key, v);
  if (cache.size > 4000) cache.delete(cache.keys().next().value);
  return v;
}

export const ID_LIST = 'SELECT value FROM json_each(?)';
/** does the open index's `work` table have this column? (minor versions add columns; older indexes lack them) */
export function hasColumn(table, col) {
  fresh();
  return memo('col:' + table + '.' + col, () => q(`PRAGMA table_info(${table})`).all().some((c) => c.name === col));
}
export function totalBooks() { fresh(); return memo('nbooks', () => q('SELECT count(*) c FROM work').get().c); }
export function meta() { fresh(); return memo('meta', () => Object.fromEntries(q('SELECT k, v FROM meta').all().map((r) => [r.k, r.v]))); }
