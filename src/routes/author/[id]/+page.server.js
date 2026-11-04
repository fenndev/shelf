import { error } from '@sveltejs/kit';
import { authorBooks } from '#lib/server/browse.js';
import { mineSummaries } from '#lib/server/libraries.js';
export function load({ params, url, setHeaders }) {
  setHeaders({ 'cache-control': 'no-store' });
  const r = authorBooks(Number(params.id), url.searchParams);
  if (!r) error(404, 'Author not found');
  return { r, mine: mineSummaries() };
}
