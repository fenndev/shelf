import { json } from '@sveltejs/kit';
import { findLibraries, verifyKey, directoryCount } from '#lib/server/libs.js';
import { canAdmin, rateLimited } from '#lib/server/auth.js';
// Looks libraries up in the local directory and verifies them against Libby: only useful for adding one, so admin-only and rate limited.
export async function GET(event) {
  if (!canAdmin(event)) return json({ error: 'forbidden', needsAuth: true, message: 'Unlock admin actions first.' }, { status: 403 });
  if (rateLimited(event, 'find', 30, 60000)) return json({ error: 'rate limited', message: 'Too many lookups; wait a minute.' }, { status: 429 });
  const name = (event.url.searchParams.get('q') || '').slice(0, 120);
  const cands = findLibraries(name, 6);
  const verified = await Promise.all(cands.slice(0, 5).map((c) => verifyKey(c.key)));
  return json({ q: name, directory: directoryCount(), candidates: cands.map((c, i) => ({ ...c, verified: verified[i] || null })) });
}
