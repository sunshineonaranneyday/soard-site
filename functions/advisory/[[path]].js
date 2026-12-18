/**
 * /advisory and /advisory/*
 * ===========================================================================
 * - On admin.sunshineonaranneyday.com:
 *     /advisory          → 302 /advisory/
 *     /advisory/         → public/admin/advisory/index.html
 *     /advisory/screen   → 302 /advisory/screen/
 *     /advisory/screen/  → public/admin/advisory/screen/index.html
 *     /advisory/<asset>  → public/admin/advisory/<asset>
 *     /advisory/:id      → calendar invite short link → /advisory/?meeting=:id
 * - On sunshineonaranneyday.com:
 *     redirects straight to https://admin.sunshineonaranneyday.com/advisory/...
 * - On localhost / previews:
 *     redirects to /admin/advisory/...
 */

import { isAdminHost, isPublicProdHost, ADMIN_ORIGIN, redirect, serveAdminAsset } from '../_admin-host.js';

const HAS_EXT = /\.[a-z0-9]{1,8}$/i;

export async function onRequest(context) {
  const url = new URL(context.request.url);
  const parts = url.pathname.replace(/^\/advisory\/?/, '').split('/').filter(Boolean);
  const onAdmin = isAdminHost(url);
  const base = onAdmin ? `${url.origin}/advisory/` : isPublicProdHost(url) ? `${ADMIN_ORIGIN}/advisory/` : `${url.origin}/admin/advisory/`;

  if (parts.length === 0) {
    if (onAdmin) {
      if (url.pathname === '/advisory') return redirect(`/advisory/${url.search}`, 302, 'no-store');
      return serveAdminAsset(context, '/admin/advisory/');
    }
    return redirect(`${base}${url.search}`, 302, 'no-store');
  }

  if (parts[0] === 'screen') {
    if (onAdmin) {
      if (parts.length === 1) {
        if (url.pathname === '/advisory/screen') return redirect(`/advisory/screen/${url.search}`, 302, 'no-store');
        return serveAdminAsset(context, '/admin/advisory/screen/');
      }
      return serveAdminAsset(context, `/admin/advisory/${parts.join('/')}`);
    }
    return redirect(`${base}screen/${url.search}`, 302, 'no-store');
  }

  if (onAdmin && HAS_EXT.test(parts[parts.length - 1])) {
    return serveAdminAsset(context, `/admin/advisory/${parts.join('/')}`);
  }

  if (parts.length === 1) {
    const id = decodeURIComponent(parts[0]);
    return redirect(`${base}?meeting=${encodeURIComponent(id)}`, 302, 'no-store');
  }

  return redirect(`${base}${url.search}`, 302, 'no-store');
}
