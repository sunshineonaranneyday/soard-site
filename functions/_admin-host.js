/**
 * Admin subdomain routing (admin.sunshineonaranneyday.com)
 * ===========================================================================
 * The admin, Board, Advisory Board, Check-in, Photos & Videos and Field Photos
 * live on https://admin.sunshineonaranneyday.com at clean root paths:
 *   /                 → public/admin/index.html
 *   /board/           → public/admin/board/index.html
 *   /advisory/        → public/admin/advisory/index.html
 *   /advisory/screen/ → public/admin/advisory/screen/index.html
 *   /checkin/         → public/admin/checkin/index.html
 *   /media/           → public/admin/media/index.html
 *   /photos/          → public/admin/photos/index.html
 *   /realtime         → staff real-time live view sign-in
 *   /rehearsal        → staff rehearsal live view sign-in
 *
 * On sunshineonaranneyday.com, old /admin/*, /board/*, /advisory/*, /checkin/*,
 * /media/*, /photos/*, /realtime and /rehearsal URLs redirect straight to
 * admin.sunshineonaranneyday.com (preserving path and query; browsers preserve
 * #hash fragments across redirects).
 *
 * On localhost / *.pages.dev previews, /admin/* continues to serve in place so
 * local dev and tests run without needing the subdomain.
 */

export const SITE_ORIGIN = 'https://sunshineonaranneyday.com';
export const ADMIN_HOST = 'admin.sunshineonaranneyday.com';
export const ADMIN_ORIGIN = `https://${ADMIN_HOST}`;
const PUBLIC_PROD_HOSTS = new Set(['sunshineonaranneyday.com', 'www.sunshineonaranneyday.com']);

const toUrl = (input) => (input instanceof URL ? input : new URL(typeof input === 'string' ? input : input.url));

/** True when the request targets the admin subdomain */
export const isAdminHost = (input) => toUrl(input).hostname.toLowerCase() === ADMIN_HOST;

/** True when the request targets the live public domain (sunshineonaranneyday.com or www) */
export const isPublicProdHost = (input) => PUBLIC_PROD_HOSTS.has(toUrl(input).hostname.toLowerCase());

/** Base URL for the admin: clean root on admin.sunshineonaranneyday.com, /admin on localhost/previews */
export const adminOriginFor = (input) => {
  const url = toUrl(input);
  if (isAdminHost(url) || isPublicProdHost(url)) return ADMIN_ORIGIN;
  return `${url.origin}/admin`;
};

/** Build a redirect response */
export function redirect(location, status = 302, cacheControl = 'no-store') {
  return new Response(null, {
    status,
    headers: { Location: location, 'Cache-Control': cacheControl },
  });
}

/**
 * Map a /admin or /admin/* URL on sunshineonaranneyday.com to its clean URL on
 * admin.sunshineonaranneyday.com, preserving any subpath and query string.
 */
export function adminSubdomainUrl(input) {
  const url = toUrl(input);
  let rest = url.pathname.replace(/^\/admin(?=\/|$)/, '') || '/';
  if (!rest.startsWith('/')) rest = `/${rest}`;
  return `${ADMIN_ORIGIN}${rest}${url.search}`;
}

/**
 * Serve a static admin asset from Cloudflare Pages ASSETS binding.
 * Passing the canonical /admin/... path lets Pages match dist/_headers rules
 * (/admin/, /admin/*, /admin/checkin/*, /admin/photos/*), including CSP hashes
 * and Permissions-Policy.
 */
export function serveAdminAsset(context, assetPath) {
  const target = new URL(assetPath, context.request.url);
  const req = new Request(target.toString(), {
    method: context.request.method,
    headers: context.request.headers,
  });
  return context.env.ASSETS.fetch(req);
}

/**
 * Shared handler for standalone admin sub-apps (/checkin, /media, /photos)
 * mounted at top-level paths on admin.sunshineonaranneyday.com.
 */
export function subAppHandler(name) {
  const prefix = `/${name}`;
  return async function onRequest(context) {
    const url = new URL(context.request.url);
    const rest = url.pathname.slice(prefix.length); // '' or '/' or '/foo'
    if (isAdminHost(url)) {
      if (!rest) return redirect(`${prefix}/${url.search}`, 302, 'no-store');
      return serveAdminAsset(context, `/admin${url.pathname}`);
    }
    if (isPublicProdHost(url)) {
      const targetPath = rest ? `${prefix}${rest}` : `${prefix}/`;
      return redirect(`${ADMIN_ORIGIN}${targetPath}${url.search}`, 302, 'no-store');
    }
    const localPath = rest ? `/admin${prefix}${rest}` : `/admin${prefix}/`;
    return redirect(`${url.origin}${localPath}${url.search}`, 302, 'no-store');
  };
}
