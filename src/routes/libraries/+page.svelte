<script>
  import { onMount, untrack } from 'svelte';
  import { invalidateAll } from '$app/navigation';
  import { nf } from '#lib/client.js';
  let { data } = $props();
  let st = $state(untrack(() => data));
  let canAdmin = $state(untrack(() => data.canAdmin)), hasSession = $state(untrack(() => data.hasSession));
  let token = $state(''), unlocking = $state(''), uMsg = $state('');
  let name = $state(''), cands = $state(null), finding = $state(false), msg = $state(''), held = $state(false), busy = $state('');
  let timer;
  const active = $derived(st.jobs.some((j) => j.status === 'queued' || j.status === 'running'));

  async function poll() {
    try { st = await (await fetch('/api/libraries')).json(); } catch {}
  }
  $effect(() => {
    clearInterval(timer);
    timer = setInterval(poll, active ? 1500 : 10000);
    return () => clearInterval(timer);
  });
  async function find(e) {
    e?.preventDefault(); if (name.trim().length < 2) return;
    finding = true; msg = ''; cands = null;
    try {
      const r = await fetch('/api/libraries/find?q=' + encodeURIComponent(name)), j = await r.json();
      if (r.ok) cands = j; else { msg = j.message || 'Lookup failed'; if (j.needsAuth) canAdmin = false; }
    } catch (e) { msg = 'Lookup failed: ' + e.message; }
    finding = false;
  }
  async function act(body, label) {
    busy = label; msg = '';
    const r = await fetch('/api/libraries', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) {
      try { const j = await r.json(); msg = j.message || 'Request failed'; if (j.needsAuth) canAdmin = false; } catch { msg = 'Request failed'; }
      if (body.action === 'held') await invalidateAll();   // put the checkbox back where the server has it
    }
    else if (body.action === 'add') { cands = null; name = ''; }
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
        if (c.canAdmin) { canAdmin = true; hasSession = true; token = ''; msg = ''; }
        else uMsg = 'The token was accepted, but your browser did not keep the unlock cookie. Open Shelf over HTTPS (or from http://localhost) and try again.';
      } else uMsg = j.message || 'Could not unlock.';
    } catch { uMsg = 'Could not reach the server.'; }
    unlocking = '';
  }
  async function lock() {
    try { await fetch('/api/admin', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ logout: true }) }); } catch {}
    hasSession = false; await invalidateAll(); canAdmin = (await (await fetch('/api/admin', { cache: 'no-store' })).json().catch(() => ({}))).canAdmin === true;
  }
  const jobFor = (l) => st.jobs.find((j) => j.libId === l.id && (j.status === 'queued' || j.status === 'running')) || null;
  const pct = (j) => (j && j.total ? Math.min(100, Math.round((100 * j.done) / j.total)) : null);
  const badge = { ready: 'text-ok', error: 'text-stamp', crawling: 'text-star', queued: 'text-star', removing: 'text-stamp' };
  const ago = (s) => { if (!s) return 'during the initial import'; const d = (Date.now() - new Date(s.replace(' ', 'T') + (s.includes('Z') || s.includes('+') ? '' : 'Z'))) / 1000; return d < 90 ? 'just now' : d < 5400 ? Math.round(d / 60) + ' min ago' : d < 129600 ? Math.round(d / 3600) + ' h ago' : Math.round(d / 86400) + ' days ago'; };
</script>

<svelte:head><title>Libraries — Shelf</title></svelte:head>

<div class="mx-auto max-w-4xl">
  <h1 class="text-2xl font-bold">Libraries</h1>
  <p class="mt-1 text-sm text-ink2">{nf.format(st.total)} books indexed across {st.libraries.length} libraries. Add any OverDrive/Libby library by name — it is verified against Libby, crawled in the background and merged into the index without a rebuild.
    {#if hasSession}<button type="button" class="ml-1 whitespace-nowrap font-medium text-stamp underline" onclick={lock} data-testid="lock">Lock this browser</button>{/if}</p>

  {#if !canAdmin}
    <section class="mt-6 rounded-xl border border-rule bg-card p-4" data-testid="locked">
      <h2 class="font-semibold">Read-only</h2>
      {#if data.tokenConfigured}
        <p class="mt-1 text-sm text-ink2">Adding, refreshing and removing libraries needs the admin token. Everything else on this page is read-only.</p>
        <form class="mt-3 flex gap-2" onsubmit={unlock}>
          <input type="password" bind:value={token} autocomplete="current-password" placeholder="Admin token" class="field min-w-0 flex-1 px-3 py-2 text-sm outline-none" aria-label="Admin token" />
          <button class="btn" disabled={!token || !!unlocking}>{unlocking ? 'Checking…' : 'Unlock'}</button>
        </form>
        {#if uMsg}<p class="mt-2 text-sm text-stamp" role="alert">{uMsg}</p>{/if}
      {:else}
        <p class="mt-1 text-sm text-ink2">Library changes are only accepted from the machine that runs Shelf. To allow them from other devices, start the server with an <code>ADMIN_TOKEN</code> environment variable and unlock here.</p>
      {/if}
      {#if msg}<p class="mt-2 text-sm text-stamp" role="alert">{msg}</p>{/if}
    </section>
  {/if}

  {#if canAdmin}
  <section class="mt-6 rounded-xl border border-rule bg-card p-4">
    <h2 class="font-semibold">Add a library</h2>
    <form class="mt-2 flex gap-2" onsubmit={find}>
      <input bind:value={name} placeholder="e.g. Portland, Multnomah County Library, NYPL…" class="field min-w-0 flex-1 px-3 py-2 text-sm outline-none" aria-label="Library name" />
      <button class="btn" disabled={finding || name.trim().length < 2}>{finding ? 'Searching…' : 'Find'}</button>
    </form>
    {#if st.directory === 0}<p class="mt-2 text-xs text-stamp">Library directory not loaded yet — run <code>npm run lib -- directory</code>.</p>{/if}
    {#if msg}<p class="mt-2 text-sm text-stamp" role="alert">{msg}</p>{/if}
    {#if cands}
      {#if !cands.candidates.length}<p class="mt-3 text-sm text-ink2">No libraries matched “{cands.q}”. Try the city, county or system name.</p>{/if}
      <ul class="mt-3 divide-y divide-rule">
        {#each cands.candidates as c (c.key)}
          <li class="flex items-center gap-3 py-2.5">
            <div class="min-w-0 flex-1">
              <div class="truncate font-medium">{c.name}</div>
              <div class="text-xs text-ink2">
                <code>{c.key}</code>
                {#if c.verified?.ok}· <span class="text-ok">verified</span> · {c.verified.ebooks != null ? nf.format(c.verified.ebooks) + ' ebooks' : 'ebook count n/a'}{#if c.consortium} · consortium{/if}
                {:else if c.verified}· <span class="text-stamp">could not verify ({c.verified.error})</span>{/if}
              </div>
            </div>
            {#if c.added}<span class="text-xs text-ink2">already added</span>
            {:else}<button class="btn stamp !py-1.5 !text-xs" disabled={!!busy || (c.verified && !c.verified.ok)} onclick={() => act({ action: 'add', key: c.key, held }, 'add:' + c.key)}>{busy === 'add:' + c.key ? 'Adding…' : 'Add & crawl'}</button>{/if}
          </li>
        {/each}
      </ul>
      <label class="mt-1 flex items-center gap-2 text-xs text-ink2"><input type="checkbox" class="accent-[var(--stamp)]" bind:checked={held} /> Treat as your library</label>
    {/if}
  </section>
  {/if}

  <section class="mt-6">
    <h2 class="mb-2 font-semibold">Indexed libraries</h2>
    <ul class="space-y-2">
      {#each st.libraries as l (l.id)}
        {@const j = jobFor(l)}
        <li class="rounded-xl border border-rule bg-card p-3.5" data-testid="lib-{l.slug}">
          <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-2"><span class="truncate font-semibold">{l.name}</span>{#if l.held}<span class="stamp">your library</span>{/if}</div>
              <div class="text-xs text-ink2"><code>{l.key}</code> · {nf.format(l.n || 0)} ebooks · crawled {ago(l.crawledAt)} · <span class={badge[l.status] || ''}>{l.status}</span></div>
            </div>
            <label class="flex items-center gap-1.5 text-xs text-ink2"><input type="checkbox" class="accent-[var(--stamp)]" checked={l.held} disabled={!canAdmin} onchange={(e) => act({ action: 'held', slug: l.slug, held: e.currentTarget.checked }, 'held')} />Treat as your library</label>
            <button class="btn ghost !py-1 !text-xs" disabled={!!j || !canAdmin} title={canAdmin ? undefined : 'Admin only'} onclick={() => act({ action: 'refresh', slug: l.slug }, 'r:' + l.slug)}>Refresh</button>
            <button class="btn ghost !py-1 !text-xs" disabled={!!j || !canAdmin} title={canAdmin ? undefined : 'Admin only'} onclick={() => confirm(`Remove ${l.name} from the index?`) && act({ action: 'remove', slug: l.slug }, 'rm')}>Remove</button>
          </div>
          {#if j}
            <div class="mt-2.5">
              <div class="h-1.5 overflow-hidden rounded-full bg-rule"><div class="h-full rounded-full bg-stamp transition-all {pct(j) == null ? 'w-1/3 animate-pulse' : ''}" style={pct(j) != null ? `width:${pct(j)}%` : ''}></div></div>
              <div class="mt-1 text-xs text-ink2">{j.kind} · {j.phase || j.status}{#if j.total} · {nf.format(j.done)} / {nf.format(j.total)}{/if}{#if j.message} · {j.message}{/if}</div>
            </div>
          {:else if l.status === 'error'}<div class="mt-2 text-xs text-stamp">{l.note || 'Last job failed.'}</div>{/if}
        </li>
      {/each}
    </ul>
  </section>

  {#if st.jobs.length}
    <section class="mt-6">
      <h2 class="mb-2 font-semibold">Recent jobs</h2>
      <div class="overflow-x-auto rounded-xl border border-rule">
        <table class="w-full text-left text-xs">
          <thead class="bg-card text-ink2"><tr><th class="px-3 py-2">#</th><th>Job</th><th>Library</th><th>Status</th><th>Progress</th><th>Finished</th></tr></thead>
          <tbody>
            {#each st.jobs as j (j.id)}
              <tr class="border-t border-rule"><td class="px-3 py-1.5">{j.id}</td><td>{j.kind}</td><td>{j.name || j.slug}</td><td class={badge[j.status] || (j.status === 'done' ? 'text-ok' : j.status === 'error' ? 'text-stamp' : '')}>{j.status}</td><td>{j.total ? `${nf.format(j.done)}/${nf.format(j.total)}` : j.phase || ''}</td><td>{j.finished ? ago(j.finished) : ''}</td></tr>
            {/each}
          </tbody>
        </table>
      </div>
    </section>
  {/if}
</div>
