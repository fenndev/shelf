import { json } from '@sveltejs/kit';
import { cardStatus } from '#lib/server/libs.js';
/** GET /api/status?ids=1,2,3 -> availability of those books at your libraries (live from Libby when it answers within 4 s) */
export async function GET({ url }) {
  const ids = (url.searchParams.get('ids') || '').split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 100);
  return json(await cardStatus(ids), { headers: { 'cache-control': 'no-store' } });
}
