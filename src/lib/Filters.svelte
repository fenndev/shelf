<script>
  import { nf, shortName } from './client.js';
  let { p = $bindable(), facets, sel, onchange, libs } = $props();
  let more = $state({ genre: false, bisac: false, series: false, publisher: false, audience: false });
  let tagQ = $state('');

  const heldAny = $derived(libs.some((l) => l.held));
  const mineSet = $derived(new Set(libs.filter((l) => l.held).map((l) => l.slug)));
  // facet counts come from a shared cache, so "mine" is applied here from the visitor's own list
  const libList = $derived((facets?.libraries || libs).map((l) => ({ ...l, held: mineSet.has(l.slug) })).sort((a, b) => Number(b.held) - Number(a.held)));
  const scopeKey = $derived(p.libs === 'cards' ? 'cards' : p.libs === 'all' ? 'all' : 'custom');
  const chosen = $derived(new Set((p.libs && p.libs !== 'all' && p.libs !== 'cards' ? p.libs : '').split(',').filter(Boolean)));

  function setScope(s) { p.libs = s; onchange(); }
  function toggleLib(slug) {
    const cur = p.libs === 'cards' ? libs.filter((l) => l.held).map((l) => l.slug) : p.libs === 'all' || !p.libs ? [] : p.libs.split(',');
    const i = cur.indexOf(slug); if (i >= 0) cur.splice(i, 1); else cur.push(slug);
    p.libs = cur.length ? cur.join(',') : 'all'; onchange();
  }
  function toggle(key, val) {
    const a = [...p[key]]; const i = a.indexOf(val);
    if (i >= 0) a.splice(i, 1); else a.push(val);
    p[key] = a; onchange();
  }
  const isLibOn = (l) => (scopeKey === 'cards' ? l.held : scopeKey === 'custom' ? chosen.has(l.slug) : true);

  const genres = $derived.by(() => {
    const g = facets?.genres || [];
    const have = new Set(g.map((x) => x.id));
    return [...(sel?.genres || []).filter((x) => !have.has(x.id)), ...g];
  });
  const tagGroups = $derived.by(() => {
    const t = facets?.tags || {};
    const s = new Map((sel?.tags || []).map((x) => [x.id, x]));
    const ql = tagQ.trim().toLowerCase();
    const mk = (type, title) => {
      let arr = t[type] || [];
      const have = new Set(arr.map((x) => x.id));
      arr = [...[...s.values()].filter((x) => x.type === type && !have.has(x.id)), ...arr];
      if (ql) arr = arr.filter((x) => x.name.toLowerCase().includes(ql));
      return { type, title, arr };
    };
    return [mk('audience', 'Audience'), mk('bisac', 'Category'), mk('series', 'Series'), mk('publisher', 'Publisher')].filter((g) => g.arr.length);
  });
</script>

{#snippet head(t)}<h3 class="mb-2 mt-5 text-[11px] font-semibold uppercase tracking-[.14em] text-ink2">{t}</h3>{/snippet}

<div class="text-sm">
  <h2 class="sr-only">Filters</h2>
  <h3 class="mb-2 text-[11px] font-semibold uppercase tracking-[.14em] text-ink2">Libraries</h3>
  <div class="mb-2 flex flex-wrap gap-1.5">
    {#if heldAny}<button class="chip" class:on={scopeKey === 'cards'} onclick={() => setScope('cards')}>My libraries</button>{/if}
    <button class="chip" class:on={scopeKey === 'all'} onclick={() => setScope('all')}>All</button>
  </div>
  <ul class="space-y-0.5">
    {#each libList as l (l.slug)}
      <li>
        <label class="flex cursor-pointer items-center gap-2 rounded px-1 py-1 hover:bg-card">
          <input type="checkbox" class="accent-[var(--stamp)]" checked={isLibOn(l)} onchange={() => toggleLib(l.slug)} />
          <span class="min-w-0 flex-1 truncate" title={l.name}>{l.name.replace(/\(.*?\)/, '').trim()}</span>
          {#if l.held}<span class="stamp !px-1 !py-0 !text-[9px]">mine</span>{/if}
          <span class="tabular-nums text-xs text-ink2">{nf.format(l.n)}</span>
        </label>
      </li>
    {/each}
  </ul>
  <label class="mt-2 flex cursor-pointer items-center gap-2 rounded px-1 py-1 hover:bg-card">
    <input type="checkbox" class="accent-[var(--stamp)]" bind:checked={p.avail} onchange={onchange} />
    <span>Available to borrow now</span>
  </label>

  {#if facets?.approx}<p class="mt-3 rounded border border-rule bg-card px-2 py-1.5 text-[11px] text-ink2">Facet counts are approximate for this broad result set.</p>{/if}

  {@render head('Genre')}
  <div class="flex flex-wrap gap-1.5">
    {#each (more.genre ? genres : genres.slice(0, 12)) as g (g.id)}
      <button class="chip" class:on={p.genre.includes(String(g.id)) || p.genre.includes(g.id)} onclick={() => toggle('genre', g.id)}>{g.name}<span class="opacity-80">{nf.format(g.n)}</span></button>
    {/each}
  </div>
  {#if genres.length > 12}<button class="link-btn mt-1.5 text-xs text-stamp underline-offset-2 hover:underline" onclick={() => (more.genre = !more.genre)}>{more.genre ? 'Show fewer' : `Show ${genres.length - 12} more`}</button>{/if}

  {@render head('Tags')}
  <input type="search" bind:value={tagQ} placeholder="Filter tags…" class="field mb-2 w-full px-2.5 py-1.5 text-xs outline-none" />
  {#each tagGroups as g (g.type)}
    <div class="mb-3">
      <div class="mb-1 text-xs font-medium text-ink2">{g.title}</div>
      <div class="flex flex-wrap gap-1.5">
        {#each (more[g.type] || tagQ ? g.arr : g.arr.slice(0, 8)) as t (t.id)}
          <button class="chip" class:on={p.tag.includes(t.id)} onclick={() => toggle('tag', t.id)}>{t.name}<span class="opacity-80">{nf.format(t.n)}</span></button>
        {/each}
      </div>
      {#if g.arr.length > 8 && !tagQ}<button class="link-btn mt-1 text-xs text-stamp hover:underline" onclick={() => (more[g.type] = !more[g.type])}>{more[g.type] ? 'Show fewer' : `Show ${g.arr.length - 8} more`}</button>{/if}
    </div>
  {/each}

  {#if facets?.languages?.length}
    {@render head('Language')}
    <div class="flex flex-wrap gap-1.5">
      {#each facets.languages as l (l.code)}
        <button class="chip" class:on={p.lang.includes(l.code)} onclick={() => toggle('lang', l.code)}>{l.name}<span class="opacity-80">{nf.format(l.n)}</span></button>
      {/each}
    </div>
  {/if}
  {#if facets?.formats?.length}
    {@render head('Format')}
    <div class="flex flex-wrap gap-1.5">
      {#each facets.formats as f (f.code)}
        <button class="chip" class:on={p.fmt.includes(f.code)} onclick={() => toggle('fmt', f.code)}>{f.name}<span class="opacity-80">{nf.format(f.n)}</span></button>
      {/each}
    </div>
  {/if}

  {@render head('Published')}
  <div class="flex items-center gap-2">
    <input type="number" inputmode="numeric" placeholder="from" min="1400" max="2100" bind:value={p.y1} onchange={onchange} class="field w-full px-2.5 py-1.5 text-xs outline-none" aria-label="Published from year" />
    <span class="text-ink2">–</span>
    <input type="number" inputmode="numeric" placeholder="to" min="1400" max="2100" bind:value={p.y2} onchange={onchange} class="field w-full px-2.5 py-1.5 text-xs outline-none" aria-label="Published to year" />
  </div>
</div>
