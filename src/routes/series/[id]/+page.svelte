<script>
  import { page } from '$app/state';
  import BookCard from '#lib/BookCard.svelte';
  import { nf, scopeText, langLabel } from '#lib/client.js';
  let { data } = $props();
  const r = $derived(data.r);
  const href = (o) => { const u = new URLSearchParams(page.url.searchParams); for (const [k, v] of Object.entries(o)) v == null || v === '' ? u.delete(k) : u.set(k, v); const s = u.toString(); return s ? '?' + s : page.url.pathname; };
  const scope = $derived(scopeText({ scope: r.scope, slugs: r.slugs }));
  const hidden = $derived(r.totalAll - r.total);
  const num = (p) => (p == null ? null : Number.isInteger(p) ? p : +p.toFixed(2));
</script>

<svelte:head><title>{r.series.name} — Series — Shelf</title></svelte:head>

<nav aria-label="Breadcrumb" class="mb-4 text-sm text-ink2"><a href="/series" class="inline-block py-1 hover:text-ink">← All series</a></nav>

<header class="mb-5">
  <p class="text-xs font-semibold uppercase tracking-[.14em] text-stamp">Series</p>
  <h1 class="mt-1 text-3xl font-bold tracking-tight sm:text-4xl" data-testid="series-name">{r.series.name}</h1>
  <p class="mt-2 text-sm text-ink2" data-testid="count">
    <b class="text-ink tabular-nums">{nf.format(r.total)}</b> {r.total === 1 ? 'book' : 'books'} {scope}, in reading order
    {#if r.authors.length}· by {#each r.authors as a, i (a.id)}{#if i}{', '}{/if}<a class="hover:text-stamp hover:underline" href="/author/{a.id}">{a.name}</a>{/each}{/if}
  </p>
  <div class="mt-3 flex flex-wrap items-center gap-2 text-sm">
    {#if r.langs.length > 1}
      {#each r.langs.slice(0, 5) as l (l.code)}<a class="chip {r.lang === l.code ? 'on' : ''}" href={href({ lang: l.code })}>{langLabel(l.code)}</a>{/each}
    {/if}
    {#if r.scope !== 'all'}
      <a class="chip ml-auto" href={href({ libs: 'all' })}>Show all indexed libraries{#if hidden > 0} (+{nf.format(hidden)}){/if}</a>
    {:else if data.libs.some((l) => l.held)}
      <a class="chip ml-auto" href={href({ libs: null })}>Only at your library</a>
    {/if}
  </div>
</header>

<h2 class="sr-only">Books in this series</h2>
<ol class="grid grid-cols-2 gap-x-2 gap-y-3 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6" data-testid="series-list">
  {#each r.items as b, i (b.id)}
    <li class="relative">
      {#if b.seriesPos != null}<span class="absolute left-1 top-1 z-20 rounded bg-ink px-1.5 py-0.5 text-[11px] font-bold tabular-nums text-paper shadow" title="Reading order">#{num(b.seriesPos)}</span>{/if}
      <BookCard book={b} libs={data.libs} eager={i < 6} />
    </li>
  {/each}
</ol>
{#if !r.items.length}
  <p class="mt-10 text-center text-ink2">No books in this series {scope}.{#if r.scope !== 'all'} <a class="text-stamp underline" href={href({ libs: 'all' })}>Show all libraries</a>{/if}</p>
{/if}
