import { json } from '@sveltejs/kit';
import { libraryStatus, addLibrary, queueAction } from '#lib/server/libs.js';
import { adminGuard, canAdmin } from '#lib/server/auth.js';

export async function GET(event) { return json(await libraryStatus(canAdmin(event)), { headers: { 'cache-control': 'no-store' } }); }

/** add / refresh / update / remove, passed to the crawler: admin only (loopback or ADMIN_TOKEN), same-origin JSON only */
export async function POST(event) {
  const denied = adminGuard(event);
  if (denied) return denied;
  let b;
  try { b = await event.request.json(); } catch { return json({ error: 'bad request', message: 'Malformed JSON body.' }, { status: 400 }); }
  if (!b || typeof b !== 'object' || Array.isArray(b)) return json({ error: 'bad request', message: 'Expected a JSON object.' }, { status: 400 });
  try {
    if (b.action === 'add') {
      if (typeof b.key !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,80}$/i.test(b.key)) return json({ error: 'bad request', message: 'A library key is required.' }, { status: 400 });
      return json({ job: await addLibrary(b.key) });
    }
    if (['refresh', 'update', 'remove'].includes(b.action)) {
      if (typeof b.slug !== 'string' || !b.slug) return json({ error: 'bad request', message: 'A library slug is required.' }, { status: 400 });
      return json({ job: await queueAction(b.slug, b.action) });
    }
  } catch (e) {
    const st = e.status && e.status < 600 ? e.status : 500;
    if (st === 500) console.error('[shelf] /api/libraries', e);
    return json({ error: 'failed', message: st === 500 ? 'Something went wrong. Details are in the server log.' : e.message }, { status: st });
  }
  return json({ error: 'bad request', message: 'Unknown action.' }, { status: 400 });
}
