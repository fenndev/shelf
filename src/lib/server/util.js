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
 *  "EE5/06A/A4/" folders (first 3+3+2 hex digits of the id).  See shelf-crawler internal/text CoverCode(). */
export function coverUrl(cov, rid, size = 150) {
  if (!cov || !rid) return null;
  const nested = cov.endsWith('!'), bucket = nested ? cov.slice(0, -1) : cov, id = rid.toUpperCase();
  const dir = nested ? (h => `${h.slice(0, 3)}/${h.slice(3, 6)}/${h.slice(6, 8)}/`)(id.replace(/-/g, '')) : '';
  return `https://img${1 + (rid.charCodeAt(0) % 3)}.od-cdn.com/ImageType-${size}/${bucket}/${dir}{${id}}IMG${size}.JPG`;
}
/** app cover URL; `?v=` changes when the book id is reused for another book after a rebuild (the files are keyed by reserve id) */
export const coverPath = (id, rid, small = true) => `/covers/${id}${small ? '-s' : ''}.webp${rid ? '?v=' + rid.slice(0, 8).toLowerCase() : ''}`;
export const libbyUrl = (key, tid) => `https://libbyapp.com/library/${key}/everything/page-1/${tid}`;
export const overdriveUrl = (site, tid) => `https://${site}.overdrive.com/media/${tid}`;

/** Normalised title for "same book, different edition" tests: drops subtitle, "(Unabridged)", "A Novel", articles, punctuation. */
export function titleKey(t) {
  let s = fold(t).replace(/\(.*?\)|\[.*?\]/g, ' ').split(/\s*(?::|;| - | — )\s*/)[0];
  s = s.replace(/\b(a|an) (novel|memoir|story|thriller|mystery|romance)\b/g, ' ').replace(/\bunabridged\b/g, ' ');
  return (s.match(WORD) || []).join(' ').replace(/^(the|a|an) /, '');
}

/** another edition of the seed under a slightly different title (Hobbit / Hobbitus Ille): a >=5-letter title word within 2 edits of one of
 *  the seed's words, sharing its first 4 letters, while not being the same word */
export function nearTwin(seedWords, title) {
  for (const w of title) for (const t of seedWords) {
    if (w === t || w.length < 5 || t.length < 5 || w.slice(0, 4) !== t.slice(0, 4)) continue;
    if (Math.abs(w.length - t.length) <= 3 && (w.startsWith(t) || t.startsWith(w) || editLe2(w, t))) return true;
  }
  return false;
}
function editLe2(a, b) {
  if (Math.abs(a.length - b.length) > 2) return false;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]; let m = i;
    for (let j = 1; j <= b.length; j++) { const v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); cur.push(v); if (v < m) m = v; }
    if (m > 2) return false; prev = cur;
  }
  return prev[b.length] <= 2;
}
export const tw = (t) => (t || '').toLowerCase().replace(/['’]/g, '').split(/[^\p{L}\p{N}]+/u).filter((x) => x.length > 1);


/** Same person written two ways ("Mary W. Shelley" ~ "Mary Shelly", "L.M. Montgomery" ~ "Lucy Maud Montgomery"): the first names must agree
 *  (equal, or an initial matching the other's first letter; then both sides need the same number of given names, so "C. C. Hunter" is not
 *  "Cari Hunter") and the surnames must be equal or within one typo (5+ letters). "Mandy Smith" / "Michael Smith" are different people. */
export function sameAuthorish(a, b) {
  if (sameAuthor1(a, b)) return true;
  const alt = (x) => (/\([^)]+\)/.test(x || '') ? x.replace(/^.*\(([^)]*)\)\s*/, '$1 ') : null);   // "L. M. (Lucy Maud) Montgomery" -> "Lucy Maud Montgomery"
  const [ax, bx] = [alt(a), alt(b)];
  return (ax != null && sameAuthor1(ax, b)) || (bx != null && sameAuthor1(a, bx));
}
/** given-name variants of one person (Fanny Burney = Frances Burney) */
const NICK = [['frances', 'fanny', 'francesca'], ['william', 'bill', 'will', 'billy'], ['robert', 'bob', 'rob', 'bobby'], ['richard', 'dick', 'rick'],
  ['elizabeth', 'liz', 'beth', 'betty', 'eliza', 'lizzie', 'betsy'], ['katherine', 'catherine', 'kate', 'katie', 'kathy', 'kathryn'],
  ['margaret', 'peggy', 'maggie', 'meg', 'margo'], ['james', 'jim', 'jimmy', 'jamie'], ['edward', 'ted', 'ned', 'eddie'], ['anthony', 'tony'],
  ['john', 'jack', 'johnny'], ['henry', 'harry', 'hank'], ['mary', 'molly', 'polly', 'mae'], ['sarah', 'sally', 'sara'], ['charles', 'chuck', 'charlie'],
  ['alexander', 'alex', 'sandy'], ['christopher', 'chris'], ['nicholas', 'nick'], ['patricia', 'pat', 'patty', 'trish'], ['susan', 'sue', 'suzy'],
  ['victoria', 'vicky', 'tori'], ['jennifer', 'jen', 'jenny'], ['rebecca', 'becky'], ['deborah', 'debbie', 'deb'], ['theodore', 'teddy', 'theo'],
  ['ann', 'anne', 'anna', 'nancy', 'annie'], ['helen', 'nell', 'nellie'], ['eleanor', 'nora', 'ellie'], ['lawrence', 'larry'], ['gerald', 'jerry']];
const NICK_OF = new Map(NICK.flatMap((g, i) => g.map((n) => [n, i])));
/** how many authors in the index share a surname and a first initial (set from search.js; util.js stays DB-free) */
let initialCount = () => 99;
export function setInitialCounter(fn) { initialCount = fn; }

function sameAuthor1(a, b) {
  a = (a || '').toLowerCase().trim(); b = (b || '').toLowerCase().trim();
  if (a === b) return true;
  if (!a || !b) return false;
  const nm = (x) => fold(x).replace(/ø/g, 'o').replace(/æ/g, 'ae').replace(/[^a-z ]+/g, ' ').split(/\s+/).filter(Boolean);
  const pa = nm(a), pb = nm(b);
  if (pa.length < 2 || pb.length < 2) return false;
  const sa = pa.pop(), sb = pb.pop();
  if (sa !== sb && !(sa.length >= 5 && sb.length >= 5 && dl(sa, sb, 1) <= 1)) return false;
  const [fa, fb] = [pa[0], pb[0]];
  // the same first name: equal, a typo or spelling variant (Frances/Francis, Jacob/Jakob), or a short form (Josh/Joshua) -- NOT Mandy/Michael, Skye/Susan, Roy/Richard
  if (fa === fb || (fa.length >= 5 && fb.length >= 5 && dl(fa, fb, 1) <= 1) || (Math.min(fa.length, fb.length) >= 3 && (fa.startsWith(fb) || fb.startsWith(fa)))) return true;
  if (NICK_OF.has(fa) && NICK_OF.get(fa) === NICK_OF.get(fb)) return true;            // Fanny / Frances Burney
  const lead = (p) => { let i = 0; while (i < p.length && p[i].length === 1) i++; return i >= 2 ? p.slice(0, i).join('') : null; };
  if ((fa.length <= 3 && lead(pb) === fa) || (fb.length <= 3 && lead(pa) === fb)) return true;      // "T. J. Klune" / "TJ Klune"
  if (fa.length === 1 || fb.length === 1) {                         // an initial standing for the other's first name
    if (fa[0] !== fb[0]) return false;
    if (pa.length === pb.length) return pa.every((x, i) => x[0] === pb[i][0]);
    // "V. E. Schwab" / "Victoria Schwab": a different number of given names is only trusted when these are the only two
    // spellings with that surname and initial in the index ("C. C. Hunter" / "Cari Hunter" sit among other C. Hunters)
    const ini = pa.every((x) => x.length === 1) ? pa : pb.every((x) => x.length === 1) ? pb : null;
    return !!ini && sa === sb && sa.length >= 4 && initialCount(sa, fa[0]) <= 2;
  }
  return false;
}

/* --- "is this the same work?" for collapsing editions.  titleKey drops the subtitle, which is right for "Educated: A Memoir" but wrong for
 *     "Kaguya-sama: Love Is War, Volume 2" (28 volumes would become one card). Two rows with the same titleKey are one work unless they
 *     have different series positions, different volume numbers, or different (non-boilerplate) subtitles. */
const NUMWORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, uno: 1, dos: 2, tres: 3, un: 1, deux: 2, trois: 3 };
const SUB_NOISE = new Set(('a an the and or of in to for with from by edition editions unabridged abridged annotated illustrated complete text novel memoir story stories anniversary collectors collector original revised classic classics special deluxe paperback hardcover large print library audiobook ebook new updated expanded movie tie book books volume vol volumen tome tomo part number no band issue teil heft numero light manga graphic omnibus').split(' '));
const CJK = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10, 上: 1, 中: 2, 下: 3 };
const cjkNum = (s) => { if (!s.includes('十')) return CJK[s]; const [t, o] = s.split('十'); return (t ? CJK[t] : 1) * 10 + (o ? CJK[o] : 0); };
const ROMAN = 'm{0,3}(?:cm|cd|d?c{0,3})(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,3})';
const romanNum = (s) => { const v = { i: 1, v: 5, x: 10, l: 50, c: 100, d: 500, m: 1000 }; let n = 0; for (let i = 0; i < s.length; i++) n += v[s[i]] < (v[s[i + 1]] || 0) ? -v[s[i]] : v[s[i]]; return n; };
function volNums(t) {
  const raw = fold(t);
  const f = raw.replace(/[【】「」『』〈〉《》]/g, ' ').replace(/\b\d+\s*(?:st|nd|rd|th)\b/g, ' ').replace(/\(.*?\)|\[.*?\]/g, (m) => ' ' + m.slice(1, -1) + ' ');   // "50th Anniversary" is not a volume   // numbers inside brackets count too: "(Dioses y monstruos 3.1)"
  const out = new Set();
  for (const m of f.matchAll(/\d+(?:\.\d+)?/g)) { const n = parseFloat(m[0]); if (n < 1000) out.add(n); }
  for (const m of f.matchAll(/\b(?:vol(?:ume|umen|\.)?|book|part|tome|tomo|no\.?|#)\s*(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|uno|dos|tres|un|deux|trois)\b/g)) out.add(NUMWORDS[m[1]]);
  // CJK volume markers: 第三卷 / 卷三 / 上册 / a bracketed or space-separated 上 中 下 一…十 ("天龙八部（一）" — 八 inside the word is not one)
  for (const m of f.matchAll(/第([一二三四五六七八九十]{1,3})[卷册冊部集巻篇回辑輯]/g)) out.add(cjkNum(m[1]));
  for (const m of f.matchAll(/[卷巻]([一二三四五六七八九十]{1,3})/g)) out.add(cjkNum(m[1]));
  for (const m of f.matchAll(/([上中下])[册冊卷巻部集]/g)) out.add(CJK[m[1]]);
  for (const m of f.matchAll(/(?:^|[\s,，.:：])([上中下]|[一二三四五六七八九十]{1,3})(?=[\s,，.:：]|$)/g)) out.add(cjkNum(m[1]));
  // Roman numerals in brackets, after Part / Book / Volume, or ending the title after a comma or colon: "(II)", "Part IV", "Saga, III"
  const R = new RegExp(`[(\\[]\\s*(${ROMAN})\\s*[)\\]]|\\b(?:vol(?:ume|umen|\\.)?|book|part|tome|tomo|band|libro|livre|teil)\\s+(${ROMAN})\\b|[,:]\\s*(${ROMAN})\\s*$`, 'g');
  for (const m of raw.matchAll(R)) { const r = m[1] || m[2] || m[3]; if (r) out.add(romanNum(r)); }
  return out;
}
const tokset = (s) => new Set((s.match(WORD) || []).filter((w) => !SUB_NOISE.has(w) && !/^\d+$/.test(w)));
function tailTokens(t) { const full = fold(t).replace(/\(.*?\)|\[.*?\]/g, ' '); const i = full.search(/\s*(?::|;| - | — )\s*/); return tokset(i >= 0 ? full.slice(i) : ''); }
function subTokens(r) { return new Set([...tailTokens(r.title), ...tokset(fold(r.subtitle || '').replace(/\(.*?\)|\[.*?\]/g, ' '))]); }
const disjoint = (x, y) => x.size && y.size && [...x].filter((w) => y.has(w)).length / Math.min(x.size, y.size) <= 0.5;
const sameSet = (x, y) => x.size === y.size && [...x].every((v) => y.has(v));
export function sameWork(a, b) {
  if (titleKey(a.title) !== titleKey(b.title)) return false;
  if (a.series_pos != null && b.series_pos != null && a.series_pos !== b.series_pos) return false;
  const na = volNums(a.title), nb = volNums(b.title);
  if (na.size && nb.size && !sameSet(na, nb)) return false;
  if (!na.size !== !nb.size && (na.size ? volNums(a.title.replace(/\(.*?\)|\[.*?\]/g, ' ')) : volNums(b.title.replace(/\(.*?\)|\[.*?\]/g, ' '))).size) return false;   // "Garfield: Full Course, Volume 4" is not the plain "Garfield"
  const flat = (t) => (fold(t).replace(/\(.*?\)|\[.*?\]/g, ' ').match(WORD) || []).join(' ');
  if (flat(a.title) === flat(b.title)) return true;     // the very same title: editions that only carry different subtitle metadata ("Frankenstein" / "Frankenstein: Annotated…") are one work
  if (disjoint(tailTokens(a.title), tailTokens(b.title))) return false;     // "Microbites: Gladiators" / "Microbites: Dinosaurs"
  // only one TITLE carries a ": tail" ("Batman: Year One" vs "Batman"): a different work, unless the other edition has the same words in
  // its subtitle field ("Sapiens" + subtitle "A Brief History…"), or the tail is an alternative title or a description (below)
  { const ta = tailTokens(a.title), tb = tailTokens(b.title);
    if (!ta.size !== !tb.size) {
      const [tail, owner, other] = ta.size ? [ta, a, b] : [tb, b, a];
      const rawTail = fold(owner.title).replace(/^[^:;—]*(?::|;| - | — )\s*/, '');
      const os = tokset(fold(other.subtitle || '').replace(/\(.*?\)|\[.*?\]/g, ' '));
      const shared = [...tail].filter((w) => os.has(w)).length;
      // a tail that describes the book ("a romance of many dimensions", "being the whole story of…") is still that book
      if (!/^(or|a|an|being)\b/.test(rawTail) && shared / tail.size < 0.5) return false;
    } }
  const sa = subTokens(a), sb = subTokens(b);
  if (sa.size && sb.size) {
    const common = [...sa].filter((w) => sb.has(w)).length;
    if (common / Math.min(sa.size, sb.size) <= 0.5) return false;   // "Star Wars: Thrawn" / "Star Wars: Heir to the Empire"
  }
  return true;
}
/** group rows into works: same group key, then sameWork against EVERY member of a cluster (so an unnumbered base title cannot glue issues 1..4 together). Returns arrays of rows (input order kept). */
export function clusterWorks(rows, groupKey, same = sameWork) {
  const groups = new Map(), out = [];
  for (const r of rows) {
    const k = groupKey(r);
    let list = groups.get(k);
    if (!list) groups.set(k, (list = []));
    const c = list.find((cl) => cl.every((m) => same(m, r)));
    if (c) c.push(r); else { const cl = [r]; list.push(cl); out.push(cl); }
  }
  return out;
}

/* --- the same book under a slightly different title at the same series position (Hobbit / Hobbitus Ille, "Journey to the Centre of the Earth",
 *     "Nick and Tesla's X" / "Nick and Tesla and the X", or a bundle that contains it).  Deliberately narrow: distinct books that merely share a
 *     series name ("National Geographic Kids Readers, Level 1") must NOT match, so every content word of the shorter title has to be found in
 *     the other (exactly or within a typo / inflection) and at most one extra word may remain. */
const STOP = new Set(['the', 'a', 'an', 'and', 'of', 'or', 'to', 'in', 'on', 'for', 'with', 'by', 'at', 'mr', 'mrs', 'ms', 'dr', 'vol', 'volume', 'book', 'part', 'no']);
export const isBundle = (t) => /\b(box(ed)? ?set|bundle|collection|omnibus|\d+[- ]books?\b|books? \d+\s*[-–&]\s*\d+|\d+[- ]pack|series|trilogy|saga)\b/i.test(t || '');
export const isCombo = (t) => isBundle(t) || /\s\/\s/.test(t || '');      // bundle, omnibus or double / bilingual title: the single book is the better card
const content = (t) => tw(fold(t).replace(/\(.*?\)|\[.*?\]/g, ' ')).map((w) => w.replace(/s$/, '')).filter((w) => w.length > 1 && !STOP.has(w));
const wordMatch = (w, t) => w === t || (w.length >= 5 && t.length >= 5 && w.slice(0, 4) === t.slice(0, 4) && Math.abs(w.length - t.length) <= 3 && (w.startsWith(t) || t.startsWith(w) || editLe2(w, t)));
export function sameTitleLoose(a, b) {
  for (const [x, y] of [[a, b], [b, a]]) {        // bilingual / double titles: "Mystery Ranch / El rancho del misterio", "Dragonflight / Dragonquest"
    const halves = (y.title || '').split(/\s+\/\s+/);
    if (halves.length > 1 && halves.some((h) => sameTitleLoose1(x, { ...y, title: h }))) return true;
  }
  return sameTitleLoose1(a, b);
}
function sameTitleLoose1(a, b) {
  const na = volNums(a.title), nb = volNums(b.title);
  if (na.size && nb.size && !sameSet(na, nb)) return false;
  if (isBundle(a.title) || isBundle(b.title)) return true;
  let x = content(a.title), y = content(b.title);
  if (x.length > y.length) [x, y] = [y, x];
  if (!x.length) return false;
  const used = new Set();
  for (const w of x) { const j = y.findIndex((t, i) => !used.has(i) && wordMatch(w, t)); if (j < 0) return false; used.add(j); }
  return y.length - x.length <= 1;
}
