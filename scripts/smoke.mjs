// `npm run smoke` — end-to-end smoke test against a RUNNING server (default http://localhost:4173).
//   BASE=http://host:port            where Shelf is running
//   PLAYWRIGHT_MODULE=/path/to/playwright-core   optional: enables the browser checks (cover fallback, combobox ARIA, 375px overflow)
//   CHROMIUM=/path/to/chrome         optional executable for those checks
// Needs Node 20+. HTTP checks need nothing else. Read-only: the site has no way to change the library index.
import { pathToFileURL } from 'node:url';

const BASE = (process.env.BASE || 'http://localhost:4173').replace(/\/$/, '');
let pass = 0, failN = 0, skipped = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { failN++; console.log(`  ✗ ${name} ${extra}`); } };
const skip = (name, why) => { skipped++; console.log(`  - ${name} (skipped: ${why})`); };
const get = async (p, init) => { const r = await fetch(BASE + p, init); const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch {} return { r, s: r.status, t, j }; };
const post = (p, body, headers = {}, raw) => get(p, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: raw ?? JSON.stringify(body) });
const search = async (qs) => (await get('/api/search?' + new URLSearchParams({ libs: 'all', per: '12', ...qs }))).j;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const titles = (r) => (r?.items || []).map((i) => i.title);

console.log(`Shelf smoke test against ${BASE}`);
try {
  /* ---- pages render */
  console.log('pages');
  for (const p of ['/', '/?q=dune', '/series', '/libraries', '/like', '/saved']) { const x = await get(p); ok(`GET ${p} → 200`, x.s === 200, `(${x.s})`); }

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
  ok('GET /api/libraries is open and lists libraries', Array.isArray(hasLib) && hasLib.length > 0);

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
    if (/class="chip[^"]*"[^>]*href="[^"]*lang=/.test(x.t)) ok('a series with an English edition defaults to English (not the biggest foreign language)', /aria-current|class="chip on"[^>]*>English|>English</.test(x.t));
    else skip('series default language', 'only one language in this index');
  } else skip('series page', 'The Hobbit has no series id');
  ok('/series?q=harry renders', (await get('/series?q=harry')).s === 200);
  ok('/series index uses the shared cover fallback (no inline onerror hide)', !/onerror="this\.style/.test((await get('/series')).t));
  /* ---- N9: distinct volumes never merge; N10: different people are not "spelling variants"; N11: the series twin-drop keeps distinct books */
  console.log('volumes, authors and twins');
  const bookLinks = (t) => new Set([...t.matchAll(/href="\/book\/(\d+)/g)].map((m) => m[1])).size;
  r = await search({ q: 'kaguya-sama love is war', per: '48' });
  ok('N9: search "kaguya-sama love is war" lists the volumes separately (not "1 result, 27 merged")', (r?.total || 0) >= 20, `total=${r?.total} merged=${r?.merged}`);
  { const vols = (r?.items || []).filter((i) => /^Kaguya-sama: Love Is War, Volume/.test(i.title)), sid = vols[0]?.seriesId;
    if (sid) { x = await get(`/series/${sid}`); ok(`N9: the Kaguya-sama series page shows every volume in the index (${vols.length}), not one card`, x.s === 200 && bookLinks(x.t) >= vols.length, `cards=${bookLinks(x.t)}`); } else skip('N9 series page', 'Kaguya-sama not in this index'); }
  r = await search({ q: 'pokemon adventures', per: '48' });
  { const vols = (r?.items || []).filter((i) => /^Pok[eé]mon Adventures/i.test(i.title)).map((i) => i.title + '|' + (i.subtitle || ''));
    if (vols.length >= 2) ok('N9: "pokemon adventures" keeps every numbered volume as its own card', !r.merged && new Set(vols).size === vols.length, `merged=${r.merged}`);
    else skip('N9 pokemon volumes', 'fewer than two Pokémon Adventures volumes in this index'); }
  r = await search({ q: 'frankenstein', per: '48' });
  ok('N9 (no regression): same-work editions still collapse for "frankenstein"', (r?.merged || 0) > 0 || (r?.total || 0) < 60, `merged=${r?.merged}`);
  r = await search({ q: 'cabin fever', per: '48' });
  { const au = (r?.items || []).filter((i) => /^cabin fever$/i.test(i.title)).map((i) => i.author);
    if (au.some((a) => /smith/i.test(a))) ok('N10: "cabin fever" keeps Mandy Smith and Michael Smith as different authors', au.includes('Mandy Smith') && au.includes('Michael Smith'), JSON.stringify(au));
    else skip('N10', 'neither Smith "Cabin Fever" in this index'); }
  r = await search({ q: 'frankenstein mary shelley', per: '48' });
  ok('N10 (no regression): "Mary Shelley" spelling variants still merge', (r?.merged || 0) > 0 || (r?.items || []).filter((i) => /^frankenstein$/i.test(i.title) && /shel/i.test(i.author || '')).length <= 3);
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

  /* ---- per-visitor libraries (cookie) */
  console.log('your libraries');
  const libsList = (await get('/api/libraries')).j;
  const one = libsList[libsList.length - 1].slug;
  x = await get('/api/libraries', { headers: { cookie: `shelf_libs=${one},not-a-library` } });
  ok('cookie marks only known libraries as mine', x.j.filter((l) => l.mine).map((l) => l.slug).join() === one, JSON.stringify(x.j.filter((l) => l.mine)));
  x = await get('/api/search?per=5', { headers: { cookie: `shelf_libs=${one}` } });
  ok('default scope with a cookie is "my libraries"', x.j.filters.scope === 'cards' && x.j.filters.slugs.join() === one);
  x = await get('/api/search?per=5');
  ok('default scope without a cookie is all libraries', x.j.filters.scope === 'all');
  x = await post('/api/libraries', { action: 'refresh', slug: one });
  ok('the site cannot change the index (no POST handler)', x.s >= 400 && x.s < 500, `(${x.s})`);

  /* ---- availability badges, sort, formats, exclusions, length / level */
  console.log('availability and search filters');
  const mineHdr = { headers: { cookie: `shelf_libs=${one}` } };
  const page1 = (await get('/api/search?per=12', mineHdr)).j;
  x = await get('/api/status?ids=' + page1.items.map((i) => i.id).join(','), mineHdr);
  { const st = Object.values(x.j || {}).flat();
    ok('/api/status answers for your library only, with copies / holds', x.s === 200 && st.length > 0 && st.every((s) => s.lib === one && Number.isFinite(s.owned) && Number.isFinite(s.holds)), JSON.stringify(st[0])); }
  x = await get('/api/status?ids=abc,-1');
  ok('/api/status ignores bad ids', x.s === 200 && JSON.stringify(x.j) === '{}');
  { const r = (await get(`/api/search?libs=${one}&sort=available&per=48`)).j, bit = libsList.find((l) => l.slug === one);
    const avIdx = r.items.map((i) => i.av.length > 0);
    ok('sort=available puts books with a free copy first', avIdx.indexOf(false) === -1 || avIdx.slice(avIdx.indexOf(false)).every((v) => !v), JSON.stringify(avIdx.slice(0, 20)));
    ok('sort=available keeps the full result count', r.total === (await get(`/api/search?libs=${one}&per=1`)).j.total); }
  { const fac = (await search({})).facets, g = fac?.genres?.[0], lang = fac?.languages?.find((l) => l.code !== 'en');
    if (g) { const r = await search({ xgenre: String(g.id), per: '24' }), all = await search({});
      const det = await Promise.all(r.items.slice(0, 8).map(async (i) => (await get(`/api/book/${i.id}`)).j));
      ok(`xgenre hides "${g.name}"`, r.total === all.total - g.n || r.total < all.total, `${r.total} vs ${all.total}`);
      ok(`no "${g.name}" book among the first results`, det.every((d) => !d.genres.some((x) => x.id === g.id))); }
    if (lang) { const r = await search({ xlang: 'en', per: '24' }); ok('xlang=en leaves no English books', r.items.every((i) => i.lang !== 'en') && r.total > 0); } }
  { const kindle = { headers: { cookie: 'shelf_fmts=ebook-kindle' } };
    const a = (await get('/api/search?libs=all&per=24', kindle)).j, b = (await get('/api/search?libs=all&per=1&fmt=any', kindle)).j;
    ok('saved formats (cookie) narrow results to those formats', a.filters.fmtMine && a.items.every((i) => i.fmts.includes('ebook-kindle')) && a.total < b.total, `${a.total} vs ${b.total}`);
    ok('fmt=any overrides saved formats', !b.filters.fmt.length); }
  { const r = await search({ len: 'short', per: '24' });
    if (r?.facets?.known?.pages > 0) ok('len=short only returns books under 200 pages', r.total > 0 && r.items.every((i) => i.pages > 0 && i.pages < 200), JSON.stringify(r.items.map((i) => i.pages)));
    else skip('length filter', 'no page counts yet (run shelf-crawler details)');
    const l = await search({ rl: 'g35', per: '24' });
    if (r?.facets?.known?.grade > 0) { const det = await Promise.all(l.items.slice(0, 6).map(async (i) => (await get(`/api/book/${i.id}`)).j.grade));
      ok('rl=g35 returns grade 3-5 books', l.total > 0 && det.every((g) => g >= 3 && g < 6), JSON.stringify(det)); }
    else skip('reading-level filter', 'no levels yet (run shelf-crawler details)'); }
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
      t = await small('/libraries', 'input[type=checkbox]');
      ok('N15: /libraries checkboxes are at least 24x24 px', t.length === 0, JSON.stringify(t));
      t = await small('/book/1', 'button:has-text("Read more")');
      ok('N15: "Read more" is at least 24x24 px', t.length === 0, JSON.stringify(t));
      await ctx2.close();
    }
    ok('no uncaught page errors', errs.length === 0, errs.join('; '));
  } catch (e) { failN++; console.log('  ✗ browser error:', e.message); }
  await browser?.close();
}

console.log(`\n${pass} passed, ${failN} failed, ${skipped} skipped`);
process.exit(failN ? 1 : 0);
