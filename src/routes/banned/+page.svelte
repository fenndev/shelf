<script>
  import { page } from '$app/state';
  import BookCard from '#lib/BookCard.svelte';
  import { nf, scopeText } from '#lib/client.js';
  let { data } = $props();
  const r = $derived(data.r);
  const href = (o) => { const u = new URLSearchParams(page.url.searchParams); for (const [k, v] of Object.entries(o)) v == null || v === '' ? u.delete(k) : u.set(k, v); const s = u.toString(); return s ? '?' + s : page.url.pathname; };
  const scope = $derived(scopeText({ scope: r.scope, slugs: r.slugs }));
  const years = (ys) => (ys.length > 3 ? `${ys.slice(0, 3).join(', ')} +${ys.length - 3} more` : ys.join(', '));
</script>

<svelte:head><title>Banned Books — Shelf</title></svelte:head>

<header class="mb-5">
  <p class="text-xs font-semibold uppercase tracking-[.14em] text-stamp">Banned Books</p>
  <h1 class="mt-1 text-3xl font-bold tracking-tight sm:text-4xl">The most challenged books, free at your library</h1>
  <p class="mt-2 max-w-3xl text-sm text-ink2">
    Every year the American Library Association lists the books that faced the most attempts to remove them from libraries
    and schools. These are the books from those lists, {r.years}, that are in the libraries Shelf indexes.
    <a class="underline underline-offset-2 hover:text-ink" href={r.url} rel="noopener" target="_blank">Source: ALA, Top 10 Most Challenged Books</a>.
  </p>
  <p class="mt-2 text-sm text-ink2" data-testid="count">
    <b class="text-ink tabular-nums">{nf.format(r.total)}</b> of the {nf.format(r.listed)} listed books and series {scope}
  </p>
  <div class="mt-3 flex flex-wrap items-center gap-2 text-sm">
    {#if r.scope !== 'all'}
      <a class="chip" href={href({ libs: 'all' })}>Show all libraries{#if r.totalAll > r.total} (+{nf.format(r.totalAll - r.total)}){/if}</a>
    {:else if data.mine?.length}
      <a class="chip" href={href({ libs: null })}>Only at my libraries</a>
    {/if}
  </div>
</header>

<h2 class="sr-only">Challenged books</h2>
<ol class="grid grid-cols-2 gap-x-2 gap-y-4 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6" data-testid="banned-list">
  {#each r.items as b, i (b.id)}
    <li>
      <BookCard book={b} eager={i < 6} />
      <p class="mt-1 px-1 text-xs text-ink2">
        {#if b.listSeries}<a class="block hover:text-ink hover:underline" href="/series/{b.listSeries.id}">{b.listSeries.name} series</a>{/if}Challenged
        <span class="tabular-nums" title={b.challenged.join(', ')}>{years(b.challenged)}</span>
      </p>
    </li>
  {/each}
</ol>
{#if !r.items.length}
  <p class="mt-10 text-center text-ink2">None of the listed books are {scope} yet.{#if r.scope !== 'all'} <a class="text-stamp underline" href={href({ libs: 'all' })}>Show all libraries</a>{/if}</p>
{/if}
