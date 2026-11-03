import { json } from '@sveltejs/kit';
import { liveAvailability } from '$lib/server/libs.js';
export async function GET({ params }) { return json(await liveAvailability(Number(params.id))); }
