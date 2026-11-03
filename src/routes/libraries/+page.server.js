import { libraryStatus } from '#lib/server/libs.js';
import { canAdmin, tokenConfigured } from '#lib/server/auth.js';
export function load(event) {
  event.setHeaders({ 'cache-control': 'no-store' });
  return { ...libraryStatus(), canAdmin: canAdmin(event), tokenConfigured: tokenConfigured() };
}
