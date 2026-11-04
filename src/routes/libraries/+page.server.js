import { libraryStatus } from '#lib/server/libs.js';
import { mineSummaries } from '#lib/server/libraries.js';
import { canAdmin, tokenConfigured, COOKIE } from '#lib/server/auth.js';
import { adminConfigured } from '#lib/server/crawler.js';
export async function load(event) {
  event.setHeaders({ 'cache-control': 'no-store' });
  const admin = canAdmin(event);
  return { ...(await libraryStatus(admin)), mine: mineSummaries(), canAdmin: admin, hasSession: !!event.cookies.get(COOKIE) && admin,
    tokenConfigured: tokenConfigured(), crawlerAdmin: adminConfigured() };
}
