import { warmSimilar } from '#lib/server/similar.js';
import { warmFacets } from '#lib/server/search.js';

// Load the similarity index and the facet columns into memory right after start so the first requests aren't cold ones.
setTimeout(() => { warmSimilar(); warmFacets(); }, 50);

// A refresh/add runs in a separate worker process and bumps SQLite's data_version. Re-warm shortly afterwards (a no-op while nothing changed)
// so the first visitor after a library update doesn't pay the 1-2 s rebuild of the in-memory facet columns.
setInterval(() => { warmFacets(); }, 15000).unref();
