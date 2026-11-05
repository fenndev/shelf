import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Prefer the shared contract when the two repos are checked out side by side.
// The small fallback keeps this suite usable in a standalone Shelf checkout.
const contract = new URL('../../shelf-crawler/schema.sql', import.meta.url);
const fallback = `
CREATE TABLE meta(k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE library(
  id INTEGER PRIMARY KEY, slug TEXT UNIQUE, key TEXT, name TEXT, norm TEXT,
  kind TEXT, parent_id INTEGER, state TEXT, city TEXT, zip TEXT, lat REAL, lon REAL,
  indexed INTEGER, n_works INTEGER, crawled_at TEXT, avail_at TEXT, home TEXT);
CREATE TABLE work(id INTEGER PRIMARY KEY, edition_id INTEGER NOT NULL, title TEXT NOT NULL, family_id INTEGER NOT NULL, lang TEXT, fmt_mask INTEGER DEFAULT 0);
CREATE TABLE subject(id INTEGER PRIMARY KEY, name TEXT, n INTEGER);
CREATE TABLE tag(id INTEGER PRIMARY KEY, type TEXT, name TEXT, norm TEXT, n INTEGER);
CREATE TABLE work_subject(work_id INTEGER, subject_id INTEGER, PRIMARY KEY(work_id,subject_id));
CREATE TABLE work_tag(work_id INTEGER, tag_id INTEGER, PRIMARY KEY(work_id,tag_id));
CREATE TABLE holding(
  work_id INTEGER, lib_id INTEGER, edition_id INTEGER NOT NULL, owned INTEGER,
  avail INTEGER, always INTEGER, PRIMARY KEY(work_id, lib_id));
`;
const dir = mkdtempSync(join(tmpdir(), 'shelf-unit-'));
const file = join(dir, 'books.db');
let fixture, reader;
let passed = 0, failed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log(`ok — ${name}`); }
  catch (err) { failed++; console.error(`FAIL — ${name}\n${err.stack}`); }
}

try {
  fixture = new Database(file);
  fixture.exec(existsSync(contract) ? readFileSync(contract, 'utf8') : fallback);
  fixture.prepare('INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)').run('schema_version', '2.1');
  fixture.prepare('INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)').run('version', 'unit-fixture');
  fixture.prepare('INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)').run('built_at', 'gen-1');
  fixture.exec(`INSERT INTO library(id,slug,key,name,norm,kind,parent_id,state,city,zip,lat,lon,indexed,n_works) VALUES
    (1,'cedar','cedar','Cedar Regional Consortium','cedar regional consortium','consortium',NULL,'WA',NULL,NULL,NULL,NULL,1,1),
    (2,'kelso','cedar#2','Cedar Kelso Library','cedar kelso library','public',1,'WA','Kelso','98626',46.14,-122.91,0,0),
    (3,'longview','cedar#3','Cedar Longview Library','cedar longview library','public',1,'WA','Longview','98632',46.14,-122.94,0,0),
    (4,'independent','independent','Cedar Independent Library','cedar independent library','public',NULL,'WA','Westview','98625',46.20,-123.00,1,1),
    (5,'unindexed','unindexed','Cedar Unindexed Library','cedar unindexed library','public',NULL,'WA','Kelso','98626',46.14,-122.91,0,0);
    INSERT INTO work(id,edition_id,title,family_id) VALUES (10,10,'Shared Book',10),(20,20,'Member Book',20),(30,30,'Independent Book',30);
    INSERT INTO holding(work_id,lib_id,edition_id,owned,avail,always) VALUES
      (10,1,10,4,2,0),(20,2,20,2,0,0),(30,4,30,0,0,1);`);
  fixture.close(); fixture = null;
  process.env.EBOOKS_DB = file;
  const lib = await import('../src/lib/server/libraries.js');
  reader = await import('../src/lib/server/db.js');
  const mine = (slugs, fn) => lib.requestStore.run({ mine: slugs }, fn);

  check('facet initialization runs in the awaited init hook, never on an HTTP-serving timer', () => {
    // Isolate the real hooks module's lifecycle from SQLite/search details. VM modules are built into Node 20+.
    const child = spawnSync(process.execPath, ['--experimental-vm-modules', '--input-type=module', '-e', `
      import assert from 'node:assert/strict';
      import { readFileSync } from 'node:fs';
      import { SourceTextModule, SyntheticModule, createContext } from 'node:vm';
      let calls = 0, available = true;
      const logs = [];
      const context = createContext({ performance, console: { info: (m) => logs.push(m) },
        setTimeout: () => { throw Error('unexpected background prewarm timer'); },
        setInterval: () => { throw Error('unexpected background prewarm interval'); } });
      const hooks = new SourceTextModule(readFileSync(process.argv[1], 'utf8'), { context });
      await hooks.link((name) => {
        if (name.endsWith('/search.js')) return new SyntheticModule(['warmFacets'], function () {
          this.setExport('warmFacets', () => { calls++; return available; });
        }, { context });
        if (name.endsWith('/libraries.js')) return new SyntheticModule(['requestStore','parseCookie','COOKIE'], function () {
          this.setExport('requestStore', { run: (_store, fn) => fn() });
          this.setExport('parseCookie', () => []); this.setExport('COOKIE', 'shelf_libs');
        }, { context });
        throw Error('unexpected hooks import ' + name);
      });
      await hooks.evaluate();
      assert.equal(calls, 0, 'module import must not schedule late work');
      await hooks.namespace.init();
      assert.equal(calls, 1, 'readiness must include prewarming');
      assert.match(logs[0], /facet readiness: ready in [0-9]+ ms/);
      available = false;
      await hooks.namespace.init();
      assert.match(logs[1], /facet readiness: unavailable in [0-9]+ ms/);
      assert.equal(await hooks.namespace.handle({ event: { cookies: { get: () => '' } }, resolve: () => 'served' }), 'served');
      assert.equal(calls, 2, 'ordinary requests must not restart prewarming');
    `, fileURLToPath(new URL('../src/hooks.server.js', import.meta.url))], { encoding: 'utf8' });
    assert.equal(child.status, 0, child.stderr || child.stdout);
  });
  const { getCSR, tally } = await import('../src/lib/server/csr.js');
  check('exact facet columns are reused within one index generation', () => {
    fixture = new Database(file);
    fixture.exec(`UPDATE work SET lang='en', fmt_mask=1;
      INSERT INTO subject(id,name,n) VALUES(1,'Fantasy',2),(2,'History',1);
      INSERT INTO tag(id,type,name,norm,n) VALUES(1,'audience','General','general',5);
      INSERT INTO work_subject VALUES(10,1),(20,1),(30,2);
      INSERT INTO work_tag(work_id,tag_id) VALUES(10,1),(20,1);`);
    const first = getCSR();
    assert.equal(getCSR(), first);
    assert.deepEqual([...tally(first.subj, [10,20,30], first.maxS)], [0,2,1]);
    assert.deepEqual([...tally(first.tag, [10,20,30], first.maxT)], [0,2]);
    assert.equal(first.langs[first.lang[20]], 'en');
    assert.equal(first.fmt[20], 1);
  });
  check('an availability-only write (new meta.version, same generation) keeps the facet columns', () => {
    const before = getCSR();
    fixture.prepare("UPDATE meta SET v=? WHERE k='version'").run('unit-fixture-live');
    assert.equal(getCSR(), before);
  });
  check('facet counts and per-work columns rebuild exactly for a new index generation', () => {
    const old = getCSR();
    fixture.transaction(() => {
      fixture.exec(`DELETE FROM work_subject WHERE work_id=20;
        INSERT INTO work_subject VALUES(20,2);
        DELETE FROM work_tag WHERE work_id=20;
        UPDATE work SET lang='fr', fmt_mask=2 WHERE id=20;
        INSERT INTO work(id,edition_id,title,family_id,lang,fmt_mask) VALUES(40,40,'New Book',40,'fr',2);
        INSERT INTO work_subject VALUES(40,2);
        INSERT INTO work_tag(work_id,tag_id) VALUES(40,1);`);
      fixture.prepare("UPDATE meta SET v=? WHERE k='version'").run('unit-fixture-2');
      fixture.prepare("UPDATE meta SET v=? WHERE k='built_at'").run('gen-2');
    })();
    const next = getCSR();
    assert.notEqual(next, old);
    assert.equal(next.v, 'gen-2');
    assert.equal(next.maxBook, 40);
    const ids = [10,20,30,40];
    const subjects = tally(next.subj, ids, next.maxS), tags = tally(next.tag, ids, next.maxT);
    for (const row of fixture.prepare('SELECT subject_id id,count(*) n FROM work_subject GROUP BY subject_id').all()) assert.equal(subjects[row.id], row.n);
    for (const row of fixture.prepare('SELECT tag_id id,count(*) n FROM work_tag GROUP BY tag_id').all()) assert.equal(tags[row.id], row.n);
    assert.deepEqual([...subjects], [0,1,3]);
    assert.deepEqual([...tags], [0,2]);
    assert.equal(next.langs[next.lang[20]], 'fr');
    assert.equal(next.fmt[20], 2);
    assert.equal(next.have[40], 1);
    assert.equal(getCSR(), next);
    fixture.close(); fixture = null;
  });
  check('cookie accepts valid slugs and trims whitespace', () => {
    assert.deepEqual(lib.parseCookie(' kelso ,cedar-branch,independent'), ['kelso', 'cedar-branch', 'independent']);
  });
  check('cookie drops junk and overlong slugs', () => {
    assert.deepEqual(lib.parseCookie(`kelso,<script>,../cedar,UPPER,a_b,${'x'.repeat(81)},longview`), ['kelso', 'longview']);
  });
  check('missing cookie is empty', () => assert.deepEqual(lib.parseCookie(), []));
  check('cookie keeps only the first 20 valid slugs', () => {
    assert.deepEqual(lib.parseCookie(Array.from({ length: 25 }, (_, i) => `lib-${i}`).join(',')),
      Array.from({ length: 20 }, (_, i) => `lib-${i}`));
  });
  check('member ancestry is member then consortium', () => {
    assert.deepEqual(lib.ancestry(lib.libBySlug('kelso')).map((l) => l.id), [2, 1]);
  });
  check('independent ancestry contains only itself', () => {
    assert.deepEqual(lib.ancestry(lib.libBySlug('independent')).map((l) => l.id), [4]);
  });
  check('collections includes inherited holdings and deduplicates ancestors', () => {
    assert.deepEqual(lib.collections(['kelso', 'longview', 'kelso', 'missing']), [2, 1, 3]);
  });
  check('mineSlugs ignores unknown slugs and duplicates', () => mine(['kelso', 'missing', 'kelso', 'independent'], () => {
    assert.deepEqual(lib.mineSlugs(), ['kelso', 'independent']);
  }));
  check('request context does not leak to the next visitor', () => {
    assert.deepEqual(lib.mineSlugs(), []);
    mine(['longview'], () => assert.deepEqual(lib.mineSlugs(), ['longview']));
    assert.deepEqual(lib.mineSlugs(), []);
  });
  check('member chip lends a consortium-only work with availability', () => mine(['kelso'], () => {
    assert.deepEqual(lib.chipsFor([10]).get(10), [
      { slug: 'kelso', name: 'Cedar Kelso Library', avail: true, mine: true }
    ]);
  }));
  check('member-only holding does not lend to a sibling', () => mine(['longview'], () => {
    assert.deepEqual(lib.chipsFor([20]).get(20), []);
  }));
  check('unavailable holding still has a library chip', () => mine(['kelso'], () => {
    assert.equal(lib.chipsFor([20]).get(20)[0].avail, false);
  }));
  check('always-available holding is available even with zero copies', () => mine(['independent'], () => {
    assert.equal(lib.chipsFor([30]).get(30)[0].avail, true);
  }));
  check('explicit selection adds a non-mine chip', () => mine(['longview'], () => {
    assert.deepEqual(lib.chipsFor([20], ['kelso']).get(20), [
      { slug: 'kelso', name: 'Cedar Kelso Library', avail: false, mine: false }
    ]);
  }));
  check('empty card list needs no holdings', () => assert.equal(lib.chipsFor([]).size, 0));
  check('library search finds a member by name and reports inherited lending', () => mine(['kelso'], () => {
    const found = lib.findLibraries({ text: 'Cedar Kelso' });
    assert.equal(found[0].slug, 'kelso');
    assert.equal(found[0].via, 'Cedar Regional Consortium');
    assert.equal(found[0].borrows, true);
    assert.equal(found[0].mine, true);
  }));
  check('zip search returns lending libraries nearest first with miles', () => {
    const found = lib.findLibraries({ text: '98626' });
    assert.deepEqual(found.map((l) => l.slug), ['kelso', 'longview', 'independent', 'unindexed']);
    assert.equal(found[0].miles, 0);
    assert.ok(found[1].miles > 0 && found[1].miles < found[2].miles);
    assert.equal(found.at(-1).borrows, false);
  });
  check('coordinate search uses the nearest lending member', () => {
    const found = lib.findLibraries({ lat: 46.14, lon: -122.94 });
    assert.equal(found[0].slug, 'longview');
    assert.equal(found[0].miles, 0);
  });
  check('text search ranks libraries that can lend before unindexed ones', () => {
    const found = lib.findLibraries({ text: 'Cedar' });
    assert.equal(found.length, 5);
    assert.ok(found.slice(0, -1).every((l) => l.borrows));
    assert.equal(found.at(-1).slug, 'unindexed');
  });
  check('nonsense library name has no results', () => assert.deepEqual(lib.findLibraries({ text: 'zxqvnonexistent' }), []));
  check('unknown zip has no results', () => assert.deepEqual(lib.findLibraries({ text: '00000' }), []));
  check('coordinates outside the search radius have no results', () => {
    assert.deepEqual(lib.findLibraries({ lat: 0, lon: 0 }), []);
  });
  check('library search honors the result limit', () => assert.equal(lib.findLibraries({ text: 'Cedar', limit: 2 }).length, 2));
} finally {
  fixture?.close();
  reader?.db().close();
  rmSync(dir, { recursive: true, force: true });
}
console.log(`${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
