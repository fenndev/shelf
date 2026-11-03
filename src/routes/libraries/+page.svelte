<script>
  import { invalidateAll } from '$app/navigation';
  import { nf } from '#lib/client.js';
  let { data } = $props();
  let filter = $state('');
  const mine = $derived(data.libs.filter((l) => l.held));
  const shown = $derived.by(() => {
    const f = filter.trim().toLowerCase();
    return data.libs.filter((l) => !f || l.name.toLowerCase().includes(f));
  });

  /** The selection lives only in this browser (a cookie, so server-rendered pages use it too). */
  async function save(slugs) {
    document.cookie = slugs.length
      ? `shelf_libs=${slugs.join(',')}; path=/; max-age=${400 * 86400}; samesite=lax`
      : 'shelf_libs=; path=/; max-age=0; samesite=lax';
    await invalidateAll();
  }
  function toggle(slug) {
    const s = mine.map((l) => l.slug);
    const i = s.indexOf(slug);
    if (i >= 0) s.splice(i, 1); else s.push(slug);
    save(s);
  }
  const date = (s) => (s ? new Date(s).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'not yet');
</script>

<svelte:head><title>Your libraries — Shelf</title></svelte:head>

<div class="mx-auto max-w-3xl">
  <h1 class="text-2xl font-semibold tracking-tight">Your libraries</h1>
  <p class="mt-1 text-ink2">
    Tick the libraries you have a card for. Search then shows what you can borrow there first, and “My libraries” filters to them.
    Your choice is saved in this browser only; there is no account.
  </p>

  <div class="mt-4 flex flex-wrap items-center gap-2">
    <input class="min-w-0 flex-1 rounded-lg border border-rule bg-card px-3 py-2" placeholder="Filter {data.libs.length} libraries…" bind:value={filter} aria-label="Filter libraries" />
    <span class="text-sm text-ink2">{mine.length} selected</span>
    {#if mine.length}<button class="btn ghost !py-1.5 !text-xs" onclick={() => save([])}>Clear</button>{/if}
  </div>

  <ul class="mt-4 space-y-2">
    {#each shown as l (l.slug)}
      <li>
        <label class="flex cursor-pointer items-center gap-3 rounded-xl border bg-card p-3.5 {l.held ? 'border-ok/50' : 'border-rule'}" data-testid="lib-{l.slug}">
          <input type="checkbox" class="h-5 w-5 accent-[var(--stamp)]" checked={l.held} onchange={() => toggle(l.slug)} />
          <span class="min-w-0 flex-1">
            <span class="block truncate font-semibold">{l.name}</span>
            <span class="block text-xs text-ink2">{nf.format(l.n || 0)} ebooks · availability as of {date(l.availAt)}</span>
          </span>
          {#if l.home}<a class="text-xs text-ink2 underline hover:text-ink" href={l.home} target="_blank" rel="noopener" onclick={(e) => e.stopPropagation()}>Get a card</a>{/if}
        </label>
      </li>
    {/each}
  </ul>
  {#if !shown.length}<p class="mt-6 text-center text-ink2">No library matches “{filter}”.</p>{/if}
</div>
