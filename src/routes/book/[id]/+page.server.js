import { error, redirect } from '@sveltejs/kit';
import { bookDetail } from '#lib/server/libs.js';
import { mineSummaries } from '#lib/server/libraries.js';
export function load({ params, setHeaders }) {
  setHeaders({ 'cache-control': 'no-store' });
  const b = /^\d+$/.test(params.id) ? bookDetail(Number(params.id)) : null;
  if (b?.moved) redirect(301, `/book/${b.moved}`);      // two editions became one work: the old id lives on as an alias
  if (b && 'moved' in b) error(410, 'No library holds this book any more');
  if (!b) error(404, 'Book not found');
  return { book: b, mine: mineSummaries() };
}
