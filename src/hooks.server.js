import { warmSimilar } from '#lib/server/similar.js';
import { warmFacets } from '#lib/server/search.js';
import { request, parseMine, parseFormats, COOKIE, FMT_COOKIE } from '#lib/server/db.js';

// Load the similarity index and the facet columns into memory right after start so the first requests aren't cold ones.
setTimeout(() => { warmSimilar(); warmFacets(); }, 50);

// A re-crawl runs in a separate process and bumps SQLite's data_version. Re-warm shortly afterwards (a no-op while nothing changed)
// so the first visitor after a library update doesn't pay the 1-2 s rebuild of the in-memory facet columns.
setInterval(() => { warmFacets(); }, 15000).unref();

/** Each visitor's own libraries live in a cookie; everything below reads them through `request` (see db.js). */
export function handle({ event, resolve }) {
  const mine = parseMine(event.cookies.get(COOKIE)), fmts = parseFormats(event.cookies.get(FMT_COOKIE));
  return request.run({ mine, fmts }, () => resolve(event));
}
