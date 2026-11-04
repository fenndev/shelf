export function shortName(name) {
  const base = name.replace(/\(.*?\)/g, '').trim();
  const w = base.split(/\s+/).filter((x) => /^[A-Z]/.test(x));
  const s = w.map((x) => x[0]).join('');
  return s.length >= 2 ? s.slice(0, 5) : base.slice(0, 4);
}
export const nf = new Intl.NumberFormat('en-US');
export function debounce(fn, ms) {
  let t;
  const d = (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
  d.cancel = () => clearTimeout(t);
  return d;
}
export function params(p) {
  const u = new URLSearchParams();
  const add = (k, v) => { if (v !== '' && v != null && !(Array.isArray(v) && !v.length)) u.set(k, Array.isArray(v) ? v.join(',') : String(v)); };
  add('q', p.q); if (p.in && p.in !== 'all') add('in', p.in);
  add('sort', p.sort); add('libs', p.libs); if (p.avail) add('avail', '1');
  add('lang', p.lang); add('genre', p.genre); add('tag', p.tag); add('author', p.author);
  if (p.fmt?.length) add('fmt', p.fmt); else if (p.myFmts?.length) u.set('fmt', 'any');   // "any format" overrides your saved formats
  add('xgenre', p.xgenre); add('xtag', p.xtag); add('xlang', p.xlang); add('len', p.len); add('rl', p.rl);
  add('y1', p.y1); add('y2', p.y2);
  return u;
}
export const favs = {
  get() { try { return JSON.parse(localStorage.getItem('favs') || '[]'); } catch { return []; } },
  set(a) { localStorage.setItem('favs', JSON.stringify(a)); }
};
export function seriesLabel(name, pos) {
  if (pos == null || !Number.isFinite(pos) || pos === 0) return name;   // "#0" is a catalogue placeholder, not a volume
  return `${name} #${Number.isInteger(pos) ? pos : +pos.toFixed(2)}`;
}
export function scopeText(f, n = 1) {
  if (f.scope === 'cards') return 'at your library';
  if (f.scope === 'all') return 'in all indexed libraries';
  const k = f.slugs.length;
  return `in ${k} selected ${k === 1 ? 'library' : 'libraries'}`;
}
const LANG = { en: 'English', es: 'Spanish', fr: 'French', de: 'German', it: 'Italian', pt: 'Portuguese', ru: 'Russian', ko: 'Korean', zh: 'Chinese', ja: 'Japanese', nl: 'Dutch', pl: 'Polish' };
export const langLabel = (c) => LANG[c] || c;

/* ------------------------------------------------------------------ availability badges */
let statusCache = new Map(), statusKey = '', queue = new Map(), timer = null;
/** Status of one book at your libraries; requests from all cards on screen are batched into one /api/status call. */
export function loadStatus(id) {
  const key = typeof document === 'undefined' ? '' : (document.cookie.match(/shelf_libs=([^;]*)/) || [])[1] || '';
  if (key !== statusKey) { statusCache = new Map(); statusKey = key; }      // your libraries changed
  if (statusCache.has(id)) return statusCache.get(id);
  const p = new Promise((resolve) => queue.set(id, resolve));
  statusCache.set(id, p);
  clearTimeout(timer);
  timer = setTimeout(async () => {
    const batch = queue; queue = new Map();
    const ids = [...batch.keys()];
    for (let i = 0; i < ids.length; i += 100) {
      const part = ids.slice(i, i + 100);
      let j = {};
      try { j = await (await fetch('/api/status?ids=' + part.join(','))).json(); } catch { part.forEach((x) => statusCache.delete(x)); }
      for (const x of part) batch.get(x)(j[x] || []);
    }
  }, 60);
  return p;
}

export const FORMATS = { 'ebook-kindle': 'Kindle', 'ebook-overdrive': 'Libby app', 'ebook-epub-adobe': 'EPUB', 'ebook-epub-open': 'EPUB',
  'ebook-pdf-adobe': 'PDF', 'ebook-pdf-open': 'PDF', 'ebook-kobo': 'Kobo' };
/** short distinct format labels for a card (the Libby app reads everything, so it is not worth a badge) */
export const formatBadges = (codes = []) => [...new Set(codes.map((c) => FORMATS[c]).filter((x) => x && x !== 'Libby app'))];

const waitText = (s) => (s.wait ? `~${s.wait < 14 ? s.wait + ' days' : Math.round(s.wait / 7) + ' weeks'}` : s.holds ? `${s.holds} hold${s.holds === 1 ? '' : 's'}` : 'waitlist');
const free = (s) => s.always || s.avail > 0;
const short = (n) => shortName(n);
/** The best place to borrow: a library with a free copy (always-available first, then most copies), else the shortest wait. */
export function bestPlace(list) {
  const ok = list.filter(free).sort((a, b) => Number(b.always) - Number(a.always) || b.avail - a.avail);
  if (ok.length) return ok[0];
  const est = (s) => s.wait ?? (s.owned ? 14 * Math.ceil((s.holds + 1) / s.owned) : 9999);
  return [...list].sort((a, b) => est(a) - est(b))[0] || null;
}
/**
 * One badge per card. `status` = /api/status entries (null while loading -> snapshot from the card's masks).
 * kind: free | always | wait | none
 */
export function badge(book, libs, status) {
  const held = libs.filter((l) => l.held), mineIds = new Set(held.map((l) => l.id));
  const nOther = book.libs.filter((id) => !mineIds.has(id)).length;
  if (status) {
    if (!status.length) {
      if (held.length) return { kind: 'none', text: 'Not at your libraries', sub: nOther ? `at ${nOther} other${nOther === 1 ? '' : 's'}` : '' };
      return { kind: 'none', text: 'Not in any library' };
    }
    const b = bestPlace(status), where = held.length ? short(b.name) : status.filter(free).length > 1 ? `${status.filter(free).length} libraries` : short(b.name);
    if (b.always) return { kind: 'always', text: 'Always available', sub: where, title: `${b.name}: unlimited simultaneous loans` };
    if (b.avail > 0) return { kind: 'free', text: 'Available now', sub: where, title: `${b.name}: ${b.avail} of ${b.owned} copies free${b.live ? '' : ' (at the last update)'}` };
    return { kind: 'wait', text: `Waitlist ${waitText(b)}`, sub: short(b.name), title: `${b.name}: ${b.holds} holds on ${b.owned} cop${b.owned === 1 ? 'y' : 'ies'}` };
  }
  const scope = held.length ? held.map((l) => l.id) : libs.map((l) => l.id);
  const have = book.libs.filter((id) => scope.includes(id)), av = book.av.filter((id) => scope.includes(id));
  const name = (id) => short(libs.find((l) => l.id === id)?.name || '');
  if (av.length) return { kind: 'free', text: 'Available now', sub: held.length || av.length === 1 ? name(av[0]) : `${av.length} libraries` };
  if (have.length) return { kind: 'wait', text: 'Waitlist', sub: name(have[0]) };
  return held.length ? { kind: 'none', text: 'Not at your libraries', sub: nOther ? `at ${nOther} other${nOther === 1 ? '' : 's'}` : '' } : { kind: 'none', text: 'Not in any library' };
}

/** labels for the length / reading-level filters (ranges live in server/search.js LENGTHS / LEVELS) */
export const LENGTH_LABELS = { short: 'Under 200 pages', medium: '200–400 pages', long: 'Over 400 pages' };
export const LEVEL_LABELS = { k2: 'Grades K–2', g35: 'Grades 3–5', g68: 'Grades 6–8', g912: 'Grades 9–12' };
