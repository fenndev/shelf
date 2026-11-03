import { similar, suggest, cardsByIds, parseFilters } from '#lib/server/search.js';
import { libraries } from '#lib/server/db.js';
export function load({ url, setHeaders }) {
  setHeaders({ 'cache-control': 'no-store' });
  const libs = libraries().map(({ id, slug, name, held }) => ({ id, slug, name, held }));
  const q = (url.searchParams.get('q') || '').trim();
  const pf = parseFilters(url.searchParams), f = { scope: pf.scope, slugs: pf.slugs };
  let id = Number(url.searchParams.get('book')) || null;
  let guessed = false;
  if (!id && q) { const s = suggest(q, 1); id = s.books[0]?.id ?? null; guessed = !!id; }
  if (!id) return { libs, q, f, seed: null, res: null, guessed };
  const res = similar(id, url.searchParams, 48);
  if (!res) return { libs, q, f, seed: null, res: null, guessed };
  return { libs, q, f, seed: cardsByIds([id])[0], res, guessed };
}
