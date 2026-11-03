import { error } from '@sveltejs/kit';
import { bookDetail } from '$lib/server/libs.js';
import { similar } from '$lib/server/search.js';
import { libraries } from '$lib/server/db.js';
export function load({ params, setHeaders }) {
  setHeaders({ 'cache-control': 'no-store' });
  const b = bookDetail(Number(params.id));
  if (!b) error(404, 'Book not found');
  return { book: b, libs: libraries().map(({ id, slug, name, held }) => ({ id, slug, name, held })) };
}
