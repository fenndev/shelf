import { json, error } from '@sveltejs/kit';
import { similar } from '#lib/server/search.js';
export function GET({ params, url }) {
  if (!/^\d+$/.test(params.id)) error(404, 'Book not found');
  const r = similar(Number(params.id), url.searchParams, Math.min(100, Math.max(1, Math.floor(Number(url.searchParams.get('limit'))) || 30)));
  if (!r) error(404, 'Book not found');
  return json(r);
}
