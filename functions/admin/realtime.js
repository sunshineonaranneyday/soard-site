/**
 * /realtime (on admin.sunshineonaranneyday.com) and /admin/realtime (redirected on prod, local in dev)
 * — the way into staff's real-time view of the live page (live-client.ts realtime)
 * ===============================================================================================
 * Peter, Dec 4 2026: "i want the 2nd to be real time for admin only so that they can share it with viewers in person
 * … same theater and everything, just real time". On admin.sunshineonaranneyday.com, Cloudflare Access signs the
 * person in first (an iPad or phone that has never opened the admin gets the emailed code), then on to the live page
 * on the same admin origin with ?realtime (so the Access cookie travels with it): /live/ (it follows whatever reveal
 * is on, like the family QR), or the live page it was asked from (?to=/live/<kid>/, when the live page sent someone
 * not signed in here). Reveals → Now links here, with a code for an iPad.
 */

import { isAuthenticated } from '../api/_middleware.js';
import { isAdminHost, isPublicProdHost, ADMIN_ORIGIN } from '../_admin-host.js';

/** Where to send a signed-in staff member: the live page asked for, else /live/ (never anywhere off the live pages) */
export function realtimeTarget(to) {
  const path = typeof to === 'string' && /^\/live\/(?:[a-z0-9][a-z0-9-]{0,80}\/)?$/i.test(to) ? to : '/live/';
  return `${path}?realtime`;
}

export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  if (isPublicProdHost(url)) {
    return new Response(null, { status: 302, headers: { Location: `${ADMIN_ORIGIN}/realtime${url.search}`, 'Cache-Control': 'no-store' } });
  }
  const page = (path) => new Response(null, { status: 302, headers: { Location: `${url.origin}${path}`, 'Cache-Control': 'no-store' } });
  // Access has already asked for the sign-in; this only lets staff (not a board member's sign-in) through
  if (!(await isAuthenticated(request, env))) return page(isAdminHost(url) ? '/' : '/admin/');
  return page(realtimeTarget(url.searchParams.get('to')));
}
