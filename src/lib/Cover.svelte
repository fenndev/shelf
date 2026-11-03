<script>
  // Cover chain: /covers/<id>.webp is served by the app (local disk cache; the server walks OverDrive -> Open Library once per book).
  // If that 404s, or the image fails to load, we draw a generated title/author cover (SVG, nothing stored).
  let { book, size = 'card', eager = false } = $props();
  let failed = $derived((book.id, false));   // writable derived: resets when the component is reused for another book
  const src = $derived(size === 'big' ? book.cover : book.cover || book.coverSmall);

  function hash(s) { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.codePointAt(0), 16777619); return h >>> 0; }
  const hue = $derived(hash((book.title || '') + (book.author || '')) % 360);
  const base = $derived(book.color && /^#[0-9a-f]{6}$/i.test(book.color) ? book.color : `hsl(${hue} 38% 34%)`);
  function wrap(text, max, maxLines) {
    const words = (text || '').split(/\s+/).filter(Boolean), lines = [];
    let cur = '';
    for (const w of words) {
      if (cur && (cur + ' ' + w).length > max) { lines.push(cur); cur = w; } else cur = cur ? cur + ' ' + w : w;
    }
    if (cur) lines.push(cur);
    if (lines.length > maxLines) { lines.length = maxLines; lines[maxLines - 1] = lines[maxLines - 1].replace(/\s*\S{0,3}$/, '') + '…'; }
    return lines;
  }
  const tlen = $derived((book.title || '').length);
  const fs = $derived(tlen > 60 ? 15 : tlen > 36 ? 18 : tlen > 18 ? 22 : 26);
  const tl = $derived(wrap(book.title, Math.floor(168 / (fs * 0.55)), 6));
  const al = $derived(wrap((book.author || '').toUpperCase(), 24, 2));
</script>

<div class="relative aspect-[2/3] w-full overflow-hidden rounded-[5px] cover-shadow bg-rule">
  {#if src && !failed}
    <img {src} alt="Cover of {book.title}" loading={eager ? 'eager' : 'lazy'} decoding="async" onerror={() => (failed = true)}
      class="h-full w-full object-cover" width="300" height="450" />
  {:else}
    <svg viewBox="0 0 200 300" class="h-full w-full" role="img" aria-label="Generated cover for {book.title}{book.author ? ' by ' + book.author : ''}" data-testid="generated-cover">
      <defs>
        <linearGradient id="g{book.id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".16" /><stop offset="1" stop-color="#000" stop-opacity=".34" /></linearGradient>
      </defs>
      <rect width="200" height="300" fill={base} />
      <rect width="200" height="300" fill="url(#g{book.id})" />
      <rect x="9" y="9" width="182" height="282" fill="none" stroke="#fff" stroke-opacity=".35" stroke-width="1" />
      <rect x="0" y="0" width="12" height="300" fill="#000" fill-opacity=".18" />
      <text x="106" y={Math.max(70, 150 - (tl.length * fs * 1.22) / 2 + fs)} text-anchor="middle" fill="#fff" fill-opacity=".96" font-family="Georgia, 'Times New Roman', serif" font-weight="700" font-size={fs}>
        {#each tl as line, i (i)}<tspan x="106" dy={i === 0 ? 0 : fs * 1.2}>{line}</tspan>{/each}
      </text>
      <line x1="76" y1="238" x2="136" y2="238" stroke="#fff" stroke-opacity=".5" />
      <text x="106" y="256" text-anchor="middle" fill="#fff" fill-opacity=".85" font-family="system-ui, sans-serif" font-size="9.5" letter-spacing="1.2" font-weight="600">
        {#each al as line, i (i)}<tspan x="106" dy={i === 0 ? 0 : 12}>{line}</tspan>{/each}
      </text>
    </svg>
  {/if}
</div>
