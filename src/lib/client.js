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
  add('lang', p.lang); add('fmt', p.fmt); add('genre', p.genre); add('tag', p.tag); add('author', p.author);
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
  if (f.scope === 'mine' || f.scope === 'cards') return f.slugs.length === 1 ? 'at your library' : 'at your libraries';
  if (f.scope === 'all') return 'in all libraries';
  const k = f.slugs.length;
  return `in ${k} selected ${k === 1 ? 'library' : 'libraries'}`;
}
const LANG = { en: 'English', es: 'Spanish', fr: 'French', de: 'German', it: 'Italian', pt: 'Portuguese', ru: 'Russian', ko: 'Korean', zh: 'Chinese', ja: 'Japanese', nl: 'Dutch', pl: 'Polish' };
export const langLabel = (c) => LANG[c] || c;

/** the visitor's libraries live in a cookie (slugs), read by the server on every request */
export const myLibs = {
  get() { const m = /(?:^|; )shelf_libs=([^;]*)/.exec(document.cookie); return m ? decodeURIComponent(m[1]).split(',').filter(Boolean) : []; },
  set(slugs) { document.cookie = `shelf_libs=${encodeURIComponent(slugs.slice(0, 20).join(','))}; path=/; max-age=${400 * 86400}; samesite=lax`; }
};
