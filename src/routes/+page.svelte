<script>
  import { untrack } from 'svelte';
  import { replaceState, goto, afterNavigate } from '$app/navigation';
  import { page } from '$app/state';
  import SearchBox from '#lib/SearchBox.svelte';
  import Filters from '#lib/Filters.svelte';
  import BookCard from '#lib/BookCard.svelte';
  import { debounce, params, nf, scopeText } from '#lib/client.js';

  let { data } = $props();
  // the search state, from the loaded result and the URL (also on every real navigation, see afterNavigate below)
  const stateFrom = (r, url) => ({
    q: r.q, in: r.mode || 'all', sort: url.searchParams.get('sort') || '', libs: url.searchParams.get('libs') || '',
    avail: r.filters.avail, lang: [...r.filters.lang], fmt: [...r.filters.fmt], genre: [...r.filters.genre], tag: [...r.filters.tag],
    author: r.filters.author, y1: r.filters.y1, y2: r.filters.y2
  });
  // the same, read from the URL alone (a shallow history entry: the URL has the search, the loaded data does not)
  const csv = (v) => (v ? v.split(',').filter(Boolean) : []);
  const num = (v) => (v ? Number(v) : null);
  const urlState = (u) => { const g = (k) => u.searchParams.get(k); return {
    q: g('q') || '', in: g('in') || 'all', sort: g('sort') || '', libs: g('libs') || '', avail: g('avail') === '1',
    lang: csv(g('lang')), fmt: csv(g('fmt')), genre: csv(g('genre')).map(Number), tag: csv(g('tag')).map(Number),
    author: num(g('author')), y1: num(g('y1')), y2: num(g('y2'))
  }; };
  const sameSearch = (a, b) => params(a).toString() === params(b).toString();
  let p = $state(untrack(() => stateFrom(data.result, page.url)));
  let res = $state(untrack(() => data.result));
  let items = $state(untrack(() => data.result.items));
  let facets = $state(untrack(() => data.result.facets));
  let pageNo = $state(untrack(() => data.result.page) || 1), loading = $state(false), more = $state(false), err = $state('');
  let drawer = $state(false), box, sentinel = $state(), filterDialog = $state(), doneButton = $state();
  // Typing a search only replaces the URL (no navigation), so the page keeps its own state. A real navigation to this page
  // (the logo or "Search" link, back/forward, a link with ?q=) loads new data: take it, or the logo would "do nothing".
  afterNavigate(({ type }) => {
    const fromUrl = urlState(new URL(location.href));   // the browser's URL: page.url stays the loaded one on a shallow entry
    if (type !== 'enter') {
      ctl?.abort(); seq++;
      p = stateFrom(data.result, page.url);
      res = data.result; items = data.result.items; facets = data.result.facets;
      pageNo = data.result.page || 1; loading = false; more = false; err = ''; drawer = false;
      box?.close?.();
    }
    // Back to a search typed on this page: the history entry's URL has it, but its data is the page it was typed over
    // (a shallow replaceState entry), so run the URL's search
    if (!sameSearch(fromUrl, p)) { p = fromUrl; run(true); }
  });
  const mine = $derived(data.mine);
  const hasQuery = $derived(p.q.trim().length > 0);
  const dirty = $derived(hasQuery || p.genre.length || p.tag.length || p.lang.length || p.fmt.length || p.author || p.avail || p.y1 || p.y2 || p.libs === 'all');
  let ctl, seq = 0;

  async function run(reset = true) {
    ctl?.abort(); ctl = new AbortController();
    const my = ++seq;
    const u = params(p);
    if (reset) { pageNo = 1; } 
    const qs = new URLSearchParams(u); if (pageNo > 1) qs.set('page', pageNo);
    loading = reset; more = !reset;
    try {
      const r = await (await fetch('/api/search?' + qs, { signal: ctl.signal })).json();
      if (my !== seq) return;
      res = r; err = '';
      if (reset) { items = r.items; closeSug(); }   // results are in: soon close the suggestions, which would cover them and Filters
      else { const seen = new Set(items.map((x) => x.id)); items = [...items, ...r.items.filter((x) => !seen.has(x.id))]; }
      if (r.facets) facets = r.facets;
      if (reset) { const s = u.toString(); replaceState(s ? '?' + s : page.url.pathname, page.state); }
    } catch (e) { if (e.name !== 'AbortError') err = 'Search failed — ' + e.message; }
    finally { if (my === seq) { loading = false; more = false; } }
  }
  const typed = debounce(() => run(true), 140);
  // a moment after typing stops and results are in (long enough to pick a suggestion), the suggestions list closes; typing reopens it
  const closeSug = debounce(() => box?.close(), 1200);
  const change = () => run(true);
  function reset() { p.q = ''; p.in = 'all'; p.genre = []; p.tag = []; p.lang = []; p.fmt = []; p.author = null; p.avail = false; p.y1 = p.y2 = null; p.libs = ''; p.sort = ''; run(true); }
  function pickSug(it) {
    if (it.t === 'author') { goto('/author/' + it.a.id); return; }
    else if (it.t === 'genre') { p.genre = [it.g.id]; p.q = ''; }
    run(true);
  }
  const hasMore = $derived(items.length < res.total && !res.capped ? true : items.length < res.total);

  $effect(() => {
    if (!sentinel) return;
    const io = new IntersectionObserver((es) => {
      if (es[0].isIntersecting && !loading && !more && items.length < res.total && items.length > 0) { pageNo += 1; run(false); }
    }, { rootMargin: '900px' });
    io.observe(sentinel);
    return () => io.disconnect();
  });
  $effect(() => {
    if (!filterDialog) return;
    if (drawer) { filterDialog.showModal(); doneButton?.focus(); }
    else filterDialog.close();
    document.body.style.overflow = drawer ? 'hidden' : '';
    return () => { document.body.style.overflow = ''; };
  });

  const SORTS = [['', 'Best match / popular'], ['popular', 'Most popular'], ['newest', 'Newest'], ['oldest', 'Oldest'], ['title', 'Title A–Z'], ['author', 'Author A–Z'], ['libraries', 'In most libraries'], ['rated', 'Highest rated']];
  const viaNote = $derived({ fuzzy: 'Fuzzy match', 'fts+fuzzy': 'Fuzzy match', isbn: 'ISBN lookup', description: 'Matched in descriptions' }[res.via]);
  const nFilters = $derived(p.genre.length + p.tag.length + p.lang.length + p.fmt.length + (p.avail ? 1 : 0) + (p.author ? 1 : 0) + (p.y1 ? 1 : 0) + (p.y2 ? 1 : 0));
  const scopeLabel = $derived(scopeText(res.filters));
  const tryThese = $derived(data.tryThese || []);
  const g = $derived(data.guide || {});                // the guide's examples, from this index (search.js guideExamples)
  const fieldEx = $derived(['author', 'title', 'series', 'genre', 'desc'].map((k) => g[k]).filter(Boolean));   // built from this index and checked to find books (search.js trySuggestions)
</script>

{#snippet ex(text)}<button type="button" class="guide-ex" onclick={() => { p.q = text; run(true); }}>{text}</button>{/snippet}

<svelte:head><title>{p.q ? p.q + ' — Shelf' : 'Shelf — ebook search at your library'}</title></svelte:head>

<section class="mx-auto mb-5 max-w-3xl {dirty ? '' : 'pt-6 text-center'}">
  {#if dirty}<h1 class="sr-only">Search results</h1>{/if}
  {#if !dirty}
    <h1 class="text-3xl font-bold tracking-tight sm:text-4xl">Every ebook at your library, <span class="text-stamp">one search.</span></h1>
    <p class="mx-auto mt-2 max-w-xl text-ink2">{nf.format(data.stats.books)} ebooks across {nf.format(data.stats.libraries)} library collections. Search by title, author, ISBN or “books like…”.</p>
    {#if !mine.length}<p class="mx-auto mt-2 max-w-xl text-sm"><a class="tap-link font-medium text-stamp underline underline-offset-2" href="/libraries" data-testid="pick-libraries">Choose your libraries</a> <span class="text-ink2">to see what you can borrow.</span></p>{/if}
  {/if}
  <div class="{dirty ? '' : 'mt-5'} text-left">
    <SearchBox bind:this={box} bind:value={p.q} bind:mode={p.in} oninput={typed} onsubmit={change} onpick={pickSug} />
  </div>
  {#if !dirty && tryThese.length}
    <div class="mt-3 flex flex-wrap items-center justify-center gap-2 text-xs text-ink2" data-testid="try-these">
      <span>Try</span>
      {#each tryThese as t (t)}<button class="chip" onclick={() => { p.q = t; run(true); }}>{t}</button>{/each}
    </div>
  {/if}
  {#if !dirty}
    <details class="mx-auto mt-3 max-w-xl text-left text-sm text-ink2" data-testid="search-help">
      <summary class="mx-auto w-fit cursor-pointer text-xs underline underline-offset-2">How to search</summary>
      <ul class="mt-2 list-disc space-y-1.5 rounded-lg border border-rule bg-card py-3 pl-8 pr-4">
        <li>Type a <strong class="text-ink">title, author or series</strong>. Spelling mistakes are fine.</li>
        <li>Put an <strong class="text-ink">exact phrase</strong> in quotes{#if g.phrase}: {@render ex(g.phrase)}{/if}.</li>
        <li><strong class="text-ink">Narrow to one field</strong> with <code>author:</code>, <code>title:</code>, <code>series:</code>, <code>genre:</code> or <code>desc:</code>{#if fieldEx.length}, as in
          {#each fieldEx as e, i (e)}{@render ex(e)}{i < fieldEx.length - 1 ? ', ' : ''}{/each}{/if}; or pick a field in the menu beside the box.</li>
        <li>An <strong class="text-ink">ISBN</strong> (10 or 13 digits, from the back cover) finds that book.</li>
        <li>{#if g.like}{@render ex(g.like)} lists similar books{:else}<code>books like</code> and a title lists similar books{/if}; so does <a class="underline underline-offset-2" href="/like">Find More Like It</a>.</li>
        <li>Filters for genre, language, format and <strong class="text-ink">available now</strong> appear with the results.</li>
      </ul>
    </details>
  {/if}
</section>

{#if !dirty && facets?.genres}
  <section class="mx-auto mb-6 max-w-5xl">
    <div class="flex flex-wrap justify-center gap-2">
      {#each facets.genres.slice(0, 16) as g (g.id)}<button class="chip !px-3 !py-1 !text-sm" onclick={() => { p.genre = [g.id]; run(true); }}>{g.name}</button>{/each}
    </div>
  </section>
{/if}

<div class="flex gap-8">
  <aside class="hidden w-64 shrink-0 lg:block">
    <div class="sticky top-[4.5rem] max-h-[calc(100dvh-5.5rem)] overflow-y-auto pb-6 pr-2 scroll-thin">
      <Filters bind:p {facets} sel={res.sel} onchange={change} {mine} />
    </div>
  </aside>

  <section class="min-w-0 flex-1" aria-live="polite">
    <div class="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
      <button class="chip lg:!hidden" onclick={() => (drawer = true)}>
        <svg viewBox="0 0 24 24" class="h-3.5 w-3.5" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 6h16M7 12h10M10 18h4"/></svg>Filters{#if nFilters} · {nFilters}{/if}
      </button>
      <div class="text-sm text-ink2" data-testid="count">
        <b class="text-ink tabular-nums">{res.total >= 2500 && res.capped ? '2,500+' : nf.format(res.total)}</b> {res.total === 1 ? 'book' : 'books'}
        {#if hasQuery}for “{p.q}”{/if} <span class="hidden sm:inline">{scopeLabel}</span>
        <span class="ml-1 text-xs text-ink2" title="server time">{Math.round(res.ms)} ms</span>
      </div>
      {#if viaNote}<span class="stamp">{viaNote}</span>{/if}
      <div class="ml-auto flex items-center gap-2 text-sm">
        <label class="sr-only" for="sort">Sort</label>
        <select id="sort" bind:value={p.sort} onchange={change} class="field px-2.5 py-1.5 text-sm outline-none">
          {#each SORTS as [v, l] (v)}<option value={v}>{l}</option>{/each}
        </select>
      </div>
    </div>

    {#if res.via === 'similar' && res.like}
      <p class="mb-3 text-sm">Books similar to <a class="font-semibold text-stamp underline underline-offset-2" href="/book/{res.like.id}">{res.like.title}</a>{#if res.like.author}{" "}<span class="text-ink2">by {res.like.author}</span>{/if}</p>
    {/if}
    {#if res.weak}<p class="mb-3 text-sm" role="status" data-testid="weak">No close match for “{res.q}” — these are the nearest look-alikes.</p>{/if}
    {#if res.note && res.items.length}<p class="mb-3 text-sm text-ink2" role="status" data-testid="note">{res.note}</p>{/if}
    {#if res.didYouMean}
      <p class="mb-3 text-sm">Showing results for <button class="font-semibold text-stamp underline underline-offset-2" onclick={() => { p.q = res.didYouMean; run(true); }}>{res.didYouMean}</button> <span class="text-ink2">(search was “{res.q}”)</span></p>
    {/if}

    {#if res.sel.author || res.sel.genres.length || res.sel.tags.length || p.lang.length || p.fmt.length || p.avail}
      <div class="mb-3 flex flex-wrap gap-1.5">
        {#if res.sel.author}<button class="chip on" onclick={() => { p.author = null; change(); }}>Author: {res.sel.author.name} ✕</button>{/if}
        {#each res.sel.genres as g (g.id)}<button class="chip on" onclick={() => { p.genre = p.genre.filter((x) => x !== g.id); change(); }}>{g.name} ✕</button>{/each}
        {#each res.sel.tags as t (t.id)}<button class="chip on" onclick={() => { p.tag = p.tag.filter((x) => x !== t.id); change(); }}>{t.name} ✕</button>{/each}
        {#each p.lang as l (l)}<button class="chip on" onclick={() => { p.lang = p.lang.filter((x) => x !== l); change(); }}>{facets?.languages?.find((x) => x.code === l)?.name || l} ✕</button>{/each}
        {#each p.fmt as l (l)}<button class="chip on" onclick={() => { p.fmt = p.fmt.filter((x) => x !== l); change(); }}>{facets?.formats?.find((x) => x.code === l)?.name || l} ✕</button>{/each}
        {#if p.avail}<button class="chip on" onclick={() => { p.avail = false; change(); }}>Available now ✕</button>{/if}
        <button class="chip" onclick={reset}>Clear all</button>
      </div>
    {/if}

    {#if err}<p class="rounded border border-stamp/50 bg-stamp/10 p-3 text-sm">{err}</p>{/if}

    <h2 class="sr-only">Results</h2>
    <div class="grid grid-cols-2 gap-x-2 gap-y-3 transition-opacity sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6 {loading ? 'opacity-50' : ''}">
      {#each items as b, i (b.id)}<BookCard book={b} eager={i < 6} />{/each}
      {#if more}{#each Array(6) as _, i (i)}<div class="p-2"><div class="skeleton aspect-[2/3] rounded"></div><div class="skeleton mt-2 h-3 w-4/5 rounded"></div></div>{/each}{/if}
    </div>

    {#if !items.length && !loading}
      <div class="mx-auto mt-12 max-w-md text-center">
        <p class="text-lg font-semibold">No books found</p>
        <p class="mt-1 text-sm text-ink2">{res.note || 'Try fewer filters or a different spelling.'}</p>
        {#if res.filters.scope !== 'all'}<button class="btn ghost mt-4" onclick={() => { p.libs = 'all'; change(); }}>Search all libraries</button>{/if}
      </div>
    {/if}
    <div bind:this={sentinel} class="h-10"></div>
    {#if items.length && items.length >= res.total}<p class="mt-2 text-center text-xs text-ink2">— end of results —</p>{/if}
  </section>
</div>

<dialog bind:this={filterDialog} aria-labelledby="filter-title" oncancel={() => (drawer = false)} onclose={() => (drawer = false)}
  class="fixed inset-0 m-0 h-full max-h-none w-full max-w-none border-0 bg-transparent p-0 text-ink">
    <button class="absolute inset-0 bg-black/50" aria-label="Close filters" onclick={() => (drawer = false)}></button>
    <div class="absolute inset-y-0 right-0 flex w-[88%] max-w-sm flex-col bg-paper shadow-2xl">
      <div class="flex items-center justify-between border-b border-rule px-4 py-3"><b id="filter-title">Filters</b><button bind:this={doneButton} class="btn ghost !py-1" onclick={() => (drawer = false)}>Done · {nf.format(res.total)}</button></div>
      <div class="flex-1 overflow-y-auto p-4"><Filters bind:p {facets} sel={res.sel} onchange={change} {mine} /></div>
    </div>
</dialog>
