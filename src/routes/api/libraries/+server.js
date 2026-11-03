import { json } from '@sveltejs/kit';
import { libraryStatus, addLibrary, queueAction, setHeld } from '#lib/server/libs.js';
import { adminGuard } from '#lib/server/auth.js';

export function GET() { return json(libraryStatus(), { headers: { 'cache-control': 'no-store' } }); }

/** add / refresh / remove / held: admin only (loopback or ADMIN_TOKEN), same-origin JSON only */
export async function POST(event) {
  const denied = adminGuard(event);
  if (denied) return denied;
  let b;
  try { b = await event.request.json(); } catch { return json({ error: 'bad request', message: 'Malformed JSON body.' }, { status: 400 }); }
  if (!b || typeof b !== 'object' || Array.isArray(b)) return json({ error: 'bad request', message: 'Expected a JSON object.' }, { status: 400 });
  try {
    if (b.action === 'add') {
      if (typeof b.key !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,80}$/i.test(b.key)) return json({ error: 'bad request', message: 'A library key is required.' }, { status: 400 });
      return json({ library: await addLibrary(b.key, !!b.held) });
    }
    if (b.action === 'refresh' || b.action === 'remove') { await queueAction(String(b.slug), b.action); return json({ ok: true }); }
    if (b.action === 'held') { setHeld(String(b.slug), !!b.held); return json({ ok: true }); }
  } catch (e) {
    const st = e.status && e.status < 500 ? e.status : 500;
    if (st === 500 && !e.status) console.error('[shelf] /api/libraries', e);
    return json({ error: 'failed', message: st === 500 ? (e.status ? e.message : 'Something went wrong. Details are in the server log.') : e.message }, { status: st });
  }
  return json({ error: 'bad request', message: 'Unknown action.' }, { status: 400 });
}
