import { json, error } from '@sveltejs/kit';
import { similar } from '#lib/server/search.js';
export function GET({ params, url }) {
  const r = similar(Number(params.id), url.searchParams, Number(url.searchParams.get('limit') || 30));
  if (!r) error(404, 'Book not found');
  return json(r);
}
