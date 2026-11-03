import { warmSimilar } from '$lib/server/similar.js';

// Load the similarity index into memory right after start so the first "similar to" request isn't a cold one.
setTimeout(() => warmSimilar(), 50);
