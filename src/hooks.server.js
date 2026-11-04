import { requestStore, parseCookie, COOKIE } from '#lib/server/libraries.js';
import { warmFacets } from '#lib/server/search.js';

// The visitor's libraries (cookie shelf_libs, set by the browser) are available to every server function of the request.
export async function handle({ event, resolve }) {
  const mine = parseCookie(event.cookies.get(COOKIE));
  return requestStore.run({ mine }, () => resolve(event));
}

export function handleError({ error }) {
  if (error?.status === 503) return { message: error.message };   // no index yet, or one this version cannot read
  console.error(error);
  return { message: 'Something went wrong.' };
}

// Build the facet columns right after start, and again shortly after the crawler publishes (a no-op while nothing changed),
// so the first visitor after an update doesn't pay for it.
setTimeout(() => warmFacets(), 50);
setInterval(() => warmFacets(), 15000).unref();
