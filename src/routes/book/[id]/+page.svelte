<script>
  import { onMount } from 'svelte';
  import Cover from '#lib/Cover.svelte';
  import BookCard from '#lib/BookCard.svelte';
  import { favs, shortName, seriesLabel } from '#lib/client.js';
  let { data } = $props();
  const b = $derived(data.book);
  let live = $state({}), liveState = $state('loading'), sim = $state(null), expanded = $state(false), fav = $state(false);

  $effect(() => {
    const id = b.id;
    live = {}; liveState = 'loading'; sim = null; expanded = false;
    fav = favs.get().includes(id);
    fetch(`/api/book/${id}/live`).then((r) => r.json()).then((j) => { if (id === b.id) { live = j; liveState = 'ok'; } }).catch(() => (liveState = 'error'));
    fetch(`/api/similar/${id}?limit=18`).then((r) => r.json()).then((j) => { if (id === b.id) sim = j; }).catch(() => (sim = { items: [] }));
  });
  function toggleFav() { const a = favs.get(); const i = a.indexOf(b.id); if (i >= 0) a.splice(i, 1); else a.unshift(b.id); favs.set(a); fav = !fav; }
  const long = $derived(b.description.length > 700);
  const rows = $derived(b.availability.map((a) => ({ ...a, l: live[a.lib + '|' + a.rid] })));
  const primary = $derived(rows.find((r) => r.held) || rows[0]);
  const tagTypes = { audience: 'Audience', bisac: 'Category', series: 'Series', publisher: 'Publisher', language: 'Language' };
  function status(r) {
    const v = r.l && !r.l.error ? r.l : null;
    const avail = v ? v.available : r.available, owned = v ? v.owned : r.owned, holds = v ? v.holds : r.holds, always = v ? v.always : r.always, wait = v ? v.waitDays : r.waitDays;
    if (always) return { t: 'Always available', c: 'text-ok', dot: 'bg-ok' };
    if (owned == null) return { t: 'Availability not checked yet', c: 'text-ink2', dot: 'bg-rule' };
    if (avail > 0) return { t: `${avail} of ${owned} available`, c: 'text-ok', dot: 'bg-ok' };
    return { t: `Waitlist · ${holds ?? 0} hold${holds === 1 ? '' : 's'} on ${owned} cop${owned === 1 ? 'y' : 'ies'}${wait ? ` · ~${wait} days` : ''}`, c: 'text-star', dot: 'bg-star' };
  }
</script>

<svelte:head><title>{b.title} — Shelf</title><meta name="description" content={b.description.slice(0, 160)} /></svelte:head>

<nav aria-label="Breadcrumb" class="mb-4 text-sm text-ink2"><a href="/" class="inline-block py-1 hover:text-ink" onclick={(e) => { if (history.length > 1) { e.preventDefault(); history.back(); } }}>← Back to search</a></nav>

<article class="grid gap-8 md:grid-cols-[260px_1fr] lg:grid-cols-[300px_1fr]" itemscope itemtype="https://schema.org/Book">
  <div class="mx-auto w-48 md:sticky md:top-20 md:w-full md:self-start">
    <Cover book={{ ...b, cover: b.cover || b.coverSmall }} size="big" eager />
    <div class="mt-4 flex flex-col gap-2">
      {#if primary}<a class="btn stamp justify-center" href={primary.libby} target="_blank" rel="noopener">Open in Libby · {shortName(primary.libName)}</a>{/if}
      <button class="btn ghost justify-center" onclick={toggleFav} aria-pressed={fav}>{fav ? '♥ Saved' : '♡ Save for later'}</button>
    </div>
  </div>

  <div class="min-w-0">
    {#if b.series}<a href={b.seriesId ? `/series/${b.seriesId}` : `/?q=${encodeURIComponent(b.series)}&in=series`} class="tap-link text-xs font-semibold uppercase tracking-[.14em] text-stamp hover:underline" title="Series" data-testid="series-link"><span>Series ·</span> {seriesLabel(b.series, b.seriesPos)}</a>{/if}
    <h1 class="mt-1 text-3xl font-bold leading-tight tracking-tight sm:text-4xl" itemprop="name">{b.title}</h1>
    {#if b.subtitle}<p class="mt-1 text-lg text-ink2">{b.subtitle}</p>{/if}
    <p class="mt-2 text-lg">
      {#each b.authors as a, i (a.id)}{#if i}<span class="text-ink2">{', '}</span>{/if}<a href="/author/{a.id}" class="font-medium hover:text-stamp hover:underline" itemprop="author" title="Books by {a.name}">{a.name}</a>{#if a.role && a.role !== 'Author'}<span class="text-sm text-ink2"> ({a.role})</span>{/if}{/each}
    </p>
    {#if b.rating || b.wantToRead}
      <p class="mt-2 text-sm text-ink2" data-testid="rating">
        {#if b.rating}<span class="font-semibold text-ink" aria-label="Rated {b.rating.avg.toFixed(1)} out of 5">★ {b.rating.avg.toFixed(1)}</span>
          · {b.rating.n} {b.rating.n === 1 ? 'rating' : 'ratings'}{/if}{#if b.rating && b.wantToRead} · {/if}{#if b.wantToRead}{b.wantToRead} want to read{/if}
        {#if b.openLibrary} on <a class="text-stamp hover:underline" href={b.openLibrary} target="_blank" rel="noopener">Open Library</a>{/if}
      </p>
    {/if}
    <dl class="mt-3 flex flex-wrap gap-x-6 gap-y-1 text-sm text-ink2">
      {#if b.publisher}<div><dt class="inline mr-1.5">Publisher</dt><dd class="inline text-ink">{b.publisher}</dd></div>{/if}
      {#if b.pubDate}<div><dt class="inline mr-1.5">Published</dt><dd class="inline text-ink">{b.pubDate.slice(0, 10)}</dd></div>{/if}
      {#if b.langName}<div><dt class="inline mr-1.5">Language</dt><dd class="inline text-ink">{b.langName}</dd></div>{/if}
      {#if b.isbns.length}<div><dt class="inline mr-1.5">ISBN</dt><dd class="inline select-all font-mono text-ink">{b.isbns[0]}</dd></div>{/if}
      {#if b.editions > 1}<div><dt class="inline mr-1.5">Editions</dt><dd class="inline text-ink">{b.editions}</dd></div>{/if}
    </dl>
    {#if b.otherLanguages.length}
      <p class="mt-2 text-sm text-ink2" data-testid="other-languages">Also in {#each b.otherLanguages as o, i (o.id)}{#if i}, {/if}<a class="text-stamp hover:underline" href="/book/{o.id}">{o.name}</a>{/each}</p>
    {/if}

    {#if b.genres.length}
      <div class="mt-4 flex flex-wrap gap-1.5">
        {#each b.genres as g (g.id)}<a class="chip" href="/?genre={g.id}">{g.name}</a>{/each}
      </div>
    {/if}

    {#if b.description}
      <div class="relative mt-5 max-w-3xl">
        <p class="whitespace-pre-line leading-relaxed {long && !expanded ? 'line-clamp-6' : ''}" itemprop="description">{b.description}</p>
        {#if long}<button class="link-btn mt-1 text-sm font-medium text-stamp hover:underline" onclick={() => (expanded = !expanded)}>{expanded ? 'Show less' : 'Read more'}</button>{/if}
      </div>
    {/if}

    <h2 class="mb-3 mt-8 flex items-center gap-2 text-lg font-semibold">Where to borrow
      <span class="text-xs font-normal text-ink2">{#if liveState === 'loading'}checking live availability…{:else if liveState === 'ok'}live from Libby{:else}snapshot (live check failed){/if}</span>
    </h2>
    {#if !rows.length}<p class="text-ink2">Not in any indexed library.</p>{/if}
    {#if !data.mine.length && rows.length}<p class="mb-3 text-sm text-ink2"><a class="tap-link font-medium text-stamp underline underline-offset-2" href="/libraries">Choose your libraries</a> to see yours first.</p>{/if}
    <ul class="grid gap-2 sm:grid-cols-2">
      {#each rows as r (r.lib)}
        {@const s = status(r)}
        <li class="flex flex-col gap-2 rounded-lg border bg-card p-3 {r.held ? 'border-ok/50' : 'border-rule'}">
          <div class="flex items-center gap-2">
            <span class="h-2.5 w-2.5 rounded-full {s.dot}"></span>
            <span class="font-semibold">{r.libName.replace(/\(.*?\)/, '').trim()}</span>
            {#if r.held}<span class="stamp">your library</span>{/if}
          </div>
          {#if r.via}<div class="-mt-1 text-xs text-ink2">through {r.via}</div>{/if}
          <div class="text-sm {s.c}">{s.t}</div>
          {#if r.formats.length}<div class="text-xs text-ink2">{r.formats.join(' · ')}{#if r.editions > 1}{' '}· best of {r.editions} editions{/if}</div>{/if}
          <div class="mt-auto flex gap-2 pt-1">
            <a class="btn !py-1 !text-xs" href={r.libby} target="_blank" rel="noopener">Libby</a>
            <a class="btn ghost !py-1 !text-xs" href={r.overdrive} target="_blank" rel="noopener">OverDrive site</a>
          </div>
        </li>
      {/each}
    </ul>
    {#if b.moreLibraries}<p class="mt-2 text-sm text-ink2">…and {b.moreLibraries} more {b.moreLibraries === 1 ? 'library' : 'libraries'} ({b.nLibraries} in all).</p>{/if}

    {#if b.tags.length}
      <h2 class="mb-2 mt-8 text-lg font-semibold">Tags</h2>
      <div class="space-y-1.5 text-sm">
        {#each Object.entries(Object.groupBy(b.tags, (t) => t.type)) as [type, ts] (type)}
          <div class="flex flex-wrap items-center gap-1.5"><span class="w-20 shrink-0 text-xs text-ink2">{tagTypes[type] || type}</span>
            {#each ts as t (t.id)}<a class="chip" href="/?tag={t.id}">{t.name}</a>{/each}</div>
        {/each}
      </div>
    {/if}
  </div>
</article>

<section class="mt-12">
  <h2 class="mb-3 text-xl font-semibold">Similar to this</h2>
  {#if sim === null}
    <div class="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-6">{#each Array(6) as _, i (i)}<div class="p-2"><div class="skeleton aspect-[2/3] rounded"></div></div>{/each}</div>
  {:else if !sim.items.length}<p class="text-ink2">No similar titles found.</p>
  {:else}
    <div class="grid grid-cols-2 gap-x-2 gap-y-3 sm:grid-cols-4 lg:grid-cols-6">
      {#each sim.items as s (s.id)}<BookCard book={s} why={s.why} />{/each}
    </div>
  {/if}
</section>
