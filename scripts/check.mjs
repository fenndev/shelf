// `npm run check` — static checks with no extra dependencies:
//   1. every .js file parses (node --check)
//   2. every .svelte file compiles with the Svelte compiler; compiler warnings (a11y, unused CSS, state misuse) fail the check
//   3. the production build exists and is not older than the sources (warning only)
import { readdirSync, statSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { spawnSync } from 'node:child_process';
import { compile, compileModule } from 'svelte/compiler';

const root = new URL('..', import.meta.url).pathname;
const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]);
const files = [...walk(join(root, 'src')), ...walk(join(root, 'scripts'))];
let bad = 0, n = 0;
const fail = (f, m) => { bad++; console.error(`✗ ${relative(root, f)}: ${m}`); };

for (const f of files) {
  if (f.endsWith('.svelte')) {
    n++;
    try {
      const r = compile(readFileSync(f, 'utf8'), { filename: f, generate: 'client' });
      for (const w of r.warnings) fail(f, `${w.code} — ${w.message} (line ${w.start?.line})`);
    } catch (e) { fail(f, e.message); }
  } else if (/\.svelte\.(js|ts)$/.test(f)) {
    n++;
    try { compileModule(readFileSync(f, 'utf8'), { filename: f, generate: 'client' }); } catch (e) { fail(f, e.message); }
  } else if (f.endsWith('.js') || f.endsWith('.mjs')) {
    n++;
    const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' });
    if (r.status) fail(f, r.stderr.split('\n').find((l) => /Error/.test(l)) || 'syntax error');
  }
}
try {
  const built = statSync(join(root, 'build/index.js')).mtimeMs;
  const newest = Math.max(...files.map((f) => statSync(f).mtimeMs));
  if (newest > built) console.warn('! build/ is older than src/ — run `npm run build` (or ./restart.sh build) before smoke-testing');
} catch { console.warn('! no build/ yet — run `npm run build`'); }

console.log(bad ? `\n${bad} problem(s) in ${n} files` : `ok — ${n} files checked`);
process.exit(bad ? 1 : 0);
