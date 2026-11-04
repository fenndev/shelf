<script>
  import Cover from './Cover.svelte';
  import { favs, seriesLabel, langLabel, loadStatus, badge, formatBadges } from './client.js';
  let { book, libs, eager = false, why = null, onfav = null } = $props();
  let status = $state(null), el = $state();
  // ask for live status once the card is (nearly) on screen
  $effect(() => {
    const id = book.id; status = null;
    if (!el) return;
    const io = new IntersectionObserver((es) => {
      if (!es[0].isIntersecting) return;
      io.disconnect();
      loadStatus(id).then((s) => { if (book.id === id) status = s; });
    }, { rootMargin: '300px' });
    io.observe(el);
    return () => io.disconnect();
  });
  const bd = $derived(badge(book, libs, status));
  const fmts = $derived(formatBadges(book.fmts));
  const tone = { free: 'border-ok/40 bg-ok/10 text-ok', always: 'border-ok bg-ok text-paper', wait: 'border-star/40 bg-star/10 text-ink', none: 'border-rule text-ink2' };
  let fav = $state(false);
  $effect(() => { fav = favs.get().includes(book.id); });
  function toggle(e) {
    e.preventDefault(); e.stopPropagation();
    const a = favs.get(); const i = a.indexOf(book.id);
    if (i >= 0) a.splice(i, 1); else a.unshift(book.id);
    favs.set(a); fav = !fav; onfav?.();
  }
</script>

<div bind:this={el} class="group relative flex flex-col gap-2 rounded-lg p-2 transition hover:bg-card hover:shadow-[var(--shadow)] focus-within:bg-card" data-testid="book-card">
  <div class="relative">
    <Cover {book} {eager} />
    <button type="button" onclick={toggle} aria-label={fav ? 'Remove from saved' : 'Save'} aria-pressed={fav}
      class="absolute right-1.5 top-1.5 z-10 grid h-8 w-8 place-items-center rounded-full bg-black/45 text-white opacity-0 backdrop-blur transition group-hover:opacity-100 focus-visible:opacity-100 {fav ? '!opacity-100' : ''}">
      <svg viewBox="0 0 24 24" class="h-4 w-4" fill={fav ? '#ff7a59' : 'none'} stroke="currentColor" stroke-width="2"><path d="M12 21s-7-4.6-9.3-9.1C1.2 8.7 3 5.5 6.2 5.5c2 0 3.3 1.1 3.8 2.1.5-1 1.8-2.1 3.8-2.1 3.2 0 5 3.2 3.5 6.4C19 16.400 12 21 12 21z"/></svg>
    </button>
  </div>
  <div class="min-w-0 px-0.5">
    <h3 class="line-clamp-2 text-[13px] font-semibold leading-snug text-ink"><a href="/book/{book.id}" class="before:absolute before:inset-0 before:z-[1] before:content-['']">{book.title}</a></h3>
    {#if book.author}<p class="text-xs text-ink2">{#if book.authorId}<a href="/author/{book.authorId}" class="relative z-10 block w-fit max-w-full truncate py-1 hover:text-stamp hover:underline" title="Books by {book.author}">{book.author}</a>{:else}<span class="block truncate py-1">{book.author}</span>{/if}</p>{/if}
    {#if book.seriesId && book.series}<p class="text-xs"><a href="/series/{book.seriesId}" class="relative z-10 block w-fit max-w-full truncate py-1 font-medium text-stamp hover:underline" title="Series: {book.series}">{seriesLabel(book.series, book.seriesPos)}</a></p>{/if}
    {#if why}<p class="mt-0.5 truncate text-[11px] italic text-stamp">{why}</p>{/if}
    <div class="mt-1.5 flex flex-wrap items-center gap-1">
      {#if book.lang && book.lang !== 'en'}<span class="rounded bg-rule px-1.5 py-px text-[10px] font-semibold leading-4 text-ink" title="Language: {langLabel(book.lang)}">{langLabel(book.lang)}</span>{/if}
      {#if book.alsoLangs?.length}<span class="rounded bg-rule px-1.5 py-px text-[10px] font-semibold leading-4 text-ink" title="Also in {book.alsoLangs.map(langLabel).join(', ')}">+{book.alsoLangs.length} {book.alsoLangs.length === 1 ? 'language' : 'languages'}</span>{/if}
      {#each fmts as f (f)}<span class="rounded border border-rule px-1.5 py-px text-[10px] leading-4 text-ink2">{f}</span>{/each}
      {#if book.pages}<span class="text-[10px] leading-4 text-ink2">{book.pages} pp</span>{/if}
    </div>
    <div class="mt-1.5">
      <span data-testid="badge" data-kind={bd.kind} title={bd.title || ''}
        class="inline-flex max-w-full items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] font-semibold leading-4 {tone[bd.kind]}">
        {#if bd.kind === 'always'}<span aria-hidden="true">∞</span>{:else}<span class="h-1.5 w-1.5 shrink-0 rounded-full {bd.kind === 'free' ? 'bg-ok' : bd.kind === 'wait' ? 'bg-star' : 'bg-rule'}"></span>{/if}
        <span class="truncate">{bd.text}{#if bd.sub}<span class="font-normal opacity-80">{' · ' + bd.sub}</span>{/if}</span>
      </span>
    </div>
  </div>
</div>