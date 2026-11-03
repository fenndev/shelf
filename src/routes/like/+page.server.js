import { similar, suggest, cardsByIds, parseFilters } from '#lib/server/search.js';
import { libraries } from '#lib/server/db.js';
export function load({ url, setHeaders }) {
  setHeaders({ 'cache-control': 'no-store' });
  const libs = libraries().map(({ id, slug, name, held }) => ({ id, slug, name, held }));
  const q = (url.searchParams.get('q') || '').trim();
  const pf = parseFilters(url.searchParams), f = { scope: pf.scope, slugs: pf.slugs };
  const bookParam = (url.searchParams.get('book') || '').trim();
  let id = /^\d+$/.test(bookParam) ? Number(bookParam) : null;
  let guessed = false, alts = [], note = null, notFound = null;
  if (bookParam && !id) notFound = bookParam;
  if (!id && q) {
    // Only a confident match becomes the seed.  Otherwise show what we found and let the reader choose
    // (gibberish gets "no confident match" and, when nothing resembles it, no candidates at all).
    const s = suggest(q, 7);
    note = s.note || null;
    if (s.confident && s.books[0]) { id = s.books[0].id; guessed = true; alts = s.books.slice(1, 5); }
    else if (!s.top || s.top.tsim >= 0.4 || s.note) alts = s.books.slice(0, 6);
  }
  if (id) {
    const res = similar(id, url.searchParams, 48);
    if (res) return { libs, q, f, seed: cardsByIds([id])[0], res, guessed, alts, note, notFound: null };
    if (!notFound) notFound = String(id);
  }
  return { libs, q, f, seed: null, res: null, guessed, alts, note, notFound };
}
