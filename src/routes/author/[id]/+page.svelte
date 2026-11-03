<script>
  import { page } from '$app/state';
  import BookCard from '#lib/BookCard.svelte';
  import { nf, scopeText } from '#lib/client.js';
  let { data } = $props();
  const r = $derived(data.r);
  const href = (o) => { const u = new URLSearchParams(page.url.searchParams); for (const [k, v] of Object.entries(o)) v == null || v === '' ? u.delete(k) : u.set(k, v); const s = u.toString(); return s ? '?' + s : page.url.pathname; };
  const SORTS = [['popular', 'Most popular'], ['newest', 'Newest'], ['oldest', 'Oldest'], ['title', 'Title A–Z']];
  const scope = $derived(scopeText({ scope: r.scope, slugs: r.slugs }));
  const hidden = $derived(r.totalAll - r.total);
</script>

<svelte:head><title>Books by {r.author.name} — Shelf</title></svelte:head>

<nav aria-label="Breadcrumb" class="mb-4 text-sm text-ink2"><a href="/" class="inline-block py-1 hover:text-ink">← Search</a></nav>

<header class="mb-5">
  <p class="text-xs font-semibold uppercase tracking-[.14em] text-stamp">Books by this author</p>
  <h1 class="mt-1 text-3xl font-bold tracking-tight sm:text-4xl">{r.author.name}</h1>
  <p class="mt-2 text-sm text-ink2" data-testid="count">
    <b class="text-ink tabular-nums">{nf.format(r.total)}</b> {r.total === 1 ? 'book' : 'books'} {scope}
    {#if r.merged > 0}<span title="Other editions of the same title are folded into one entry"> · {nf.format(r.merged)} duplicate {r.merged === 1 ? 'edition' : 'editions'} merged</span>{/if}
  </p>
  {#if r.series.length}
    <div class="mt-3 flex flex-wrap items-center gap-1.5 text-sm"><span class="text-xs text-ink2">Series</span>
      {#each r.series as s (s.id)}<a class="chip" href="/series/{s.id}">{s.name} · {s.n}</a>{/each}
    </div>
  {/if}
</header>

<div class="mb-3 flex flex-wrap items-center gap-2 text-sm">
  <div class="flex gap-1.5">
    {#each SORTS as [v, l] (v)}<a class="chip {r.sort === v ? 'on' : ''}" href={href({ sort: v === 'popular' ? null : v, page: null })} data-sveltekit-noscroll>{l}</a>{/each}
  </div>
  {#if r.scope !== 'all'}
    <a class="chip ml-auto" href={href({ libs: 'all', page: null })}>Show all indexed libraries{#if hidden > 0} (+{nf.format(hidden)}){/if}</a>
  {:else if data.libs.some((l) => l.held)}
    <a class="chip ml-auto" href={href({ libs: null, page: null })}>Only at your library</a>
  {/if}
</div>

<h2 class="sr-only">Books by {r.author.name}</h2>
<div class="grid grid-cols-2 gap-x-2 gap-y-3 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6">
  {#each r.items as b, i (b.id)}<BookCard book={b} libs={data.libs} eager={i < 6} />{/each}
</div>
{#if !r.items.length}
  <p class="mt-10 text-center text-ink2">No books by {r.author.name} {scope}.{#if r.scope !== 'all'} <a class="text-stamp underline" href={href({ libs: 'all' })}>Search all libraries</a>{/if}</p>
{/if}

{#if r.pages > 1}
  <nav class="mt-8 flex items-center justify-center gap-3 text-sm" aria-label="Pages">
    {#if r.page > 1}<a class="btn ghost" href={href({ page: r.page - 1 })} rel="prev">← Previous</a>{/if}
    <span class="text-ink2">Page {r.page} of {r.pages}</span>
    {#if r.page < r.pages}<a class="btn ghost" href={href({ page: r.page + 1 })} rel="next">Next →</a>{/if}
  </nav>
{/if}
