import { warmSimilar } from '#lib/server/similar.js';
import { warmFacets } from '#lib/server/search.js';

// Load the similarity index and the facet columns into memory right after start so the first requests aren't cold ones.
setTimeout(() => { warmSimilar(); warmFacets(); }, 50);
