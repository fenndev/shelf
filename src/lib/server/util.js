export const WORD = /[\p{L}\p{N}]+/gu;
export const fold = (s) => (s || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
export const words = (s) => fold(s).match(WORD) || [];

/** optimal-string-alignment distance with early exit */
export function dl(a, b, max = 3) {
  if (a === b) return 0;
  const la = a.length, lb = b.length;
  if (Math.abs(la - lb) > max) return max + 1;
  let prev2 = null, prev = Array.from({ length: lb + 1 }, (_, j) => j), cur = new Array(lb + 1);
  for (let i = 1; i <= la; i++) {
    cur[0] = i; let rowMin = i;
    for (let j = 1; j <= lb; j++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (prev2 && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
      cur[j] = v; if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    [prev2, prev, cur] = [prev, cur, prev2 || new Array(lb + 1)];
  }
  return prev[lb];
}

export function isbn13(raw) {
  const s = String(raw || '').replace(/[\s-]/g, '').toUpperCase();
  if (/^\d{13}$/.test(s)) return s;
  if (/^\d{9}[\dX]$/.test(s)) {
    const b = '978' + s.slice(0, 9);
    let sum = 0;
    for (let i = 0; i < 12; i++) sum += +b[i] * (i % 2 ? 3 : 1);
    return b + ((10 - (sum % 10)) % 10);
  }
  return null;
}
/** digits of an ISBN-shaped query (9-13 digits, optional trailing X, hyphens/spaces/"isbn:" ignored), else null */
export function isbnDigits(raw) {
  const s = String(raw || '').replace(/^isbn(-1[03])?\s*:?\s*/i, '').replace(/[\s-]/g, '').toUpperCase();
  return /^(\d{9,13}|\d{9}X)$/.test(s) ? s : null;
}
export const isbn13Ok = (s) => /^\d{13}$/.test(s) && [...s].reduce((a, c, i) => a + +c * (i % 2 ? 3 : 1), 0) % 10 === 0;
export const isbn10Ok = (s) => /^\d{9}[\dX]$/.test(s) && [...s].reduce((a, c, i) => a + (c === 'X' ? 10 : +c) * (10 - i), 0) % 11 === 0;
export const isbn13Check = (first12) => String((10 - ([...first12].reduce((a, c, i) => a + +c * (i % 2 ? 3 : 1), 0) % 10)) % 10);
export function looksLikeIsbn(raw) {
  const s = String(raw || '').replace(/^isbn(-1[03])?\s*:?\s*/i, '').replace(/[\s-]/g, '');
  return /^(97[89]\d{10}|\d{9}[\dXx])$/.test(s) ? s : null;
}

/** OverDrive cover.  `cov` is the CDN image bucket ("4951-1"); a trailing "!" means the CDN path has the nested
 *  "EE5/06A/A4/" folders (first 3+3+2 hex digits of the id).  See pipeline/merge.py cover_code(). */
export function coverUrl(cov, rid, size = 150) {
  if (!cov || !rid) return null;
  const nested = cov.endsWith('!'), bucket = nested ? cov.slice(0, -1) : cov, id = rid.toUpperCase();
  const dir = nested ? (h => `${h.slice(0, 3)}/${h.slice(3, 6)}/${h.slice(6, 8)}/`)(id.replace(/-/g, '')) : '';
  return `https://img${1 + (rid.charCodeAt(0) % 3)}.od-cdn.com/ImageType-${size}/${bucket}/${dir}{${id}}IMG${size}.JPG`;
}
export const libbyUrl = (key, tid) => `https://libbyapp.com/library/${key}/everything/page-1/${tid}`;
export const overdriveUrl = (site, tid) => `https://${site}.overdrive.com/media/${tid}`;

/** Normalised title for "same book, different edition" tests: drops subtitle, "(Unabridged)", "A Novel", articles, punctuation. */
export function titleKey(t) {
  let s = fold(t).replace(/\(.*?\)|\[.*?\]/g, ' ').split(/\s*(?::|;| - | — )\s*/)[0];
  s = s.replace(/\b(a|an) (novel|memoir|story|thriller|mystery|romance)\b/g, ' ').replace(/\bunabridged\b/g, ' ');
  return (s.match(WORD) || []).join(' ').replace(/^(the|a|an) /, '');
}
