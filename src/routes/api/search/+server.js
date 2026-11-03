import { json } from '@sveltejs/kit';
import { search } from '$lib/server/search.js';
export function GET({ url }) {
  const r = search(url.searchParams);
  return json(r, { headers: { 'cache-control': 'no-store' } });
}
