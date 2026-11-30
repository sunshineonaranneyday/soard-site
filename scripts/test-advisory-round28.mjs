/**
 * test-advisory-round28.mjs: Advisory Board QA round 28 (the page's halves), in a real browser
 * ============================================================================
 * Run it (public/admin/advisory-admin.js) in the admin's own styles, every request answered by the real handlers over an
 * in-memory D1. Made-up people only; Resend and Cloudflare Access are faked, nothing leaves this machine.
 *   6  every "may not have gone" and "didn't go" line is under Waiting on you, seen without opening anything, and counted
 *      there, whatever it's about (an introduction's or a fundraiser's inside a closed fold included); it stays on its row
 *   7  a closed ask's line isn't offered anywhere; Send it again's toast follows what happened (refused again: a note, never
 *      green; sent: good news)
 *   1, 3  the ask's email refused for Rex: the card says so in the press's words and offers Email it, to just him, its box
 *      naming him; it goes, and the line and the button go
 *   5  the site's email not set up: a member's row says so, with no button to press until it's set up
 *  10b the emails switch says what still goes while it's off
 * At 1280 and 390 (nothing wider than the screen). Screenshots land in test-results/advisory-round28/. Exits non-zero on
 * any failure or page error.
 *   PORT=5541 node scripts/test-advisory-round28.mjs
 */
import puppeteer from 'puppeteer';
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';
import { createD1 } from '../tests/lib/d1-shim.mjs';
import * as runApi from '../functions/api/advisory-admin.js';
import { writeState } from '../functions/api/_board-roles.js';
import { servesPage } from '../tests/lib/local-only.mjs';

const ROOT = new URL('..', import.meta.url).pathname;
const OUT = join(ROOT, 'test-results/advisory-round28/');
mkdirSync(OUT, { recursive: true });
const PORT = Number(process.env.PORT || 5541);
const failures = [];
const ok = (cond, msg) => { if (!cond) failures.push(msg); console.log(`${cond ? '  ✓' : '  ✗'} ${msg}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const STAFF = 'quinn.founderqa@soardcharity.com';

// ── Resend (refusing the addresses in `refuseTo`, its own 422) and Access, faked ──
const access = { groups: [], policies: [] };
const sent = [];
const refuseTo = new Set();
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url);
  if (url.host === 'api.resend.com') {
    const list = [JSON.parse(init.body)].flat();
    if (list.some((m) => [m.to].flat().some((t) => refuseTo.has(t)))) return Response.json({ message: 'qa: refused' }, { status: 422 });
    sent.push(...list.map((m) => ({ ...m, key: init.headers?.['Idempotency-Key'] || '' })));
    return Response.json({ data: list.map((_, i) => ({ id: `em_${sent.length}_${i}` })) });
  }
  if (url.host === 'api.cloudflare.com' && url.pathname.startsWith('/client/v4/accounts/acct/access/')) {
    const method = init.method || 'GET';
    const path = url.pathname.replace('/client/v4/accounts/acct', '');
    const okr = (result) => Response.json({ success: true, result });
    if (path === '/access/groups' && method === 'GET') return okr(access.groups);
    if (path === '/access/groups' && method === 'POST') { const g = { id: 'g1', ...JSON.parse(init.body) }; access.groups.push(g); return okr(g); }
    if (path === '/access/groups/g1' && method === 'GET') return okr(access.groups[0]);
    if (path === '/access/groups/g1' && method === 'PUT') { Object.assign(access.groups[0], JSON.parse(init.body)); return okr(access.groups[0]); }
    if (path === '/access/policies' && method === 'GET') return okr(access.policies);
    if (path === '/access/policies' && method === 'POST') { const p = { id: 'p1', ...JSON.parse(init.body) }; access.policies.push(p); return okr(p); }
    if (path === '/access/apps' && method === 'GET') return okr([{ aud: 'aud-admin', name: 'SOARD admin', policies: access.policies.map((p) => ({ id: p.id })) }]);
  }
  if (url.hostname === 'hooks.slack.test') return new Response('ok');
  return realFetch(input, init);
};

const DB = await createD1();
const env = { DB, RESEND_API_KEY: 'r', SLACK_WEBHOOK_URL: 'https://hooks.slack.test/x', CF_ACCOUNT_ID: 'acct', CF_ACCESS_API_TOKEN: 'a', CF_ACCESS_AUD: 'aud-admin' };
await DB.exec('CREATE TABLE team (slug TEXT PRIMARY KEY, name TEXT, "group" TEXT, order_num INTEGER, data TEXT NOT NULL, updated_at TEXT)');
await DB.exec('CREATE TABLE reveal_board_emails (slug TEXT PRIMARY KEY, email TEXT NOT NULL, updated_at TEXT)');
await DB.exec('CREATE TABLE audit_log (id INTEGER PRIMARY KEY AUTOINCREMENT, user_email TEXT, action TEXT, entity_type TEXT, entity_slug TEXT, entity_name TEXT, changes TEXT, path TEXT, git_status TEXT, created_at TEXT)');
await DB.exec('CREATE TABLE IF NOT EXISTS kids (slug TEXT PRIMARY KEY, name TEXT, year INTEGER, data TEXT NOT NULL, updated_at TEXT)');
await DB.prepare('INSERT INTO team (slug, name, "group", order_num, data) VALUES (?, ?, ?, 0, ?)').bind('quinn-founderqa', 'Quinn Founderqa', 'team', JSON.stringify({ slug: 'quinn-founderqa', name: 'Quinn Founderqa', group: 'team', role: 'founder', status: 'active' })).run();
await writeState(DB, 'settings', { admins: [STAFF] });
const emails = (on) => writeState(DB, 'advisory', { emails: on, lead: '' });
const onPeople = async (slug, name, email = '') => {
  await DB.prepare('INSERT INTO team (slug, name, "group", order_num, data) VALUES (?, ?, ?, 0, ?)').bind(slug, name, 'advisory', JSON.stringify({ slug, name, group: 'advisory', status: 'active', publishStatus: 'published' })).run();
  if (email) await DB.prepare('INSERT INTO reveal_board_emails (slug, email) VALUES (?, ?)').bind(slug, email).run();
};

// ── The admin shell around Run it ──
const adminHtml = readFileSync(join(ROOT, 'public/admin/index.html'), 'utf8');
const adminStyles = [...adminHtml.slice(0, adminHtml.indexOf('<script')).matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join('\n');
const runHtml = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Advisory Board harness</title><style>${adminStyles}</style></head>
<body><div class="app"><aside class="sidebar"></aside><div class="main"><div id="root"></div></div></div>
<script type="module">
import { h, render } from './vendor.js';
import { AdvisoryArea } from './advisory-admin.js';
window.__toasts = [];
const addToast = (msg, kind) => { window.__toasts.push({ msg, kind }); };
render(h(AdvisoryArea, { tab: 'members', addToast }), document.getElementById('root'));
</script></body></html>`;
const TYPES = { '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2', '.png': 'image/png', '.webp': 'image/webp', '.ico': 'image/x-icon' };
const server = createServer((req, res) => {
  let path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (path.endsWith('/')) path += 'index.html';
  if (path === '/admin/__run.html') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(runHtml); }
  const file = join(ROOT, 'public', path);
  if (file.startsWith(join(ROOT, 'public')) && existsSync(file) && statSync(file).isFile()) { res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' }); return res.end(servesPage(file, readFileSync(file))); }
  res.writeHead(404); res.end('not found');
});
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
const SITE = `http://127.0.0.1:${PORT}`;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==', 'base64');
async function answer(req) {
  const url = new URL(req.url());
  if (url.pathname === '/api/advisory-admin') {
    const request = new Request(`https://site.test${url.pathname}${url.search}`, { method: req.method(), body: req.method() === 'POST' ? req.postData() : undefined, headers: { 'content-type': 'application/json' } });
    const waits = [];
    const ctx = { env, request, data: { userEmail: STAFF }, waitUntil: (p) => waits.push(p) };
    const q = console.error; console.error = () => {};
    let r;
    try { r = req.method() === 'POST' ? await runApi.onRequestPost(ctx) : await runApi.onRequestGet(ctx); } finally { console.error = q; }
    await Promise.all(waits).catch(() => {});
    return req.respond({ status: r.status, contentType: 'application/json', body: Buffer.from(await r.arrayBuffer()) });
  }
  if (url.hostname !== '127.0.0.1') return req.respond(req.resourceType() === 'script' ? { status: 200, contentType: 'text/javascript', body: '' } : { status: 200, contentType: 'image/png', body: PNG });
  if (url.pathname.startsWith('/api/')) return req.respond({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
  return false;
}

const browser = await puppeteer.launch({ headless: 'shell', args: ['--disable-gpu', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] });
const errors = [];
const text = (page, sel) => page.$eval(sel, (el) => el.textContent.replace(/\s+/g, ' ').trim()).catch(() => '');
const clickText = (page, sel, re) => page.evaluate((s, src) => { const el = [...document.querySelectorAll(s)].find((x) => new RegExp(src).test(x.textContent.trim())); if (el) { el.click(); return true; } return false; }, sel, re.source);
const toasts = (page) => page.evaluate(() => window.__toasts.map((t) => `[${t.kind}] ${t.msg}`));
async function open(width) {
  const page = await browser.newPage();
  await page.setViewport({ width, height: width < 600 ? 844 : 900, deviceScaleFactor: 1, isMobile: width < 500, hasTouch: width < 500 });
  await page.setRequestInterception(true);
  page.on('request', async (req) => { try { if (await answer(req) === false) req.continue(); } catch (e) { console.error(e); req.respond({ status: 500, body: '{}' }); } });
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  page.on('dialog', (d) => d.accept());
  await page.goto(`${SITE}/admin/__run.html`, { waitUntil: 'networkidle0' });
  await page.waitForSelector('.ar-card', { timeout: 10000 });
  await sleep(300);
  return page;
}
const settle = async (page) => { await page.waitForNetworkIdle({ idleTime: 400, timeout: 15000 }).catch(() => {}); await sleep(300); };
/** The careful "this emails…" question, read and answered yes (./ask.js) */
const askBox = (page) => page.evaluate(() => document.querySelector('.ask')?.textContent.replace(/\s+/g, ' ').trim() || '');
const agree = async (page) => { await sleep(400); await page.evaluate(() => document.querySelector('.ask [data-ask=yes]')?.click()); };
/** Waiting on you, as someone sees it: its count, and each line that's visible with its buttons */
const waiting = (page) => page.evaluate(() => {
  const card = [...document.querySelectorAll('.ar-card')].find((c) => c.querySelector('h3')?.textContent.startsWith('Waiting on you'));
  const lines = [...card.querySelectorAll('.ar-sendlist li')].map((li) => ({ text: li.querySelector('span')?.textContent.replace(/\s+/g, ' ').trim(), seen: li.checkVisibility(), button: li.querySelector('button')?.textContent.trim() || '' }));
  return { count: Number(card.querySelector('.ar-count')?.textContent || 0), lines };
});
const fits = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const reset = async () => {
  for (const t of ['advisory_outbox', 'advisory_asks', 'advisory_answers', 'advisory_intros', 'advisory_hosted', 'advisory_links']) await DB.prepare(`DELETE FROM ${t}`).run().catch(() => {});
  await DB.prepare("DELETE FROM team WHERE \"group\" = 'advisory'").run();
  await DB.prepare('DELETE FROM reveal_board_emails').run();
  await writeState(DB, 'advisory-mail', {});
  sent.length = 0;
  refuseTo.clear();
  env.RESEND_API_KEY = 'r';
};
const { ensureAdvisory, addIntro, requestHost } = await import('../functions/api/_advisory.js');
await ensureAdvisory(DB);
const { syncBoardAccess } = await import('../functions/api/_board-access.js');
const old = new Date(Date.now() - 2 * 86_400_000).toISOString();
const row = (key, kind, ref, email, msg, outcome, extra = {}) => DB.prepare("INSERT INTO advisory_outbox (key, kind, ref, email, msg, idem, owed_at, tried_at, lost_at, outcome) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
  .bind(key, kind, ref, email, JSON.stringify(msg), `advisory-${key}`, old, old, extra.lost ? old : null, outcome).run();

for (const width of [1280, 390]) {
  const W = width === 390 ? 'p' : 'd';
  console.log(`At ${width}`);

  // ── 6 and 7: every line under Waiting on you, counted; a closed ask's nowhere; the toast follows what happened ──
  await reset();
  await emails(true);
  const rex = { slug: `rex-waitqa${W}`, email: `rex.wait${W}@example.org` };
  const bo = { slug: `bo-waitqa${W}`, email: `bo.wait${W}@example.org` };
  await onPeople(rex.slug, `Rex Waitqa${W}`, rex.email);
  await onPeople(bo.slug, `Bo Waitqa${W}`, bo.email);
  await syncBoardAccess(env);
  {
    // (an introduction moved into "All introductions" by its status, its update to Bo that may not have gone; a fundraiser
    // marked Not now, its update to Rex that the email service refused; a closed ask whose email to Rex may not have gone)
    const intro = await addIntro(DB, { slug: bo.slug, email: bo.email }, { name: `Pat Waitintro${W}`, company: 'Testco', email: '', how: 'A neighbor', help: ['donor'] });
    await DB.prepare("UPDATE advisory_intros SET status = 'talking', updated_by = 'quinn' WHERE id = ?").bind(intro.id).run();
    await row(`update:intro:${intro.id}`, 'update', intro.id, bo.email, { subject: `An update on Pat Waitintro${W}`, heading: 'x', line: 'x', first: 'Bo', slug: bo.slug }, 'unsure', { lost: true });
    const host = await requestHost(DB, { slug: rex.slug, email: rex.email }, { title: `A backyard dinner ${W}`, when: 'Spring', where: 'Home' });
    await DB.prepare("UPDATE advisory_hosted SET status = 'not-now', updated_by = 'quinn' WHERE id = ?").bind(host.id).run();
    await row(`update:hosted:${host.id}`, 'update', host.id, rex.email, { subject: 'Your fundraiser', heading: 'x', line: 'Next year.', first: 'Rex', slug: rex.slug, refused: { why: 'refused', at: old, to: rex.email } }, 'refused');
    const closed = `ask_closedqa${W}aaa`;
    await DB.prepare("INSERT INTO advisory_asks (id, data, sent_at, closed_at, at, by) VALUES (?, ?, ?, ?, ?, 'x')").bind(closed, JSON.stringify({ title: 'Know a roofer?', body: '', link: '', mailed: { at: old, key: 'm1' } }), old, old, old).run();
    await row(`ask:${closed}:${rex.email}`, 'ask', closed, rex.email, { slug: rex.slug, name: `Rex Waitqa${W}` }, 'unsure', { lost: true });
    const page = await open(width);
    const w = await waiting(page);
    await page.screenshot({ path: join(OUT, `6-waiting-${width}.png`), fullPage: true });
    // (round 16 polish: notes stacked under Waiting on you, and in every list of them on Run it, apart by the card's
    // rhythm, measured: the space between one note's box and the next, never a line's width)
    const gaps = await page.evaluate(() => [...document.querySelectorAll('.ar-unsure, .ar-sendlist')].filter((l) => l.checkVisibility()).flatMap((l) => {
      const notes = [...l.querySelectorAll(':scope > li > .ar-note')].filter((n) => n.checkVisibility()).map((n) => n.getBoundingClientRect());
      return notes.slice(1).map((r, i) => Math.round(r.top - notes[i].bottom));
    }));
    ok(gaps.length > 0 && gaps.every((g) => g >= 8), `${width}, polish: stacked notes stand at least 8px apart (${JSON.stringify(gaps)})`);
    {
      const card = await page.evaluateHandle(() => [...document.querySelectorAll('.ar-card')].find((c) => c.querySelector('h3')?.textContent.startsWith('Waiting on you')));
      await card.asElement()?.screenshot({ path: join(OUT, `6-waiting-card-${width}.png`) }).catch(() => {});
    }
    ok(w.lines.some((l) => l.text === `The update on Pat Waitintro${W} to Bo may not have gone. Send it again?` && l.seen && l.button === 'Send it again'), `${width}, 6: the introduction's line is under Waiting on you, seen, with Send it again (${JSON.stringify(w.lines)})`);
    ok(w.lines.some((l) => l.text === `The update on “A backyard dinner ${W}”: The email service refused the email to Rex, so it didn’t go. Check their email on People.` && l.seen), `${width}, 1 and 6: the fundraiser's refusal is there in the press's words`);
    ok(w.count === 2 && w.lines.length === 2, `${width}, 6: and counted there (${w.count}, ${w.lines.length} lines)`);
    const all = (await page.evaluate(() => document.body.textContent)).replace(/\s+/g, ' ');
    ok(!/This month’s ask to Rex may not have gone/.test(all), `${width}, 7: a closed ask's line isn't offered anywhere`);
    ok(await page.evaluate(() => [...document.querySelectorAll('details.ar-fold')].some((d) => !d.open && /All introductions/.test(d.querySelector('summary').textContent) && d.querySelector('.ar-unsure'))), `${width}, 6: it stays on its row, inside the closed fold, too`);
    ok(await fits(page), `${width}: nothing wider than the screen`);
    // (Send it again on the refusal, refused again: a note to act on, never green)
    refuseTo.add(rex.email);
    await clickText(page, '.ar-sendlist button', /^Send it again$/);
    await settle(page);
    // (the first is the introduction's: sent, good news. Then the fundraiser's, refused again)
    let t = await toasts(page);
    ok(t.some((x) => x === '[success] Sent to Bo.'), `${width}, 7: sent is good news (${t.join(' / ')})`);
    await page.evaluate(() => window.__toasts.splice(0));
    await clickText(page, '.ar-sendlist button', /^Send it again$/);
    await settle(page);
    t = await toasts(page);
    ok(t.some((x) => x === '[error] The email service refused the email to Rex, so it didn’t go. Check their email on People.'), `${width}, 7: refused again is a note, never green (${t.join(' / ')})`);
    await page.close();
  }

  // ── 1 and 3: the ask refused for Rex at the press; Email it, to just him ──
  await reset();
  await emails(true);
  await onPeople(`ona-askqa${W}`, `Ona Askqa${W}`, `ona.ask${W}@example.org`);
  await onPeople(rex.slug, `Rex Waitqa${W}`, rex.email);
  await syncBoardAccess(env);
  {
    const page = await open(width);
    refuseTo.add(rex.email);
    await page.type('input[placeholder="Do you know a plumber who’d work with us?"]', `Know a roofer ${W}?`);
    await clickText(page, 'button', /^Put it out and email the Advisory Board$/);
    await agree(page);
    await settle(page);
    let t = await toasts(page);
    ok(t.some((x) => x === '[error] It’s out, and emailed to 1 Advisory Board member. The email service refused the email to Rex, so it didn’t go. Check their email on People.'), `${width}, 1: the press says it, as a note (${t.join(' / ')})`);
    const card = await page.evaluate(() => [...document.querySelectorAll('.ar-card')].find((c) => c.querySelector('h3')?.textContent.startsWith('This month’s ask'))?.textContent.replace(/\s+/g, ' ') || '');
    ok(card.includes('The email service refused the email to Rex, so it didn’t go. Check their email on People.'), `${width}, 3: the card names who it didn't reach, and why`);
    ok(card.includes('Email it to the Advisory Board'), `${width}, 3: and offers Email it`);
    await page.screenshot({ path: join(OUT, `3-ask-refused-${width}.png`), fullPage: true });
    refuseTo.clear();
    await page.evaluate(() => window.__toasts.splice(0));
    await clickText(page, 'button', /^Email it to the Advisory Board$/);
    await sleep(400);
    const box = await askBox(page);
    ok(/Email Rex\?/.test(box) && /This emails this month’s ask to Rex now, the one it didn’t reach\./.test(box), `${width}, 3: its box names just Rex (${box})`);
    await agree(page);
    await settle(page);
    t = await toasts(page);
    ok(t.some((x) => x === '[success] Emailed to 1 Advisory Board member.'), `${width}, 3: it goes to him (${t.join(' / ')})`);
    ok(sent.filter((m) => /^This month’s ask: /.test(m.subject) && [m.to].flat().includes(`ona.ask${W}@example.org`)).length === 1, `${width}, 3: never a second to Ona`);
    const after = (await page.evaluate(() => document.body.textContent)).replace(/\s+/g, ' ');
    ok(!after.includes('Email it to the Advisory Board') && !after.includes('refused the email to Rex'), `${width}, 3: the line and the button go`);
    ok(await fits(page), `${width}: nothing wider than the screen`);
    await page.close();
  }

  // ── 5: the site's email not set up, on a member's row; 10b: the switch's words ──
  await reset();
  await emails(true);
  await onPeople(`ivy-keyqa${W}`, `Ivy Keyqa${W}`, `ivy.key${W}@example.org`);
  await syncBoardAccess(env);
  {
    env.RESEND_API_KEY = '';
    const page = await open(width);
    await page.evaluate((s) => document.querySelector(`.ar-signin[data-slug="${s}"] button`)?.click(), `ivy-keyqa${W}`);
    await settle(page);
    const t = await toasts(page);
    ok(t.some((x) => x === `[error] The site’s email isn’t set up, so Ivy Keyqa${W}’s sign-in email didn’t go.`), `${width}, 5: said as the site's email not set up (${t.join(' / ')})`);
    const signin = await text(page, `.ar-signin[data-slug="ivy-keyqa${W}"]`);
    ok(signin.includes(`The site’s email isn’t set up, so Ivy Keyqa${W}’s sign-in email didn’t go.`) && !(await page.$(`.ar-signin[data-slug="ivy-keyqa${W}"] button`)), `${width}, 5: her row says so, with no button to press (${signin})`);
    const w = await waiting(page);
    ok(w.lines.some((l) => l.text === `The site’s email isn’t set up, so Ivy Keyqa${W}’s sign-in email didn’t go.` && !l.button), `${width}, 5 and 6: under Waiting on you too, nothing to press (${JSON.stringify(w.lines)})`);
    const sub = await page.evaluate(() => [...document.querySelectorAll('.ar-toggle')].find((x) => /Email the Advisory Board/.test(x.textContent))?.textContent.replace(/\s+/g, ' ') || '');
    ok(sub.includes('Off, it all stays on the page, except what someone sends by hand: a sign-in email sent from someone’s row under The Advisory Board, and Send it again on an email that didn’t go or may not have gone.'), `${width}, 10b: the switch says what still goes (${sub.slice(-200)})`);
    await page.screenshot({ path: join(OUT, `5-nokey-${width}.png`), fullPage: true });
    await page.close();
    env.RESEND_API_KEY = 'r';
    const page2 = await open(width);
    const signin2 = await text(page2, `.ar-signin[data-slug="ivy-keyqa${W}"]`);
    ok(signin2.includes(`The site’s email wasn’t set up, so Ivy Keyqa${W}’s sign-in email didn’t go.`) && !!(await page2.$(`.ar-signin[data-slug="ivy-keyqa${W}"] button`)), `${width}, 5: once it's set up, her row offers it again (${signin2})`);
    await page2.evaluate((s) => document.querySelector(`.ar-signin[data-slug="${s}"] button`)?.click(), `ivy-keyqa${W}`);
    await settle(page2);
    const t2 = await toasts(page2);
    ok(t2.some((x) => x === `[success] Sign-in email sent to Ivy Keyqa${W}.`), `${width}, 5: and it goes (${t2.join(' / ')})`);
    ok(!(await page2.evaluate(() => document.body.textContent)).includes('sign-in email didn’t go'), `${width}, 5: the line goes`);
    await page2.close();
  }
}

await browser.close();
server.close();
if (errors.length) { console.log('Page errors:'); for (const e of errors) console.log('  ', e); }
console.log(failures.length || errors.length ? `\n${failures.length} failed, ${errors.length} page errors` : '\nAll passed');
process.exit(failures.length || errors.length ? 1 : 0);
