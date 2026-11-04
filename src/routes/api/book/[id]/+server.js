import { json, error } from '@sveltejs/kit';
import { bookDetail } from '#lib/server/libs.js';
export function GET({ params }) {
  const b = /^\d+$/.test(params.id) ? bookDetail(Number(params.id)) : null;
  if (b && 'moved' in b) return json({ moved: b.moved }, { status: b.moved ? 301 : 410, headers: b.moved ? { location: `/api/book/${b.moved}` } : {} });
  if (!b) error(404, 'Book not found');
  return json(b);
}
