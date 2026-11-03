<script>
  import { page } from '$app/state';
  import BookPicker from '#lib/BookPicker.svelte';
  import BookCard from '#lib/BookCard.svelte';
  import Cover from '#lib/Cover.svelte';
  import { seriesLabel, scopeText } from '#lib/client.js';
  let { data } = $props();
  let text = $derived(data.seed ? data.seed.title : data.q);
  const scope = $derived(scopeText(data.f));
  const allHref = $derived('?' + new URLSearchParams({ ...(data.seed ? { book: data.seed.id } : { q: data.q }), libs: 'all' }));
</script>

<svelte:head><title>Find more like it — Shelf</title></svelte:head>

<section class="mx-auto max-w-3xl pt-4">
  <h1 class="text-3xl font-bold tracking-tight">Find more like it</h1>
  <p class="mt-1 text-ink2">Pick a book you loved and see what's like it {scope}.</p>
  <div class="mt-4"><BookPicker bind:value={text} autofocus={!data.seed} /></div>
</section>

{#if data.seed}
  <section class="mx-auto mt-6 flex max-w-3xl items-center gap-4 rounded-lg border border-rule bg-card p-3" data-testid="seed">
    <div class="w-16 shrink-0"><Cover book={data.seed} eager /></div>
    <div class="min-w-0 text-sm">
      <div class="text-xs uppercase tracking-[.14em] text-ink2">{data.guessed ? 'Best match for “' + data.q + '”' : 'Because you liked'}</div>
      <a href="/book/{data.seed.id}" class="block truncate text-lg font-semibold hover:text-stamp">{data.seed.title}</a>
      {#if data.seed.author}<div class="truncate text-ink2">{data.seed.author}</div>{/if}
      {#if data.seed.seriesId}<a href="/series/{data.seed.seriesId}" class="text-xs font-medium text-stamp hover:underline">{seriesLabel(data.seed.series, data.seed.seriesPos)}</a>{/if}
    </div>
  </section>
  <section class="mt-6">
    <div class="mb-3 flex flex-wrap items-center gap-3 text-sm text-ink2" data-testid="count">
      <span><b class="text-ink">{data.res.items.length}</b> similar {data.res.items.length === 1 ? 'book' : 'books'} {scope}</span>
      {#if data.f.scope !== 'all'}<a class="chip" href={allHref}>Include all indexed libraries</a>{/if}
    </div>
    <div class="grid grid-cols-2 gap-x-2 gap-y-3 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6">
      {#each data.res.items as b, i (b.id)}<BookCard book={b} libs={data.libs} why={b.why} eager={i < 6} />{/each}
    </div>
    {#if !data.res.items.length}<p class="mt-8 text-center text-ink2">Nothing similar found {scope}.</p>{/if}
  </section>
{:else if data.q}
  <p class="mt-10 text-center text-ink2">No book found for “{data.q}”. Try a different spelling or an ISBN.</p>
{/if}
