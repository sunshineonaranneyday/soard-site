/**
 * Admin subdomain routing, redirects, CORS and origin guard (admin.sunshineonaranneyday.com)
 * Run: node --test tests/admin-subdomain.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isAdminHost, isPublicProdHost, adminSubdomainUrl, ADMIN_ORIGIN, SITE_ORIGIN } from '../functions/_admin-host.js';
import { onRequest as indexHandler } from '../functions/index.js';
import { onRequest as adminMw } from '../functions/admin/_middleware.js';
import { onRequest as boardHandler } from '../functions/board/[[path]].js';
import { onRequest as advisoryHandler } from '../functions/advisory/[[path]].js';
import { onRequest as checkinHandler } from '../functions/checkin/[[path]].js';
import { onRequest as mediaHandler } from '../functions/media/[[path]].js';
import { onRequest as photosHandler } from '../functions/photos/[[path]].js';
import { onRequestGet as realtimeHandler } from '../functions/realtime.js';
import { onRequestGet as rehearsalHandler } from '../functions/rehearsal.js';
import { isAllowedOrigin, onRequest as apiMw } from '../functions/api/_middleware.js';
import { CONTROL_ROOM, onRequestGet as controlRoomHandler } from '../functions/control-room/[[path]].js';

const mockCtx = (url, { method = 'GET', headers = {}, env = {} } = {}) => {
  const fetched = [];
  let nextCalled = false;
  return {
    request: new Request(url, { method, headers }),
    env: {
      ...env,
      ASSETS: {
        fetch: async (req) => {
          fetched.push(new URL(req.url).pathname);
          return new Response(`asset:${new URL(req.url).pathname}`, { status: 200, headers: { 'content-type': 'text/html' } });
        },
      },
    },
    data: {},
    next: async () => {
      nextCalled = true;
      return new Response('next', { status: 200, headers: { 'content-type': 'text/html' } });
    },
    fetched,
    wasNext: () => nextCalled,
  };
};

test('host detection distinguishes admin subdomain, public prod, and localhost', () => {
  assert.equal(isAdminHost('https://admin.sunshineonaranneyday.com/'), true);
  assert.equal(isAdminHost('https://sunshineonaranneyday.com/'), false);
  assert.equal(isAdminHost('http://localhost:8788/admin/'), false);

  assert.equal(isPublicProdHost('https://sunshineonaranneyday.com/admin/'), true);
  assert.equal(isPublicProdHost('https://www.sunshineonaranneyday.com/admin/'), true);
  assert.equal(isPublicProdHost('https://admin.sunshineonaranneyday.com/'), false);
  assert.equal(isPublicProdHost('http://localhost:8788/admin/'), false);
});

test('sunshineonaranneyday.com/admin/* redirects cleanly to admin.sunshineonaranneyday.com', async () => {
  const cases = [
    ['https://sunshineonaranneyday.com/admin', 301, `${ADMIN_ORIGIN}/`],
    ['https://sunshineonaranneyday.com/admin/', 301, `${ADMIN_ORIGIN}/`],
    ['https://sunshineonaranneyday.com/admin/?books=connected', 301, `${ADMIN_ORIGIN}/?books=connected`],
    ['https://sunshineonaranneyday.com/admin/board/', 301, `${ADMIN_ORIGIN}/board/`],
    ['https://sunshineonaranneyday.com/admin/board/?meeting=m1&at=review', 301, `${ADMIN_ORIGIN}/board/?meeting=m1&at=review`],
    ['https://sunshineonaranneyday.com/admin/advisory/', 301, `${ADMIN_ORIGIN}/advisory/`],
    ['https://sunshineonaranneyday.com/admin/checkin/?r=abc&b=2', 301, `${ADMIN_ORIGIN}/checkin/?r=abc&b=2`],
    ['https://sunshineonaranneyday.com/admin/media/', 301, `${ADMIN_ORIGIN}/media/`],
    ['https://sunshineonaranneyday.com/admin/photos/?job=123', 301, `${ADMIN_ORIGIN}/photos/?job=123`],
    ['https://sunshineonaranneyday.com/admin/realtime?to=%2Flive%2Fcolin%2F', 302, `${ADMIN_ORIGIN}/realtime?to=%2Flive%2Fcolin%2F`],
    ['https://sunshineonaranneyday.com/admin/rehearsal', 302, `${ADMIN_ORIGIN}/rehearsal`],
  ];
  for (const [from, status, to] of cases) {
    assert.equal(adminSubdomainUrl(from), to, from);
    const ctx = mockCtx(from);
    const res = await adminMw(ctx);
    assert.equal(res.status, status, from);
    assert.equal(res.headers.get('location'), to, from);
    assert.equal(ctx.wasNext(), false);
  }
});

test('admin.sunshineonaranneyday.com serves admin at / and lets ?admin-preview serve homepage', async () => {
  const root = mockCtx(`${ADMIN_ORIGIN}/`);
  const r1 = await indexHandler(root);
  assert.equal(r1.status, 200);
  assert.deepEqual(root.fetched, ['/admin/']);

  const preview = mockCtx(`${ADMIN_ORIGIN}/?admin-preview=1`);
  const r2 = await indexHandler(preview);
  assert.equal(r2.status, 200);
  assert.equal(preview.wasNext(), true);

  const pub = mockCtx(`${SITE_ORIGIN}/`);
  await indexHandler(pub);
  assert.equal(pub.wasNext(), true);
});

test('admin.sunshineonaranneyday.com/admin/* canonicalizes page paths but serves JS/templates', async () => {
  for (const [path, want] of [['/admin/', '/'], ['/admin/board/', '/board/'], ['/admin/checkin/?r=1', '/checkin/?r=1']]) {
    const ctx = mockCtx(`${ADMIN_ORIGIN}${path}`);
    const res = await adminMw(ctx);
    assert.equal(res.status, 302, path);
    assert.equal(res.headers.get('location'), want, path);
  }
  for (const asset of ['/admin/vendor.js', '/admin/version.json', '/admin/kid-template/full/', '/admin/board/portal.js']) {
    const ctx = mockCtx(`${ADMIN_ORIGIN}${asset}`);
    await adminMw(ctx);
    assert.equal(ctx.wasNext(), true, asset);
  }
  // Local dev stays untouched
  const local = mockCtx('http://localhost:8788/admin/');
  await adminMw(local);
  assert.equal(local.wasNext(), true);
});

test('/board/*, /advisory/*, /checkin/*, /media/*, /photos/* serve on admin host and redirect on public host', async () => {
  // Admin host serves directly
  const bRoot = mockCtx(`${ADMIN_ORIGIN}/board/`);
  assert.equal((await boardHandler(bRoot)).status, 200);
  assert.deepEqual(bRoot.fetched, ['/admin/board/']);

  const bAsset = mockCtx(`${ADMIN_ORIGIN}/board/portal.css`);
  assert.equal((await boardHandler(bAsset)).status, 200);
  assert.deepEqual(bAsset.fetched, ['/admin/board/portal.css']);

  const bInvite = mockCtx(`${ADMIN_ORIGIN}/board/m42/report/fin`);
  const bInvRes = await boardHandler(bInvite);
  assert.equal(bInvRes.status, 302);
  assert.equal(bInvRes.headers.get('location'), `${ADMIN_ORIGIN}/board/?meeting=m42&at=report/fin`);

  // Public host redirects to admin subdomain
  const pubBoard = await boardHandler(mockCtx(`${SITE_ORIGIN}/board/m42/review`));
  assert.equal(pubBoard.status, 302);
  assert.equal(pubBoard.headers.get('location'), `${ADMIN_ORIGIN}/board/?meeting=m42&at=review`);

  const pubAdv = await advisoryHandler(mockCtx(`${SITE_ORIGIN}/advisory/m9`));
  assert.equal(pubAdv.status, 302);
  assert.equal(pubAdv.headers.get('location'), `${ADMIN_ORIGIN}/advisory/?meeting=m9`);

  const advScreen = mockCtx(`${ADMIN_ORIGIN}/advisory/screen/`);
  assert.equal((await advisoryHandler(advScreen)).status, 200);
  assert.deepEqual(advScreen.fetched, ['/admin/advisory/screen/']);

  // Sub-apps
  for (const [name, fn] of [['checkin', checkinHandler], ['media', mediaHandler], ['photos', photosHandler]]) {
    const onAdmin = mockCtx(`${ADMIN_ORIGIN}/${name}/`);
    assert.equal((await fn(onAdmin)).status, 200, name);
    assert.deepEqual(onAdmin.fetched, [`/admin/${name}/`], name);

    const onPub = await fn(mockCtx(`${SITE_ORIGIN}/${name}/?x=1`));
    assert.equal(onPub.status, 302, name);
    assert.equal(onPub.headers.get('location'), `${ADMIN_ORIGIN}/${name}/?x=1`, name);
  }

  // Manifest served cleanly at /checkin/manifest.webmanifest
  const mf = mockCtx(`${ADMIN_ORIGIN}/checkin/manifest.webmanifest`);
  assert.equal((await checkinHandler(mf)).status, 200);
  assert.deepEqual(mf.fetched, ['/admin/checkin/manifest.webmanifest']);
});

test('/realtime, /rehearsal and /control-room/ target admin.sunshineonaranneyday.com', async () => {
  assert.equal(CONTROL_ROOM, `${ADMIN_ORIGIN}/#broadcast/control-room`);
  const cr = await controlRoomHandler(mockCtx(`${SITE_ORIGIN}/control-room/`));
  assert.equal(cr.status, 302);
  assert.equal(cr.headers.get('location'), `${ADMIN_ORIGIN}/#broadcast/control-room`);

  const rtPub = await realtimeHandler({ request: new Request(`${SITE_ORIGIN}/realtime?to=%2Flive%2Fcolin%2F`), env: {} });
  assert.equal(rtPub.status, 302);
  assert.equal(rtPub.headers.get('location'), `${ADMIN_ORIGIN}/realtime?to=%2Flive%2Fcolin%2F`);

  const rtAdmin = await realtimeHandler({ request: new Request(`${ADMIN_ORIGIN}/realtime`), env: {} });
  assert.equal(rtAdmin.status, 302);
  assert.equal(rtAdmin.headers.get('location'), `${ADMIN_ORIGIN}/`);

  const rhPub = await rehearsalHandler({ request: new Request(`${SITE_ORIGIN}/rehearsal`), env: {} });
  assert.equal(rhPub.status, 302);
  assert.equal(rhPub.headers.get('location'), `${ADMIN_ORIGIN}/rehearsal`);
});

test('API middleware allows admin.sunshineonaranneyday.com in CORS and cross-site guard', async () => {
  assert.equal(isAllowedOrigin(ADMIN_ORIGIN, '', `${ADMIN_ORIGIN}/api/save-content`), true);
  assert.equal(isAllowedOrigin(SITE_ORIGIN, '', `${SITE_ORIGIN}/api/save-content`), true);
  assert.equal(isAllowedOrigin('https://admin.sunshineonaranneyday.com.evil.example', '', `${ADMIN_ORIGIN}/api/save-content`), false);

  const ok = await apiMw(mockCtx(`${ADMIN_ORIGIN}/api/partners-batch`, { method: 'POST', headers: { Origin: ADMIN_ORIGIN } }));
  // Passes origin guard (503 only because Access env vars aren't set in this unit test)
  assert.equal(ok.status, 503);
  assert.equal(ok.headers.get('access-control-allow-origin'), ADMIN_ORIGIN);

  const evil = await apiMw(mockCtx(`${ADMIN_ORIGIN}/api/partners-batch`, { method: 'POST', headers: { Origin: 'https://evil.example' } }));
  assert.equal(evil.status, 403);
});

test('syncBoardAccess moves SOARD Admin Access app from sunshineonaranneyday.com/admin to admin.sunshineonaranneyday.com preserving all policies', async () => {
  const { createD1 } = await import('./lib/d1-shim.mjs');
  const { syncBoardAccess, GROUP_NAME, POLICY_NAME } = await import('../functions/api/_board-access.js');
  const DB = await createD1({ schemaFiles: ['scripts/schema.sql'] });
  const puts = [];
  let app = {
    id: 'app-1',
    uid: 'app-1',
    aud: 'aud-admin',
    name: 'SOARD Admin',
    type: 'self_hosted',
    domain: 'sunshineonaranneyday.com/admin',
    self_hosted_domains: ['sunshineonaranneyday.com/admin'],
    destinations: [{ type: 'public', uri: 'sunshineonaranneyday.com/admin' }],
    session_duration: '24h',
    policies: [
      { id: 'pol-staff', name: 'Admin Team', reusable: true, precedence: 1, decision: 'allow', include: [{ email_domain: { domain: 'soardcharity.com' } }] },
      { id: 'pol-board', name: POLICY_NAME, reusable: true, precedence: 2, decision: 'allow', include: [{ group: { id: 'grp-1' } }] },
    ],
  };
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    const method = init.method || 'GET';
    const ok = (result) => Response.json({ success: true, result });
    if (u.pathname.endsWith('/access/groups') && method === 'GET') return ok([{ id: 'grp-1', name: GROUP_NAME, include: [{ email: { email: 'no-board-members@invalid.invalid' } }] }]);
    if (u.pathname.endsWith('/access/groups/grp-1') && method === 'GET') return ok({ id: 'grp-1', name: GROUP_NAME, include: [{ email: { email: 'no-board-members@invalid.invalid' } }] });
    if (u.pathname.endsWith('/access/policies') && method === 'GET') return ok([{ id: 'pol-board', name: POLICY_NAME }]);
    if (u.pathname.endsWith('/access/apps') && method === 'GET') return ok([app]);
    if (u.pathname.endsWith('/access/apps/app-1') && method === 'GET') return ok(app);
    if (u.pathname.endsWith('/access/apps/app-1') && method === 'PUT') {
      const body = JSON.parse(init.body);
      puts.push(body);
      app = { ...app, ...body, policies: app.policies };
      return ok(app);
    }
    throw new Error(`unexpected ${method} ${u.pathname}`);
  };
  const env = { DB, CF_ACCOUNT_ID: 'acct', CF_ACCESS_API_TOKEN: 'tok', CF_ACCESS_AUD: 'aud-admin' };
  const st1 = await syncBoardAccess(env, { fetchImpl });
  assert.equal(st1.ok, true);
  assert.equal(st1.attached, true);
  assert.equal(st1.accessDomainChecked, true);
  assert.equal(puts.length, 1);
  assert.equal(puts[0].domain, 'admin.sunshineonaranneyday.com');
  assert.deepEqual(puts[0].destinations, [{ type: 'public', uri: 'admin.sunshineonaranneyday.com' }]);
  assert.equal(puts[0].session_duration, '24h');
  assert.deepEqual(puts[0].policies, [
    { id: 'pol-staff', precedence: 1 },
    { id: 'pol-board', precedence: 2 },
  ]);
  // Second sync is a no-op (no extra PUT)
  await syncBoardAccess(env, { fetchImpl });
  assert.equal(puts.length, 1);
});
