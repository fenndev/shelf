import { search, homeStats } from '$lib/server/search.js';
import { libraries } from '$lib/server/db.js';
export function load({ url, setHeaders }) {
  setHeaders({ 'cache-control': 'no-store' });
  return {
    result: search(url.searchParams),
    libs: libraries().map(({ id, slug, name, held, n }) => ({ id, slug, name, held, n })),
    stats: homeStats()
  };
}
