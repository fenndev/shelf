// Mobile performance profile of Shelf: Pixel 7 emulation, 4x CPU throttling, a mid mobile network.
// Page loads (cold), search-as-you-type, a filter, scrolling, client-side navigation, the library finder.
// Usage: [PLAYWRIGHT_MODULE=/path/to/playwright] node scripts/perf.cjs [BASE] [OUT.json]   (BOOK=, AUTHOR= pick the profiled ids; SKIP_LOADS=1 skips page loads)
const { chromium, devices } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const BASE = process.argv[2] || 'http://localhost:4196';
const OUT = process.argv[3];
const CPU = 4, NET = { offline: false, latency: 60, downloadThroughput: (9e6 / 8), uploadThroughput: (3e6 / 8) };

const init = () => {
  window.__perf = { long: [], lcp: 0, cls: 0, events: [] };
  new PerformanceObserver((l) => l.getEntries().forEach((e) => window.__perf.long.push({ t: e.startTime, d: e.duration }))).observe({ type: 'longtask', buffered: true });
  new PerformanceObserver((l) => l.getEntries().forEach((e) => (window.__perf.lcp = e.startTime))).observe({ type: 'largest-contentful-paint', buffered: true });
  new PerformanceObserver((l) => l.getEntries().forEach((e) => { if (!e.hadRecentInput) window.__perf.cls += e.value; })).observe({ type: 'layout-shift', buffered: true });
  new PerformanceObserver((l) => l.getEntries().forEach((e) => window.__perf.events.push({ name: e.name, d: e.duration, delay: e.processingStart - e.startTime, t: e.startTime }))).observe({ type: 'event', buffered: true, durationThreshold: 16 });
};

async function ctxPage(browser) {
  const ctx = await browser.newContext({ ...devices['Pixel 7'], colorScheme: 'dark' });
  await ctx.addInitScript(init);
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU });
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', NET);
  const reqs = [];
  page.on('request', (r) => reqs.push(r.url()));
  return { ctx, page, cdp, reqs };
}

const metrics = (page) => page.evaluate(() => {
  const n = performance.getEntriesByType('navigation')[0];
  const fcp = performance.getEntriesByName('first-contentful-paint')[0]?.startTime || 0;
  const res = performance.getEntriesByType('resource');
  const by = (f) => res.filter(f).reduce((a, r) => a + (r.transferSize || r.encodedBodySize || 0), 0);
  const long = window.__perf.long;
  return {
    ttfb: Math.round(n.responseStart), fcp: Math.round(fcp), lcp: Math.round(window.__perf.lcp), dcl: Math.round(n.domContentLoadedEventEnd), load: Math.round(n.loadEventEnd),
    tbt: Math.round(long.filter((l) => l.t >= fcp).reduce((a, l) => a + Math.max(0, l.d - 50), 0)), longTasks: long.length, maxLong: Math.round(Math.max(0, ...long.map((l) => l.d))),
    cls: +window.__perf.cls.toFixed(3), htmlKB: Math.round((n.transferSize || n.encodedBodySize) / 1024), jsKB: Math.round(by((r) => r.name.endsWith('.js')) / 1024),
    cssKB: Math.round(by((r) => r.name.endsWith('.css')) / 1024), imgKB: Math.round(by((r) => /covers|\.(webp|jpe?g|png|svg)/.test(r.name)) / 1024), imgs: res.filter((r) => /covers/.test(r.name)).length,
    dom: document.getElementsByTagName('*').length, heapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null
  };
});

const interaction = (page) => page.evaluate(() => {
  const p = window.__perf; const r = { long: p.long.length, longMs: Math.round(p.long.reduce((a, l) => a + l.d, 0)), maxLong: Math.round(Math.max(0, ...p.long.map((l) => l.d))),
    inp: Math.round(Math.max(0, ...p.events.map((e) => e.d))), maxDelay: Math.round(Math.max(0, ...p.events.map((e) => e.delay))), slowEvents: p.events.filter((e) => e.d >= 200).length };
  p.long = []; p.events = []; return r;
});
const resetPerf = (page) => page.evaluate(() => { window.__perf.long = []; window.__perf.events = []; });

async function frames(page, ms) {   // rAF frame times while something else runs
  return page.evaluate((ms) => new Promise((res) => { const f = []; let last = performance.now(); const end = last + ms;
    const tick = (t) => { f.push(t - last); last = t; if (t < end) requestAnimationFrame(tick); else res({ frames: f.length, jank: f.filter((x) => x > 50).length, worst: Math.round(Math.max(...f)) }); };
    requestAnimationFrame(tick); }), ms);
}

(async () => {
  const browser = await chromium.launch();
  const out = { device: 'Pixel 7, CPU x4, 9/3 Mbps 60 ms', loads: {}, interactions: {} };
  const book = process.env.BOOK || '13203';
  const pages = { home: '/', search: '/?q=history', searchAvail: '/?q=romance&avail=1', book: '/book/' + book, series: '/series', seriesPage: '/series/2511',
    author: '/author/' + (process.env.AUTHOR || '1'), banned: '/banned?libs=all', libraries: '/libraries', like: '/like?q=dune' };
  for (const [name, path] of Object.entries(process.env.SKIP_LOADS ? {} : pages)) {
    const runs = [];
    for (let i = 0; i < 3; i++) {
      const { ctx, page } = await ctxPage(browser);
      await page.goto(BASE + path, { waitUntil: 'load' }); await page.waitForTimeout(1500);
      runs.push(await metrics(page)); await ctx.close();
    }
    const med = (k) => runs.map((r) => r[k]).sort((a, b) => a - b)[1];
    out.loads[name] = Object.fromEntries(Object.keys(runs[0]).map((k) => [k, med(k)]));
    console.log(name.padEnd(12), JSON.stringify(out.loads[name]));
  }

  // interactions on one warm page
  const { ctx, page, reqs } = await ctxPage(browser);
  await page.goto(BASE + '/', { waitUntil: 'load' }); await page.waitForTimeout(1500); await resetPerf(page);
  const input = page.locator('input[type=search]').first();
  let n0 = reqs.length, t0 = Date.now();
  await input.click();
  await input.pressSequentially('brandon sanderson', { delay: 110 });
  await page.waitForFunction(() => /sanderson/i.test(document.querySelector('[data-testid=count]')?.textContent || ''), null, { timeout: 15000 }).catch(() => {});
  await page.waitForLoadState('networkidle');
  out.interactions.typing = { ms: Date.now() - t0, requests: reqs.slice(n0).filter((u) => /api|__data/.test(u)).length, ...await interaction(page) };
  console.log('typing      ', JSON.stringify(out.interactions.typing));

  // a genre filter on the results
  await resetPerf(page); n0 = reqs.length; t0 = Date.now();
  await page.keyboard.press('Escape'); await page.locator('h1, body').first().click({ position: { x: 5, y: 5 } }).catch(() => {});
  const open = page.getByRole('button', { name: /^Filters/ }).first();
  if (await open.count()) await open.click();
  const chip = page.locator('button.chip:visible, a.chip:visible').filter({ hasText: /fantasy/i }).first();
  if (await chip.count()) { await chip.click(); await page.waitForLoadState('networkidle'); }
  await page.keyboard.press('Escape');
  out.interactions.filter = { found: !!(await chip.count()), ms: Date.now() - t0, ...await interaction(page) };
  console.log('filter      ', JSON.stringify(out.interactions.filter));

  // scrolling the results
  await resetPerf(page);
  const scroll = page.evaluate(async () => { for (let i = 0; i < 30; i++) { window.scrollBy(0, 400); await new Promise((r) => setTimeout(r, 50)); } });
  const fr = await frames(page, 2000); await scroll;
  out.interactions.scroll = { ...fr, ...await interaction(page) };
  console.log('scroll      ', JSON.stringify(out.interactions.scroll));

  // client-side navigation: a book card, back, a nav link
  await page.evaluate(() => window.scrollTo(0, 0)); await resetPerf(page); t0 = Date.now();
  await page.locator('[data-testid=book-card] a').first().evaluate((a) => a.click()); await page.waitForURL(/\/book\//); await page.waitForLoadState('networkidle');
  out.interactions.openBook = { ms: Date.now() - t0, ...await interaction(page) };
  t0 = Date.now(); await page.goBack(); await page.waitForLoadState('networkidle');
  out.interactions.back = { ms: Date.now() - t0, ...await interaction(page) };
  t0 = Date.now(); await page.locator('nav[aria-label=Main] a', { hasText: /series/i }).first().click(); await page.waitForURL(/\/series/); await page.waitForLoadState('networkidle');
  out.interactions.navSeries = { ms: Date.now() - t0, ...await interaction(page) };
  t0 = Date.now(); await page.locator('nav[aria-label=Main] a', { hasText: /librar/i }).first().click(); await page.waitForURL(/\/libraries/); await page.waitForLoadState('networkidle');
  out.interactions.navLibraries = { ms: Date.now() - t0, ...await interaction(page) };
  console.log('navigation  ', JSON.stringify({ openBook: out.interactions.openBook, back: out.interactions.back, series: out.interactions.navSeries, libraries: out.interactions.navLibraries }));

  // the library finder
  await resetPerf(page); t0 = Date.now();
  await page.locator('[data-testid=find-library]').pressSequentially('seattle', { delay: 110 }); await page.waitForLoadState('networkidle');
  out.interactions.findLibrary = { ms: Date.now() - t0, ...await interaction(page) };
  console.log('findLibrary ', JSON.stringify(out.interactions.findLibrary));
  out.memory = await metrics(page);
  await ctx.close(); await browser.close();
  if (OUT) require('fs').writeFileSync(OUT, JSON.stringify(out, null, 1));
})();
