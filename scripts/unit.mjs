import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';

// Prefer the shared contract when the two repos are checked out side by side.
// The small fallback keeps this suite usable in a standalone Shelf checkout.
const contract = new URL('../../shelf-crawler/schema.sql', import.meta.url);
const fallback = `
CREATE TABLE meta(k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE library(
  id INTEGER PRIMARY KEY, slug TEXT UNIQUE, key TEXT, name TEXT, norm TEXT,
  kind TEXT, parent_id INTEGER, state TEXT, city TEXT, zip TEXT, lat REAL, lon REAL,
  indexed INTEGER, n_works INTEGER, crawled_at TEXT, avail_at TEXT, home TEXT);
CREATE TABLE work(id INTEGER PRIMARY KEY, edition_id INTEGER NOT NULL, title TEXT NOT NULL, family_id INTEGER NOT NULL);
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
