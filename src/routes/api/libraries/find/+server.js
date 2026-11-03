import { json } from '@sveltejs/kit';
import { findLibraries, verifyKey, directoryCount } from '#lib/server/libs.js';
export async function GET({ url }) {
  const name = url.searchParams.get('q') || '';
  const cands = findLibraries(name, 6);
  const verified = await Promise.all(cands.slice(0, 5).map((c) => verifyKey(c.key)));
  return json({ q: name, directory: directoryCount(), candidates: cands.map((c, i) => ({ ...c, verified: verified[i] || null })) });
}
