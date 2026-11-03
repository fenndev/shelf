import { json, error } from '@sveltejs/kit';
import { bookDetail } from '#lib/server/libs.js';
export function GET({ params }) {
  const b = bookDetail(Number(params.id));
  if (!b) error(404, 'Book not found');
  return json(b);
}
