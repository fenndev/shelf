import { json } from '@sveltejs/kit';
import { verifyKey } from '#lib/server/libs.js';
import { gate, rateLimited } from '#lib/server/auth.js';
export async function GET(event) {
  const denied = gate(event);
  if (denied) return denied;
  if (rateLimited(event, 'verify', 30, 60000)) return json({ error: 'rate limited', message: 'Too many lookups; wait a minute.' }, { status: 429 });
  return json(await verifyKey((event.url.searchParams.get('key') || '').slice(0, 120)));
}
