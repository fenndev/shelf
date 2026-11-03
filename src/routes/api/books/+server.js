import { json } from '@sveltejs/kit';
import { cardsByIds, } from '$lib/server/search.js';
import { libraries } from '$lib/server/db.js';
export function GET({ url }) {
  const ids = (url.searchParams.get('ids') || '').split(',').map(Number).filter(Number.isFinite).slice(0, 200);
  return json({ items: cardsByIds(ids), libraries: libraries().map(({ id, slug, name, held }) => ({ id, slug, name, held })) });
}
