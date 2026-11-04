/**
 * The crawler's HTTP API (shelf-crawler docs/contract.md section 11): live availability, covers, status and admin jobs.
 * The web app makes no upstream request of its own. The crawler is optional at runtime: when it is down, pages render from
 * the index, covers fall back to the generated cover, and admin actions say the crawler is unavailable.
 */
export const CRAWLER_URL = (process.env.SHELF_CRAWLER_URL || 'http://127.0.0.1:8080').replace(/\/+$/, '');
const TOKEN = () => process.env.CRAWLER_TOKEN || '';

/** JSON call; resolves to { status, body } (status 503 with a message when the crawler cannot be reached) */
export async function crawler(path, { method = 'GET', body, admin = false, timeout = 8000 } = {}) {
  const headers = { accept: 'application/json' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (admin) headers.authorization = 'Bearer ' + TOKEN();
  try {
    const r = await fetch(CRAWLER_URL + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(timeout) });
    const j = await r.json().catch(() => ({}));
    return { status: r.status, body: j };
  } catch (e) {
    return { status: 503, body: { error: { code: 'unavailable', message: 'The crawler is not reachable right now.' } } };
  }
}

/** raw call (covers) */
export async function crawlerRaw(path, headers = {}, timeout = 9000) {
  return fetch(CRAWLER_URL + path, { headers, signal: AbortSignal.timeout(timeout) });
}
export const adminConfigured = () => TOKEN() !== '';
