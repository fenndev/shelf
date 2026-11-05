import { bannedBooks } from '#lib/server/banned.js';
export function load({ url, setHeaders }) {
  setHeaders({ 'cache-control': 'no-store' });
  return { r: bannedBooks(url.searchParams) };
}
