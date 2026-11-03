<script>
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import { nf, scopeText } from '#lib/client.js';
  let { data } = $props();
  const r = $derived(data.r);
  let text = $derived(r.q);
  const href = (o) => { const u = new URLSearchParams(page.url.searchParams); for (const [k, v] of Object.entries(o)) v == null || v === '' ? u.delete(k) : u.set(k, v); const s = u.toString(); return s ? '?' + s : page.url.pathname; };
  const scope = $derived(scopeText({ scope: r.scope, slugs: r.slugs }));
  function submit(e) { e.preventDefault(); goto(href({ q: text.trim() || null, page: null }), { keepFocus: true }); }
</script>

<svelte:head><title>Series — Shelf</title></svelte:head>

<header class="mb-5 max-w-3xl">
  <h1 class="text-3xl font-bold tracking-tight">Series</h1>
  <p class="mt-1 text-ink2">Browse book series in reading order, across every edition.</p>
  <form class="mt-4" onsubmit={submit} role="search">
    <div class="field flex items-center gap-1 pl-3 pr-1.5 shadow-sm">
      <input type="search" aria-label="Search series" placeholder="Search series — Discworld, Dune, Wheel of Time…" bind:value={text} class="min-w-0 flex-1 bg-transparent px-1 py-3 text-base outline-none placeholder:text-ink2/70" />
      <button class="btn !py-1.5" type="submit">Search</button>
    </div>
  </form>
  <div class="mt-3 flex flex-wrap items-center gap-2 text-sm text-ink2">
    <span data-testid="count"><b class="text-ink tabular-nums">{nf.format(r.total)}</b> {r.total === 1 ? 'series' : 'series'} {scope}{#if r.q} matching “{r.q}”{/if}</span>
    <a class="chip {r.sort === 'size' ? 'on' : ''}" href={href({ sort: null, page: null })}>Largest first</a>
    <a class="chip {r.sort === 'name' ? 'on' : ''}" href={href({ sort: 'name', page: null })}>A–Z</a>
    {#if r.scope !== 'all'}<a class="chip ml-auto" href={href({ libs: 'all', page: null })}>Show all indexed libraries</a>
    {:else if data.anyHeld}<a class="chip ml-auto" href={href({ libs: null, page: null })}>Only at your library</a>{/if}
  </div>
</header>

<ul class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
  {#each r.items as s (s.id)}
    <li>
      <a href="/series/{s.id}" class="flex h-full items-center gap-3 rounded-lg border border-rule bg-card p-2.5 transition hover:border-ink">
        <img src="/covers/{s.coverId}-s.webp" alt="" loading="lazy" width="48" height="72" class="h-[72px] w-12 shrink-0 rounded-[3px] bg-rule object-cover" onerror={(e) => (e.currentTarget.style.visibility = 'hidden')} />
        <span class="min-w-0">
          <span class="line-clamp-2 font-semibold leading-snug">{s.name}</span>
          <span class="block truncate text-xs text-ink2">{s.author || ''}</span>
          <span class="block text-xs text-ink2">{nf.format(s.n)} {s.n === 1 ? 'book' : 'books'}</span>
        </span>
      </a>
    </li>
  {/each}
</ul>
{#if !r.items.length}<p class="mt-10 text-center text-ink2">No series found {scope}.{#if r.scope !== 'all'} <a class="text-stamp underline" href={href({ libs: 'all' })}>Search all libraries</a>{/if}</p>{/if}

{#if r.pages > 1}
  <nav class="mt-8 flex items-center justify-center gap-3 text-sm" aria-label="Pages">
    {#if r.page > 1}<a class="btn ghost" href={href({ page: r.page - 1 })} rel="prev">← Previous</a>{/if}
    <span class="text-ink2">Page {r.page} of {r.pages}</span>
    {#if r.page < r.pages}<a class="btn ghost" href={href({ page: r.page + 1 })} rel="next">Next →</a>{/if}
  </nav>
{/if}
