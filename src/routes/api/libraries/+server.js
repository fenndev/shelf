import { json } from '@sveltejs/kit';
import { libraries } from '#lib/server/db.js';

export function GET() {
  return json(libraries().map(({ slug, key, name, n, crawledAt, held }) => ({ slug, key, name, n, crawledAt, mine: held })), { headers: { 'cache-control': 'no-store' } });
}
