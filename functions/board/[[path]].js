/**
 * /board and /board/*
 * ===========================================================================
 * - On admin.sunshineonaranneyday.com:
 *     /board           → 302 /board/
 *     /board/          → public/admin/board/index.html
 *     /board/<asset>   → public/admin/board/<asset> (files with an extension)
 *     /board/:id/...   → calendar invite short links → /board/?meeting=:id[&at=...]
 * - On sunshineonaranneyday.com:
 *     redirects straight to https://admin.sunshineonaranneyday.com/board/...
 * - On localhost / previews:
 *     redirects to /admin/board/... (matching the previous _redirects rules).
 */

import { isAdminHost, isPublicProdHost, ADMIN_ORIGIN, redirect, serveAdminAsset } from '../_admin-host.js';

const HAS_EXT = /\.[a-z0-9]{1,8}$/i;

export async function onRequest(context) {
  const url = new URL(context.request.url);
  const parts = url.pathname.replace(/^\/board\/?/, '').split('/').filter(Boolean);
  const onAdmin = isAdminHost(url);
  const base = onAdmin ? `${url.origin}/board/` : isPublicProdHost(url) ? `${ADMIN_ORIGIN}/board/` : `${url.origin}/admin/board/`;

  if (parts.length === 0) {
    if (onAdmin) {
      if (url.pathname === '/board') return redirect(`/board/${url.search}`, 302, 'no-store');
      return serveAdminAsset(context, '/admin/board/');
    }
    return redirect(`${base}${url.search}`, 302, 'no-store');
  }

  // Static files under /board/ on admin subdomain (portal.css, portal.js, etc.)
  if (onAdmin && HAS_EXT.test(parts[parts.length - 1])) {
    return serveAdminAsset(context, `/admin/board/${parts.join('/')}`);
  }

  // Calendar invite short links (a query survives Cloudflare Access sign-in; a #/ hash doesn't)
  const id = decodeURIComponent(parts[0]);
  if (parts.length === 3 && parts[1] === 'report') {
    const item = decodeURIComponent(parts[2]);
    return redirect(`${base}?meeting=${encodeURIComponent(id)}&at=report/${encodeURIComponent(item)}`, 302, 'no-store');
  }
  if (parts.length === 2 && parts[1] === 'review') {
    return redirect(`${base}?meeting=${encodeURIComponent(id)}&at=review`, 302, 'no-store');
  }
  if (parts.length === 1) {
    return redirect(`${base}?meeting=${encodeURIComponent(id)}`, 302, 'no-store');
  }

  return redirect(`${base}${url.search}`, 302, 'no-store');
}
