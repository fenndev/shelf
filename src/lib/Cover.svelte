<script>
  let { book, size = 'card', eager = false } = $props();
  let failed = $state(false);
  const src = $derived(size === 'big' ? book.cover : book.cover || book.coverSmall);
  const bg = $derived(book.color || '#4a5d63');
</script>

<div class="relative aspect-[2/3] w-full overflow-hidden rounded-[5px] cover-shadow bg-rule" style="background:{failed || !src ? bg : 'var(--rule)'}">
  {#if src && !failed}
    <img {src} alt="Cover of {book.title}" loading={eager ? 'eager' : 'lazy'} decoding="async" onerror={() => (failed = true)}
      class="h-full w-full object-cover" width="300" height="450" />
  {:else}
    <div class="flex h-full w-full flex-col justify-between p-3 text-left text-white/95">
      <div class="line-clamp-2 text-[11px] font-semibold uppercase tracking-wider opacity-80">{book.author || ''}</div>
      <div class="text-sm font-semibold leading-tight" style="display:-webkit-box;-webkit-line-clamp:5;-webkit-box-orient:vertical;overflow:hidden">{book.title}</div>
    </div>
  {/if}
</div>
