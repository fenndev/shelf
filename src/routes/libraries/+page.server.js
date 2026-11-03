import { libraryStatus } from '#lib/server/libs.js';
import { canAdmin, tokenConfigured, COOKIE } from '#lib/server/auth.js';
export function load(event) {
  event.setHeaders({ 'cache-control': 'no-store' });
  return { ...libraryStatus(), canAdmin: canAdmin(event), hasSession: !!event.cookies.get(COOKIE) && canAdmin(event), tokenConfigured: tokenConfigured() };
}
