import { seriesIndex } from '#lib/server/browse.js';
import { mineSummaries } from '#lib/server/libraries.js';
export function load({ url, setHeaders }) {
  setHeaders({ 'cache-control': 'no-store' });
  return { r: seriesIndex(url.searchParams), anyHeld: mineSummaries().length > 0 };
}
