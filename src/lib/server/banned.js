/** Banned books: the American Library Association's annual "Top 10 Most Challenged Books" lists (src/lib/data/challenged.json,
 *  2003-2025), matched to the open index, so the page shows the challenged books the visitor's libraries (or any indexed
 *  library) actually carry. Matching is by normalized title (work.st, indexed) plus the first author's surname; a series entry
 *  ("Harry Potter series") matches the series and shows its first volume. Matches are kept per index generation (built_at):
 *  availability writes do not change them. */
import { db, q, fresh, ID_LIST } from './db.js';
import { COLS, cards, parseFilters } from './search.js';
import list from '../data/challenged.json';

let cache = null; // { gen, matches: [{ book, workId, series }] }

const fold = (s) => (s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();

function byTitle(key, surname, sub) {
  // the exact sort key first; else the key followed by more words (a subtitle folded into the title), which must then agree
  // with the listed subtitle ("Stamped: Racism, Antiracism, and You" is not "Stamped from the Beginning")
  const rows = q(`SELECT id, author, st, coalesce(subtitle, '') sub FROM work WHERE (st = ? OR (st >= ? AND st < ?)) AND twin_of IS NULL
    ORDER BY (st = ?) DESC, (lang = 'en') DESC, pop DESC LIMIT 25`).all(key, key + ' ', key + '!', key);
  return rows.find((r) => (!surname || fold(r.author).includes(surname)) &&
    (r.st === key ? !sub || !r.sub || fold(r.sub).includes(sub) : !sub || (r.st + ' ' + fold(r.sub)).includes(sub)))?.id ?? null;
}

function bySeries(key, surname) {
  const s = q('SELECT id, name FROM series WHERE norm = ?').get(key);
  if (!s) return null;
  // volume 1 first, not a prequel numbered 0 ("The Ballad of Songbirds and Snakes")
  const w = q(`SELECT id, author FROM work WHERE series_id = ? AND twin_of IS NULL
    ORDER BY (lang = 'en') DESC, (series_pos IS NULL), (series_pos < 1), series_pos, pop DESC LIMIT 25`).all(s.id)
    .find((r) => !surname || fold(r.author).includes(surname));
  return w ? { workId: w.id, series: { id: s.id, name: s.name } } : null;
}

function matches() {
  const gen = q("SELECT v FROM meta WHERE k='built_at'").pluck().get() ?? q("SELECT v FROM meta WHERE k='version'").pluck().get();
  if (cache?.gen === gen) return cache.matches;
  const out = [];
  for (const book of list.books) {
    let m = null;
    if (book.series) m = bySeries(book.key, book.surname);
    if (!m) for (const k of [book.key, ...book.alt]) { const id = byTitle(k, book.surname, book.sub); if (id) { m = { workId: id, series: null }; break; } }
    if (!m) continue;
    // two entries can land on one book ("His Dark Materials" series and "The Golden Compass"): one card, years combined
    const prev = out.find((x) => x.workId === m.workId);
    if (prev) {
      prev.book = { ...prev.book, years: [...new Set([...prev.book.years, ...book.years])].sort((a, b) => b - a) };
      prev.series ??= m.series;
    } else out.push({ book, ...m });
  }
  cache = { gen, matches: out };
  return out;
}

/** the page's data: challenged books held in the index, in the visitor's scope (their libraries, or ?libs=all) */
export function bannedBooks(sp) {
  fresh();
  const f = parseFilters(sp);
  const all = matches();
  let ids = all.map((m) => m.workId);
  if (f.colls.length && ids.length) {
    const held = new Set(q(`SELECT DISTINCT work_id FROM holding WHERE lib_id IN (${ID_LIST}) AND work_id IN (SELECT value FROM json_each(?))`)
      .pluck().all(JSON.stringify(f.colls), JSON.stringify(ids)));
    ids = ids.filter((i) => held.has(i));
  }
  const rows = ids.length ? db().prepare(`SELECT ${COLS()} FROM work b WHERE b.id IN (${ID_LIST})`).all(JSON.stringify(ids)) : [];
  const byId = new Map(cards(rows, f).map((c) => [c.id, c]));
  const items = all.filter((m) => byId.has(m.workId)).map((m) => ({
    ...byId.get(m.workId), challenged: m.book.years, listTitle: m.book.title, listSeries: m.series
  }));
  return { items, total: items.length, totalAll: all.length, listed: list.books.length, scope: f.scope, slugs: f.slugs,
    source: list.source, url: list.url, years: list.years };
}
