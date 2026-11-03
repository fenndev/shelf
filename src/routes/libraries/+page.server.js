import { libraries } from '#lib/server/db.js';
export function load({ setHeaders }) {
  setHeaders({ 'cache-control': 'no-store' });
  return { libs: libraries().map(({ slug, name, n, crawledAt, held, home }) => ({ slug, name, n, crawledAt, held, home })) };
}
