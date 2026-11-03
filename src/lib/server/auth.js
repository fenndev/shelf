/**
 * Who may change the shared index (add / remove / refresh a library, flip "your library").
 *
 *  - The read-only site (search, browse, similar, covers, GET /api/libraries) is open to everyone.
 *  - A mutation needs ONE of:
 *      1. the request comes from this machine (loopback socket, no proxy-forwarding headers, and a Host header that
 *         is localhost / 127.0.0.1 / [::1] or listed in ALLOWED_HOSTS: this stops DNS-rebinding pages), or
 *      2. the configured ADMIN_TOKEN, sent as `x-admin-token: …` / `Authorization: Bearer …`, or as the
 *         `shelf_admin` session cookie that the unlock form on /libraries sets (a random id kept in server memory,
 *         revoked by logout, gone after a restart or 30 days).
 *  - With no ADMIN_TOKEN configured only (1) works.
 *  - Wrong tokens (header, Bearer or unlock form) are slowed down per client with an exponential backoff.
 *  - Mutating requests must also be same-origin JSON (an Origin header from another site is refused, and so is a
 *    non-JSON body, which blocks cross-site "simple" form / text/plain POSTs).
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { json } from '@sveltejs/kit';

const TOKEN = () => (process.env.ADMIN_TOKEN || '').trim();
const sha = (s) => createHash('sha256').update(s).digest();
const same = (a, b) => timingSafeEqual(sha(String(a)), sha(String(b)));
export const COOKIE = 'shelf_admin';
const SESSION_MS = 30 * 24 * 3600 * 1000;

export const tokenConfigured = () => TOKEN() !== '';

/* --- loopback trust: loopback socket, no proxy headers, and an allowed Host (DNS-rebinding guard) */
const hostname = (h) => { h = String(h || '').trim().toLowerCase(); return h.startsWith('[') ? h.slice(0, h.indexOf(']') + 1) : h.split(':')[0]; };
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
export function hostAllowed(host) {
  const h = hostname(host);
  if (LOCAL_HOSTS.has(h)) return true;
  return (process.env.ALLOWED_HOSTS || '').split(',').map(hostname).filter(Boolean).includes(h);
}
export function isLoopback(event) {
  const h = event.request.headers;
  if (h.get('x-forwarded-for') || h.get('forwarded') || h.get('x-real-ip') || h.get('x-forwarded-host')) return false;   // came through a proxy: its address says nothing
  if (!hostAllowed(h.get('host'))) return false;
  let a = '';
  try { a = event.getClientAddress(); } catch { return false; }
  return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1' || a.startsWith('127.');
}

/* --- server-side sessions (in memory) */
const sessions = new Map();   // sha256(id) hex -> expiry ms
const sid = (id) => createHash('sha256').update(String(id)).digest('hex');
function newSession() {
  const now = Date.now();
  for (const [k, e] of sessions) if (e < now) sessions.delete(k);
  while (sessions.size >= 50) sessions.delete(sessions.keys().next().value);
  const id = randomBytes(32).toString('hex');
  sessions.set(sid(id), now + SESSION_MS);
  return id;
}
function sessionOk(id) {
  if (!id) return false;
  const k = sid(id), e = sessions.get(k);
  if (!e) return false;
  if (e < Date.now()) { sessions.delete(k); return false; }
  return true;
}

/** Secure only when the request really arrived over HTTPS. adapter-node reports url.protocol = https: when neither ORIGIN
 *  nor PROTOCOL_HEADER is configured, so that value is only believed when one of them is set. */
export function cookieSecure(event) {
  const origin = process.env.ORIGIN || '';
  if (origin) return origin.startsWith('https:');
  const ph = (process.env.PROTOCOL_HEADER || '').trim();
  if (!ph) return false;
  // adapter-node says https: when the header is configured but missing; only believe the header's own value
  return (event.request.headers.get(ph) || '').split(',')[0].trim().toLowerCase() === 'https';
}
const cookieOpts = (event) => ({ path: '/', httpOnly: true, sameSite: 'strict', secure: cookieSecure(event) });

/* --- failed-token backoff, per client (getClientAddress() honours ADDRESS_HEADER / XFF_DEPTH only when configured,
 *     so behind an unconfigured same-host proxy every user shares one key; hence a short, capped backoff, not a lockout) */
const bad = new Map();   // key -> { n, until, last }
const clientKey = (event) => { try { return event.getClientAddress(); } catch { return '?'; } };
function waiting(event) {
  const r = bad.get(clientKey(event));
  return r && r.until > Date.now() ? Math.ceil((r.until - Date.now()) / 1000) : 0;
}
function fail(event) {
  const k = clientKey(event), now = Date.now();
  if (bad.size > 2000) for (const [kk, v] of bad) if (now - v.last > 900000) bad.delete(kk);
  const r = bad.get(k) && now - bad.get(k).last < 900000 ? bad.get(k) : { n: 0, until: 0, last: now };
  r.n++; r.last = now;
  if (r.n >= 4) r.until = now + Math.min(60000, 1000 * 2 ** (r.n - 4));   // 4th wrong guess: 1s, then 2s, 4s … at most 60s
  bad.set(k, r);
}
const ok = (k) => bad.delete(k);
const tooMany = (secs) => ({ ok: false, status: 429, message: `Too many wrong attempts. Try again in ${secs}s.`, retryAfter: secs });

function presentedToken(event) {
  const h = event.request.headers;
  const bearer = (h.get('authorization') || '').replace(/^Bearer\s+/i, '');
  return h.get('x-admin-token') || bearer || '';
}

/** { ok:true } when this request may mutate, else { ok:false, status, message }. Counts wrong header/Bearer tokens
 *  (once per request, however many times it is asked). */
const checked = new WeakMap();
export function check(event) {
  const prev = checked.get(event.request);
  if (prev) return prev;
  const res = check1(event);
  checked.set(event.request, res);
  return res;
}
function check1(event) {
  if (isLoopback(event)) return { ok: true };
  const t = TOKEN();
  if (!t) return { ok: false, status: 403, message: 'Library changes are only accepted from the machine running Shelf (open Shelf at http://localhost, or set ADMIN_TOKEN to allow remote changes).' };
  if (sessionOk(event.cookies.get(COOKIE))) return { ok: true };
  const p = presentedToken(event);
  if (p) {
    const w = waiting(event);
    if (w) return tooMany(w);
    if (same(p, t)) { ok(clientKey(event)); return { ok: true }; }
    fail(event);
    const w2 = waiting(event);
    return w2 ? tooMany(w2) : { ok: false, status: 403, message: 'Wrong token.' };
  }
  return { ok: false, status: 403, message: 'Unlock admin actions on the Libraries page first.' };
}
export const canAdmin = (event) => check(event).ok;

const deny = (c, event) => json({ error: c.status === 429 ? 'rate limited' : 'forbidden', needsAuth: true, tokenConfigured: tokenConfigured(), message: c.message },
  { status: c.status, headers: c.retryAfter ? { 'retry-after': String(c.retryAfter) } : undefined });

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

/** admin rights only (for GET endpoints): a Response to send back, or null */
export function gate(event) {
  const c = check(event);
  return c.ok ? null : deny(c, event);
}
/** originGuard + gate, for mutating +server.js handlers */
export function adminGuard(event) { return originGuard(event) || gate(event); }

/** unlock form: check the token (shares the failed-attempt backoff) and start a session. */
export function unlock(event, token) {
  const t = TOKEN();
  if (!t) return { ok: false, status: 403, message: 'No ADMIN_TOKEN is configured on the server.' };
  const w = waiting(event);
  if (w) return tooMany(w);
  if (!token || !same(token, t)) { fail(event); const w2 = waiting(event); return w2 ? tooMany(w2) : { ok: false, status: 403, message: 'Wrong token.' }; }
  ok(clientKey(event));
  checked.delete(event.request);
  event.cookies.set(COOKIE, newSession(), { ...cookieOpts(event), maxAge: SESSION_MS / 1000 });
  return { ok: true };
}
export function lock(event) {
  const id = event.cookies.get(COOKIE);
  if (id) sessions.delete(sid(id));
  checked.delete(event.request);
  event.cookies.delete(COOKIE, cookieOpts(event));   // same attributes (incl. Secure) as when it was set, or a browser may ignore the deletion
}

/* --- tiny per-client rate limit for the endpoints that call out to Libby */
const hits = new Map();
export function rateLimited(event, key, max, windowMs) {
  const k = key + ':' + clientKey(event), now = Date.now(), a = (hits.get(k) || []).filter((x) => now - x < windowMs);
  a.push(now); hits.set(k, a);
  if (hits.size > 5000) for (const [kk, v] of hits) if (!v.some((x) => now - x < windowMs)) hits.delete(kk);
  return a.length > max;
}
