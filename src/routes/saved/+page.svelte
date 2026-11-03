<script>
  import { onMount } from 'svelte';
  import BookCard from '#lib/BookCard.svelte';
  import { favs } from '#lib/client.js';
  let items = $state([]), libs = $state([]), ready = $state(false);
  async function load() {
    const ids = favs.get();
    if (!ids.length) { items = []; ready = true; return; }
    const r = await (await fetch('/api/books?ids=' + ids.join(','))).json();
    items = r.items; libs = r.libraries; ready = true;
  }
  onMount(load);
</script>
<svelte:head><title>Saved — Shelf</title></svelte:head>
<h1 class="mb-4 text-2xl font-bold">Saved books</h1>
{#if ready && !items.length}<p class="text-ink2">Nothing saved yet. Tap the heart on any book.</p>{/if}
<h2 class="sr-only">Saved books list</h2>
<div class="grid grid-cols-2 gap-x-2 gap-y-3 sm:grid-cols-3 md:grid-cols-5 xl:grid-cols-6">
  {#each items as b (b.id)}<BookCard book={b} {libs} onfav={load} />{/each}
</div>
