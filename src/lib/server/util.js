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
export function looksLikeIsbn(raw) {
  const s = String(raw || '').replace(/^isbn(-1[03])?\s*:?\s*/i, '').replace(/[\s-]/g, '');
  return /^(97[89]\d{10}|\d{9}[\dXx])$/.test(s) ? s : null;
}

export function coverUrl(cov, rid, size = 150) {
  if (!cov || !rid) return null;
  return `https://img${1 + (rid.charCodeAt(0) % 3)}.od-cdn.com/ImageType-${size}/${cov}/{${rid.toUpperCase()}}IMG${size}.JPG`;
}
export const libbyUrl = (key, tid) => `https://libbyapp.com/library/${key}/everything/page-1/${tid}`;
export const overdriveUrl = (site, tid) => `https://${site}.overdrive.com/media/${tid}`;
