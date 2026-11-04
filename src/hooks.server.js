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

// Build the facet columns right after start, and again shortly after the crawler publishes (a no-op while nothing changed),
// so the first visitor after an update doesn't pay for it.
setTimeout(() => warmFacets(), 50);
setInterval(() => warmFacets(), 15000).unref();
