import { libraryStatus } from '$lib/server/libs.js';
export function load({ setHeaders }) { setHeaders({ 'cache-control': 'no-store' }); return libraryStatus(); }
