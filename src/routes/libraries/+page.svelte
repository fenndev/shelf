<script>
  import { untrack } from 'svelte';
  import { invalidateAll } from '$app/navigation';
  import { nf, myLibs, debounce } from '#lib/client.js';
  let { data } = $props();
  let st = $state(untrack(() => data));
  let canAdmin = $state(untrack(() => data.canAdmin)), hasSession = $state(untrack(() => data.hasSession));
  let token = $state(''), unlocking = $state(''), uMsg = $state('');
  let text = $state(''), found = $state(null), finding = $state(false), msg = $state(''), busy = $state(''), geoMsg = $state('');
  let timer;
  const mine = $derived(data.mine);
  const mineSet = $derived(new Set(mine.map((l) => l.slug)));
  const active = $derived(st.jobs.some((j) => j.status === 'queued' || j.status === 'running') || !!st.crawler?.current);

  async function poll() { try { st = { ...st, ...(await (await fetch('/api/libraries')).json()) }; } catch {} }
  $effect(() => {
    clearInterval(timer);
    timer = setInterval(poll, active ? 3000 : 15000);
    return () => clearInterval(timer);
  });

  async function find(params) {
    finding = true; msg = '';
    try {
      const r = await fetch('/api/libraries/find?' + new URLSearchParams(params)), j = await r.json();
      if (r.ok) found = j; else msg = j.message || 'Lookup failed';
    } catch (e) { msg = 'Lookup failed: ' + e.message; }
    finding = false;
  }
  const typed = debounce(() => { if (text.trim().length >= 2) find({ q: text.trim() }); else found = null; }, 200);
  function nearMe() {
    geoMsg = '';
    if (!navigator.geolocation) { geoMsg = 'Your browser cannot share its location. Type your city or zip code instead.'; return; }
    navigator.geolocation.getCurrentPosition((p) => { text = ''; find({ lat: p.coords.latitude.toFixed(3), lon: p.coords.longitude.toFixed(3) }); },
      () => (geoMsg = 'Location not available. Type your city or zip code instead.'), { timeout: 10000 });
  }
  async function toggleMine(slug) {
    const cur = myLibs.get(); const i = cur.indexOf(slug);
    if (i >= 0) cur.splice(i, 1); else cur.push(slug);
    myLibs.set(cur);
    await invalidateAll();
    if (found) found = { ...found, libraries: found.libraries.map((l) => (l.slug === slug ? { ...l, mine: !l.mine } : l)) };
  }

  async function act(body, label) {
    busy = label; msg = '';
    try {
      const r = await fetch('/api/libraries', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      if (!r.ok) { const j = await r.json().catch(() => ({})); msg = j.message || 'Request failed'; if (j.needsAuth) canAdmin = false; }
    } catch { msg = 'Request failed'; }
    busy = ''; await poll();
  }
  async function unlock(e) {
    e.preventDefault(); unlocking = 'busy'; uMsg = '';
    try {
      const r = await fetch('/api/admin', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }) });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.canAdmin) {
        // trust the server, not the 200: confirm the browser really kept the session cookie
        const c = await (await fetch('/api/admin', { cache: 'no-store' })).json().catch(() => ({}));
        if (c.canAdmin) { canAdmin = true; hasSession = true; token = ''; msg = ''; await poll(); }
        else uMsg = 'The token was accepted, but your browser did not keep the unlock cookie. Open Shelf over HTTPS (or from http://localhost) and try again.';
      } else uMsg = j.message || 'Could not unlock.';
    } catch { uMsg = 'Could not reach the server.'; }
    unlocking = '';
  }
  async function lock() {
    try { await fetch('/api/admin', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ logout: true }) }); } catch {}
    hasSession = false; await invalidateAll(); canAdmin = (await (await fetch('/api/admin', { cache: 'no-store' })).json().catch(() => ({}))).canAdmin === true;
  }
  const jobFor = (slug) => st.jobs.find((j) => j.lib === slug && (j.status === 'queued' || j.status === 'running')) || null;
  const where = (l) => [l.city, l.state].filter(Boolean).join(', ');
  const lends = (l) => (l.indexed ? `${nf.format(l.n || 0)} ebooks` : l.via ? `through ${l.via}` : 'not in Shelf yet');
  const ago = (s) => { if (!s) return 'never'; const d = (Date.now() - new Date(s)) / 1000; return d < 90 ? 'just now' : d < 5400 ? Math.round(d / 60) + ' min ago' : d < 129600 ? Math.round(d / 3600) + ' h ago' : Math.round(d / 86400) + ' days ago'; };
  const canIndex = (l) => canAdmin && !l.indexed && !l.via && !l.key.includes('#');
</script>

<svelte:head><title>Libraries — Shelf</title></svelte:head>

<div class="mx-auto max-w-4xl">
  <h1 class="text-2xl font-bold">Libraries</h1>
  <p class="mt-1 text-sm text-ink2">{nf.format(st.total)} ebooks from {nf.format(st.libraries.length)} library collections, searchable for {nf.format(st.known)} US libraries.
    Pick the libraries you have a card for: Shelf then shows what you can borrow, and where.</p>

  <section class="mt-6 rounded-xl border border-rule bg-card p-4" data-testid="my-libraries">
    <h2 class="font-semibold">My libraries</h2>
    {#if !mine.length}<p class="mt-1 text-sm text-ink2">None yet. Find yours below. (Kept in this browser only.)</p>{/if}
    <ul class="mt-2 divide-y divide-rule">
      {#each mine as l (l.slug)}
        <li class="flex items-center gap-3 py-2">
          <div class="min-w-0 flex-1"><div class="truncate font-medium">{l.name}</div><div class="text-xs text-ink2">{where(l)}{where(l) ? ' · ' : ''}{lends(l)}</div></div>
          <button class="btn ghost !py-1 !text-xs" onclick={() => toggleMine(l.slug)}>Remove</button>
        </li>
      {/each}
    </ul>
  </section>

  <section class="mt-6 rounded-xl border border-rule bg-card p-4">
    <h2 class="font-semibold">Find a library</h2>
    <form class="mt-2 flex flex-wrap gap-2" onsubmit={(e) => { e.preventDefault(); if (text.trim().length >= 2) find({ q: text.trim() }); }}>
      <input bind:value={text} oninput={typed} placeholder="Library, city or zip code: Seattle, Multnomah, 98402…" class="field min-w-0 flex-1 px-3 py-2 text-sm outline-none" aria-label="Library, city or zip code" data-testid="find-library" />
      <button type="button" class="btn ghost" onclick={nearMe}>Near me</button>
    </form>
    {#if geoMsg}<p class="mt-2 text-xs text-stamp">{geoMsg}</p>{/if}
    {#if msg}<p class="mt-2 text-sm text-stamp" role="alert">{msg}</p>{/if}
    {#if finding}<p class="mt-3 text-sm text-ink2">Searching…</p>{/if}
    {#if found && !finding}
      {#if !found.libraries.length}<p class="mt-3 text-sm text-ink2">No libraries matched. Try the city, county or system name, or a zip code.</p>{/if}
      <ul class="mt-3 divide-y divide-rule" data-testid="found-libraries">
        {#each found.libraries as l (l.slug)}
          {@const j = jobFor(l.slug)}
          <li class="flex flex-wrap items-center gap-3 py-2.5">
            <div class="min-w-0 flex-1">
              <div class="truncate font-medium">{l.name}</div>
              <div class="text-xs text-ink2">{where(l)}{l.miles != null ? ` · ${l.miles} mi` : ''}{where(l) || l.miles != null ? ' · ' : ''}<span class={l.borrows ? 'text-ok' : ''}>{lends(l)}</span>{#if l.kind && l.kind !== 'public' && l.kind !== 'unknown'} · {l.kind}{/if}</div>
            </div>
            {#if canIndex(l)}<button class="btn ghost !py-1 !text-xs" disabled={!!busy || !!j} onclick={() => act({ action: 'add', key: l.key }, 'add:' + l.slug)}>{j ? j.status + '…' : 'Index it'}</button>{/if}
            <button class="btn !py-1 !text-xs {mineSet.has(l.slug) ? 'ghost' : 'stamp'}" onclick={() => toggleMine(l.slug)}>{mineSet.has(l.slug) ? 'Remove from mine' : 'This is mine'}</button>
          </li>
        {/each}
      </ul>
    {/if}
  </section>

  <section class="mt-6">
    <h2 class="mb-2 flex flex-wrap items-baseline gap-2 font-semibold">Indexed collections
      <span class="text-xs font-normal text-ink2">
        {#if st.crawler?.ok}crawler {st.crawler.current ? `busy: ${st.crawler.current}` : 'idle'}{#if st.crawler.budget} · {nf.format(st.crawler.budget.used)} of {nf.format(st.crawler.budget.cap)} requests today{/if}{:else}crawler not reachable{/if}
        {#if st.builtAt} · index built {ago(st.builtAt)}{/if}
      </span>
    </h2>
    <ul class="space-y-2">
      {#each st.libraries as l (l.slug)}
        {@const j = jobFor(l.slug)}
        <li class="rounded-xl border border-rule bg-card p-3.5" data-testid="lib-{l.slug}">
          <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-2"><span class="truncate font-semibold">{l.name}</span>{#if mineSet.has(l.slug)}<span class="stamp">your library</span>{/if}</div>
              <div class="text-xs text-ink2"><code>{l.key}</code> · {nf.format(l.n || 0)} ebooks{#if l.kind === 'consortium'} · consortium{/if} · crawled {ago(l.crawledAt)} · availability {ago(l.availAt)}</div>
            </div>
            {#if canAdmin}
              <button class="btn ghost !py-1 !text-xs" disabled={!!j || !!busy} onclick={() => act({ action: 'update', slug: l.slug }, 'u:' + l.slug)}>Update</button>
              <button class="btn ghost !py-1 !text-xs" disabled={!!j || !!busy} onclick={() => act({ action: 'refresh', slug: l.slug }, 'r:' + l.slug)}>Full re-crawl</button>
              <button class="btn ghost !py-1 !text-xs" disabled={!!j || !!busy} onclick={() => confirm(`Stop indexing ${l.name}? (Its data stays in the archive.)`) && act({ action: 'remove', slug: l.slug }, 'rm')}>Remove</button>
            {/if}
          </div>
          {#if j}<div class="mt-2 text-xs text-ink2">{j.kind} · {j.status}{#if j.message} · {j.message}{/if}</div>{/if}
        </li>
      {/each}
    </ul>
  </section>

  {#if !canAdmin}
    <section class="mt-6 rounded-xl border border-rule bg-card p-4" data-testid="locked">
      <h2 class="font-semibold">Administration</h2>
      {#if data.tokenConfigured}
        <p class="mt-1 text-sm text-ink2">Indexing, refreshing and removing libraries needs the admin token.</p>
        <form class="mt-3 flex gap-2" onsubmit={unlock}>
          <input type="password" bind:value={token} autocomplete="current-password" placeholder="Admin token" class="field min-w-0 flex-1 px-3 py-2 text-sm outline-none" aria-label="Admin token" />
          <button class="btn" disabled={!token || !!unlocking}>{unlocking ? 'Checking…' : 'Unlock'}</button>
        </form>
        {#if uMsg}<p class="mt-2 text-sm text-stamp" role="alert">{uMsg}</p>{/if}
      {:else}
        <p class="mt-1 text-sm text-ink2">Library changes are only accepted from the machine that runs Shelf. To allow them from other devices, start the server with an <code>ADMIN_TOKEN</code> environment variable and unlock here.</p>
      {/if}
    </section>
  {:else}
    <p class="mt-4 text-xs text-ink2">Admin unlocked.{#if !data.crawlerAdmin} <span class="text-stamp">Set CRAWLER_TOKEN (the same value as the crawler's) so these actions reach the crawler.</span>{/if}
      {#if hasSession}<button type="button" class="ml-1 font-medium text-stamp underline" onclick={lock} data-testid="lock">Lock this browser</button>{/if}</p>
  {/if}

  {#if canAdmin && st.jobs.length}
    <section class="mt-6">
      <h2 class="mb-2 font-semibold">Recent jobs</h2>
      <div class="overflow-x-auto rounded-xl border border-rule">
        <table class="w-full text-left text-xs">
          <thead class="bg-card text-ink2"><tr><th class="px-3 py-2">#</th><th>Job</th><th>Library</th><th>Status</th><th>Finished</th></tr></thead>
          <tbody>
            {#each st.jobs as j (j.id)}
              <tr class="border-t border-rule"><td class="px-3 py-1.5">{j.id}</td><td>{j.kind}</td><td>{j.lib}</td><td class={j.status === 'done' ? 'text-ok' : j.status === 'error' ? 'text-stamp' : 'text-star'}>{j.status}{#if j.message} · {j.message}{/if}</td><td>{j.finished ? ago(j.finished) : ''}</td></tr>
            {/each}
          </tbody>
        </table>
      </div>
    </section>
  {/if}
</div>
