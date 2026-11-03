import { error } from '@sveltejs/kit';
import { serve } from '#lib/server/covers.js';

/** /covers/123.webp (detail, 400 px) and /covers/123-s.webp (thumbnail, 200 px) */
export async function GET({ params, request }) {
  const m = /^(\d+)(-s)?\.webp$/.exec(params.file);
  if (!m) error(404, 'Not found');
  const r = await serve(Number(m[1]), m[2] ? 's' : 'l', request.headers.get('if-none-match'));
  return new Response(r.body ?? null, { status: r.status, headers: r.headers });
}
