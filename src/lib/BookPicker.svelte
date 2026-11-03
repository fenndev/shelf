<script>
  import { goto } from '$app/navigation';
  import { debounce } from './client.js';
  import Cover from './Cover.svelte';
  let { value = $bindable(''), autofocus = false } = $props();
  const uid = $props.id();
  let open = $state(false), books = $state([]), hi = $state(-1), input, ctl;
  const shown = $derived(open && books.length > 0);
  const fetchSug = debounce(async (t) => {
    if (t.trim().length < 2) { books = []; return; }
    ctl?.abort(); ctl = new AbortController();
    try { const j = await (await fetch('/api/suggest?q=' + encodeURIComponent(t), { signal: ctl.signal })).json(); books = j.books; hi = -1; } catch {}
  }, 110);
  const go = (b) => { open = false; goto('/like?book=' + b.id); };
  function submit() { open = false; if (value.trim()) goto('/like?q=' + encodeURIComponent(value.trim())); }
  function key(e) {
    if (e.key === 'ArrowDown') { e.preventDefault(); open = true; hi = Math.min(books.length - 1, hi + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); hi = Math.max(-1, hi - 1); }
    else if (e.key === 'Escape') { if (shown) { e.preventDefault(); } open = false; hi = -1; }
    else if (e.key === 'Enter') { e.preventDefault(); if (hi >= 0 && books[hi]) go(books[hi]); else submit(); }
  }
  $effect(() => { if (autofocus) input?.focus(); });
</script>

<div class="relative">
  <div class="field flex items-center gap-1 pl-3 pr-1.5 shadow-sm">
    <svg viewBox="0 0 24 24" class="h-5 w-5 shrink-0 text-ink2" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
    <input bind:this={input} type="search" role="combobox" aria-expanded={shown} aria-controls="{uid}-list" aria-autocomplete="list" aria-activedescendant={shown && hi >= 0 ? `${uid}-o${hi}` : undefined} aria-label="A book you liked" autocomplete="off" spellcheck="false" enterkeyhint="go"
      bind:value
      oninput={() => { open = true; fetchSug(value); }}
      onfocus={() => { open = true; if (value.length > 1 && !books.length) fetchSug(value); }}
      onblur={() => setTimeout(() => (open = false), 150)}
      onkeydown={key}
      placeholder="A book you liked — title or ISBN (typos are fine)"
      class="min-w-0 flex-1 bg-transparent px-1 py-3 text-base outline-none placeholder:text-ink2/70" />
    <button type="button" class="btn !py-1.5" onclick={submit}>Find more like it</button>
  </div>
  <div id="{uid}-list" role="listbox" aria-label="Suggested books" hidden={!shown} class="absolute left-0 right-0 top-full z-30 mt-1.5 overflow-hidden rounded-lg border border-rule bg-card shadow-[var(--shadow)]">
    {#each books as b, i (b.id)}
      <div role="option" tabindex="-1" id="{uid}-o{i}" aria-selected={hi === i} onmousedown={(e) => { e.preventDefault(); go(b); }} onmouseenter={() => (hi = i)}
        class="flex w-full cursor-pointer items-center gap-3 px-3 py-2 text-left {hi === i ? 'bg-paper' : ''}">
        <div class="w-8 shrink-0"><Cover book={b} /></div>
        <div class="min-w-0"><div class="truncate text-sm font-medium">{b.title}</div><div class="truncate text-xs text-ink2">{b.author}{b.year ? ' · ' + b.year : ''}</div></div>
      </div>
    {/each}
  </div>
  <div class="sr-only" role="status" aria-live="polite">{shown ? `${books.length} suggestions` : ''}</div>
</div>
