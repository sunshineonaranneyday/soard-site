/**
 * test-waiting-room.mjs — drive the pre-reveal Waiting Room on Reveals → Now in a real browser
 * ============================================================================================
 * Verifies:
 *  1. Active pre-reveal crowd (armed, 12 min before start): big waiting number, live WS pill,
 *     background-tab & staff notes, arrival sparkline, cumulative pre-reveal visitors with sources,
 *     1-hour reminder reach, family messages count, Control Room Website card waiting count,
 *     and .bc-meta waiting count.
 *  2. Live WebSocket push (`{ type: 'presence' }`) updates the count from 24 → 28 and peak to 28
 *     with zero page reload.
 *  3. Quiet state (0 waiting): clean explanatory note, no empty sparkline.
 *  4. Mobile (390×844) layout: zero horizontal overflow.
 *
 * Screenshots land in OUT_DIR (defaults to test-results/waiting-room/).
 * Run: node scripts/test-waiting-room.mjs
 */
import puppeteer from 'puppeteer';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const OUT = process.env.OUT_DIR || join(ROOT, 'test-results/waiting-room/');
mkdirSync(OUT, { recursive: true });
const failures = [];
const ok = (cond, msg) => { if (!cond) failures.push(msg); console.log(`${cond ? '  ✓' : '  ✗'} ${msg}`); };

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };
function serve() {
  const server = createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.endsWith('/')) p += 'index.html';
    const file = normalize(join(ROOT, 'public', p));
    if (!file.startsWith(join(ROOT, 'public')) || !existsSync(file)) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(readFileSync(file));
  });
  return new Promise((resolve) => server.listen(0, () => resolve(server)));
}

const iso = (msFromNow) => new Date(Date.now() + msFromNow).toISOString();
const nowMin = Math.floor(Date.now() / 60_000);
const sparkPoints = [
  [nowMin - 28, 1], [nowMin - 24, 2], [nowMin - 20, 4], [nowMin - 16, 6],
  [nowMin - 12, 9], [nowMin - 9, 13], [nowMin - 6, 17], [nowMin - 4, 21],
  [nowMin - 2, 23], [nowMin, 24],
];

const fixture = ({ quiet = false, waiting = 24 } = {}) => ({
  success: true,
  state: { phase: quiet ? 'scheduled' : 'armed', broadcastId: 'live-99', kidSlug: 'mia', kidName: 'Mia', source: 'stream', scheduledAt: iso(quiet ? 7200e3 : 720e3), fb: {} },
  public: { phase: quiet ? 'scheduled' : 'armed', live: false, upcoming: true, replay: false, id: 'live-99', kidSlug: 'mia', kidName: 'Mia', title: "Mia's room reveal", liveUrl: '/live/mia/', scheduledAt: iso(quiet ? 7200e3 : 720e3), orientation: 'portrait' },
  legacy: { live: false },
  config: { customerCode: 'cuav5h47lgfe96ql', orientation: 'portrait', liveInput: { uid: 'in1', enabled: true }, rehearsalInput: { uid: 'reh1' }, outputs: { facebook: { uid: 'o1', keyMask: 'FB-1…9999', enabled: true } }, facebook: { mode: 'api', pageUrl: 'https://www.facebook.com/SunshineOnaRanneyDay' }, youtube: { channelUrl: 'https://www.youtube.com/@soard/live' }, reminders: { enabled: true, hoursBefore: [24, 1] }, alerts: { emails: ['ops@example.com'] }, messages: { enabled: true }, defaults: {}, kitLive: { enabled: true, audience: { name: 'All subscribers' } } },
  larix: {},
  setup: { streamConfigured: true, fbConfigured: true, emailConfigured: true, smsConfigured: true, slackConfigured: true, kitConfigured: true, youtubeConfigured: true, hubBound: true, inputReady: true, pushReady: true, alertEmails: ['ops@example.com'], webhookUrl: 'x' },
  health: { webhook: {}, stream: { ok: true }, facebook: { ok: true } },
  schedule: { checkedAt: iso(-60e3), waiting: [] },
  hub: quiet
    ? { ok: true, clients: 4, adminClients: 1, watchers: 0, joined: 0, waiting: 0, waitingAway: 0, waitingStaff: 0, lobby: null, lastTick: { at: iso(-12e3) } }
    : { ok: true, clients: 41, adminClients: 2, watchers: 0, joined: 0, waiting, waitingAway: waiting === 28 ? 2 : 3, waitingStaff: 1, lobby: { broadcastId: 'live-99', peak: Math.max(26, waiting), peakAt: iso(-180e3), points: waiting === 28 ? [...sparkPoints, [nowMin + 1, 28]] : sparkPoints }, lastTick: { at: iso(-5e3) } },
  live: { lifecycle: { isInput: true, live: false }, rehearsal: null, viewers: null },
  outputs: [{ target: 'facebook', uid: 'o1', keyMask: 'FB-1…9999', enabled: true, exists: true }],
  recordings: [],
  reminders: { counts: { email: 118, sms: 20, push: 4 }, recent: [] },
  sends: quiet ? [] : [{ kind: 'hour', channel: 'email', recipients: 118, sent: 118, failed: 0, created_at: iso(-2880e3) }, { kind: 'hour', channel: 'sms', recipients: 24, sent: 24, failed: 0, created_at: iso(-2880e3) }],
  history: [{
    id: 'live-99', kid_slug: 'mia', kid_name: 'Mia', title: "Mia's room reveal", scheduled_at: iso(720e3), live_at: null, ended_at: null, phase: quiet ? 'scheduled' : 'armed', source: 'stream', data: {}, events: {},
    messageCount: quiet ? 0 : 7,
    stats: quiet
      ? { counted: true, people: 0, before: 0, sources: {} }
      : { counted: true, people: 64, before: 64, sources: { email: 28, text: 19, qr: 9, direct: 8 } },
  }],
  healthReports: {},
  fbRecent: null,
  playback: { customerCode: 'cuav5h47lgfe96ql' },
});

const preflightFixture = {
  success: true, at: iso(-60e3), ready: true, counts: { ok: 7, warn: 0, fail: 0, unknown: 0, off: 1 },
  items: [
    { key: 'stream', status: 'ok', label: 'Stream is ready for the phone' },
    { key: 'micCheck', status: 'ok', label: 'Good mic check 45 min ago' },
    { key: 'facebookOutput', status: 'ok', label: 'Stream will send the reveal to Facebook' },
    { key: 'hub', status: 'ok', label: 'The live page updates instantly' },
    { key: 'kid', status: 'ok', label: 'Reveal for Mia', detail: 'Starts in 12 min' },
  ],
};

const monitorFixture = (waiting) => ({
  success: true, feed: 'live', at: iso(0), ready: true, uid: 'in1', phoneLive: false, connection: 'client_disconnect', liveAt: null, orientation: 'portrait',
  playback: { hls: 'https://example.invalid/live.m3u8' }, probe: null, paused: false, pausedSince: null, slack: true, watch: null,
  destinations: {
    site: { status: 'idle', title: 'Waiting for the phone', detail: waiting > 0 ? `${waiting} waiting on the live page · Starts by itself when Larix connects.` : 'Starts by itself when Larix connects.', url: '/live/mia/', waiting },
    facebook: { status: 'idle', title: 'Ready', detail: 'Stream sends to Facebook when the phone connects.' },
    youtube: { status: 'idle', title: 'Ready', detail: 'Stream sends to YouTube when the phone connects.' },
    instagram: { status: 'off', title: 'Not set up', detail: 'Optional.' },
  },
});

const server = await serve();
const BASE = `http://localhost:${server.address().port}`;
const browser = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox'] });

try {
  const page = await browser.newPage();
  const errors = [];
  page.on('response', (res) => { if (res.status() === 404) console.log(`  [404] ${res.url()}`); });
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));

  // Controllable fake WebSocket so we can verify real-time presence pushes
  await page.evaluateOnNewDocument(() => {
    window.__fakeSockets = [];
    class FakeWS {
      constructor(url) {
        this.url = url;
        this.readyState = 0;
        this.sent = [];
        window.__fakeSockets.push(this);
        setTimeout(() => {
          this.readyState = 1;
          this.onopen?.({});
        }, 30);
      }
      send(data) { this.sent.push(data); }
      close() { this.readyState = 3; this.onclose?.({}); }
      __push(obj) { this.onmessage?.({ data: JSON.stringify(obj) }); }
    }
    FakeWS.OPEN = 1;
    FakeWS.CONNECTING = 0;
    window.WebSocket = FakeWS;
  });

  let mode = { quiet: false, waiting: 24 };
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    const url = new URL(req.url());
    const json = (d) => req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(d) });
    if (url.pathname === '/api/broadcast-admin' && req.method() === 'POST') {
      const body = JSON.parse(req.postData() || '{}');
      if (body.action === 'monitor') return json(monitorFixture(mode.quiet ? 0 : 24));
      if (body.action === 'preflight') return json(preflightFixture);
      return json({ success: true });
    }
    if (url.pathname === '/api/broadcast-admin') return json(fixture(mode));
    if (url.pathname === '/api/live-messages') return json({ success: true, kidName: 'Mia', title: "Mia's room reveal", messages: mode.quiet ? [] : [{ id: 'm1', name: 'Aunt Sarah', body: 'So excited for you Mia!', status: 'shown', createdAt: iso(-600e3) }] });
    if (url.pathname === '/api/reveal-invites-admin') return json({ ok: true, config: { enabled: true }, checks: { enabled: false }, setup: { jobtread: true, google: true }, upcoming: [], board: [], advisory: [], live: { phase: mode.quiet ? 'scheduled' : 'armed', checkedAt: iso(0) } });
    if (url.pathname.startsWith('/api/list-content')) return json({ success: true, items: [], total: 0, hasMore: false });
    if (url.pathname.startsWith('/api/pending-changes')) return json({ success: true, changes: [], since: null });
    if (url.pathname.startsWith('/api/audit-log')) return json({ success: true, entries: [], total: 0 });
    if (url.pathname.startsWith('/api/deployments')) return json({ success: true, deploys: [], source: 'cloudflare' });
    if (url.pathname === '/admin/version.json') return json({ version: 'dev' });
    if (url.pathname === '/cdn-cgi/access/get-identity') return json({ email: 'peter@soardcharity.com', name: 'Peter Ranney' });
    if (url.pathname.startsWith('/api/')) return json({ success: true, ok: true });
    if (url.hostname === 'static.cloudflareinsights.com') return req.abort();
    req.continue();
  });

  // 1. Desktop active waiting room
  console.log('\n▶ Desktop: active pre-reveal waiting room');
  await page.setViewport({ width: 1280, height: 900 });
  await page.goto(`${BASE}/admin/#broadcast`, { waitUntil: 'networkidle2' });
  await page.waitForSelector('.bc-wait-num', { timeout: 10000 });
  await new Promise((r) => setTimeout(r, 300));

  const readWait = () => page.evaluate(() => ({
    num: document.querySelector('.bc-wait-num')?.textContent?.trim(),
    pill: document.querySelector('.bc-wait-pill')?.textContent?.trim(),
    peak: document.querySelector('.bc-wait-peak')?.textContent?.trim(),
    notes: document.querySelector('.bc-wait-notes')?.textContent?.trim(),
    meta: document.querySelector('.bc-meta')?.textContent?.trim(),
    strip: document.querySelector('.bc-wait-strip')?.textContent?.trim(),
    hasSpark: !!document.querySelector('.bc-wait-spark svg'),
    siteCard: [...document.querySelectorAll('.cr-dest')].find((d) => /Website/.test(d.textContent))?.textContent?.trim() || '',
  }));

  const s1 = await readWait();
  ok(s1.num === '24', `headline waiting count is 24 (saw: ${s1.num})`);
  ok(s1.pill === 'Live', `live badge shows Live over WebSocket (saw: ${s1.pill})`);
  ok(/Peak 26/.test(s1.peak || ''), `peak label shows Peak 26 (saw: ${s1.peak})`);
  ok(/3 more in a background tab/.test(s1.notes || '') && /1 staff tab open/.test(s1.notes || ''), `notes show background tabs & staff note (saw: ${s1.notes})`);
  ok(/24 waiting on the site/.test(s1.meta || ''), `status card meta shows 24 waiting on the site`);
  ok(s1.hasSpark, 'arrival sparkline SVG renders');
  ok(/64/.test(s1.strip || '') && /Email 28/.test(s1.strip || '') && /142 sent/.test(s1.strip || '') && /7/.test(s1.strip || ''), 'context strip shows visited before start, sources, reminder reach, and messages');
  ok(/24 waiting on the live page/.test(s1.siteCard), `Control Room Website card shows 24 waiting (saw: ${s1.siteCard})`);

  // 2. Live WebSocket push updates count 24 → 28 with zero reload!
  console.log('\n▶ Live WebSocket presence push (24 → 28)');
  mode.waiting = 28;
  await page.evaluate((pts) => {
    const ws = window.__fakeSockets.find((s) => s.url.includes('/api/live-ws?role=admin'));
    ws.__push({
      type: 'presence',
      watchers: 0,
      joined: 0,
      waiting: 28,
      waitingAway: 2,
      waitingStaff: 1,
      lobby: { broadcastId: 'live-99', peak: 28, peakAt: new Date().toISOString(), points: [...pts, [pts[pts.length - 1][0] + 1, 28]] },
    });
  }, sparkPoints);
  await new Promise((r) => setTimeout(r, 150));
  const s2 = await readWait();
  ok(s2.num === '28', `WebSocket push updated headline to 28 instantly (saw: ${s2.num})`);
  ok(s2.peak === 'Highest so far', `peak updated to Highest so far (saw: ${s2.peak})`);
  ok(/28 waiting on the site/.test(s2.meta || ''), `status card meta updated to 28 waiting on the site`);

  await page.screenshot({ path: join(OUT, 'waiting-room-desktop.png'), clip: { x: 0, y: 0, width: 1280, height: 900 } });

  // 3. Mobile 390×844 check (scroll so the full Waiting Room card is framed cleanly)
  console.log('\n▶ Mobile (390×844): waiting room layout');
  await page.setViewport({ width: 390, height: 844, isMobile: true });
  await new Promise((r) => setTimeout(r, 250));
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  ok(overflow <= 1, `no horizontal overflow on mobile (overflow=${overflow}px)`);
  await page.evaluate(() => document.querySelector('.bc-wait')?.scrollIntoView({ behavior: 'instant', block: 'center' }));
  await new Promise((r) => setTimeout(r, 100));
  await page.screenshot({ path: join(OUT, 'waiting-room-mobile.png') });

  // 4. Quiet state (0 waiting)
  console.log('\n▶ Desktop: quiet state (0 waiting)');
  mode = { quiet: true };
  await page.setViewport({ width: 1280, height: 900 });
  await page.reload({ waitUntil: 'networkidle2' });
  await page.waitForSelector('.bc-wait-num', { timeout: 10000 });
  await new Promise((r) => setTimeout(r, 250));
  const s3 = await readWait();
  ok(s3.num === '0', `quiet state shows 0 (saw: ${s3.num})`);
  ok(!s3.hasSpark, 'no empty sparkline when 0 waiting');
  ok(/Email link scanners and staff tabs are left out/.test(s3.notes || ''), `quiet state explains filtering (saw: ${s3.notes})`);
  await page.screenshot({ path: join(OUT, 'waiting-room-quiet.png'), clip: { x: 0, y: 0, width: 1280, height: 760 } });

  ok(errors.length === 0, `no console or page errors${errors.length ? ` (${errors.join('; ')})` : ''}`);
} finally {
  await browser.close();
  server.close();
}

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed:\n  - ${failures.join('\n  - ')}`);
  process.exit(1);
}
console.log(`\nAll checks passed! Screenshots in ${OUT}`);
