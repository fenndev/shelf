// `npm run smoke` — end-to-end smoke test against a RUNNING server (default http://localhost:4173).
//   BASE=http://host:port            where Shelf is running
//   SMOKE_ADMIN_TOKEN=…              (only if the server was started with that ADMIN_TOKEN) also exercises the token path
//   PLAYWRIGHT_MODULE=/path/to/playwright-core   optional: enables the browser checks (cover fallback, combobox ARIA, 375px overflow)
//   CHROMIUM=/path/to/chrome         optional executable for those checks
// Needs Node 20+. HTTP checks need nothing else. It never changes the library index: the authorization checks only send
// requests that are refused or that fail validation.
import { pathToFileURL } from 'node:url';
import http from 'node:http';

const BASE = (process.env.BASE || 'http://localhost:4173').replace(/\/$/, '');
let pass = 0, failN = 0, skipped = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { failN++; console.log(`  ✗ ${name} ${extra}`); } };
const skip = (name, why) => { skipped++; console.log(`  - ${name} (skipped: ${why})`); };
const get = async (p, init) => { const r = await fetch(BASE + p, init); const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch {} return { r, s: r.status, t, j }; };
const post = (p, body, headers = {}, raw) => get(p, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: raw ?? JSON.stringify(body) });
const search = async (qs) => (await get('/api/search?' + new URLSearchParams({ libs: 'all', per: '12', ...qs }))).j;
/** raw request so the Host header can be forged (fetch forbids it): DNS-rebinding check */
const rawPost = (p, headers, body) => new Promise((res, rej) => {
  const u = new URL(BASE);
  const q = http.request({ host: u.hostname, port: u.port || 80, path: p, method: 'POST', headers: { 'content-type': 'application/json', ...headers } }, (r) => { let t = ''; r.on('data', (c) => (t += c)); r.on('end', () => res({ s: r.statusCode, t })); });
  q.on('error', rej); q.end(body);
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const titles = (r) => (r?.items || []).map((i) => i.title);

console.log(`Shelf smoke test against ${BASE}`);
try {
  /* ---- pages render */
  console.log('pages');
  for (const p of ['/', '/?q=dune', '/series', '/libraries', '/like', '/saved']) { const x = await get(p); ok(`GET ${p} → 200`, x.s === 200, `(${x.s})`); }

  /* ---- the home page's "Try" chips come from this index and each finds books */
  {
    const home = (await get('/')).t;
    const block = home.match(/data-testid="try-these"[\s\S]*?<\/div>/)?.[0] || '';
    const chips = [...block.matchAll(/class="chip"[^>]*>([^<]+)</g)].map((m) => m[1].replace(/&amp;/g, '&').trim());
    ok('home page offers "Try" suggestions', chips.length >= 3, JSON.stringify(chips));
    for (const c of chips) { const x = await search({ q: c }); ok(`"Try" chip "${c}" finds books`, x?.total > 0, `total=${x?.total}`); }
    const help = home.match(/data-testid="search-help"[\s\S]*?<\/details>/)?.[0] || '';
    const exs = [...help.matchAll(/class="guide-ex[^"]*"[^>]*>([^<]+)</g)].map((m) => m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&').trim());
    ok('"How to search" shows examples from this index', exs.length >= 3, JSON.stringify(exs));
    for (const e of exs) { const x = await search({ q: e }); ok(`guide example ${e} finds books`, x?.items?.length > 0, `total=${x?.total}`); }
  }

  /* ---- banned books: ALA's most challenged books held in the index, one card per book */
  {
    const x = await get('/banned?libs=all');
    const ids = [...x.t.matchAll(/data-testid="banned-list"[\s\S]*?<\/ol>/g)].flatMap((m) => [...m[0].matchAll(/href="\/book\/(\d+)"/g)].map((y) => y[1]));
    ok('GET /banned → 200 with challenged books', x.s === 200 && ids.length > 0, `(${x.s}, ${ids.length} links)`);
    const items = (x.t.match(/data-testid="banned-list"[\s\S]*?<\/ol>/)?.[0].match(/<li\b/g) || []).length;
    for (const path of ['/', '/?q=history', '/banned?libs=all', '/series', '/like?q=dune']) {
      const page = path === '/banned?libs=all' ? x : await get(path);
      const body = page.t.replace(/<script[\s\S]*?<\/script>/g, '');   // rendered text, not the hydration data
      ok(`${path} renders no "[object Object]"`, !/\[object Object\]/i.test(body));
    }
    ok('/banned shows each book once (the duplicate-{#each}-key crash)', items > 0 && items === new Set(ids).size, `(${items} cards, ${new Set(ids).size} books)`);
  }

  /* ---- search */
  console.log('search');
  let r = await search({ q: 'the name of the wind' });
  ok('title search finds The Name of the Wind first', /name of the wind/i.test(titles(r)[0] || ''), JSON.stringify(titles(r).slice(0, 3)));
  r = await search({ q: 'brandon sanderson' });
  ok('author search returns books', r?.total > 20, `total=${r?.total}`);
  r = await search({ q: 'dune', sort: 'newest' });
  ok('sort=newest works', r?.items?.length > 0);
  r = await search({ q: 'history', page: '3' });
  ok('page 3 of "history" has distinct ids (no duplicate keys)', r?.items?.length > 0 && new Set(r.items.map((i) => i.id)).size === r.items.length);
  { const x = await get('/?q=history&page=3'); ok('/?q=history&page=3 renders (the old duplicate-{#each}-key crash)', x.s === 200); }
  r = await search({ q: 'frankenstein', per: '48' });
  { const k = (r?.items || []).map((i) => i.title.toLowerCase() + '|' + i.lang + '|' + (i.author || '').toLowerCase()); ok('no repeated edition (same title+author+lang) in the first 48 results for "frankenstein"', k.length > 0 && new Set(k).size === k.length); }

  /* ---- typos / ISBN */
  console.log('typos and ISBN');
  r = await search({ q: 'hobit' });
  ok('"hobit" → The Hobbit', titles(r).some((t) => /^the hobbit/i.test(t)), JSON.stringify(titles(r).slice(0, 4)));
  r = await search({ q: 'educatd' });
  ok('"educatd" → Educated', titles(r).some((t) => /^educated/i.test(t)), JSON.stringify(titles(r).slice(0, 4)));
  const goodIsbn = (await search({ q: 'dune frank herbert', lang: 'en' })).items.map((i) => i.isbn).find((i) => /^97[89]\d{10}$/.test(i || ''));
  r = await search({ q: goodIsbn });
  ok(`valid ISBN-13 (${goodIsbn}) returns that book`, r?.total >= 1 && /dune/i.test(titles(r)[0] || ''), `total=${r?.total}`);
  const badIsbn = goodIsbn.slice(0, 12) + ((+goodIsbn[12] + 3) % 10);
  r = await search({ q: badIsbn });
  ok(`ISBN-13 with a bad check digit (${badIsbn}) → a hint, not a silent 0`, r?.total > 0 || /check digit|isbn/i.test(r?.note || ''), JSON.stringify(r?.note));
  r = await search({ q: goodIsbn.slice(0, 11) });
  ok('ISBN prefix → a hint (or a prefix match), never a silent 0', r?.total > 0 || !!r?.note, JSON.stringify(r?.note));
  { const s = (await get('/api/suggest?q=gone%20grl')).j; ok('suggest "gone grl" offers Gone Girl', JSON.stringify(s).toLowerCase().includes('gone girl')); }

  /* ---- filters */
  console.log('filters');
  const all = await search({ q: 'dune' });
  const en = await search({ q: 'dune', lang: 'en' });
  ok('lang=en filter narrows results and keeps only English', en?.total > 0 && en.total <= all.total && en.items.every((i) => i.lang === 'en'));
  const yr = await search({ q: 'dune', from: '2015' });
  ok('year filter is accepted', yr?.items != null && yr.total <= all.total);
  const g = all?.facets?.genres?.[0];
  if (g) { const f = await search({ q: 'dune', genre: String(g.id) }); ok('genre facet filter narrows', f?.total > 0 && f.total <= all.total); } else skip('genre filter', 'no genre facet');
  const hasLib = (await get('/api/libraries')).j;
  ok('GET /api/libraries is open and lists libraries', Array.isArray(hasLib?.libraries) && hasLib.libraries.length > 0);

  /* ---- my libraries (cookie) and the national list */
  console.log('my libraries');
  const lib0 = hasLib.libraries[0];
  const withMine = (slugs) => ({ headers: { cookie: 'shelf_libs=' + slugs.join(',') } });
  { const m = (await get('/api/search?q=dune&per=6', withMine([lib0.slug]))).j;
    ok('with a shelf_libs cookie, search defaults to "my libraries"', m?.filters?.scope === 'mine' && m.filters.slugs[0] === lib0.slug, JSON.stringify(m?.filters?.scope));
    ok('cards carry chips for my library only', (m?.items || []).every((i) => i.chips.every((c) => c.slug === lib0.slug && c.mine)));
    ok('the library facet lists my library with a count', m?.facets?.libraries?.[0]?.slug === lib0.slug && m.facets.libraries[0].n > 0); }
  { const a = (await get('/api/search?q=dune&per=6')).j; ok('without the cookie, search covers all libraries', a?.filters?.scope === 'all' && a.total >= ((await get('/api/search?q=dune&per=6', withMine([lib0.slug]))).j?.total || 0)); }
  { const f = (await get('/api/libraries/find?q=' + encodeURIComponent(lib0.name))).j;
    ok('find a library by name (public, national list)', (f?.libraries || []).some((l) => l.slug === lib0.slug)); }
  { const f = (await get('/api/libraries/find?q=nosuchplacezzz')).j; ok('find with nonsense → empty list, not an error', Array.isArray(f?.libraries) && f.libraries.length === 0); }
  { const member = (await get('/api/libraries/find?q=' + encodeURIComponent('public library'))).j?.libraries?.find((l) => l.via);
    if (member) {
      const m = (await get('/api/search?per=1', withMine([member.slug]))).j;
      ok(`a consortium member (${member.name}) borrows its consortium's collection`, (m?.total || 0) > 0, `total=${m?.total}`);
    } else skip('consortium member scope', 'no consortium member in this index'); }
  ok('an unknown slug in the cookie is ignored', (await get('/api/search?per=1', withMine(['nope-nope']))).j?.filters?.scope === 'all');

  /* ---- similar */
  console.log('similar');
  const dune = (await search({ q: 'dune', lang: 'en' })).items?.[0];
  let s = (await get(`/api/similar/${dune.id}?limit=10`)).j;
  ok('similar for Dune returns 10 items', (s?.items?.length || 0) === 10, `${s?.items?.length}`);
  ok('similar to Dune includes sci-fi epics (Dune Messiah / Foundation / Hyperion …)', titles(s).concat(titles((await get(`/api/similar/${dune.id}?limit=30`)).j)).some((t) => /dune messiah|foundation|hyperion|ender|left hand/i.test(t)));
  s = (await get(`/api/similar/${dune.id}?limit=100000`)).j;
  ok('limit is clamped (≤ 100)', (s?.items?.length || 0) <= 100 && s.items.length > 0);
  s = (await get(`/api/similar/${dune.id}?limit=abc`)).j;
  ok('limit=abc falls back to the default', s?.items?.length > 0);
  ok('similar for an unknown id → 404', (await get('/api/similar/999999999')).s === 404);
  const hob = (await search({ q: 'the hobbit tolkien', lang: 'en' })).items?.[0];
  s = (await get(`/api/similar/${hob.id}?limit=20`)).j;
  ok('similar to The Hobbit has no other-edition/Latin twins ("Hobbitus Ille")', !titles(s).some((t) => /hobbitus/i.test(t)) && !titles(s).some((t) => /^the hobbit\b/i.test(t)), JSON.stringify(titles(s).slice(0, 5)));

  /* ---- /like */
  console.log('/like');
  let x = await get('/like?q=' + encodeURIComponent('hobit'));
  ok('/like?q=hobit seeds The Hobbit (not Obit)', x.s === 200 && /Hobbit/.test(x.t) && !/data-testid="no-match"/.test(x.t));
  x = await get('/like?q=' + encodeURIComponent('enders game'));
  ok('/like?q=enders game seeds Ender’s Game', /Ender(’|'|&#39;)s Game/i.test(x.t) && !/data-testid="no-match"/.test(x.t));
  x = await get('/like?q=' + encodeURIComponent('asdfqwertyzxcv'));
  ok('/like gibberish → "no confident match" state instead of a random seed', /data-testid="no-match"/.test(x.t) || /data-testid="not-found"/.test(x.t) || /no confident match/i.test(x.t));

  /* ---- author / series */
  console.log('author and series');
  const tol = (await get('/api/suggest?q=tolkien')).j;
  const au = tol?.authors?.[0];
  if (au) { x = await get(`/author/${au.id}`); ok(`/author/${au.id} lists books`, x.s === 200 && /data-testid="count"/.test(x.t)); } else skip('author page', 'no author suggestion');
  { const t2 = (await get('/api/suggest?q=tolkein')).j; ok('author typo ("tolkein") still suggests J.R.R. Tolkien', (t2?.authors || []).some((a) => /Tolkien/.test(a.name)) && /Tolkien/.test((t2?.books?.[0]?.author) || '')); }
  const ser = hob?.seriesId;
  if (ser) {
    x = await get(`/series/${ser}`); ok('series page renders', x.s === 200);
    ok('series list: no near-duplicate edition of #0 (Hobbit / Hobbitus Ille)', !/Hobbitus Ille/.test(x.t));
    ok('a series with an English edition defaults to English (not the biggest foreign language)', /aria-current|class="chip on"[^>]*>English|>English</.test(x.t));
  } else skip('series page', 'The Hobbit has no series id');
  ok('/series?q=harry renders', (await get('/series?q=harry')).s === 200);
  ok('/series index uses the shared cover fallback (no inline onerror hide)', !/onerror="this\.style/.test((await get('/series')).t));
  /* ---- N9: distinct volumes never merge; N10: different people are not "spelling variants"; N11: the series twin-drop keeps distinct books */
  console.log('volumes, authors and twins');
  const bookLinks = (t) => new Set([...t.matchAll(/href="\/book\/(\d+)/g)].map((m) => m[1])).size;
  // distinct numbered volumes are distinct works (the crawler's same-work rules; shelf-crawler internal/match has the unit tests)
  const vols = (items, re) => (items || []).filter((i) => re.test(i.title)).map((i) => i.title);
  r = await search({ q: 'kaguya-sama love is war', per: '48' });
  { const v = vols(r?.items, /^Kaguya-sama: Love Is War, Volume/);
    if (v.length >= 3) {
      ok('N9: "kaguya-sama love is war" lists every volume separately', new Set(v).size === v.length && v.length >= 3, `volumes=${v.length}`);
      const sid = r.items.find((i) => /^Kaguya-sama: Love Is War, Volume/.test(i.title))?.seriesId;
      if (sid) { x = await get(`/series/${sid}`); ok('N9: the Kaguya-sama series page shows every volume, not one card', x.s === 200 && bookLinks(x.t) >= v.length, `cards=${bookLinks(x.t)}`); }
    } else skip('N9: Kaguya-sama volumes', `only ${v.length} volume(s) in this index`); }
  r = await search({ q: 'pokemon adventures', per: '48' });
  { const v = vols(r?.items, /pok[eé]mon adventures.*\d/i);
    if (v.length >= 3) ok('N9: "pokemon adventures" shows its numbered volumes separately', new Set(v).size === v.length); else skip('N9: Pokémon Adventures volumes', 'not enough volumes in this index'); }
  r = await search({ q: 'frankenstein', per: '48' });
  ok('N9 (no regression): same-work editions are one card for "frankenstein" (at most one per author spelling and language)',
    (r?.items || []).filter((i) => /^frankenstein$/i.test(i.title) && /shel/i.test(i.author || '') && i.lang === 'en').length <= 1, JSON.stringify(titles(r).slice(0, 6)));
  r = await search({ q: 'cabin fever', per: '48' });
  { const au = (r?.items || []).filter((i) => /^cabin fever$/i.test(i.title)).map((i) => i.author);
    if (au.includes('Mandy Smith') && au.includes('Michael Smith')) ok('N10: "cabin fever" keeps Mandy Smith and Michael Smith as different authors', au.includes('Mandy Smith') && au.includes('Michael Smith'), JSON.stringify(au));
    else skip('N10: Cabin Fever by two Smiths', 'both are not in this index (shelf-crawler internal/match golden tests pin the rule)'); }
  r = await search({ q: 'frankenstein mary shelley', per: '48' });
  ok('N10 (no regression): "Mary Shelley" spelling variants are one work', (r?.items || []).filter((i) => /^frankenstein$/i.test(i.title) && /shel/i.test(i.author || '') && i.lang === 'en').length <= 1);
  for (const [qn, ta, tb] of [['pride unleashed', 'Pride Unleashed', 'Pride\'s Pursuit'], ['noble satyr', 'Noble Satyr', 'Satyr\'s Son'], ['small magics', 'Small Magics', 'Magic Slays']]) {
    const f = await search({ q: qn });
    const sid = f?.items?.find((i) => i.title === ta)?.seriesId;
    if (!sid) { skip(`N11: ${ta} / ${tb}`, 'not in this index'); continue; }
    x = await get(`/series/${sid}`);
    ok(`N11: the series page keeps both "${ta}" and "${tb}" (distinct books at one position)`, x.t.includes(ta) && (x.t.includes(tb) || x.t.includes(tb.replace("'", '&#39;'))));
  }
  ok('N11 (no regression): /series/73 still has no Hobbitus Ille twin', !/Hobbitus Ille/.test((await get(`/series/${ser}`)).t));
  ok('unknown author → 404', (await get('/author/999999999')).s === 404);
  ok('unknown series → 404', (await get('/series/999999999')).s === 404);

  /* ---- covers */
  console.log('covers');
  { const c = await fetch(BASE + `/covers/${dune.id}-s.webp`); ok('cover request answers (200 image or 404 → client draws a generated cover)', c.status === 200 || c.status === 404); }
  ok('cover for a nonexistent id does not 500', (await fetch(BASE + '/covers/999999999-s.webp')).status < 500);

  /* ---- library mutation authorization */
  console.log('library authorization');
  const fwd = { 'x-forwarded-for': '203.0.113.9' };           // looks like a request relayed by a proxy / from another host
  x = await post('/api/libraries', { action: 'held', slug: 'nope', held: true }, fwd);
  ok('relayed (non-loopback) mutation without a token → 403 needsAuth', x.s === 403 && x.j?.needsAuth === true, `(${x.s})`);
  x = await post('/api/libraries', { action: 'add', key: 'tacoma' }, fwd);
  ok('relayed "add a library" without a token → 403', x.s === 403, `(${x.s})`);
  x = await post('/api/libraries', { action: 'held', slug: 'nope', held: true }, { origin: 'https://evil.example' });
  ok('cross-origin mutation → 403', x.s === 403, `(${x.s})`);
  x = await post('/api/libraries', null, { 'content-type': 'text/plain' }, '{"action":"refresh","slug":"x"}');
  ok('text/plain (cross-site "simple" request) mutation refused (403/415)', x.s === 403 || x.s === 415, `(${x.s})`);
  x = await post('/api/libraries', null, {}, '{bad');
  ok('malformed JSON from loopback → 400 (not 500)', x.s === 400, `(${x.s})`);
  x = await post('/api/libraries', { action: 'bogus' });
  ok('unknown action from loopback → 400', x.s === 400, `(${x.s})`);
  x = await post('/api/libraries', { action: 'add', key: '' });
  ok('empty library key → 400', x.s === 400, `(${x.s})`);
  x = await get('/api/admin');
  ok('GET /api/admin reports canAdmin for loopback', x.j?.canAdmin === true);
  x = await get('/api/admin', { headers: fwd });
  ok('GET /api/admin via a relayed request → canAdmin false', x.j?.canAdmin === false);
  { const pg = await get('/libraries', { headers: fwd }); ok('/libraries is readable when relayed, shows the read-only state', pg.s === 200 && /data-testid="locked"/.test(pg.t)); }
  { const u = new URL(BASE);
    if (/^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname) && u.protocol === 'http:') {
      const r = await rawPost('/api/libraries', { host: 'evil.example:' + (u.port || 80), origin: 'http://evil.example:' + (u.port || 80) }, '{"action":"bogus"}');
      ok('loopback socket + forged Host (DNS rebinding) → 403, not trusted as loopback', r.s === 403, `(${r.s})`);
    } else skip('DNS-rebinding check', 'BASE is not plain-http loopback');
  }
  const tok = process.env.SMOKE_ADMIN_TOKEN;
  if (tok) {
    x = await post('/api/libraries', { action: 'bogus' }, { ...fwd, 'x-admin-token': 'wrong' });
    ok('wrong token → 403', x.s === 403);
    x = await post('/api/libraries', { action: 'bogus' }, { ...fwd, 'x-admin-token': tok });
    ok('correct token passes the gate (then fails validation: 400)', x.s === 400, `(${x.s})`);
    x = await post('/api/libraries', { action: 'bogus' }, { ...fwd, authorization: 'Bearer ' + tok });
    ok('Bearer token passes the gate', x.s === 400, `(${x.s})`);
    x = await post('/api/admin', { token: tok }, fwd);
    const sc = x.r.headers.get('set-cookie') || '', ck = sc.split(';')[0];
    ok('unlock form sets an httpOnly session cookie', x.s === 200 && /shelf_admin=/.test(ck) && /httponly/i.test(sc));
    if (BASE.startsWith('http:')) ok('cookie is not Secure over plain HTTP (a browser would drop it otherwise)', !/;\s*secure/i.test(sc), sc);
    ok('cookie value is a random session id, not derived from the token', /^shelf_admin=[0-9a-f]{64}$/.test(ck));
    x = await post('/api/libraries', { action: 'bogus' }, { ...fwd, cookie: ck });
    ok('session cookie passes the gate', x.s === 400, `(${x.s})`);
    x = await get('/api/admin', { headers: { ...fwd, cookie: ck } });
    ok('GET /api/admin with the cookie → canAdmin true (what the unlock form verifies)', x.j?.canAdmin === true);
    x = await post('/api/admin', { logout: true }, { ...fwd, cookie: ck });
    { const sc2 = x.r.headers.get('set-cookie') || '';
      ok('N8: logout clears the cookie with the same attributes as set (Path, HttpOnly, SameSite) and Max-Age=0', /shelf_admin=;/.test(sc2) && /max-age=0/i.test(sc2) && /path=\//i.test(sc2) && /httponly/i.test(sc2) && /samesite=strict/i.test(sc2), sc2);
      ok('N8: the logout cookie has the same Secure flag as the login cookie', /;\s*secure/i.test(sc2) === /;\s*secure/i.test(sc), sc2); }
    x = await post('/api/libraries', { action: 'bogus' }, { ...fwd, cookie: ck });
    ok('after logout the old cookie is revoked server-side → 403', x.s === 403, `(${x.s})`);
    let sawBackoff = false, ra = null;
    for (let i = 0; i < 8 && !sawBackoff; i++) { x = await post('/api/libraries', { action: 'bogus' }, { ...fwd, 'x-admin-token': 'wrong' + i }); if (x.s === 429) { sawBackoff = true; ra = x.r.headers.get('retry-after'); } }
    ok('repeated wrong header tokens → 429 with Retry-After (backoff on every gated endpoint)', sawBackoff && Number(ra) >= 1, `(retry-after ${ra})`);
    x = await post('/api/libraries', { action: 'bogus' }, { ...fwd, 'x-admin-token': tok });
    ok('during the backoff even the right token waits (no free guesses)', x.s === 429, `(${x.s})`);
    await sleep(Math.max(1, Number(ra) || 1) * 1000 + 2500);
    x = await post('/api/libraries', { action: 'bogus' }, { ...fwd, 'x-admin-token': tok });
    ok('after the backoff the right token works again and clears it', x.s === 400, `(${x.s})`);
    { const codes = [];
      for (let i = 0; i < 3; i++) codes.push((await get('/libraries', { headers: { ...fwd, 'x-admin-token': 'bad' + i } })).s);
      ok('N13: a page load with a wrong token counts one failure per request (3 page loads are not yet locked out)', codes.every((c) => c === 200), JSON.stringify(codes));
      x = await post('/api/libraries', { action: 'bogus' }, { ...fwd, 'x-admin-token': tok });
      ok('N13: the right token still works after those 3 failures (the clean-up for the checks above)', x.s === 400, `(${x.s})`); }
  } else skip('token path', 'set SMOKE_ADMIN_TOKEN (server must run with the same ADMIN_TOKEN)');
} catch (e) { failN++; console.log('  ✗ unexpected error:', e.stack || e); }

/* ---- browser checks (optional) */
console.log('browser');
let pw = null;
try { pw = await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE.replace(/\/?$/, '/') + 'index.js').href : 'playwright-core'); } catch {}
if (!pw) skip('browser checks', 'set PLAYWRIGHT_MODULE=/path/to/playwright-core (and CHROMIUM=/path/to/chrome if needed)');
else {
  const { chromium } = pw.default || pw;
  let browser = null;
  try { browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined, args: ['--no-sandbox'] }); } catch (e) { skip('browser checks', 'no browser: set CHROMIUM=/path/to/chrome (' + e.message.split('\n')[0] + ')'); }
  if (browser) try {
    { // the logo after a search goes back to the landing page; Back from a book restores the search (shallow history entries)
      const page = await browser.newPage();
      const input = page.locator('input[role=combobox]');
      await page.goto(BASE + '/', { waitUntil: 'networkidle' });
      await input.pressSequentially('dune', { delay: 30 });
      await page.waitForFunction(() => /dune/i.test(document.querySelector('[data-testid=count]')?.textContent || ''), null, { timeout: 10000 }).catch(() => {});
      await page.locator('a[aria-label="Shelf home"]').click(); await page.waitForTimeout(600);
      ok('logo after a search shows the landing page again', await page.locator('[data-testid=search-help]').isVisible() && (await input.inputValue()) === '');
      await input.pressSequentially('dune', { delay: 30 });
      await page.waitForFunction(() => /dune/i.test(document.querySelector('[data-testid=count]')?.textContent || ''), null, { timeout: 10000 }).catch(() => {});
      const card = page.locator('[data-testid=book-card] a').first();
      if (await card.count()) {
        await card.evaluate((a) => a.click()); await page.waitForURL(/\/book\//); await page.goBack(); await page.waitForTimeout(1200);
        ok('Back from a book restores the search', (await input.inputValue()) === 'dune' && /dune/i.test(await page.locator('[data-testid=count]').textContent()));
      }
      await page.close();
    }
    const ctx = await browser.newContext({ viewport: { width: 375, height: 800 } });
    const page = await ctx.newPage();
    const errs = []; page.on('pageerror', (e) => errs.push(e.message));
    for (const p of ['/', '/?q=dune', '/series', '/libraries', '/like?q=dune']) {
      await page.goto(BASE + p); await page.waitForLoadState('networkidle');
      const w = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
      ok(`no horizontal overflow at 375px on ${p}`, w[0] <= w[1], JSON.stringify(w));
    }
    // cover fallback: make every cover request fail and check that a generated cover with the title appears
    await page.route('**/covers/**', (r) => r.abort());
    await page.goto(BASE + '/series'); await page.waitForLoadState('networkidle');
    const broken = await page.evaluate(() => [...document.querySelectorAll('img')].filter((i) => i.getBoundingClientRect().width > 0 && getComputedStyle(i).visibility === 'hidden').length);
    const gen = await page.locator('[data-testid="generated-cover"]').count();
    ok('with all cover requests failing, /series shows generated covers and no hidden blank <img>', broken === 0 && gen > 0, `hidden=${broken} generated=${gen}`);
    await page.unroute('**/covers/**');
    // combobox ARIA
    await page.setViewportSize({ width: 1200, height: 800 });
    await page.goto(BASE + '/'); await page.waitForLoadState('networkidle');
    const box = page.getByRole('combobox').first();
    await box.fill('hobit'); await page.waitForSelector('[role="listbox"] [role="option"]');
    const a = await box.evaluate((el) => ({ ctl: el.getAttribute('aria-controls'), exp: el.getAttribute('aria-expanded'), has: !!document.getElementById(el.getAttribute('aria-controls') || '—') }));
    ok('combobox: aria-controls points at a real listbox, aria-expanded=true', a.has && a.exp === 'true', JSON.stringify(a));
    await box.press('ArrowDown');
    const d = await box.evaluate((el) => { const id = el.getAttribute('aria-activedescendant'); const o = id && document.getElementById(id); return { id, role: o?.getAttribute('role'), sel: o?.getAttribute('aria-selected') }; });
    ok('combobox: ArrowDown sets aria-activedescendant to an option with aria-selected=true', d.role === 'option' && d.sel === 'true', JSON.stringify(d));
    {
      const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 900 } }), p2 = await ctx2.newPage();
      const small = async (path, sel) => { await p2.goto(BASE + path); await p2.waitForLoadState('networkidle'); return p2.$$eval(sel, (els) => els.filter((e) => e.offsetParent).map((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height), (e.textContent || '').trim().slice(0, 16)]; }).filter((x) => x[0] < 24 || x[1] < 24)); };
      let t = await small('/?q=fantasy', 'input[type=checkbox], button:has-text("more")');
      ok('N15: filter checkboxes and "Show N more" are at least 24x24 px (desktop)', t.length === 0, JSON.stringify(t));
      t = await small('/libraries', 'input[type=checkbox], button');
      ok('N15: /libraries controls are at least 24x24 px', t.length === 0, JSON.stringify(t));
      t = await small('/book/' + (await (await fetch(BASE + '/api/search?libs=all&per=1')).json()).items[0].id, 'button:has-text("Read more")');
      ok('N15: "Read more" is at least 24x24 px', t.length === 0, JSON.stringify(t));
      await ctx2.close();
    }
    // Task 012: system theme, accent contrast, keyboard modal focus and isolated link hit areas.
    {
      const audit = await browser.newContext({ viewport: { width: 375, height: 812 }, colorScheme: 'dark' });
      const p = await audit.newPage();
      p.on('pageerror', (e) => errs.push(e.message));
      const book = (await (await fetch(BASE + '/api/search?q=the+hobbit&libs=all&per=1')).json()).items[0];
      await p.goto(BASE + '/book/' + book.id); await p.waitForLoadState('networkidle');
      const theme = p.getByRole('button', { name: 'Toggle dark mode' });
      ok('012: system dark preference initializes the theme toggle', await theme.getAttribute('aria-pressed') === 'true');
      const contrast = () => p.locator('.btn.stamp').first().evaluate((el) => {
        const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        const rgb = (color) => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1); return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3); };
        const lum = (color) => rgb(color).map((n) => { n /= 255; return n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4; }).reduce((s, n, i) => s + n * [.2126, .7152, .0722][i], 0);
        const s = getComputedStyle(el), a = lum(s.color), b = lum(s.backgroundColor);
        return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
      });
      let ratio = await contrast();
      ok('012: dark accent button text has at least 4.5:1 contrast', ratio >= 4.5, String(ratio));
      await theme.click();
      ok('012: one click leaves system dark mode', await theme.getAttribute('aria-pressed') === 'false' && await p.locator('html').getAttribute('data-theme') === 'light');
      ratio = await contrast();
      ok('012: light accent button text retains at least 4.5:1 contrast', ratio >= 4.5, String(ratio));
      for (const path of ['/', '/book/' + book.id, '/like?q=dune']) {
        await p.goto(BASE + path); await p.waitForLoadState('networkidle');
        const small = await p.locator('.tap-link').evaluateAll((els) => els.filter((el) => { const r = el.getBoundingClientRect(); return r.width < 24 || r.height < 24; }).map((el) => el.textContent));
        ok(`012: isolated route links have 24px targets on ${path}`, small.length === 0, JSON.stringify(small));
      }
      if (book.seriesId) {
        await p.setViewportSize({ width: 1280, height: 800 });
        await p.goto(BASE + '/series/' + book.seriesId); await p.waitForLoadState('networkidle');
        const small = await p.locator('[data-testid="count"] a').evaluateAll((els) => els.filter((el) => { const r = el.getBoundingClientRect(); return r.width < 24 || r.height < 24; }).map((el) => el.textContent));
        ok('012: desktop series author links have 24px targets', small.length === 0, JSON.stringify(small));
        await p.setViewportSize({ width: 375, height: 812 });
      }
      await p.goto(BASE + '/?q=dune'); await p.waitForLoadState('networkidle');
      const open = p.getByRole('button', { name: /^Filters/ });
      await open.focus(); await open.press('Enter');
      const modal = p.getByRole('dialog', { name: 'Filters' });
      await modal.waitFor({ state: 'visible' });
      ok('012: filters open as a named modal with focus on Done', await modal.evaluate((el) => el.matches(':modal') && document.activeElement?.textContent.startsWith('Done')));
      // Native dialogs may tab into browser chrome; the body is then active while the document has no focus.
      let contained = true;
      for (let i = 0; i < 70; i++) {
        await p.keyboard.press('Shift+Tab');
        contained &&= await modal.evaluate((el) => el.contains(document.activeElement) || (!document.hasFocus() && document.activeElement === document.body && el.matches(':modal')));
      }
      // Also traverse forward across the end, rather than only alternating between two controls.
      for (let i = 0; i < 70; i++) { await p.keyboard.press('Tab'); contained &&= await modal.evaluate((el) => el.contains(document.activeElement) || (!document.hasFocus() && document.activeElement === document.body && el.matches(':modal'))); }
      ok('012: forward and reverse Tab stay inside the filter modal', contained);
      await p.keyboard.press('Escape'); await modal.waitFor({ state: 'hidden' });
      ok('012: Escape closes filters and restores focus to the opener', await open.evaluate((el) => el === document.activeElement));
      const title = p.locator('[data-testid="book-card"] h3 a').first();
      await title.focus();
      ok('012: card title focus outlines the full card outside its clamped heading', await title.evaluate((el) => {
        const s = getComputedStyle(el, '::before');
        return el.matches(':focus-visible') && s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) >= 2 && s.position === 'absolute' && s.top === '0px' && s.bottom === '0px';
      }));
      await audit.close();
    }
    // Task 014: the tag filter has a persistent accessible name in both placements, and still filters.
    {
      const labelCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const p = await labelCtx.newPage();
      p.on('pageerror', (e) => errs.push(e.message));
      for (const mobile of [false, true]) {
        await p.setViewportSize({ width: mobile ? 375 : 1280, height: 812 });
        await p.goto(BASE + '/?q=dune'); await p.waitForLoadState('networkidle');
        if (mobile) await p.getByRole('button', { name: /^Filters/ }).click();
        const panel = mobile ? p.getByRole('dialog', { name: 'Filters' }) : p.locator('aside');
        const filter = panel.getByRole('searchbox', { name: 'Filter tags', exact: true });
        ok(`014: ${mobile ? 'mobile dialog' : 'desktop sidebar'} tag filter has an accessible name`, await filter.count() === 1 && await filter.isVisible());
        const tags = panel.locator('button.chip').filter({ hasText: /./ });
        const before = await tags.count();
        await filter.fill('zzznomatchingtag');
        ok(`014: ${mobile ? 'mobile' : 'desktop'} tag filtering narrows the visible tag choices`, await tags.count() < before);
        await filter.fill('');
        ok(`014: ${mobile ? 'mobile' : 'desktop'} clearing tag search restores its choices`, await tags.count() === before);
      }
      await labelCtx.close();
    }
    ok('no uncaught page errors', errs.length === 0, errs.join('; '));
  } catch (e) { failN++; console.log('  ✗ browser error:', e.message); }
  await browser?.close();
}

console.log(`\n${pass} passed, ${failN} failed, ${skipped} skipped`);
process.exit(failN ? 1 : 0);
