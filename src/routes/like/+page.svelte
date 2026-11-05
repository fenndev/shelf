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
  <div class="mt-4"><BookPicker bind:value={text} autofocus={!data.seed && !(text || '').trim()} /></div>
</section>

{#if data.seed}
  <section class="mx-auto mt-6 flex max-w-3xl items-center gap-4 rounded-lg border border-rule bg-card p-3" data-testid="seed">
    <div class="w-16 shrink-0"><Cover book={data.seed} eager /></div>
    <div class="min-w-0 text-sm">
      <div class="text-xs uppercase tracking-[.14em] text-ink2">{data.guessed ? 'Best match for “' + data.q + '”' : 'Because you liked'}</div>
      <a href="/book/{data.seed.id}" class="block truncate text-lg font-semibold hover:text-stamp">{data.seed.title}</a>
      {#if data.seed.author}<div class="truncate text-ink2">{data.seed.author}</div>{/if}
      {#if data.seed.seriesId}<a href="/series/{data.seed.seriesId}" class="tap-link text-xs font-medium text-stamp hover:underline">{seriesLabel(data.seed.series, data.seed.seriesPos)}</a>{/if}
    </div>
  </section>
  {#if data.guessed && data.alts.length}
    <p class="mx-auto mt-2 max-w-3xl text-xs text-ink2" data-testid="alts">Not the one?
      {#each data.alts as b, i (b.id)}{i ? ' · ' : ' '}<a class="tap-link text-stamp underline" href="/like?book={b.id}">{b.title}{b.author ? ' — ' + b.author : ''}</a>{/each}
    </p>
  {/if}
  <section class="mt-6">
    <div class="mb-3 flex flex-wrap items-center gap-3 text-sm text-ink2" data-testid="count">
      <span><b class="text-ink">{data.res.items.length}</b> similar {data.res.items.length === 1 ? 'book' : 'books'} {scope}</span>
      {#if data.f.scope !== 'all'}<a class="chip" href={allHref}>Include all indexed libraries</a>{/if}
    </div>
    <h2 class="sr-only">Similar books</h2>
    <div class="grid grid-cols-2 gap-x-2 gap-y-3 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6">
      {#each data.res.items as b, i (b.id)}<BookCard book={b} why={b.why} eager={i < 6} />{/each}
    </div>
    {#if !data.res.items.length}<p class="mt-8 text-center text-ink2">Nothing similar found {scope}.</p>{/if}
  </section>
{:else if data.notFound}
  <p class="mx-auto mt-10 max-w-3xl text-center text-ink2" role="status" data-testid="no-match">There is no book “{data.notFound}” in the catalog. Search for a title instead.</p>
{:else if data.q}
  <section class="mx-auto mt-8 max-w-3xl" role="status" data-testid="no-match">
    <p class="font-semibold">No confident match for “{data.q}”.</p>
    {#if data.note}<p class="mt-1 text-sm text-ink2">{data.note}</p>{/if}
    {#if data.alts.length}
      <p class="mt-1 text-sm text-ink2">Closest titles — pick one to see books like it:</p>
      <ul class="mt-3 grid gap-2 sm:grid-cols-2" data-testid="candidates">
        {#each data.alts as b (b.id)}
          <li><a href="/like?book={b.id}" class="flex items-center gap-3 rounded-lg border border-rule bg-card p-2 hover:border-ink">
            <div class="w-10 shrink-0"><Cover book={b} /></div>
            <span class="min-w-0 text-sm"><span class="block truncate font-medium">{b.title}</span><span class="block truncate text-xs text-ink2">{b.author}{b.year ? ' · ' + b.year : ''}</span></span>
          </a></li>
        {/each}
      </ul>
    {:else}
      <p class="mt-1 text-sm text-ink2">Nothing in the catalog looks like that. Check the spelling, or try the author's name or an ISBN.</p>
    {/if}
  </section>
{/if}
