import { json } from '@sveltejs/kit';
import { suggest } from '$lib/server/search.js';
export function GET({ url }) { return json(suggest(url.searchParams.get('q') || '')); }
