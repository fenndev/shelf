import { json } from '@sveltejs/kit';
import { findLibraries } from '#lib/server/libraries.js';
import { rateLimited } from '#lib/server/auth.js';
// Search the national library list by name, city, state or zip code, or near coordinates (lat, lon). Public: it reads the index only.
export function GET(event) {
  if (rateLimited(event, 'find', 120, 60000)) return json({ error: 'rate limited', message: 'Too many lookups; wait a minute.' }, { status: 429 });
  const sp = event.url.searchParams;
  const text = (sp.get('q') || '').slice(0, 120);
  const lat = sp.get('lat'), lon = sp.get('lon');
  return json({ q: text, libraries: findLibraries({ text, lat: lat ? Number(lat) : null, lon: lon ? Number(lon) : null, limit: 25 }) });
}
