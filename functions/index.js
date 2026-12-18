// The home page, with the application bar while the season is open (./_apply-bar.js).
// On admin.sunshineonaranneyday.com, / serves the Admin CMS unless ?admin-preview is set
// (which frames the real public homepage inside Admin Preview).
import { applyBarMiddleware } from './_apply-bar.js';
import { isAdminHost, serveAdminAsset } from './_admin-host.js';

export async function onRequest(context) {
  const url = new URL(context.request.url);
  if (isAdminHost(url) && !url.searchParams.has('admin-preview')) {
    return serveAdminAsset(context, '/admin/');
  }
  return applyBarMiddleware(context);
}
