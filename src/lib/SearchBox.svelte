<script>
  import { goto } from '$app/navigation';
  import { debounce } from './client.js';
  import Cover from './Cover.svelte';
  let { value = $bindable(''), mode = $bindable('all'), oninput, onsubmit, onpick, autofocus = false } = $props();
  const uid = $props.id();
  let open = $state(false), sug = $state(null), hi = $state(-1), input;
  let ctl;
  const fetchSug = debounce(async (t) => {
    if (t.trim().length < 2) { sug = null; return; }
    ctl?.abort(); ctl = new AbortController();
    try { sug = await (await fetch('/api/suggest?q=' + encodeURIComponent(t), { signal: ctl.signal })).json(); hi = -1; } catch {}
  }, 110);
  const flat = $derived(sug ? [
    ...sug.books.map((b) => ({ t: 'book', b })),
    ...sug.authors.map((a) => ({ t: 'author', a })),
    ...sug.genres.map((g) => ({ t: 'genre', g }))
  ] : []);
  const shown = $derived(open && !!sug && flat.length > 0);
  function pick(it) {
    open = false;
    if (it.t === 'book') goto('/book/' + it.b.id);
    else onpick?.(it);
  }
  function key(e) {
    if (e.key === 'ArrowDown') { e.preventDefault(); open = true; hi = Math.min(flat.length - 1, hi + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); hi = Math.max(-1, hi - 1); }
    else if (e.key === 'Escape') { if (shown) { e.preventDefault(); } open = false; hi = -1; }
    else if (e.key === 'Enter') { e.preventDefault(); open = false; if (hi >= 0 && flat[hi]) pick(flat[hi]); else onsubmit?.(); }
  }
  $effect(() => { if (autofocus) input?.focus(); });
  export function focus() { input?.focus(); }
  /** close the suggestions (the page calls this when results arrive, so the list does not cover them) */
  export function close() { open = false; hi = -1; }
</script>

<div class="relative">
  <div class="field flex items-center gap-1 pl-3 pr-1.5 shadow-sm">
    <svg viewBox="0 0 24 24" class="h-5 w-5 shrink-0 text-ink2" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
    <input bind:this={input} type="search" role="combobox" aria-expanded={shown} aria-controls="{uid}-list" aria-autocomplete="list" aria-activedescendant={shown && hi >= 0 ? `${uid}-o${hi}` : undefined} aria-label="Search" autocomplete="off" spellcheck="false" enterkeyhint="search"
      bind:value
      oninput={() => { open = true; oninput?.(); fetchSug(value); }}
      onfocus={() => { open = true; if (value.length > 1 && !sug) fetchSug(value); }}
      onblur={() => setTimeout(() => (open = false), 150)}
      onkeydown={key}
      placeholder="Title, author, ISBN, series… (typos are fine)"
      class="min-w-0 flex-1 bg-transparent px-1 py-3 text-base outline-none placeholder:text-ink2/70" />
    <select bind:value={mode} onchange={() => onsubmit?.()} aria-label="Search in" class="rounded-md bg-transparent py-1.5 pl-1 pr-0 text-xs text-ink2 outline-none">
      <option value="all">Everything</option><option value="title">Title</option><option value="author">Author</option><option value="series">Series</option><option value="desc">Description</option>
    </select>
  </div>
  <div id="{uid}-list" role="listbox" aria-label="Suggestions" hidden={!shown} class="absolute left-0 right-0 top-full z-30 mt-1.5 overflow-hidden rounded-lg border border-rule bg-card shadow-[var(--shadow)]">
      {#each flat as it, i (it.key ?? i)}
        <div role="option" tabindex="-1" id="{uid}-o{i}" aria-selected={hi === i} onmousedown={(e) => { e.preventDefault(); pick(it); }} onmouseenter={() => (hi = i)}
          class="flex w-full cursor-pointer items-center gap-3 px-3 py-2 text-left {hi === i ? 'bg-paper' : ''}">
          {#if it.t === 'book'}
            <div class="w-8 shrink-0"><Cover book={it.b} /></div>
            <div class="min-w-0"><div class="truncate text-sm font-medium">{it.b.title}</div><div class="truncate text-xs text-ink2">{it.b.author}{it.b.year ? ' · ' + it.b.year : ''}</div></div>
          {:else if it.t === 'author'}
            <span class="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-paper text-ink2"><svg viewBox="0 0 24 24" class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="8" r="4"/><path d="M4 21c1-4 4-6 8-6s7 2 8 6"/></svg></span>
            <div class="min-w-0"><div class="truncate text-sm font-medium">{it.a.name}</div><div class="text-xs text-ink2">Author · {it.a.n} books</div></div>
          {:else}
            <span class="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-paper text-stamp">#</span>
            <div class="min-w-0"><div class="truncate text-sm font-medium">{it.g.name}</div><div class="text-xs text-ink2">Genre · {it.g.n} books</div></div>
          {/if}
        </div>
      {/each}
  </div>
  <div class="sr-only" role="status" aria-live="polite">{shown ? `${flat.length} suggestions` : ''}</div>
</div>
