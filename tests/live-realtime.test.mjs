/**
 * Staff's real-time view of the live page (Peter, Dec 4 2026: "i want the 2nd to be real time for admin only so that
 * they can share it with viewers in person … same theater and everything, just real time"): /live/…?realtime, the same
 * page with its video REALTIME_DELAY_S behind the phone's newest piece instead of 20 s.
 *   - everyone's pace is exactly what it was (the player's numbers before the delay became a setting)
 *   - the real-time pace: the same rules around 6 s
 *   - only signed-in staff get the page: anyone else is sent through /admin/realtime to sign in, and back
 *   - a shared link never carries the mark
 * The video itself is played in Chrome by scripts/test-live-player.mjs (the real-time block).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';

const load = (entry) => import(`data:text/javascript,${encodeURIComponent(buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent' }).outputFiles[0].text)}#${Math.random()}`);

const { livePace, LIVE_DELAY_S, REALTIME_DELAY_S } = await load('src/utils/live-player.ts');
const { shareable } = await load('src/utils/live-stats.ts');
const live = await load('functions/live/[[path]].js');
const admin = await load('functions/admin/realtime.js');

test('everyone keeps the 20 s delay and its rules, number for number', () => {
  assert.equal(LIVE_DELAY_S, 20);
  // (the module's constants before Dec 4 2026: LIVE_MAX_BEHIND_S 50, AT_LIVE_SLACK_S 6, REBUILD_BELOW_S 15, REBUILD_TO_S 19,
  // CATCH_UP_ABOVE_S 23, CATCH_UP_TO_S 21, the hold's LIVE_DELAY_S - 2, FIRST_START_S 22, NEW_RECORDING_FROM_START_S 50)
  assert.deepEqual(livePace(false), { delay: 20, maxBehind: 50, slack: 6, rebuildBelow: 15, rebuildTo: 19, catchUpAbove: 23, catchUpTo: 21, resume: 18, firstStart: 22, fromStart: 50 });
  assert.deepEqual(livePace(), livePace(false));
});

test('the real-time view: 6 s behind the newest piece, the same rules around it, keeping up with the room', () => {
  assert.equal(REALTIME_DELAY_S, 6);
  const p = livePace(true);
  assert.deepEqual(p, { delay: 6, maxBehind: 16, slack: 3, rebuildBelow: 1, rebuildTo: 5, catchUpAbove: 9, catchUpTo: 7, resume: 4, firstStart: 8, fromStart: 10 });
  // (each threshold on the right side of the delay, so a picture at the live moment is never slowed, sped up or moved)
  assert.ok(p.rebuildBelow < p.rebuildTo && p.rebuildTo < p.delay && p.delay < p.catchUpTo && p.catchUpTo < p.catchUpAbove && p.catchUpAbove < p.maxBehind);
  assert.ok(p.resume > 0 && p.resume < p.delay && p.firstStart > p.delay);
});

const page = (path, env = {}) => {
  const request = new Request(`https://sunshineonaranneyday.com${path}`);
  let passed = false;
  const next = async () => { passed = true; return new Response('<html><body>page</body></html>', { status: 200, headers: { 'content-type': 'text/html' } }); };
  return live.onRequest({ request, env, next, waitUntil: () => {} }).then((res) => ({ res, passed }));
};

test('someone not signed in asking for the real-time view goes to sign in, and comes back to the same live page', async () => {
  for (const [path, to] of [['/live/colin/?realtime', '/live/colin/'], ['/live/?realtime', '/live/'], ['/live/colin/?realtime&src=qr', '/live/colin/']]) {
    const { res, passed } = await page(path);
    assert.equal(res.status, 302, path);
    assert.equal(res.headers.get('location'), `https://sunshineonaranneyday.com/admin/realtime?to=${encodeURIComponent(to)}`, path);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(passed, false, `${path}: the page itself never goes out`);
  }
  // (Access configured, but no sign-in on the request: the same)
  const { res } = await page('/live/colin/?realtime', { CF_ACCESS_TEAM_DOMAIN: 'soard', CF_ACCESS_AUD: 'aud' });
  assert.equal(res.status, 302);
});

test('the public live page is untouched: no sign-in asked, kept as before', async () => {
  const { res, passed } = await page('/live/colin/');
  assert.equal(res.status, 200);
  assert.equal(passed, true);
  assert.notEqual(res.headers.get('x-robots-tag'), 'noindex');
  // (and anything under /live/ that isn't a live page, ?realtime or not, isn't asked to sign in)
  const img = await page('/live/colin/card.jpg?realtime');
  assert.equal(img.passed, true);
});

test('/admin/realtime: staff on to the live page asked for (only ever a live page), anyone else to the admin', async () => {
  assert.equal(admin.realtimeTarget(null), '/live/?realtime');
  assert.equal(admin.realtimeTarget('/live/'), '/live/?realtime');
  assert.equal(admin.realtimeTarget('/live/colin/'), '/live/colin/?realtime');
  assert.equal(admin.realtimeTarget('/live/dylan-2026/'), '/live/dylan-2026/?realtime');
  for (const bad of ['https://evil.example/', '//evil.example/live/', '/admin/', '/live/../admin/', '/live/a/b/', '/live/colin', 'javascript:alert(1)']) {
    assert.equal(admin.realtimeTarget(bad), '/live/?realtime', bad);
  }
  const res = await admin.onRequestGet({ request: new Request('https://sunshineonaranneyday.com/admin/realtime?to=%2Flive%2Fcolin%2F'), env: {} });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), 'https://sunshineonaranneyday.com/admin/');
});

test('a shared link from the real-time view is the public one', () => {
  assert.equal(shareable('https://sunshineonaranneyday.com/live/colin/?realtime'), 'https://sunshineonaranneyday.com/live/colin/');
  assert.equal(shareable('https://sunshineonaranneyday.com/live/?realtime&src=qr'), 'https://sunshineonaranneyday.com/live/');
});
