import { json } from '@sveltejs/kit';
import { originGuard, unlock, lock, canAdmin, tokenConfigured } from '#lib/server/auth.js';

export function GET(event) { return json({ canAdmin: canAdmin(event), tokenConfigured: tokenConfigured() }, { headers: { 'cache-control': 'no-store' } }); }

/** { token } unlocks (sets the httpOnly cookie); { logout: true } locks again */
export async function POST(event) {
  const bad = originGuard(event);
  if (bad) return bad;
  let b; try { b = await event.request.json(); } catch { return json({ message: 'Malformed JSON body.' }, { status: 400 }); }
  if (b?.logout) { lock(event); return json({ canAdmin: canAdmin(event) }); }
  const r = unlock(event, String(b?.token || ''));
  return r.ok ? json({ canAdmin: true }) : json({ message: r.message }, { status: r.status, headers: r.retryAfter ? { 'retry-after': String(r.retryAfter) } : undefined });
}
