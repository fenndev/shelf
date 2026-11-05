import { requestStore, parseCookie, COOKIE } from '#lib/server/libraries.js';
import { warmFacets } from '#lib/server/search.js';

// The visitor's libraries (cookie shelf_libs, set by the browser) are available to every server function of the request.
export async function handle({ event, resolve }) {
  const mine = parseCookie(event.cookies.get(COOKIE));
  return requestStore.run({ mine }, () => resolve(event));
}

export function handleError({ kind, error }) {
  // SvelteKit 3 calls this for every error: an error() thrown on purpose (kind "app", e.g. 503 no index yet, or one this
  // version cannot read) keeps its status and message; only unexpected ones are logged and hidden.
  if (kind && kind !== 'unknown') return;
  console.error(error);
  return { message: 'Something went wrong.' };
}

// adapter-node awaits SvelteKit init before listening. Pay the synchronous build in this explicit readiness phase,
// rather than a 50-ms timer that can stall requests already in flight. After crawler writes, facets rebuild on demand
// through getCSR/meta.version and the normal search cache invalidation; no background timer starts an unannounced scan.
export function init() {
  const start = performance.now();
  const ready = warmFacets();
  console.info(`[shelf] facet readiness: ${ready ? 'ready' : 'unavailable'} in ${Math.round(performance.now() - start)} ms`);
}
