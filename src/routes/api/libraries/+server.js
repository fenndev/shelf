import { json, error } from '@sveltejs/kit';
import { libraryStatus, addLibrary, queueAction, setHeld } from '#lib/server/libs.js';
export function GET() { return json(libraryStatus(), { headers: { 'cache-control': 'no-store' } }); }
export async function POST({ request }) {
  const b = await request.json();
  try {
    if (b.action === 'add') return json({ library: await addLibrary(String(b.key), !!b.held) });
    if (b.action === 'refresh' || b.action === 'remove') { await queueAction(String(b.slug), b.action); return json({ ok: true }); }
    if (b.action === 'held') { setHeld(String(b.slug), !!b.held); return json({ ok: true }); }
  } catch (e) { error(e.status || 500, e.message); }
  error(400, 'unknown action');
}
