/**
 * /rehearsal (on admin.sunshineonaranneyday.com) and /admin/rehearsal (redirected on prod, local in dev)
 * — the way into a staff rehearsal of the live page (functions/api/_broadcast-rehearsal.js)
 * =========================================================================================================
 * On admin.sunshineonaranneyday.com, Cloudflare Access signs the person in first (a phone that has never opened
 * the admin gets the emailed code), then on to the rehearsal's live page on the same admin origin (so the Access
 * cookie travels with it): /live/<kid>/?rehearsal.
 */

import { isAuthenticated } from '../api/_middleware.js';
import { readRehearsal } from '../api/_broadcast-rehearsal.js';
import { isAdminHost, isPublicProdHost, ADMIN_ORIGIN } from '../_admin-host.js';

export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  if (isPublicProdHost(url)) {
    return new Response(null, { status: 302, headers: { Location: `${ADMIN_ORIGIN}/rehearsal${url.search}`, 'Cache-Control': 'no-store' } });
  }
  const page = (path) => new Response(null, { status: 302, headers: { Location: `${url.origin}${path}`, 'Cache-Control': 'no-store' } });
  const home = isAdminHost(url) ? '/' : '/admin/';
  // Access has already asked for the sign-in; this only lets staff (not a board member's sign-in) through
  if (!(await isAuthenticated(request, env))) return page(home);
  const state = env.DB ? await readRehearsal(env.DB).catch(() => null) : null;
  return page(state?.kidSlug ? `/live/${encodeURIComponent(state.kidSlug)}/?rehearsal` : `${home}#broadcast`);
}
