import { error } from '@sveltejs/kit';
import { seriesBooks } from '#lib/server/browse.js';
import { mineSummaries } from '#lib/server/libraries.js';
export function load({ params, url, setHeaders }) {
  setHeaders({ 'cache-control': 'no-store' });
  const r = seriesBooks(Number(params.id), url.searchParams);
  if (!r) error(404, 'Series not found');
  return { r, mine: mineSummaries() };
}
