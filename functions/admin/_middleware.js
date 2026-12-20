/**
 * /admin/* middleware
 * ===========================================================================
 * - On sunshineonaranneyday.com: redirects every /admin and /admin/* request to
 *   the equivalent clean URL on https://admin.sunshineonaranneyday.com (301 for
 *   pages, 302 for auth handoffs /realtime and /rehearsal), preserving path and
 *   query string (browsers preserve #hash fragments automatically).
 * - On admin.sunshineonaranneyday.com: redirects redundant page URLs (/admin/,
 *   /admin/board/, /admin/advisory/, /admin/checkin/, /admin/media/, /admin/photos/,
 *   /admin/realtime, /admin/rehearsal) to their clean root paths, while letting
 *   static assets (/admin/vendor.js, /admin/version.json, /admin/pdf/*) and
 *   preview templates (/admin/*-template/*) serve normally.
 * - On localhost / *.pages.dev previews: passes through untouched.
 */

import { isAdminHost, isPublicProdHost, adminSubdomainUrl, redirect } from '../_admin-host.js';

const CANONICAL_SUBDOMAIN_PAGES = new Map([
  ['/admin', '/'],
  ['/admin/', '/'],
  ['/admin/board', '/board/'],
  ['/admin/board/', '/board/'],
  ['/admin/advisory', '/advisory/'],
  ['/admin/advisory/', '/advisory/'],
  ['/admin/advisory/screen', '/advisory/screen/'],
  ['/admin/advisory/screen/', '/advisory/screen/'],
  ['/admin/checkin', '/checkin/'],
  ['/admin/checkin/', '/checkin/'],
  ['/admin/media', '/media/'],
  ['/admin/media/', '/media/'],
  ['/admin/photos', '/photos/'],
  ['/admin/photos/', '/photos/'],
  ['/admin/realtime', '/realtime'],
  ['/admin/rehearsal', '/rehearsal'],
]);

const HANDOFF_PATHS = new Set(['/admin/realtime', '/admin/rehearsal']);

export async function onRequest(context) {
  const url = new URL(context.request.url);

  if (isPublicProdHost(url)) {
    const isHandoff = HANDOFF_PATHS.has(url.pathname);
    return redirect(
      adminSubdomainUrl(url),
      isHandoff ? 302 : 301,
      isHandoff ? 'no-store' : 'no-cache'
    );
  }

  if (isAdminHost(url)) {
    const clean = CANONICAL_SUBDOMAIN_PAGES.get(url.pathname);
    if (clean) {
      return redirect(`${clean}${url.search}`, 302, 'no-store');
    }
  }

  return context.next();
}
