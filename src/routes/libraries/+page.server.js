import { libraries, myFormats, q } from '#lib/server/db.js';
export function load({ setHeaders }) {
  setHeaders({ 'cache-control': 'no-store' });
  return {
    libs: libraries().map(({ slug, name, n, crawledAt, availAt, held, home }) => ({ slug, name, n, crawledAt, availAt, held, home })),
    formats: q('SELECT code FROM format').pluck().all(), myFmts: myFormats()
  };
}
