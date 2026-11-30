/**
 * GET /api/store-hours (public): Sunny & Ranney's opening hours as Google has them, for the Visit Us part of
 * /sunny-and-ranney/ (src/utils/store-hours.ts says how the page uses them).
 *
 * → { hours: { days: [{ day, open, close, closed }], holidays: [{ date, label, open, close, closed }], note } | null }
 *
 * From the store's hours-sync Worker (sunnyandranney repo, workers/hours-sync), which reads the store's Google listing
 * once a day. Asked through the STORE_HOURS service binding: a Worker in this Cloudflare account can't fetch another
 * one's workers.dev address (error 1042). Without the binding (a local dev server) it asks that address.
 * Cached at the edge for EDGE_TTL seconds: the Worker changes once a day, so a visitor never waits on it.
 */

export const HOURS_URL = 'https://hours-sync.soard.workers.dev/';
const EDGE_TTL = 900;
const BROWSER_TTL = 300;

/** The hours the Worker has, or null when it couldn't be read */
export async function fetchStoreHours(env) {
  try {
    const ask = new Request(HOURS_URL, { headers: { Accept: 'application/json' } });
    let res = null;
    if (env?.STORE_HOURS?.fetch) res = await env.STORE_HOURS.fetch(ask).catch(() => null);
    if (!res?.ok) res = await fetch(ask, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    const body = await res.json();
    return body?.hours && typeof body.hours === 'object' && Array.isArray(body.hours.days) ? body.hours : null;
  } catch {
    return null;
  }
}

export async function onRequestGet(context) {
  const { env, request } = context;
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  const cacheKey = new Request(new URL('/api/store-hours', request.url).toString(), { method: 'GET' });
  if (cache) {
    const hit = await cache.match(cacheKey).catch(() => null);
    if (hit) return hit;
  }
  const hours = await fetchStoreHours(env);
  // Not read is kept for a minute only, so the next visitor asks again
  const ttl = hours ? EDGE_TTL : 60;
  const res = Response.json({ hours }, {
    status: hours ? 200 : 502,
    headers: { 'Cache-Control': `public, max-age=${Math.min(BROWSER_TTL, ttl)}, s-maxage=${ttl}` },
  });
  if (cache && hours) context.waitUntil?.(cache.put(cacheKey, res.clone()).catch(() => {}));
  return res;
}
