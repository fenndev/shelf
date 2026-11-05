import { search, homeStats, trySuggestions, guideExamples } from '#lib/server/search.js';
import { mineSummaries } from '#lib/server/libraries.js';
export function load({ url, setHeaders }) {
  setHeaders({ 'cache-control': 'no-store' });
  return { result: search(url.searchParams), mine: mineSummaries(), stats: homeStats(), tryThese: trySuggestions(), guide: guideExamples() };
}
