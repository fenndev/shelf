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
  // formats people choose between; codes grouped where the reading experience is the same
  const FMT_CHOICES = [
    ['Libby app / OverDrive Read (in the browser)', ['ebook-overdrive']], ['Kindle', ['ebook-kindle']],
    ['EPUB with Adobe DRM (e-readers, Adobe Digital Editions)', ['ebook-epub-adobe']], ['DRM-free EPUB', ['ebook-epub-open']],
    ['PDF', ['ebook-pdf-adobe', 'ebook-pdf-open']], ['Kobo', ['ebook-kobo']]
  ];
  const fmtChoices = $derived(FMT_CHOICES.map(([label, codes]) => [label, codes.filter((c) => data.formats.includes(c))]).filter(([, c]) => c.length));
  const fmtOn = (codes) => codes.some((c) => data.myFmts.includes(c));
  async function toggleFmt(codes) {
    const cur = new Set(data.myFmts);
    if (fmtOn(codes)) codes.forEach((c) => cur.delete(c)); else codes.forEach((c) => cur.add(c));
    document.cookie = cur.size ? `shelf_fmts=${[...cur].join(',')}; path=/; max-age=${400 * 86400}; samesite=lax` : 'shelf_fmts=; path=/; max-age=0; samesite=lax';
    await invalidateAll();
  }
  const date = (s) => (s ? new Date(s).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'not yet');
</script>

<svelte:head><title>Your libraries and formats — Shelf</title></svelte:head>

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

  <h2 class="mt-10 text-xl font-semibold tracking-tight">Formats you can read</h2>
  <p class="mt-1 text-sm text-ink2">
    Search hides books that aren't offered in any format you tick (you can still pick “any format” in the filters).
    Almost every library ebook can be read in the Libby app, so leave this empty unless you only read on a Kindle or another device.
  </p>
  <ul class="mt-3 grid gap-2 sm:grid-cols-2">
    {#each fmtChoices as [label, codes] (label)}
      <li>
        <label class="flex cursor-pointer items-center gap-3 rounded-xl border bg-card p-3 {fmtOn(codes) ? 'border-ok/50' : 'border-rule'}" data-testid="fmt-{codes[0]}">
          <input type="checkbox" class="h-5 w-5 accent-[var(--stamp)]" checked={fmtOn(codes)} onchange={() => toggleFmt(codes)} />
          <span class="text-sm">{label}</span>
        </label>
      </li>
    {/each}
  </ul>
</div>
