// `npm run unit`: the same-work / same-author rules in src/lib/server/util.js (no server, no DB)
import { sameWork, sameAuthorish, setInitialCounter } from '../src/lib/server/util.js';

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) pass++; else { fail++; console.log(`  ✗ ${name}`); } };
const W = (title, subtitle = null, series_pos = null) => ({ title, subtitle, series_pos });
const same = (a, b) => ok(`same work: ${a.title} | ${b.title}`, sameWork(a, b));
const diff = (a, b) => ok(`different works: ${a.title} | ${b.title}`, !sameWork(a, b));

// F1: CJK volume markers and Roman numerals
diff(W('天龙八部（一）'), W('天龙八部（二）'));
diff(W('三体（上）'), W('三体（下）'));
diff(W('射雕英雄传 第一卷'), W('射雕英雄传 第二卷'));
same(W('天龙八部'), W('天龙八部'));
diff(W('The Stand (I)'), W('The Stand (II)'));
diff(W('Saga: Part II'), W('Saga: Part III'));
same(W('World War II'), W('World War II'));
// existing behaviour kept
diff(W('Kaguya-sama: Love Is War, Volume 2'), W('Kaguya-sama: Love Is War, Volume 3'));
same(W('Frankenstein'), W('Frankenstein', 'Annotated for Scientists'));
same(W('Educated'), W('Educated: A Memoir'));
// F2: a one-sided title tail is another work, unless it describes the same book
diff(W('Condor: The Short Takes'), W('Condor'));
diff(W('Fablehaven: The Complete Series'), W('Fablehaven'));
same(W('Sapiens'), W('Sapiens: A Brief History of Humankind'));
same(W('Flatland: a romance of many dimensions'), W('Flatland'));
same(W('A Little Princess; being the whole story of Sara Crewe now told for the first time'), W('A Little Princess'));
same(W('Frankenstein: Or, the Modern Prometheus'), W('Frankenstein'));
same(W('Sapiens', 'A Brief History of Humankind'), W('Sapiens: A Brief History of Humankind'));

// F4: author variants
const idx = { 'schwab|v': 2, 'hunter|c': 4 };
setInitialCounter((s, i) => idx[s + '|' + i] || 0);
const sameA = (a, b) => ok(`same author: ${a} | ${b}`, sameAuthorish(a, b));
const diffA = (a, b) => ok(`different authors: ${a} | ${b}`, !sameAuthorish(a, b));
sameA('Fanny Burney', 'Frances Burney');
sameA('Bill Bryson', 'William Bryson');
sameA('V. E. Schwab', 'Victoria Schwab');
diffA('C. C. Hunter', 'Cari Hunter');
diffA('Mandy Smith', 'Michael Smith');
sameA('Mary W. Shelley', 'Mary Shelly');
sameA('T. J. Klune', 'TJ Klune');

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
