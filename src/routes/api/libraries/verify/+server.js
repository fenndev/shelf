import { json } from '@sveltejs/kit';
import { verifyKey } from '$lib/server/libs.js';
export async function GET({ url }) { return json(await verifyKey(url.searchParams.get('key') || '')); }
