/**
 * test-service-requests-admin.mjs — drive Admin → Service Requests end-to-end in a real browser
 * ============================================================================================
 * Serves public/ and runs the REAL functions/api/service-requests-admin.js and
 * functions/api/service-requests-agent.js handlers backed by an in-memory D1 SQLite database.
 * Checks:
 *   - opening #requests from the sidebar (with live open count badge)
 *   - list view with requests in submitted, in_progress, ready_for_review, pr_opened
 *   - search and status filters
 *   - opening a ready_for_review request detail view, seeing the review banner + summary + steps
 *   - adding a staff follow-up note (persisted in D1)
 *   - browser Back button (popstate) and sidebar re-click (soard-nav) returning to the list
 *   - closing and reopening a request (including clearing stale PR/summary fields + badge update)
 *   - New Service Request modal backdrop close + submission into D1
 *   - real /api/service-requests-agent poll, claim, ready_for_review, pr_opened, shipped
 *   - Herdr Deck watcher setup modal (backdrop close, Keychain command, deck sr poll / deck sr on)
 *   - mobile 390x844 layout with zero horizontal overflow on list and detail views
 * Screenshots in test-results/service-requests/. Exits non-zero on any failure.
 *
 *   node scripts/test-service-requests-admin.mjs
 */
import puppeteer from 'puppeteer';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { createD1 } from '../tests/lib/d1-shim.mjs';
import { onRequestGet as adminGet, onRequestPost as adminPost } from '../functions/api/service-requests-admin.js';
import { onRequestGet as agentGet, onRequestPost as agentPost } from '../functions/api/service-requests-agent.js';
import { ensureServiceRequestSchema, getOrCreateAgentKey } from '../functions/api/_service-requests.js';

const ROOT = new URL('..', import.meta.url).pathname;
const OUT = join(ROOT, 'test-results/service-requests/');
mkdirSync(OUT, { recursive: true });
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json' };

const DB = await createD1({ schemaFiles: ['scripts/schema.sql'] });
await ensureServiceRequestSchema(DB);
const env = { DB };
const { key: AGENT_KEY } = await getOrCreateAgentKey(env);

const makeReq = (method, path, body, headers = {}) => new Request(`http://localhost${path}`, {
  method,
  headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
  body: body ? JSON.stringify(body) : undefined,
});
const callAdmin = (method, path, body, email = 'peter@soardcharity.com') =>
  (method === 'POST' ? adminPost : adminGet)({ env, data: { userEmail: email }, request: makeReq(method, path, body) });
const callAgent = (method, body) =>
  (method === 'POST' ? agentPost : agentGet)({
    env,
    data: {},
    request: makeReq(method, '/api/service-requests-agent', body, { 'X-Agent-Key': AGENT_KEY, 'CF-Connecting-IP': '198.51.100.10' }),
  });

// Seed 3 realistic requests through the real admin + agent handlers
await callAdmin('POST', '/api/service-requests-admin', {
  action: 'create',
  title: 'Fix typo on FAQ page',
  details: 'Change "applicaiton" to "application" in question 3.',
  pageUrl: '/faq/',
  priority: 'normal',
}, 'peter@soardcharity.com');
await callAgent('POST', { action: 'claim', id: 1, branch: 'sr-1-fix-faq-typo', agent: 'gemini-4-neon-high' });
await callAgent('POST', {
  action: 'update',
  id: 1,
  status: 'pr_opened',
  summary: 'Corrected spelling in FAQ question 3.',
  checks: 'npm test passed',
  deckAskId: 801,
  prUrl: 'https://github.com/sunshineonaranneyday/soard-site/pull/91',
});

await callAdmin('POST', '/api/service-requests-admin', {
  action: 'create',
  title: 'Update volunteer shift times on How It Works',
  details: 'Morning shifts now start at 8:30 AM instead of 8:00 AM.',
  pageUrl: '/how-it-works/',
  priority: 'normal',
}, 'holly@soardcharity.com');
await callAgent('POST', { action: 'claim', id: 2, branch: 'sr-2-volunteer-shift-times', agent: 'gemini-4-neon-high' });

await callAdmin('POST', '/api/service-requests-admin', {
  action: 'create',
  title: 'Add 2026 Gala sponsor logo to event page',
  details: 'Please add Acme Builders as a Gold Sponsor on /events/gala/ with a link to their site.',
  pageUrl: '/events/gala/',
  priority: 'urgent',
}, 'linzi@soardcharity.com');
await callAgent('POST', { action: 'claim', id: 3, branch: 'sr-3-gala-sponsor-logo', agent: 'gemini-4-neon-high' });
await callAgent('POST', {
  action: 'update',
  id: 3,
  status: 'ready_for_review',
  summary: 'Added Acme Builders to the Gold Sponsor grid on /events/gala/, verified responsive spacing, and took desktop/mobile screenshots.',
  checks: 'npm test: 100% passed · astro build clean',
  deckAskId: 804,
  note: 'Ready for human review on Herdr Deck: sponsor card added and verified.',
});
// Record live watcher heartbeat via real agent GET
await callAgent('GET');

const readBody = (req) => new Promise((resolve) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
});

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/api/service-requests-admin' || url.pathname === '/api/service-requests-agent') {
    const rawBody = req.method === 'POST' ? await readBody(req) : undefined;
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
    const webReq = new Request(url.toString(), { method: req.method, headers, body: rawBody || undefined });
    const handler = url.pathname === '/api/service-requests-admin'
      ? (req.method === 'POST' ? adminPost : adminGet)
      : (req.method === 'POST' ? agentPost : agentGet);
    const out = await handler({ env, data: { userEmail: 'peter@soardcharity.com' }, request: webReq });
    res.writeHead(out.status, Object.fromEntries(out.headers.entries()));
    return res.end(await out.text());
  }
  let p = decodeURIComponent(url.pathname);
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
    if (url.pathname === '/api/service-requests-admin' || url.pathname === '/api/service-requests-agent') return req.continue();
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

  // Search and status filters
  await page.type('input[type="search"]', 'Gala');
  await pause(150);
  ok((await page.$$('.sr-row')).length === 1, 'search narrows list to matching request');
  await page.$eval('input[type="search"]', (el) => { el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); });
  await pause(150);
  await page.evaluate(() => [...document.querySelectorAll('.sr-filter')].find((b) => b.textContent.startsWith('PR opened'))?.click());
  await pause(150);
  ok((await page.$$('.sr-row')).length === 1 && (await page.$eval('.sr-row', (e) => e.textContent.includes('#1'))), 'PR opened filter shows #1 only');
  await page.evaluate(() => [...document.querySelectorAll('.sr-filter')].find((b) => b.textContent.startsWith('Open'))?.click());
  await pause(150);

  console.log('Detail view (ready_for_review) + navigation');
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
  ok(await page.$eval('.sr-notes', (e) => e.textContent.includes('check mobile padding')), 'staff note appended in D1');

  // Browser Back button returns to list (popstate)
  await page.goBack();
  await page.waitForSelector('.sr-list', { timeout: 5000 });
  await pause(200);
  ok((await page.evaluate(() => location.hash)) === '#requests', 'browser Back returns from detail to list');

  // Re-open detail and verify clicking "Service Requests" in sidebar returns to list (soard-nav)
  await page.click('.sr-row');
  await page.waitForSelector('.sr-banner', { timeout: 5000 });
  await page.click('.side-nav a[href="#requests"]');
  await page.waitForSelector('.sr-list', { timeout: 5000 });
  await pause(200);
  ok((await page.evaluate(() => location.hash)) === '#requests', 'sidebar Service Requests click returns from detail to list');

  // Close & Reopen lifecycle on #1 (pr_opened -> cancelled -> submitted with PR cleared)
  await page.evaluate(() => [...document.querySelectorAll('.sr-row')].find((r) => r.textContent.includes('#1'))?.click());
  await page.waitForSelector('.sr-back', { timeout: 5000 });
  await pause(250);
  ok(await page.$eval('.sr-root', (e) => e.textContent.includes('Open PR #91')), 'detail shows Open PR #91 before close');
  await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Close request')?.click());
  await page.waitForSelector('[data-ask="yes"]', { timeout: 5000 });
  await page.click('[data-ask="yes"]');
  await pause(400);
  ok(await page.$eval('.sr-root', (e) => e.textContent.includes('Reopen')), 'closing request switches button to Reopen');
  ok(await page.$eval('.side-nav a[href="#requests"] .nav-count', (e) => e.textContent) === '2', 'sidebar badge drops to 2 immediately');
  await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Reopen')?.click());
  await pause(400);
  ok(await page.$eval('.sr-root', (e) => e.textContent.includes('Waiting to start') && !e.textContent.includes('Open PR #91')), 'reopening returns to Waiting to start and clears stale PR link');
  ok(await page.$eval('.side-nav a[href="#requests"] .nav-count', (e) => e.textContent) === '3', 'sidebar badge returns to 3 immediately');

  // Back to list and test New Request modal (backdrop click + submit)
  await page.click('.sr-back');
  await page.waitForSelector('.sr-list', { timeout: 5000 });
  await pause(250);
  await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '+ New request')?.click());
  await page.waitForSelector('#sr-new-title', { timeout: 5000 });
  await pause(200);
  // Clicking the dark backdrop closes the dialog
  await page.mouse.click(20, 20);
  await pause(200);
  ok((await page.$('#sr-new-title')) === null, 'clicking outside New Request modal closes it');

  // Re-open and submit a real request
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
  ok(await page.$eval('.sr-root', (e) => e.textContent.includes('Add spring gala date to homepage banner')), 'new request created in D1 and opened');
  ok(await page.$eval('.side-nav a[href="#requests"] .nav-count', (e) => e.textContent) === '4', 'sidebar badge updates to 4');

  // Real agent endpoint picks up the newly created request #4
  const queueRes = await (await fetch(`${base}/api/service-requests-agent`, { headers: { 'X-Agent-Key': AGENT_KEY } })).json();
  ok(queueRes.ok && queueRes.pending.some((r) => r.id === 4), 'real /api/service-requests-agent returns newly submitted #4 in pending queue');

  // Edit the waiting request #4 via the Edit modal and verify D1 persistence
  await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Edit')?.click());
  await page.waitForSelector('#sr-new-title', { timeout: 5000 });
  await page.$eval('#sr-title', (el) => { el.value = 'Add Spring Gala date (May 15) to homepage banner'; el.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.select('#sr-priority', 'urgent');
  await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Save changes')?.click());
  await pause(400);
  ok(await page.$eval('.sr-root', (e) => e.textContent.includes('May 15') && e.textContent.includes('Urgent')), 'editing a waiting request updates title and priority in D1');

  // Advance #4 through agent lifecycle to shipped and verify all 5 progress steps show checkmarks
  await callAgent('POST', { action: 'claim', id: 4, branch: 'sr-4-spring-gala-banner', agent: 'gemini-4-neon-high' });
  await callAgent('POST', { action: 'update', id: 4, status: 'shipped', prUrl: 'https://github.com/sunshineonaranneyday/soard-site/pull/92', summary: 'Updated announcement bar with May 15 date.' });
  await page.reload({ waitUntil: 'networkidle2' });
  await page.waitForSelector('.sr-steps', { timeout: 10000 });
  await pause(300);
  const doneSteps = await page.$$eval('.sr-step.is-done', (els) => els.length);
  ok(doneSteps === 5, `shipped request marks all 5 progress steps done (${doneSteps})`);
  ok(await page.$eval('.sr-root', (e) => !e.textContent.includes('Close request') && !e.textContent.includes('Edit')), 'shipped request hides Edit and Close buttons');
  await page.screenshot({ path: join(OUT, 'sr-shipped-desktop.png') });

  // Watcher setup dialog (screenshot + CLI text + backdrop close)
  await page.click('.sr-back');
  await page.waitForSelector('.sr-watcher', { timeout: 5000 });
  await page.click('.sr-watcher');
  await page.waitForSelector('#sr-setup-title', { timeout: 5000 });
  await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Show Keychain setup command'))?.click());
  await page.waitForSelector('.sr-code', { timeout: 5000 });
  await pause(250);
  await page.screenshot({ path: join(OUT, 'sr-watcher-modal.png') });
  const setupText = await page.$eval('.kd-dialog', (e) => e.textContent);
  ok(setupText.includes('security add-generic-password -U -s soard-sr'), 'watcher setup shows Keychain command');
  ok(setupText.includes('deck sr poll') && !setupText.includes('deck sr-poll'), 'watcher setup names deck sr poll');
  ok(setupText.includes('deck sr on && deck sr status'), 'watcher setup includes deck sr on && deck sr status');
  await page.mouse.click(20, 20);
  await pause(200);
  ok((await page.$('#sr-setup-title')) === null, 'clicking outside Watcher Setup modal closes it');

  ok(page.errors.length === 0, `no desktop errors (${page.errors.join(' | ')})`);
  await page.close();

  console.log('Mobile 390×844');
  const mob = await open(390, 844, '#requests');
  const overList = await mob.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  ok(overList <= 0, `mobile list no horizontal overflow (${overList})`);
  await mob.screenshot({ path: join(OUT, 'sr-list-mobile.png') });
  await mob.click('.sr-row');
  await mob.waitForSelector('.sr-back', { timeout: 5000 });
  await pause(250);
  const overDetail = await mob.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  ok(overDetail <= 0, `mobile detail no horizontal overflow (${overDetail})`);
  await mob.screenshot({ path: join(OUT, 'sr-detail-mobile.png') });
  ok(mob.errors.length === 0, `no mobile errors (${mob.errors.join(' | ')})`);
  await mob.close();
} finally {
  await browser.close();
  server.close();
}
console.log(fails.length ? `${fails.length} failed` : 'All passed');
process.exit(fails.length ? 1 : 0);
