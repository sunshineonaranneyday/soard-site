/**
 * test-service-requests-admin.mjs — drive Admin → Service Requests in a real browser
 * ==================================================================================
 * Serves public/ directly, stubs /api/service-requests-admin in memory, and checks:
 *   - opening #requests from the sidebar (with live open count badge)
 *   - list view with requests in submitted, in_progress, ready_for_review, pr_opened, shipped
 *   - submitting a new request via the New Service Request modal
 *   - opening a ready_for_review request detail view, seeing the review banner + summary + steps
 *   - adding a staff follow-up note
 *   - opening the Herdr Deck watcher setup modal and revealing the Keychain command
 *   - mobile 390x844 layout with zero horizontal overflow
 * Screenshots in test-results/service-requests/. Exits non-zero on any failure.
 *
 *   node scripts/test-service-requests-admin.mjs
 */
import puppeteer from 'puppeteer';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const OUT = join(ROOT, 'test-results/service-requests/');
mkdirSync(OUT, { recursive: true });
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json' };
const server = createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  const file = normalize(join(ROOT, 'public', p));
  if (!existsSync(file)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' });
  res.end(readFileSync(file));
});
await new Promise((r) => server.listen(0, r));
const base = `http://localhost:${server.address().port}`;
const fails = [];
const ok = (c, m) => { if (!c) fails.push(m); console.log(`${c ? '  ✓' : '  ✗'} ${m}`); };
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==', 'base64');

const nowIso = (minsAgo = 0) => new Date(Date.now() - minsAgo * 60000).toISOString();
let nextId = 4;
const requests = [
  {
    id: 3,
    title: 'Add 2026 Gala sponsor logo to event page',
    details: 'Please add Acme Builders as a Gold Sponsor on /events/gala/ with a link to their site.',
    pageUrl: '/events/gala/',
    priority: 'urgent',
    status: 'ready_for_review',
    submittedBy: 'linzi@soardcharity.com',
    submittedName: 'Linzi',
    branch: 'sr-3-gala-sponsor-logo',
    sessionAgent: 'gemini-4-neon-high',
    deckAskId: 804,
    prUrl: null,
    prNumber: null,
    summary: 'Added Acme Builders to the Gold Sponsor grid on /events/gala/, verified responsive spacing, and took desktop/mobile screenshots.',
    checks: 'npm test: 100% passed · astro build clean',
    claimedAt: nowIso(22),
    reviewReadyAt: nowIso(5),
    createdAt: nowIso(25),
    updatedAt: nowIso(5),
    noteCount: 2,
  },
  {
    id: 2,
    title: 'Update volunteer shift times on How It Works',
    details: 'Morning shifts now start at 8:30 AM instead of 8:00 AM.',
    pageUrl: '/how-it-works/',
    priority: 'normal',
    status: 'in_progress',
    submittedBy: 'holly@soardcharity.com',
    submittedName: 'Holly',
    branch: 'sr-2-volunteer-shift-times',
    sessionAgent: 'gemini-4-neon-high',
    deckAskId: 805,
    prUrl: null,
    prNumber: null,
    summary: null,
    checks: null,
    claimedAt: nowIso(4),
    createdAt: nowIso(10),
    updatedAt: nowIso(4),
    noteCount: 1,
  },
  {
    id: 1,
    title: 'Fix typo on FAQ page',
    details: 'Change "applicaiton" to "application" in question 3.',
    pageUrl: '/faq/',
    priority: 'normal',
    status: 'pr_opened',
    submittedBy: 'peter@soardcharity.com',
    submittedName: 'Peter',
    branch: 'sr-1-fix-faq-typo',
    sessionAgent: 'gemini-4-neon-high',
    deckAskId: 801,
    prUrl: 'https://github.com/sunshineonaranneyday/soard-site/pull/91',
    prNumber: 91,
    summary: 'Corrected spelling in FAQ question 3.',
    checks: 'npm test passed',
    claimedAt: nowIso(120),
    reviewReadyAt: nowIso(110),
    prOpenedAt: nowIso(90),
    createdAt: nowIso(130),
    updatedAt: nowIso(90),
    noteCount: 2,
  },
];
const notesById = new Map([
  [3, [
    { id: 1, requestId: 3, author: 'agent', authorKind: 'system', body: 'Picked up by gemini-4-neon-high on branch sr-3-gala-sponsor-logo.', createdAt: nowIso(22) },
    { id: 2, requestId: 3, author: 'agent', authorKind: 'agent', body: 'Ready for human review on Herdr Deck: sponsor card added and verified.', createdAt: nowIso(5) },
  ]],
  [2, [
    { id: 3, requestId: 2, author: 'agent', authorKind: 'system', body: 'Picked up by gemini-4-neon-high on branch sr-2-volunteer-shift-times.', createdAt: nowIso(4) },
  ]],
  [1, [
    { id: 4, requestId: 1, author: 'agent', authorKind: 'system', body: 'Approved and PR opened: https://github.com/sunshineonaranneyday/soard-site/pull/91', createdAt: nowIso(90) },
  ]],
]);
const countOf = () => {
  const c = { submitted: 0, in_progress: 0, ready_for_review: 0, pr_opened: 0, shipped: 0, cancelled: 0 };
  for (const r of requests) c[r.status] = (c[r.status] || 0) + 1;
  return { ...c, open: c.submitted + c.in_progress + c.ready_for_review + c.pr_opened };
};

const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox', '--disable-gpu'] });

async function open(w, h, hash = '#requests') {
  const page = await browser.newPage();
  await page.setViewport({ width: w, height: h });
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|live-ws/.test(m.text())) page.errors.push(m.text()); });
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    const url = new URL(req.url());
    const json = (o, status = 200) => req.respond({ status, contentType: 'application/json', body: JSON.stringify(o) });
    if (url.hostname === 'imagedelivery.net' || url.pathname.startsWith('/cdn-cgi/imagedelivery/')) {
      return req.respond({ status: 200, headers: { 'Access-Control-Allow-Origin': '*' }, contentType: 'image/png', body: PNG });
    }
    if (url.origin !== base) return req.abort();
    if (url.pathname === '/cdn-cgi/access/get-identity') return json({ email: 'peter@soardcharity.com', name: 'Peter Ranney' });
    if (url.pathname === '/api/live-status') return json({ live: false, phase: 'idle' });
    if (url.pathname === '/api/service-requests-admin') {
      if (req.method() === 'GET') {
        if (url.searchParams.get('count')) return json({ ok: true, success: true, ...countOf() });
        if (url.searchParams.get('id')) {
          const id = Number(url.searchParams.get('id'));
          const r = requests.find((x) => x.id === id);
          return r ? json({ ok: true, success: true, request: r, notes: notesById.get(id) || [] }) : json({ ok: false, error: 'Not found' }, 404);
        }
        return json({
          ok: true,
          success: true,
          requests,
          counts: countOf(),
          watcher: { configured: true, connected: true, lastPollAt: nowIso(1) },
          me: 'peter@soardcharity.com',
        });
      }
      if (req.method() === 'POST') {
        const body = JSON.parse(req.postData() || '{}');
        if (body.action === 'create') {
          const created = {
            id: nextId++,
            title: body.title,
            details: body.details,
            pageUrl: body.pageUrl || null,
            priority: body.priority === 'urgent' ? 'urgent' : 'normal',
            status: 'submitted',
            submittedBy: 'peter@soardcharity.com',
            submittedName: 'Peter',
            branch: null,
            sessionAgent: null,
            prUrl: null,
            prNumber: null,
            summary: null,
            checks: null,
            createdAt: nowIso(0),
            updatedAt: nowIso(0),
            noteCount: 0,
          };
          requests.unshift(created);
          notesById.set(created.id, []);
          return json({ ok: true, success: true, request: created, counts: countOf() });
        }
        if (body.action === 'comment') {
          const id = Number(body.id);
          const list = notesById.get(id) || [];
          const note = { id: Date.now(), requestId: id, author: 'peter@soardcharity.com', authorKind: 'staff', body: body.body, createdAt: nowIso(0) };
          list.push(note);
          notesById.set(id, list);
          const r = requests.find((x) => x.id === id);
          if (r) r.noteCount = list.length;
          return json({ ok: true, success: true, note, request: r, notes: list });
        }
        if (body.action === 'setup-key') {
          const key = 'a'.repeat(48);
          return json({ ok: true, success: true, key, source: 'd1', command: `security add-generic-password -U -s soard-sr -a AGENT_KEY -w '${key}'` });
        }
      }
    }
    if (url.pathname.startsWith('/api/')) return json({ success: true, ok: true, items: [], entries: [], deploys: [], changes: [] });
    return req.continue();
  });
  await page.goto(`${base}/admin/${hash}`, { waitUntil: 'networkidle2' });
  await page.waitForSelector('.sr-root', { timeout: 15000 });
  await pause(400);
  return page;
}

try {
  console.log('Desktop Service Requests list (1440×900)');
  const page = await open(1440, 900, '#requests');
  ok(await page.$eval('.side-nav [aria-current="page"] .nav-label', (e) => e.textContent) === 'Service Requests', 'Service Requests is active in sidebar');
  ok(await page.$eval('.side-nav a[href="#requests"] .nav-count', (e) => e.textContent) === '3', 'sidebar badge shows 3 open requests');
  ok((await page.$$('.sr-row')).length === 3, 'lists all 3 open requests');
  ok(await page.$eval('.sr-watcher', (e) => e.textContent.includes('Watcher live')), 'shows live watcher status');
  await page.screenshot({ path: join(OUT, 'sr-list-desktop.png') });

  console.log('Detail view (ready_for_review)');
  await page.click('.sr-row');
  await page.waitForSelector('.sr-banner', { timeout: 5000 });
  await pause(300);
  ok(await page.$eval('.sr-banner', (e) => e.textContent.includes('Waiting for human review')), 'shows human review gate banner');
  ok(await page.$eval('.sr-root', (e) => e.textContent.includes('Added Acme Builders')), 'shows agent summary');
  await page.screenshot({ path: join(OUT, 'sr-detail-desktop.png') });

  // Add a staff note
  await page.type('#sr-note-input', 'Looks right, please check mobile padding too.');
  await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Add note')?.click());
  await pause(400);
  ok(await page.$eval('.sr-notes', (e) => e.textContent.includes('check mobile padding')), 'staff note appended');

  // Back to list and open New Request modal
  await page.click('.sr-back');
  await page.waitForSelector('.sr-list', { timeout: 5000 });
  await pause(300);
  await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '+ New request')?.click());
  await page.waitForSelector('#sr-new-title', { timeout: 5000 });
  await pause(250);
  await page.screenshot({ path: join(OUT, 'sr-new-modal.png') });
  await page.type('#sr-title', 'Add spring gala date to homepage banner');
  await page.type('#sr-page', '/');
  await page.type('#sr-details', 'Update the homepage announcement bar to mention the Spring Gala on May 15.');
  await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Submit request')?.click());
  await page.waitForSelector('.sr-back', { timeout: 5000 });
  await pause(300);
  ok(await page.$eval('.sr-root', (e) => e.textContent.includes('Add spring gala date to homepage banner')), 'new request created and opened');

  // Watcher setup dialog
  await page.click('.sr-back');
  await page.waitForSelector('.sr-watcher', { timeout: 5000 });
  await page.click('.sr-watcher');
  await page.waitForSelector('#sr-setup-title', { timeout: 5000 });
  await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Show Keychain setup command'))?.click());
  await page.waitForSelector('.sr-code', { timeout: 5000 });
  await pause(250);
  ok(await page.$eval('.sr-code', (e) => e.textContent.includes('security add-generic-password -U -s soard-sr')), 'watcher setup shows Keychain command');
  ok(page.errors.length === 0, `no desktop errors (${page.errors.join(' | ')})`);
  await page.close();

  console.log('Mobile 390×844');
  const mob = await open(390, 844, '#requests');
  const over = await mob.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  ok(over <= 0, `mobile no horizontal overflow (${over})`);
  await mob.screenshot({ path: join(OUT, 'sr-list-mobile.png') });
  ok(mob.errors.length === 0, `no mobile errors (${mob.errors.join(' | ')})`);
  await mob.close();
} finally {
  await browser.close();
  server.close();
}
console.log(fails.length ? `${fails.length} failed` : 'All passed');
process.exit(fails.length ? 1 : 0);
