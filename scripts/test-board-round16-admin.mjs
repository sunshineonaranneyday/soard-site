/**
 * test-board-round16-admin.mjs: the founders' Board admin and the board page, as Board QA round 16's admin tester (and
 * the members' tester's first finding) found them (Nov 29 2026), each on the page itself. The real handlers behind the
 * real sign-in middleware on an in-memory D1 and R2, as scripts/test-board-round15-admin.mjs does; Google and Resend
 * faked. Made-up people only.
 *   L1  A signed copy put in by hand (After the meeting → The signed copy → Upload it, no signature on record), then Mark
 *       as draft, a word fixed and approved again: the board page links "The minutes as written" and "An earlier signed
 *       copy" and says the minutes changed after it, Print prints the Word file, never "The minutes, signed", Board's
 *       card doesn't tick "Signed copy kept", and Taylor's For you asks her to sign. The control: the same copy, the
 *       minutes approved as it was put in (the signed copy, as ever); and Taylor's own signature through the same steps.
 *       At 1280 and 390
 *   L2  The tester's two tabs: tab A open on draft minutes; tab B fixes the words and approves them; tab A types "fifty"
 *       over the same words. No question: "Not saved" in the approved-minutes words, the read-only view, "fifty" kept in
 *       Typed here and not saved, and a private note typed after saves. A clash in a private note still asks, and the
 *       save line says "Not saved yet" behind the question, never "Saving…". At 1280 and 390
 *   L3  Signed again: approved, signed, its copy made; marked as draft, changed, approved and signed again. Until the new
 *       copy is made, the board page, Print it all and Documents give the Word file and call the first copy "An earlier
 *       signed copy", beside "The signed copy is being made."; Board's card the same. Once it's made, the new copy is
 *       the minutes, signed. At 1280 and 390
 * Screenshots land in test-results/board-round16-admin/. Exits non-zero on any failure.
 *
 *   PORT=5571 node scripts/test-board-round16-admin.mjs        (ONLY=L1,L3 runs those steps alone)
 */
import puppeteer from 'puppeteer';
import http from 'node:http';
import { mkdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { createD1 } from '../tests/lib/d1-shim.mjs';
import { onRequest as middleware, _resetKeyCacheForTests } from '../functions/api/_middleware.js';
import * as boardAdmin from '../functions/api/board-admin.js';
import * as boardPortal from '../functions/api/board-portal.js';
import * as boardFile from '../functions/api/board-file.js';
import { saveMeeting, getMeeting, provideBoardFinance, approveMinutes } from '../functions/api/_board.js';
import { saveNotes, sendNotes } from '../functions/api/_board-notes.js';
import { signMinutes, buildMinutesRecord } from '../functions/api/_board-minutes-sign.js';
import { cleanMeeting, fileTitle } from '../public/admin/board-shared.js';
import { inOneAtlantaDay } from './lib/atlanta-day.mjs';

await inOneAtlantaDay(10); // (a run of up to 10 minutes stays on one day in Atlanta, the day it dates what it makes by)

const ROOT = new URL('..', import.meta.url).pathname;
const OUT = join(ROOT, 'test-results/board-round16-admin/');
mkdirSync(OUT, { recursive: true });
const failures = [];
const ok = (cond, msg) => { if (!cond) failures.push(msg); console.log(`${cond ? '  ✓' : '  ✗'} ${msg}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const day = (n) => new Date(Date.now() + n * 86400000).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const ONLY = (process.env.ONLY || '').split(',').filter(Boolean);
const FOUNDER = 'jane@soardcharity.com';
const ALEX = 'alex.board@example.com';
const TAYLOR = 'taylor.board@example.net';
const PEOPLE = {
  'jane-doe': { name: 'Jane Doe', group: 'team', title: 'Co-Founder/President', order: 1 },
  'alex-rivera': { name: 'Alex Rivera', group: 'board', title: 'Board Chair', organization: 'Rivera Builders', order: 1 },
  'sam-ortiz': { name: 'Sam Ortiz', group: 'board', title: 'Board Treasurer', order: 2 },
  'taylor-nguyen': { name: 'Taylor Nguyen', group: 'board', title: 'Board Secretary', seat: 'secretary', order: 3 },
  'maria-example': { name: 'Maria Example', group: 'board', title: 'Board Member', order: 4 },
  'kim-park': { name: 'Kim Park', group: 'board', title: 'Board Member', order: 5 },
};
const EMAILS = [['alex-rivera', ALEX], ['sam-ortiz', 'sam.board@example.org'], ['taylor-nguyen', TAYLOR], ['maria-example', 'maria.board@example.com']];
const BOARD = ['alex-rivera', 'sam-ortiz', 'taylor-nguyen', 'maria-example', 'kim-park'];
const MINUTES_STAY = 'These minutes are approved, so they can’t change here. Mark them as draft first to change them.';
const UNSURE = 'The site didn’t answer, so we can’t tell yet whether that was saved. Reload the page in a moment to see.';
const WIDTHS = [1280, 390];

// ── Sign-in: an RS256 Access token made here, for whoever the request says it is ──
const certsKey = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const jwk = { ...(await crypto.subtle.exportKey('jwk', certsKey.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
const b64u = (bytes) => Buffer.from(bytes).toString('base64url');
async function tokenFor(email) {
  const now = Math.floor(Date.now() / 1000);
  const h = b64u(JSON.stringify({ alg: 'RS256', kid: 'k1', typ: 'JWT' }));
  const p = b64u(JSON.stringify({ iss: 'https://soard.cloudflareaccess.com', aud: ['aud-tag'], email, iat: now, nbf: now, exp: now + 3600 }));
  return `${h}.${p}.${b64u(new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', certsKey.privateKey, new TextEncoder().encode(`${h}.${p}`))))}`;
}
class FakeR2 {
  constructor() { this.map = new Map(); }
  async put(key, bytes, opts) { const b = bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : bytes?.arrayBuffer ? new Uint8Array(await bytes.arrayBuffer()) : new Uint8Array(bytes); this.map.set(key, { bytes: b, type: opts?.httpMetadata?.contentType }); }
  async get(key) { const o = this.map.get(key); return o ? { body: o.bytes, size: o.bytes.length, httpMetadata: { contentType: o.type }, arrayBuffer: async () => o.bytes.buffer.slice(o.bytes.byteOffset, o.bytes.byteOffset + o.bytes.byteLength) } : null; }
  async head(key) { const o = this.map.get(key); return o ? { size: o.bytes.length, httpMetadata: { contentType: o.type } } : null; }
  async delete(key) { this.map.delete(key); }
}

// ── The database, which can be made to fail a statement (`fault`: its SQL matching `re`, `n` times) ──
const DB0 = await createD1();
let fault = null;
const DB = new Proxy(DB0, {
  get: (t, k) => {
    if (k !== 'prepare') return typeof t[k] === 'function' ? t[k].bind(t) : t[k];
    return (sql) => {
      const st = t.prepare(sql);
      if (!fault || !fault.re.test(sql)) return st;
      const wrap = (s) => new Proxy(s, { get: (x, m) => (['all', 'first', 'run'].includes(m) ? async (...a) => { if (fault && fault.n > 0) { fault.n -= 1; fault.failed += 1; throw new Error('D1_ERROR: Network connection lost.'); } return x[m](...a); } : m === 'bind' ? (...a) => wrap(x.bind(...a)) : typeof x[m] === 'function' ? x[m].bind(x) : x[m]) });
      return wrap(st);
    };
  },
});
for (const sql of [
  'CREATE TABLE team (slug TEXT PRIMARY KEY, name TEXT, "group" TEXT, order_num INTEGER, data TEXT NOT NULL, updated_at TEXT)',
  'CREATE TABLE reveal_board_emails (slug TEXT PRIMARY KEY, email TEXT NOT NULL, updated_at TEXT)',
  'CREATE TABLE site_config (key TEXT PRIMARY KEY, data TEXT, updated_at TEXT)',
  'CREATE TABLE kids (slug TEXT PRIMARY KEY, name TEXT, year INTEGER, data TEXT)',
  'CREATE TABLE community (slug TEXT PRIMARY KEY, data TEXT)',
  'CREATE TABLE events (slug TEXT PRIMARY KEY, data TEXT)',
  'CREATE TABLE audit_log (id INTEGER PRIMARY KEY, user_email TEXT, action TEXT, entity_type TEXT, entity_slug TEXT, entity_name TEXT, changes TEXT, path TEXT, git_status TEXT, created_at TEXT)',
]) await DB0.exec(sql);
for (const [slug, d] of Object.entries(PEOPLE)) await DB0.prepare('INSERT INTO team (slug, name, "group", data) VALUES (?, ?, ?, ?)').bind(slug, d.name, d.group, JSON.stringify({ slug, status: 'active', ...d })).run();
for (const [slug, email] of EMAILS) await DB0.prepare('INSERT INTO reveal_board_emails (slug, email) VALUES (?, ?)').bind(slug, email).run();
await DB0.prepare('INSERT INTO site_config (key, data) VALUES (?, ?)').bind('reveals', JSON.stringify({ reveals: [], upcoming: [] })).run();

// ── The outside world, faked: Google Calendar keeps its events, Resend keeps what it sent ──
const { privateKey: saPem } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const env = {
  GOOGLE_CALENDAR_KEY: JSON.stringify({ type: 'service_account', client_email: 'reader@example.iam.gserviceaccount.com', client_id: '1234567890', project_id: 'example-project', private_key: saPem }),
  DB, FILES: new FakeR2(), CF_ACCESS_TEAM_DOMAIN: 'soard', CF_ACCESS_AUD: 'aud-tag', RESEND_API_KEY: 're_test',
  AI: { run: async () => { throw new Error('test: Workers AI down'); }, toMarkdown: async (f) => ({ name: f.name, format: 'markdown', data: '' }) },
};
const google = { events: {}, calls: [] };
const mail = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init = {}) => {
  const url = String(input?.url || input);
  if (url === 'https://soard.cloudflareaccess.com/cdn-cgi/access/certs') return Response.json({ keys: [jwk] });
  if (url.startsWith('https://api.resend.com/')) { const b = JSON.parse(init.body); mail.push(...[].concat(b)); return Response.json(Array.isArray(b) ? { data: b.map((_, i) => ({ id: `em_${i}` })) } : { id: 'em_1' }); }
  if (url === 'https://oauth2.googleapis.com/token') return Response.json({ access_token: 'g-test', expires_in: 3600 });
  if (url.startsWith('https://www.googleapis.com/calendar/v3/')) {
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    const u = new URL(url);
    const id = decodeURIComponent(u.pathname.split('/').pop());
    google.calls.push({ method, id: method === 'POST' ? body?.id : id, body });
    if (method === 'GET' && u.pathname.endsWith('/events')) return Response.json({ items: [] });
    if (method === 'POST') {
      const e = { ...body, status: 'confirmed', hangoutLink: 'https://meet.google.com/abc-defg-hij', conferenceData: { conferenceId: 'abc-defg-hij' }, attendees: (body.attendees || []).map((a) => ({ ...a, responseStatus: 'needsAction' })) };
      google.events[e.id] = e;
      return Response.json(e);
    }
    const e = google.events[id];
    if (!e) return Response.json({ error: { message: 'Not Found' } }, { status: 404 });
    if (method === 'PATCH') Object.assign(e, body);
    return Response.json(e);
  }
  if (/^https:\/\/(admin|gmail|meet|www)\.googleapis\.com\//.test(url)) return Response.json({ items: [], members: [], messages: [], files: [], conferenceRecords: [] });
  if (!/^https?:\/\/(localhost|127\.0\.0\.1)/.test(url)) return Response.json({ error: 'test: no outside calls' }, { status: 502 });
  return realFetch(input, init);
};
_resetKeyCacheForTests();
provideBoardFinance(async () => ({
  at: new Date().toISOString(),
  months: Array.from({ length: 12 }, (_, i) => ({ month: new Date(Date.UTC(2025, 10 + i, 15)).toISOString().slice(0, 7), income: 80000, makeovers: 40000, store: 12000, operating: 18000, storeSales: 25000, net: 10000 })),
  ytd: { year: 2026, through: day(0), income: 900000, makeovers: 500000, store: 150000, operating: 200000, net: 50000 },
  lastYtd: { year: 2025, through: day(-365), income: 800000, makeovers: 480000, store: 140000, operating: 200000, net: -20000 },
  cash: { today: 375000, lowest: { dollars: 210000, week: day(40) }, cautiousLowest: { dollars: 180000, week: day(47) }, in13Weeks: 260000, floor: 150000, belowFloor: false },
  perMakeover: { count: 12, average: 21000 },
}));

// ── The meetings ──
const board = (slug) => ({ slug, name: PEOPLE[slug].name, kind: 'board' });
const typed = { kind: 'typed', name: '', at: new Date().toISOString() };
const AGENDA = [
  { title: 'Call to order', items: [{ title: 'Roll call' }] },
  { title: 'Finance', items: [{ id: 'i_r16ytd', title: 'Year to date', presenter: 'Sam Ortiz', who: ['sam-ortiz'] }, { id: 'i_r16bud', title: 'The 2027 budget' }] },
];
const V1 = 'Budget passed at forty thousand.';
const V2 = 'Budget passed at fifty thousand.';
const V45 = 'Budget passed at forty-five thousand.';
const make = (date, more = {}) => saveMeeting(DB, cleanMeeting({ date, start: '08:00', end: '10:00', location: 'Example Hall', attendance: BOARD.map(board), sections: AGENDA, agendaFrom: typed, ...more }), { by: FOUNDER });
const TAYLOR_W = { member: { slug: 'taylor-nguyen', name: 'Taylor Nguyen', email: TAYLOR, seat: 'secretary' }, admin: false };
const TAYLOR_M = { slug: 'taylor-nguyen', name: 'Taylor Nguyen', email: TAYLOR, seat: 'secretary', title: 'Board Secretary' };
let ago = 0;
/** Held a day further back each time: Taylor's typed notes sent, the Word file the send kept saying "forty thousand" */
async function heldSent() {
  ago += 1;
  const m = await make(day(-ago), { shared: true });
  await saveNotes(env, m.id, { changes: { 'r:alex-rivera': 'present', 'r:sam-ortiz': 'present', 'r:taylor-nguyen': 'present', 'n:i_r16bud': V1 } }, TAYLOR_W);
  await sendNotes(env, m.id, TAYLOR_W);
  return getMeeting(DB, m.id);
}
/** A real one-page PDF, so the board page and Print draw it */
async function pdfOf(words) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  page.drawText(words, { x: 72, y: 700, size: 14, font: await doc.embedFont(StandardFonts.Helvetica) });
  return new Uint8Array(await doc.save());
}
const withWords = (m, words, note = null) => ({ ...m, sections: m.sections.map((s) => ({ ...s, items: s.items.map((it) => (it.id === 'i_r16bud' ? { ...it, notes: words, ...(note !== null ? { staffNote: note } : {}) } : it)) })) });
// (as another tab saves it: the founder, over the copy the site has)
const fix = async (id, words, note = null) => saveMeeting(DB, withWords(await getMeeting(DB, id), words, note), { by: FOUNDER, edit: true, env });
const toDraft = async (id) => saveMeeting(DB, { ...(await getMeeting(DB, id)), minutes: 'draft', approvedOn: '' }, { by: FOUNDER, edit: true, env });
const approveNow = (id) => approveMinutes(env, id, { on: day(0), by: FOUNDER, press: true });
const signNow = (id) => signMinutes(env, id, TAYLOR_M, { mark: { type: 'typed', text: 'Taylor Nguyen', style: 'script' }, consent: true });
/** The signed copy made from the signature now on record, as the site's browser makes it after the answer (a stand-in printer) */
const makeNow = async (id) => (await buildMinutesRecord(env, id, { render: async () => pdfOf('Signed minutes: the signature page') })).id;

// ── The server ──
const ROUTES = { '/api/board-admin': boardAdmin, '/api/board-portal': boardPortal, '/api/board-file': boardFile };
const csp = (() => {
  const lines = readFileSync(join(ROOT, 'public/_headers'), 'utf8').split('\n');
  const at = lines.findIndex((l) => l.trim() === '/admin/*');
  return lines.slice(at + 1).find((l) => /^\s+Content-Security-Policy:/.test(l)).split('Content-Security-Policy:')[1].trim();
})();
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64');
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const who = req.headers['x-test-user'] || '';
    if (url.pathname === '/cdn-cgi/access/get-identity') { res.writeHead(who ? 200 : 401, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(who ? { email: who, name: '' } : {})); return; }
    if (url.pathname.startsWith('/cdn-cgi/imagedelivery/')) { res.writeHead(200, { 'Content-Type': 'image/png' }); res.end(PNG); return; }
    if (url.pathname.startsWith('/api/')) {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string' && !['host', 'connection', 'content-length'].includes(k)) headers.set(k, v);
      if (who) headers.set('CF-Access-JWT-Assertion', await tokenFor(who));
      const request = new Request(url, { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks), duplex: 'half' });
      const ctx = { request, env, data: {}, waitUntil: (p) => { Promise.resolve(p).catch(() => {}); } };
      ctx.next = async () => {
        const mod = ROUTES[url.pathname];
        const fn = mod?.[`onRequest${req.method[0]}${req.method.slice(1).toLowerCase()}`] || mod?.onRequest;
        if (fn) return fn(ctx);
        return Response.json({ success: true, ok: true, items: [], pages: 1, files: [], entries: [] });
      };
      const out = await middleware(ctx);
      res.writeHead(out.status, Object.fromEntries(out.headers));
      res.end(Buffer.from(await out.arrayBuffer()));
      return;
    }
    let path = join(ROOT, 'public', decodeURIComponent(url.pathname));
    if (existsSync(path) && statSync(path).isDirectory()) path = join(path, 'index.html');
    if (!existsSync(path)) { res.writeHead(404); res.end('Not found'); return; }
    const head = { 'Content-Type': TYPES[extname(path)] || 'application/octet-stream' };
    if (url.pathname.startsWith('/admin/')) head['Content-Security-Policy'] = csp;
    res.writeHead(200, head);
    res.end(readFileSync(path));
  } catch (err) {
    res.writeHead(500); res.end(String(err?.stack || err));
  }
});
const PORT = Number(process.env.PORT ?? 5571);
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
const SITE = `http://127.0.0.1:${server.address().port}`;

// ── The browser (one at a time) ──
const browser = await puppeteer.launch({ headless: 'shell', protocolTimeout: 400000, args: ['--no-sandbox', '--disable-gpu', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--disable-background-timer-throttling'] });
const errs = [];
async function open(path, { width = 1280, height = 900, as = FOUNDER } = {}) {
  const page = await browser.newPage();
  page.setDefaultTimeout(30000);
  await page.setViewport({ width, height });
  await page.setExtraHTTPHeaders({ 'x-test-user': as });
  page.on('pageerror', (e) => errs.push(`PAGEERROR ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|imagedelivery|fonts\.gstatic|x-test-user|ERR_INTERNET_DISCONNECTED/.test(m.text())) errs.push(m.text().slice(0, 300)); });
  page.on('dialog', async (d) => { await d.accept().catch(() => {}); });
  await page.evaluateOnNewDocument(() => {
    window.__toasts = [];
    const seen = new WeakSet();
    new MutationObserver(() => {
      for (const t of document.querySelectorAll('.toast, .bp-toast.is-on')) { const s = t.textContent.replace(/\s+/g, ' ').trim(); if (!seen.has(t) || t.__said !== s) { seen.add(t); t.__said = s; if (s) window.__toasts.push(s); } }
    }).observe(document, { childList: true, subtree: true, characterData: true, attributes: true });
  });
  await page.goto(`${SITE}${path}`, { waitUntil: 'networkidle0' });
  await sleep(1500);
  return page;
}
async function step(name, fn) {
  if (ONLY.length && !ONLY.some((x) => name.startsWith(`${x}:`))) return;
  console.log(`\n${name}`);
  try { await fn(); } catch (err) {
    const why = String(err?.message || err).split('\n')[0];
    failures.push(`${name}: a step stopped: ${why}`);
    console.log(`  ✗ a step stopped: ${why}`);
  }
}
const toasts = (page) => page.evaluate(() => window.__toasts || []);
const shot = (page, name) => page.screenshot({ path: join(OUT, `${name}.png`) });
const question = (page, ms = 6000) => page.waitForSelector('.ask-overlay [data-ask]', { timeout: ms }).then(() => true, () => false);
const answer = async (page, which) => { await page.click(`.ask-overlay [data-ask="${which}"]`); await sleep(400); };
async function press(page, sel, re) {
  const h = await page.evaluateHandle((s, src) => [...document.querySelectorAll(s)].find((x) => new RegExp(src).test(x.textContent.trim()) && !x.disabled && x.offsetParent) || null, sel, re.source);
  if (!(await h.evaluate((x) => !!x))) throw new Error(`no button “${re.source}” in ${sel}`);
  await h.evaluate((x) => x.scrollIntoView({ block: 'center' }));
  await h.click();
}
const savedLine = (page) => page.evaluate(() => document.querySelector('.bm-saved')?.textContent.trim() || '');
const site = (id) => getMeeting(DB0, id);
const openStep = (page, re) => page.evaluate((src) => [...document.querySelectorAll('.bm-path__btn')].find((e) => new RegExp(src).test(e.textContent.trim()))?.click(), re.source);
/**
 * The page's next `saves` save-meeting answers lost (`how`: 'after', the site did its work and the page got a 502;
 * 'before', it never reached the site), and every one of Board's quick looks failing too (a 502) while armed
 */
async function cut(page, how, { saves = 1 } = {}) {
  const cdp = await page.createCDPSession();
  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*/api/board-admin*', requestStage: 'Request' }] });
  const st = { armed: true, saves, log: [] };
  const t0 = Date.now();
  const at = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`;
  const bad = (id) => cdp.send('Fetch.fulfillRequest', { requestId: id, responseCode: 502, responseHeaders: [{ name: 'Content-Type', value: 'text/html' }], body: Buffer.from('<html>502 Bad gateway</html>').toString('base64') });
  cdp.on('Fetch.requestPaused', async (ev) => {
    try {
      const body = ev.request.postData || '';
      if (st.armed && ev.request.method === 'POST' && /"action":"save-meeting"/.test(body) && st.saves > 0) {
        st.saves -= 1;
        if (how === 'before') { st.log.push(`${at()} save: never reached the site`); await bad(ev.requestId); return; }
        const r = await realFetch(ev.request.url, { method: 'POST', headers: ev.request.headers, body });
        st.log.push(`${at()} save: the site said ${r.status}, the page got a 502`);
        await bad(ev.requestId);
        return;
      }
      if (st.armed && ev.request.method === 'GET' && /board-admin\?quick/.test(ev.request.url)) { st.log.push(`${at()} look: 502`); await bad(ev.requestId); return; }
      if (ev.request.method === 'POST' && /"action":"save-meeting"/.test(body)) st.log.push(`${at()} save: passed`);
      await cdp.send('Fetch.continueRequest', { requestId: ev.requestId });
    } catch (e) { st.log.push(`ERR ${e.message}`); }
  });
  return st;
}
/** Whether the page said "Saved" and then that it couldn't tell */
const savedThenUnsure = (said) => { const i = said.indexOf('Saved'); return i >= 0 && said.slice(i).some((t) => t.includes(UNSURE)); };

/** A signed copy put in by hand, the way the card's Upload it sends it (the real upload route, its fingerprint kept) */
async function uploadHand(id) {
  const fd = new FormData();
  fd.append('file', new File([await pdfOf('Signed minutes: Budget passed at forty thousand.')], 'Signed minutes, Q4 2026 Board Meeting.pdf', { type: 'application/pdf' }));
  fd.append('ownerType', 'meeting'); fd.append('ownerId', id); fd.append('kind', 'signed');
  const r = await realFetch(`${SITE}/api/board-admin?upload=1`, { method: 'POST', headers: { 'x-test-user': FOUNDER, Origin: SITE }, body: fd });
  const j = await r.json();
  if (!j.ok) throw new Error(`upload: ${r.status} ${j.error}`);
  return j.file;
}
/** Alex's board page for a meeting: its record links, the line under them, and Print it all's minutes */
async function boardPage(id, width, { print = true, as = ALEX, tag = '' } = {}) {
  const A = await open(`/admin/board/#/meetings/${id}`, { width, as });
  await sleep(1500);
  const links = await A.evaluate(() => [...document.querySelectorAll('.bp-aghero__links a')].map((a) => `${a.textContent.trim()} → ${a.getAttribute('href') || ''}`));
  const lines = await A.evaluate(() => [...document.querySelectorAll('.mfix-signed')].map((x) => x.textContent.trim()));
  if (tag) await shot(A, tag);
  let caps = [];
  if (print) {
    await A.evaluate(() => { window.print = () => { window.__printed = (window.__printed || 0) + 1; setTimeout(() => dispatchEvent(new Event('afterprint')), 1500); }; });
    await press(A, 'button', /^Print it all$/);
    for (let i = 0; i < 80; i++) { await sleep(500); if (await A.evaluate(() => window.__printed)) break; }
    caps = (await A.evaluate(() => [...document.querySelectorAll('.bpp .bpp-cap')].map((x) => x.textContent.trim()))).filter((c) => /^The minutes|signed copy/.test(c));
  }
  await A.close();
  return { links, lines, caps };
}
/** Board's card (After the meeting): the signed copy's task, as the founder sees it */
async function cardTask(id, width, tag = '') {
  const J = await open(`/admin/#board/meeting/${id}`, { width });
  await J.waitForSelector('.bm-top');
  await openStep(J, /^Minutes/);
  await sleep(900);
  const task = await J.evaluate(() => [...document.querySelectorAll('.bm-wrap .bm-task')].map((li) => ({ cls: li.className, text: li.innerText.replace(/\s+/g, ' ').trim() })).find((x) => /signed copy|Signed by/i.test(x.text)) || null);
  if (tag) { await J.evaluate(() => [...document.querySelectorAll('.bm-wrap .bm-task')].find((li) => /signed copy|Signed by/i.test(li.innerText))?.scrollIntoView({ block: 'center' })); await sleep(300); await shot(J, tag); }
  await J.close();
  return task || { cls: '', text: '' };
}
/** Whether Taylor's For you asks her to sign this meeting's minutes */
async function taylorAsked(id, width) {
  const T = await open('/admin/board/', { width, as: TAYLOR });
  await sleep(1500);
  const asked = await T.evaluate((mid) => [...document.querySelectorAll('.bp-forme a')].some((a) => a.getAttribute('href') === `#/meetings/${mid}` && /Sign the minutes/.test(a.textContent)), id);
  await T.close();
  return asked;
}
/** Documents: this meeting's rows in Every meeting's files */
async function documentsRows(id, width) {
  const A = await open('/admin/board/#/documents', { width, as: ALEX });
  await sleep(2500);
  await A.evaluate(() => { const b2 = [...document.querySelectorAll('.bp-library button')].find((x) => /Show\s\d+\searlier/.test(x.textContent)); b2?.click(); });
  await sleep(800);
  const rows = await A.evaluate((mid) => { const head = [...document.querySelectorAll('.bp-libmeet')].find((x) => x.querySelector(`a[href="#/meetings/${mid}"]`)); return head ? [...head.querySelectorAll('.bp-file')].map((li) => li.innerText.replace(/\s+/g, ' ').trim()) : null; }, id);
  if (!rows) console.log('   (documents:', JSON.stringify(await A.evaluate(() => ({ hash: location.hash, lib: document.querySelector('.bp-library')?.innerText.replace(/\s+/g, ' ').slice(0, 600), heads: [...document.querySelectorAll('.bp-libmeet a')].map((a) => a.getAttribute('href')) }))), ')');
  await A.close();
  return rows || [];
}

try {
  // ═══ L1: a signed copy put in by hand is held to the words it was put in against ═══
  for (const width of WIDTHS) {
    await step(`L1: a signed copy put in by hand, then Mark as draft, a word fixed and approved again, at ${width}: an earlier copy on the board page, in Print and on Board’s card; Taylor is asked to sign`, async () => {
      const m = await heldSent();
      await approveNow(m.id);
      const hand = await uploadHand(m.id);
      await toDraft(m.id);
      await fix(m.id, V2);
      await approveNow(m.id);
      const word = (await getMeeting(DB, m.id)).files.find((f) => f.kind === 'minutes');
      const p = await boardPage(m.id, width, { tag: `l1-hand-alex-${width}` });
      ok(p.links.length === 2 && /^The minutes as written/.test(p.links[0]) && p.links[0].includes(word.id) && /^An earlier signed copy/.test(p.links[1]) && p.links[1].includes(hand.id), `the page links “The minutes as written” and “An earlier signed copy” (${JSON.stringify(p.links)})`);
      ok(p.lines.some((l) => /^A signed copy was put in .+\. The minutes changed after that\.$/.test(l)), `it says the minutes changed after it (${JSON.stringify(p.lines)})`);
      ok(p.caps[0]?.startsWith(`The minutes as written · ${fileTitle(word.name)}`) && p.caps[1]?.startsWith('An earlier signed copy · Signed minutes'), `Print prints the Word file, the copy only as an earlier one (${JSON.stringify(p.caps)})`);
      ok(!p.caps.some((c) => /^The minutes, signed/.test(c)), 'never “The minutes, signed”');
      const t = await cardTask(m.id, width, `l1-hand-card-${width}`);
      ok(/is-todo/.test(t.cls) && !/Signed copy kept/.test(t.text) && t.text.includes('The minutes changed after the signed copy was put in. The secretary is asked to sign them again.') && t.text.includes('An earlier signed copy'), `Board’s card doesn’t tick it, and says why (${t.cls}: ${t.text})`);
      ok(await taylorAsked(m.id, width), 'Taylor’s For you asks her to sign them');
    });
    await step(`L1: the control, the same copy with the minutes approved as it was put in, at ${width}: the signed copy, as ever`, async () => {
      const m = await heldSent();
      await approveNow(m.id);
      const hand = await uploadHand(m.id);
      const p = await boardPage(m.id, width);
      ok(p.links.length === 2 && /^The signed copy/.test(p.links[1]) && p.links[1].includes(hand.id), `the page links “The signed copy” (${JSON.stringify(p.links)})`);
      ok(!p.lines.length, `no line under it (${JSON.stringify(p.lines)})`);
      ok(p.caps.length === 1 && p.caps[0].startsWith('The minutes, signed · Signed minutes'), `Print prints it as the minutes, signed (${JSON.stringify(p.caps)})`);
      const t = await cardTask(m.id, width);
      ok(/is-done/.test(t.cls) && /Signed copy kept/.test(t.text), `Board’s card: Signed copy kept (${t.cls}: ${t.text})`);
      ok(!(await taylorAsked(m.id, width)), 'Taylor isn’t asked');
    });
    await step(`L1: the control with Taylor’s own signature, through the same steps, at ${width}: the same rule`, async () => {
      const m = await heldSent();
      await approveNow(m.id);
      await signNow(m.id);
      await makeNow(m.id);
      await toDraft(m.id);
      await fix(m.id, V2);
      await approveNow(m.id);
      const p = await boardPage(m.id, width, { tag: `l1-secretary-alex-${width}` });
      ok(p.links.length === 2 && /^An earlier signed copy/.test(p.links[1]), `the page links “An earlier signed copy” (${JSON.stringify(p.links)})`);
      ok(p.lines.some((l) => /^Signed by Taylor Nguyen, .+\. The minutes changed after that\.$/.test(l)), `“The minutes changed after that” (${JSON.stringify(p.lines)})`);
      ok(p.caps[0]?.startsWith('The minutes as written · ') && p.caps[1]?.startsWith('An earlier signed copy · '), `Print prints the Word file (${JSON.stringify(p.caps)})`);
      const t = await cardTask(m.id, width, `l1-secretary-card-${width}`);
      ok(/is-todo/.test(t.cls) && t.text.includes('The minutes changed after they were signed. The secretary is asked to sign them again.'), `Board’s card: asked to sign again, not ticked (${t.cls}: ${t.text})`);
      ok(await taylorAsked(m.id, width), 'Taylor is asked');
    });
  }

  // ═══ L2: a clash with approved minutes is never a question ═══
  for (const width of WIDTHS) {
    await step(`L2: the tester’s two tabs, at ${width}: no question; “Not saved” in the approved-minutes words, the read-only view, “fifty” kept to copy; a private note after saves`, async () => {
      const m = await heldSent();
      const A = await open(`/admin/#board/meeting/${m.id}`, { width });
      await A.waitForSelector('.bm-top');
      await sleep(2500);
      // tab B, as the API sends it: the words fixed, then approved
      await fix(m.id, V45);
      await approveNow(m.id);
      const h = await A.evaluateHandle(() => [...document.querySelectorAll('textarea')].find((t) => /forty thousand/.test(t.value)));
      ok(await h.evaluate((x) => !!x), 'tab A shows the words as it opened them');
      await h.evaluate((x) => x.scrollIntoView({ block: 'center' }));
      await h.focus();
      await A.evaluate((x) => { const i = x.value.indexOf('forty'); x.setSelectionRange(i, i + 5); }, h);
      await A.keyboard.type('fifty');
      // (the save line watched the while: never "Saving…" behind a question)
      const seen = [];
      for (let i = 0; i < 30; i++) { await sleep(330); seen.push(await A.evaluate(() => [!!document.querySelector('.ask'), document.querySelector('.bm-saved')?.textContent.trim() || ''])); }
      ok(!seen.some(([q]) => q), `no question (${JSON.stringify(seen.filter(([q]) => q).slice(0, 2))})`);
      const said = await toasts(A);
      ok(said.some((t) => t.includes(`Not saved: ${MINUTES_STAY}`)), `refused in the approved-minutes words (${JSON.stringify(said)})`);
      ok(await A.evaluate(() => !!document.querySelector('.bm-stay__line')), 'the read-only view, with Mark as draft');
      const box = await A.evaluate(() => [...document.querySelectorAll('.bm-stay')].map((x) => x.innerText.replace(/\s+/g, ' ')).join(' | '));
      ok(box.includes('Typed here and not saved') && box.includes(V2), `“fifty” kept in Typed here and not saved (${box.slice(0, 240)})`);
      let now = await site(m.id);
      ok(now.minutes === 'approved' && now.sections[1].items[1].notes === V45, `the site: approved, “forty-five” (${now.minutes}, ${now.sections[1].items[1].notes})`);
      await shot(A, `l2-twotab-${width}`);
      // (round 16 polish: the Board sees it switch in Every file, and its siblings, each label on one line while there's
      // room, measured: its height against one line of its font, and what's in its row beside it)
      const seenSwitches = await A.evaluate(() => [...document.querySelectorAll('.bf-seen')].map((b) => {
        const t = b.querySelector('.bf-seen__t');
        const r = t.getBoundingClientRect();
        const line = parseFloat(getComputedStyle(t).lineHeight) || parseFloat(getComputedStyle(t).fontSize) * 1.3;
        const row = b.closest('.bf-file')?.getBoundingClientRect();
        return { label: t.textContent.trim(), lines: Math.round(r.height / line), right: Math.round(b.getBoundingClientRect().right), rowRight: row ? Math.round(row.right) : 0 };
      }));
      ok(seenSwitches.length > 0 && seenSwitches.every((x) => x.lines === 1 && x.right <= x.rowRight), `the Board sees it switch’s label on one line, inside its row (${JSON.stringify(seenSwitches)})`);
      await A.evaluate(() => document.querySelector('.bf-seen')?.scrollIntoView({ block: 'center' }));
      await shot(A, `l2-seen-${width}`);
      // a private note on the same item still saves
      await A.evaluate(() => { const x = [...document.querySelectorAll('.bd-menu > summary')].find((e) => (e.getAttribute('aria-label') || '') === 'More for The 2027 budget'); x?.scrollIntoView({ block: 'center' }); x?.click(); });
      await sleep(400);
      await A.evaluate(() => [...document.querySelectorAll('.bd-menu[open] .bd-menu__item')].find((e) => /Private note/.test(e.textContent))?.click());
      await sleep(600);
      await A.keyboard.type('Ask Sam about the reserve');
      await sleep(6000);
      now = await site(m.id);
      ok(String(now.sections[1].items[1].staffNote || '').includes('Ask Sam about the reserve'), `the private note saved (“${now.sections[1].items[1].staffNote || ''}”)`);
      ok(/^Saved/.test(await savedLine(A)), `the save line: “${await savedLine(A)}”`);
      await A.close();
    });
  }
  await step('L2: a clash in a private note still asks, at 1280: the save line says “Not saved yet” behind the question, never “Saving…”; Keep what’s here keeps the note, and the words typed are refused and kept to copy', async () => {
    const m = await heldSent();
    const A = await open(`/admin/#board/meeting/${m.id}`, { width: 1280 });
    await A.waitForSelector('.bm-top');
    await sleep(2500);
    await fix(m.id, V45, 'Theirs: ask the bank');
    await approveNow(m.id);
    // a private note typed here, then the words
    await A.evaluate(() => { const x = [...document.querySelectorAll('.bd-menu > summary')].find((e) => (e.getAttribute('aria-label') || '') === 'More for The 2027 budget'); x?.scrollIntoView({ block: 'center' }); x?.click(); });
    await sleep(300);
    await A.evaluate(() => [...document.querySelectorAll('.bd-menu[open] .bd-menu__item')].find((e) => /Private note/.test(e.textContent))?.click());
    await sleep(300);
    await A.keyboard.type('Mine: ask Sam');
    const h = await A.evaluateHandle(() => [...document.querySelectorAll('textarea')].find((t) => /forty thousand/.test(t.value)));
    await h.focus();
    await A.evaluate((x) => { const i = x.value.indexOf('forty'); x.setSelectionRange(i, i + 5); }, h);
    await A.keyboard.type('fifty');
    const asked = await question(A, 8000);
    ok(asked, 'the private note’s clash asks');
    const q = await A.evaluate(() => document.querySelector('.ask')?.innerText.replace(/\s+/g, ' ') || '');
    ok(/The 2027 budget/.test(q), `about the item (${q.slice(0, 200)})`);
    const lines = [];
    for (let i = 0; i < 6; i++) { lines.push(await savedLine(A)); await sleep(250); }
    ok(lines.every((l) => l === 'Not saved yet'), `the save line behind it: ${JSON.stringify([...new Set(lines)])}`);
    await shot(A, 'l2-note-question-1280');
    await answer(A, 'yes');
    await sleep(7000);
    const said = await toasts(A);
    ok(said.some((t) => t.includes(`Not saved: ${MINUTES_STAY}`)), `the words typed refused in the approved-minutes words (${JSON.stringify(said)})`);
    const box = await A.evaluate(() => [...document.querySelectorAll('.bm-stay')].map((x) => x.innerText.replace(/\s+/g, ' ')).join(' | '));
    ok(box.includes(V2), '“fifty” kept to copy');
    const now = await site(m.id);
    ok(String(now.sections[1].items[1].staffNote || '').includes('Mine: ask Sam') && now.sections[1].items[1].notes === V45, `Keep what’s here: the note is this tab’s, the words the site’s (${now.sections[1].items[1].staffNote} / ${now.sections[1].items[1].notes})`);
    await A.close();
  });

  // ═══ L3: signed again, the copy from the first signature is an earlier one until the new one is made ═══
  for (const width of WIDTHS) {
    await step(`L3: signed, marked as draft, changed, approved and signed again, at ${width}: until the new copy is made, the Word file is the minutes and the first copy an earlier one; once it’s made, the new copy`, async () => {
      const m = await heldSent();
      await approveNow(m.id);
      await signNow(m.id);
      const first = await makeNow(m.id);
      await toDraft(m.id);
      await fix(m.id, V2);
      await approveNow(m.id);
      await signNow(m.id);
      const word = (await getMeeting(DB, m.id)).files.find((f) => f.kind === 'minutes');
      let p = await boardPage(m.id, width, { tag: `l3-making-alex-${width}` });
      ok(p.links.length === 2 && p.links[0].includes(word.id) && /^An earlier signed copy/.test(p.links[1]) && p.links[1].includes(first), `the page links the Word file and “An earlier signed copy” (${JSON.stringify(p.links)})`);
      ok(p.lines.some((l) => /^Signed by Taylor Nguyen, .+\. The signed copy is being made\.$/.test(l)), `“The signed copy is being made.” (${JSON.stringify(p.lines)})`);
      ok(p.caps[0]?.startsWith('The minutes as written · ') && p.caps[1]?.startsWith('An earlier signed copy · ') && !p.caps.some((c) => /^The minutes, signed/.test(c)), `Print prints the Word file, the first copy as an earlier one (${JSON.stringify(p.caps)})`);
      let rows = await documentsRows(m.id, width);
      ok(rows.some((r) => /Signed minutes, .+ An earlier signed copy · PDF/.test(r)) && !rows.some((r) => / Signed minutes · PDF/.test(r)), `Documents calls it an earlier signed copy (${JSON.stringify(rows)})`);
      const t = await cardTask(m.id, width, `l3-making-card-${width}`);
      ok(/is-done/.test(t.cls) && /Signed by Taylor Nguyen/.test(t.text) && t.text.includes('The signed copy is being made.') && t.text.includes('An earlier signed copy'), `Board’s card: signed, the copy being made, the first an earlier one (${t.cls}: ${t.text})`);
      ok(!(await taylorAsked(m.id, width)), 'Taylor isn’t asked again');
      // the new copy made
      const second = await makeNow(m.id);
      p = await boardPage(m.id, width, { tag: `l3-made-alex-${width}` });
      ok(/^The signed copy/.test(p.links[1] || '') && p.links[1].includes(second), `the page links the new copy (${JSON.stringify(p.links)})`);
      ok(p.caps.length === 1 && p.caps[0].startsWith('The minutes, signed · Signed minutes'), `Print prints the new copy as the minutes, signed (${JSON.stringify(p.caps)})`);
      rows = await documentsRows(m.id, width);
      ok(rows.some((r) => /Signed minutes, .+ Signed minutes · PDF/.test(r) && r.includes('An earlier signed copy')), `Documents: the new one as Signed minutes, the first beside it as an earlier copy (${JSON.stringify(rows)})`);
    });
  }
} finally {
  await browser.close().catch(() => {});
  server.close();
  globalThis.fetch = realFetch;
}
const bad = errs.filter((e) => !/Content Security Policy/.test(e));
ok(!bad.length, `no page errors (${bad.slice(0, 3).join(' | ')})`);
console.log(failures.length ? `\n${failures.length} failed:\n- ${failures.join('\n- ')}` : '\nAll passed.');
process.exit(failures.length ? 1 : 0);
