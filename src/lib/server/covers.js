/**
 * Covers come from the crawler (GET /v1/covers/<id>-<s|l>.jpg): it resolves each one once (OverDrive's CDN, then Open
 * Library by ISBN), resizes it and caches it. The web app only passes the image through, keeping its /covers/<id>.webp URLs.
 * A 404 (no cover anywhere, or not resolved yet) makes the page draw a generated cover.
 */
import { crawlerRaw } from './crawler.js';

/** Serve one image. Returns { status, body?, headers } for the route handler. */
export async function serve(id, size, ifNoneMatch) {
  try {
    const r = await crawlerRaw(`/v1/covers/${id}-${size}.jpg`, ifNoneMatch ? { 'if-none-match': ifNoneMatch } : {});
    const headers = {};
    for (const h of ['content-type', 'etag', 'cache-control', 'content-length']) { const v = r.headers.get(h); if (v) headers[h] = v; }
    if (r.status === 200) return { status: 200, body: Buffer.from(await r.arrayBuffer()), headers };
    if (r.status === 304) return { status: 304, headers };
    return { status: 404, headers: { 'cache-control': r.headers.get('cache-control') || 'public, max-age=3600' } };
  } catch {
    return { status: 404, headers: { 'cache-control': 'no-store' } };
  }
}
