<script>
  // Cover chain: /covers/<id>.webp is served by the app (local disk cache; the server walks OverDrive -> Open Library once per book).
  // If that 404s, or the image fails to load, we draw a generated title/author cover (SVG, nothing stored).
  let { book, size = 'card', eager = false } = $props();
  let failed = $derived((book.id, false));   // writable derived: resets when the component is reused for another book
  const src = $derived(size === 'big' ? book.cover : book.cover || book.coverSmall);

  function hash(s) { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.codePointAt(0), 16777619); return h >>> 0; }
  const hue = $derived(hash((book.title || '') + (book.author || '')) % 360);
  const baseRaw = $derived(book.color && /^#[0-9a-f]{6}$/i.test(book.color) ? book.color : `hsl(${hue} 38% 34%)`);

  // WCAG AA for the generated cover: pick white or dark text from the background and, if the colour is a mid-tone that
  // neither reaches 4.5:1 on, nudge the background lighter/darker.  The gradient overlay is part of what the text sits on.
  function toRgb(c) {
    if (c[0] === '#') return [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
    const m = /hsl\((\d+) (\d+)% (\d+)%\)/.exec(c); const h = +m[1], sa = +m[2] / 100, l = +m[3] / 100;
    const a = sa * Math.min(l, 1 - l), f = (n) => { const k = (n + h / 30) % 12; return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))); };
    return [f(0), f(8), f(4)];
  }
  const lum = (rgb) => { const [r, g, b] = rgb.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const ratio = (a, b) => { const [x, y] = a > b ? [a, b] : [b, a]; return (x + 0.05) / (y + 0.05); };
  // colour under the text at diagonal position t of the overlay gradient (white 16% -> black 34%)
  const under = (rgb, t) => { const w = 0.16 * (1 - t), k = 0.34 * t; return rgb.map((v) => Math.round((v * (1 - w - k) + 255 * w))); };
  function pick(color) {
    let rgb = toRgb(color);
    const INK = 0.02, WHITE = 1;
    for (let i = 0; i < 12; i++) {
      const L = [0.2, 0.5, 0.8].map((t) => lum(under(rgb, t)));
      const w = Math.min(...L.map((l) => ratio(l, WHITE))), d = Math.min(...L.map((l) => ratio(l, INK)));
      if (w >= 4.6 && w >= d) return { rgb, fg: '#ffffff' };
      if (d >= 4.6) return { rgb, fg: '#14232a' };
      const light = L[1] > 0.18;                                      // which way is closer to passing
      rgb = rgb.map((v) => Math.round(light ? v + (255 - v) * 0.18 : v * 0.82));
    }
    return { rgb, fg: '#ffffff' };
  }
  const look = $derived(pick(baseRaw));
  const base = $derived(`rgb(${look.rgb.join(' ')})`);
  const fg = $derived(look.fg);
  const edge = $derived(fg === '#ffffff' ? '#fff' : '#14232a');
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
      <rect x="9" y="9" width="182" height="282" fill="none" stroke={edge} stroke-opacity=".35" stroke-width="1" />
      <rect x="0" y="0" width="12" height="300" fill="#000" fill-opacity=".18" />
      <text x="106" y={Math.max(70, 150 - (tl.length * fs * 1.22) / 2 + fs)} text-anchor="middle" fill={fg} font-family="Georgia, 'Times New Roman', serif" font-weight="700" font-size={fs}>
        {#each tl as line, i (i)}<tspan x="106" dy={i === 0 ? 0 : fs * 1.2}>{line}</tspan>{/each}
      </text>
      <line x1="76" y1="238" x2="136" y2="238" stroke={edge} stroke-opacity=".5" />
      <text x="106" y="256" text-anchor="middle" fill={fg} font-family="system-ui, sans-serif" font-size="10" letter-spacing="1.2" font-weight="600">
        {#each al as line, i (i)}<tspan x="106" dy={i === 0 ? 0 : 12}>{line}</tspan>{/each}
      </text>
    </svg>
  {/if}
</div>
