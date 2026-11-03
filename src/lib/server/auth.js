/**
 * Who may change the shared index (add / remove / refresh a library, flip "your library").
 *
 *  - The read-only site (search, browse, similar, covers, GET /api/libraries) is open to everyone.
 *  - A mutation needs ONE of:
 *      1. the request comes from this machine (loopback socket, and no proxy-forwarding headers), or
 *      2. the configured ADMIN_TOKEN, sent as `x-admin-token: …` / `Authorization: Bearer …`, or as the
 *         `shelf_admin` cookie that the unlock form on /libraries sets.
 *  - With no ADMIN_TOKEN configured only (1) works.
 *  - Mutating requests must also be same-origin JSON (an Origin header from another site is refused, and so is a
 *    non-JSON body, which blocks cross-site "simple" form / text/plain POSTs).
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { json } from '@sveltejs/kit';

const TOKEN = () => (process.env.ADMIN_TOKEN || '').trim();
const sha = (s) => createHash('sha256').update(s).digest();
const same = (a, b) => timingSafeEqual(sha(String(a)), sha(String(b)));
const cookieValue = (t) => createHash('sha256').update('shelf-admin:' + t).digest('hex');
export const COOKIE = 'shelf_admin';

export const tokenConfigured = () => TOKEN() !== '';

export function isLoopback(event) {
  const h = event.request.headers;
  if (h.get('x-forwarded-for') || h.get('forwarded') || h.get('x-real-ip') || h.get('x-forwarded-host')) return false;   // came through a proxy: its address says nothing
  let a = '';
  try { a = event.getClientAddress(); } catch { return false; }
  return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1' || a.startsWith('127.');
}

function presentedToken(event) {
  const h = event.request.headers;
  const bearer = (h.get('authorization') || '').replace(/^Bearer\s+/i, '');
  return h.get('x-admin-token') || bearer || '';
}

/** true when this request may mutate */
export function canAdmin(event) {
  if (isLoopback(event)) return true;
  const t = TOKEN();
  if (!t) return false;
  const p = presentedToken(event);
  if (p && same(p, t)) return true;
  const c = event.cookies.get(COOKIE);
  return !!c && same(c, cookieValue(t));
}

/** same-origin JSON check for mutating requests. Returns a Response to send back, or null. */
export function originGuard(event) {
  const { request, url } = event;
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    const origin = request.headers.get('origin');
    if (origin) {
      let oh = ''; try { oh = new URL(origin).host; } catch {}
      const host = request.headers.get('host') || url.host;
      if (oh !== host && oh !== url.host) return json({ error: 'cross-origin request refused', message: 'Cross-origin request refused.' }, { status: 403 });
    }
    if (!/^application\/json\b/i.test(request.headers.get('content-type') || '')) return json({ error: 'expected application/json', message: 'Expected a JSON body.' }, { status: 415 });
  }
  return null;
}

/** originGuard + admin rights, for +server.js handlers: returns a Response to send back, or null when the request may go ahead. */
export function adminGuard(event) {
  const bad = originGuard(event);
  if (bad) return bad;
  if (!canAdmin(event)) {
    return json({
      error: 'forbidden', needsAuth: true, tokenConfigured: tokenConfigured(),
      message: tokenConfigured() ? 'Unlock admin actions on the Libraries page first.' : 'Library changes are only accepted from the machine running Shelf (set ADMIN_TOKEN to allow remote changes).',
    }, { status: 403 });
  }
  return null;
}

/* --- unlock: a few wrong guesses per client per 10 minutes */
const fails = new Map();
export function unlock(event, token) {
  const t = TOKEN();
  let ip = ''; try { ip = event.getClientAddress(); } catch {}
  const now = Date.now(), rec = (fails.get(ip) || []).filter((x) => now - x < 600000);
  if (rec.length >= 8) return { ok: false, status: 429, message: 'Too many attempts. Try again in a few minutes.' };
  if (!t) return { ok: false, status: 403, message: 'No ADMIN_TOKEN is configured on the server.' };
  if (!token || !same(token, t)) { rec.push(now); fails.set(ip, rec); return { ok: false, status: 403, message: 'Wrong token.' }; }
  event.cookies.set(COOKIE, cookieValue(t), { path: '/', httpOnly: true, sameSite: 'strict', secure: event.url.protocol === 'https:', maxAge: 60 * 60 * 24 * 30 });
  return { ok: true };
}
export function lock(event) { event.cookies.delete(COOKIE, { path: '/' }); }

/* --- tiny per-client rate limit for the endpoints that call out to Libby */
const hits = new Map();
export function rateLimited(event, key, max, windowMs) {
  let ip = ''; try { ip = event.getClientAddress(); } catch {}
  const k = key + ':' + ip, now = Date.now(), a = (hits.get(k) || []).filter((x) => now - x < windowMs);
  a.push(now); hits.set(k, a);
  if (hits.size > 5000) for (const [kk, v] of hits) if (!v.some((x) => now - x < windowMs)) hits.delete(kk);
  return a.length > max;
}
