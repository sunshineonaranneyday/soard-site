/**
 * Shared origin and path helpers for the admin subdomain (admin.sunshineonaranneyday.com).
 * - On admin.sunshineonaranneyday.com: adminBase() is '' → /board/, /checkin/, /#kids
 * - Locally (localhost/previews under /admin/): adminBase() is '/admin' → /admin/board/, /admin/checkin/
 * - sitePath('/kids/'): full https://sunshineonaranneyday.com/kids/ on the admin subdomain, '/kids/' locally
 */
export const SITE_ORIGIN = 'https://sunshineonaranneyday.com';
export const ADMIN_HOST = 'admin.sunshineonaranneyday.com';
export const ADMIN_ORIGIN = `https://${ADMIN_HOST}`;

export const isAdminSubdomain = () => typeof location !== 'undefined' && location.hostname === ADMIN_HOST;

export const adminBase = () => (typeof location !== 'undefined' && /^\/admin(\/|$)/.test(location.pathname) ? '/admin' : '');

export const adminPath = (path = '/') => {
  const p = path.startsWith('/') ? path : `/${path}`;
  return `${adminBase()}${p}`;
};

export const sitePath = (path = '/') => {
  const p = path.startsWith('/') ? path : `/${path}`;
  return isAdminSubdomain() ? `${SITE_ORIGIN}${p}` : p;
};
