import { seriesIndex } from '#lib/server/browse.js';
import { libraries } from '#lib/server/db.js';
export function load({ url, setHeaders }) {
  setHeaders({ 'cache-control': 'no-store' });
  return { r: seriesIndex(url.searchParams), anyHeld: libraries().some((l) => l.held) };
}
