<script>
  import Cover from './Cover.svelte';
  import { shortName, favs, seriesLabel, langLabel } from './client.js';
  let { book, eager = false, why = null, onfav = null } = $props();
  // chips: the visitor's libraries (or the selected ones) that can lend this book, from the server
  const chips = $derived(book.chips || []);
  let fav = $state(false);
  $effect(() => { fav = favs.get().includes(book.id); });
  function toggle(e) {
    e.preventDefault(); e.stopPropagation();
    const a = favs.get(); const i = a.indexOf(book.id);
    if (i >= 0) a.splice(i, 1); else a.unshift(book.id);
    favs.set(a); fav = !fav; onfav?.();
  }
</script>

<div class="group relative flex flex-col gap-2 rounded-lg p-2 transition hover:bg-card hover:shadow-[var(--shadow)] focus-within:bg-card" data-testid="book-card">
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
      {#if book.rating}<span class="rounded bg-rule px-1.5 py-px text-[10px] font-semibold leading-4 text-ink" title="{book.rating.avg.toFixed(1)} out of 5 from {book.rating.n} Open Library ratings">★ {book.rating.avg.toFixed(1)}</span>{/if}
      {#if book.lang && book.lang !== 'en'}<span class="rounded bg-rule px-1.5 py-px text-[10px] font-semibold leading-4 text-ink" title="Language: {langLabel(book.lang)}">{langLabel(book.lang)}</span>{/if}
      {#if book.alsoLangs?.length}<span class="rounded bg-rule px-1.5 py-px text-[10px] font-semibold leading-4 text-ink" title="Also in {book.alsoLangs.map(langLabel).join(', ')}">+{book.alsoLangs.length} {book.alsoLangs.length === 1 ? 'language' : 'languages'}</span>{/if}
      {#each chips.slice(0, 4) as c (c.slug)}
        <span title="{c.name}: {c.avail ? 'available now' : 'waitlist'}"
          class="inline-flex items-center gap-1 rounded border px-1.5 py-px text-[10px] font-medium leading-4 {c.mine ? 'border-ok/40 bg-ok/10' : 'border-rule'} {c.avail ? 'text-ok' : 'text-ink2'}">
          <span class="h-1.5 w-1.5 rounded-full {c.avail ? 'bg-ok' : 'bg-star'}"></span>{shortName(c.name)}
        </span>
      {/each}
      {#if chips.length > 4}<span class="text-[10px] text-ink2">+{chips.length - 4}</span>{/if}
      {#if !chips.length}<span class="text-[10px] text-ink2">{book.nLibs ? `at ${book.nLibs} ${book.nLibs === 1 ? 'library' : 'libraries'}` : 'not at any indexed library'}</span>{:else if book.nLibs > chips.length && !chips.some((c) => c.mine)}<span class="text-[10px] text-ink2">of {book.nLibs}</span>{/if}
    </div>
  </div>
</div>