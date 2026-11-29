/**
 * Board QA round 16 (Nov 29 2026), the privacy tester's findings:
 *   F1  a signature and a new wording can't both land unseen: a signature counts only on the wording it was made on.
 *       The paper's save goes only while no signature landed since it read who had signed; a signature only while the
 *       wording it signed is still one the paper takes a signature on. Whichever is second is refused as one press after
 *       the other is: the save asked "Do they sign the new version?" naming who signed, the signature told "It changed
 *       while you had it open. Read it again, then sign." Typed, a member's own signed copy, initials and answers, and a
 *       paper read as its file
 *   F2  the secretary's signature on approved minutes and Delete this meeting: the signature goes only while the meeting
 *       is there as read; whichever is second, the signature is refused in words, or the delete takes it with it. No
 *       chain event or agreement for a signature that didn't land
 *   F3  a press on a meeting that's gone answers in words (404 "That meeting was deleted a moment ago."), never a 500,
 *       and does none of its later steps (patchMeeting refuses it for every caller)
 *   F4  Delete this meeting takes everything kept beside it: every table with a meeting_id column and every board_state
 *       row made from its id (the minutes' Undo record above all), found here by the database and the source
 *   F5  Delete this meeting says Google's "tries again" words only when its own write owed an invite's cancel
 * The races run both presses with every database call a round trip, every interleaving made, and also the one press
 * run whole just before each statement of the other. Each press is swept: every statement failing once in turn after a
 * clean control, and each write landing with its answer lost, the words judged against what the database and the fakes
 * show. Made-up people only (the repo is public). Run: node --test tests/board-round16-privacy.test.mjs
 */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { generateKeyPairSync } from 'node:crypto';
import { createD1 } from './lib/d1-shim.mjs';
import { holdClockAt } from './lib/clock.mjs';
import { onRequest, _resetKeyCacheForTests } from '../functions/api/_middleware.js';
import * as admin from '../functions/api/board-admin.js';
import * as portal from '../functions/api/board-portal.js';
import * as board from '../functions/api/_board.js';
import * as invites from '../functions/api/_board-invite.js';
import { maybeRunSigning, checkChain } from '../functions/api/_board-sign.js';
import { signedMinutes } from '../functions/api/_board-minutes-sign.js';
import { clearTokenCache } from '../functions/api/_google-calendar.js';
import { stateReady } from '../functions/api/_board-roles.js';
import { ensureAsks } from '../functions/api/_board-asks.js';
import * as shared from '../public/admin/board-shared.js';

const { todayEastern, cleanMeeting } = shared;
const TEAM = 'soard';
const AUD = 'aud-tag';
const ISS = `https://${TEAM}.cloudflareaccess.com`;
const FOUNDER = 'jane@soardcharity.com';
const ALEX = 'alex.board@example.com';
const SAM = 'sam.board@example.org';
const TAYLOR = 'taylor.board@example.net';
const KIM = 'kim.board@example.com';
const MIN = 60_000;
const DAY = 86_400_000;
const YEAR = Number(todayEastern().slice(0, 4));
/** The words a press says when nothing of it landed */
const NOTHING = /nothing was (changed|sent|signed)|couldn’t check (your sign-in|People)|couldn’t open the board’s records|so nothing|wasn’t kept/i;
const WRONG = /Something went wrong|Reload the page to see what was saved/i;
const UNSURE = /can’t tell yet/;
const CHANGED = 'It changed while you had it open. Read it again, then sign.';
const ASKED = 'Do they sign the new version?';
const GONE_WORDS = /^(That meeting was deleted a moment ago\.|That meeting is gone|That meeting isn’t on the board page)/;
const b64u = (bytes) => Buffer.from(bytes).toString('base64url');
const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const jwk = { ...(await crypto.subtle.exportKey('jwk', pair.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
const tokens = new Map();
async function signIn(email) {
  const had = tokens.get(email);
  if (had && had.exp - 600 > Date.now() / 1000 && had.iat <= Date.now() / 1000) return had.jwt;
  const now = Math.floor(Date.now() / 1000);
  const h = b64u(JSON.stringify({ alg: 'RS256', kid: 'k1', typ: 'JWT' }));
  const p = b64u(JSON.stringify({ iss: ISS, aud: [AUD], email, iat: now, nbf: now, exp: now + 3600 }));
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, new TextEncoder().encode(`${h}.${p}`));
  const jwt = `${h}.${p}.${b64u(new Uint8Array(sig))}`;
  tokens.set(email, { jwt, iat: now, exp: now + 3600 });
  return jwt;
}
const { privateKey: PEM } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const GOOGLE_KEY = JSON.stringify({ type: 'service_account', client_email: 'site@example.iam.gserviceaccount.com', private_key: PEM, token_uri: 'https://oauth2.googleapis.com/token' });
const inDays = (n) => new Date(Date.parse(`${todayEastern()}T12:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const PEOPLE = [
  ['jane-doe', { name: 'Jane Doe', group: 'team', title: 'Co-Founder/President', role: 'founder' }],
  ['alex-rivera', { name: 'Alex Rivera', group: 'board', title: 'Board Chair', seat: 'chair' }],
  ['sam-ortiz', { name: 'Sam Ortiz', group: 'board', title: 'Board Treasurer' }],
  ['taylor-nguyen', { name: 'Taylor Nguyen', group: 'board', title: 'Board Secretary', seat: 'secretary' }],
  ['kim-park', { name: 'Kim Park', group: 'board', title: 'Board Member' }],
];
const EMAILS = [['alex-rivera', ALEX], ['sam-ortiz', SAM], ['taylor-nguyen', TAYLOR], ['kim-park', KIM]];

// ─── The database not answering one statement, losing an answer, or taking a round trip ───
// Every statement a press makes is counted (one in a batch too, which then fails whole, as D1's does), and the k-th
// fails once: before it runs (`fail`), or after the database took it (`lost`). Board's own table setup is left out.
// `slow`: each call waits that many turns of the event loop first, as a real round trip to D1 does (the tester's
// /__qa/yield), so two presses' reads and writes interleave; a batch still runs whole, with nothing in between.
// `before`: another press run whole just before this press's k-th call (a batch is one call), so every point between
// one press's calls is a place the other one lands
let raw;
let fault = null; // { k, seen, failed, mode, only }
let slow = 0;
let before = null; // { k, seen, fn, busy, ran, out }
const SETUP = /^\s*(CREATE|ALTER|PRAGMA)\b/i;
const WRITES = /^\s*(INSERT|UPDATE|DELETE|REPLACE|WITH)\b/i;
const hit = (sql) => {
  if (!fault || SETUP.test(String(sql || '')) || (fault.only && !fault.only.test(String(sql || '')))) return false;
  const i = fault.seen++;
  if (i !== fault.k) return false;
  fault.failed.push(String(sql));
  return true;
};
const LOST = () => new Error('D1_ERROR: Network connection lost.');
const trip = async () => { for (let i = 0; i < slow; i++) await new Promise((r) => setImmediate(r)); };
const meanwhile = async (sql) => {
  if (!before || before.busy || SETUP.test(String(sql || ''))) return;
  if (before.seen++ !== before.k) return;
  before.busy = true;
  before.ran = true;
  try { before.out = await before.fn(); } catch (err) { before.out = { status: 'threw', body: { error: String(err?.message || err) } }; } finally { before.busy = false; }
};
const wrap = (st) => new Proxy(st, {
  get: (s, m) => (['all', 'first', 'run'].includes(m) ? async (...a) => {
    await trip();
    await meanwhile(s._sql);
    if (!hit(s._sql)) return s[m](...a);
    if (fault.mode === 'lost') await s[m](...a);
    throw LOST();
  } : m === 'bind' ? (...a) => wrap(s.bind(...a)) : typeof s[m] === 'function' ? s[m].bind(s) : s[m]),
});
const hookedDB = () => new Proxy({}, {
  get: (_, k) => (k === 'prepare' ? (sql) => wrap(raw.prepare(sql))
    : k === 'batch' ? async (stmts) => {
      await trip();
      await meanwhile(stmts[0]?._sql);
      let lost = false;
      for (const s of stmts) if (hit(s._sql)) { if (fault.mode !== 'lost') throw LOST(); lost = true; }
      const r = await raw.batch(stmts);
      if (lost) throw LOST();
      return r;
    }
      : typeof raw[k] === 'function' ? raw[k].bind(raw) : raw[k]),
});

let env;
const files = new Map();
let mail;
let google; // the board's calendar: { events, calls, deletes }
let resendKeys;
let googleDeleteDown = 0;
const realFetch = globalThis.fetch;
beforeEach(async () => {
  fault = null;
  slow = 0;
  before = null;
  raw = await createD1();
  files.clear();
  env = {
    DB: hookedDB(), CF_ACCESS_TEAM_DOMAIN: TEAM, CF_ACCESS_AUD: AUD, RESEND_API_KEY: 're_test', GOOGLE_CALENDAR_KEY: GOOGLE_KEY,
    FILES: { get: async (k) => (files.has(k) ? { body: new Blob([files.get(k)]).stream(), size: files.get(k).length } : null), head: async (k) => (files.has(k) ? { size: files.get(k).length } : null), put: async (k, v) => { files.set(k, new Uint8Array(typeof v === 'string' ? new TextEncoder().encode(v) : v instanceof ArrayBuffer ? v : await new Response(v).arrayBuffer())); }, delete: async (k) => { for (const x of [].concat(k)) files.delete(x); } },
  };
  for (const q of [
    'CREATE TABLE team (slug TEXT PRIMARY KEY, name TEXT, "group" TEXT, order_num INTEGER, data TEXT NOT NULL, updated_at TEXT)',
    'CREATE TABLE reveal_board_emails (slug TEXT PRIMARY KEY, email TEXT NOT NULL, updated_at TEXT)',
    'CREATE TABLE site_config (key TEXT PRIMARY KEY, data TEXT, updated_at TEXT)',
    'CREATE TABLE audit_log (id INTEGER PRIMARY KEY, user_email TEXT, action TEXT, entity_type TEXT, entity_slug TEXT, entity_name TEXT, changes TEXT, path TEXT, git_status TEXT, created_at TEXT)',
  ]) await raw.exec(q);
  for (const [slug, d] of PEOPLE) await raw.prepare('INSERT INTO team (slug, name, "group", data) VALUES (?, ?, ?, ?)').bind(slug, d.name, d.group, JSON.stringify({ slug, status: 'active', ...d })).run();
  for (const [slug, email] of EMAILS) await raw.prepare('INSERT INTO reveal_board_emails (slug, email) VALUES (?, ?)').bind(slug, email).run();
  await board.ensureSchema(env.DB);
  await stateReady(env.DB);
  await ensureAsks(env.DB);
  _resetKeyCacheForTests();
  clearTokenCache();
  mail = [];
  google = { events: {}, calls: [], deletes: 0 };
  resendKeys = new Map();
  googleDeleteDown = 0;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input?.url || input);
    if (url === `${ISS}/cdn-cgi/access/certs`) return Response.json({ keys: [jwk] });
    if (url.startsWith('https://api.resend.com/')) {
      const key = init.headers?.['Idempotency-Key'] || '';
      if (key && resendKeys.has(key)) { const had = resendKeys.get(key); return had.body === init.body ? Response.json(had.res) : Response.json({ name: 'invalid_idempotent_request' }, { status: 409 }); }
      const body = JSON.parse(init.body);
      for (const e of [].concat(body)) mail.push({ to: [].concat(e.to).map((x) => String(x).toLowerCase()), subject: e.subject, kind: (e.tags || []).find((t) => t.name === 'kind')?.value || '', key });
      const res = Array.isArray(body) ? { data: body.map((_, i) => ({ id: `em_${mail.length}_${i}` })) } : { id: `em_${mail.length}` };
      if (key) resendKeys.set(key, { body: init.body, res });
      return Response.json(res);
    }
    if (url === 'https://oauth2.googleapis.com/token') return Response.json({ access_token: 'g-test', expires_in: 3600 });
    if (url.startsWith('https://gmail.googleapis.com/')) return Response.json({ messages: [] });
    if (url.startsWith('https://www.googleapis.com/calendar/v3/')) {
      const method = init.method || 'GET';
      const body = init.body ? JSON.parse(init.body) : null;
      const u = new URL(url);
      if (method !== 'GET') google.calls.push({ method, url, sendUpdates: u.searchParams.get('sendUpdates') });
      if (method === 'GET' && u.pathname.endsWith('/events')) return Response.json({ items: [] });
      const id = decodeURIComponent(u.pathname.split('/').pop());
      if (method === 'POST') {
        const e = { ...body, status: 'confirmed', hangoutLink: 'https://meet.google.com/abc-defg-hij', attendees: (body?.attendees || []).map((a) => ({ ...a, responseStatus: 'needsAction' })) };
        google.events[e.id] = e;
        return Response.json(e);
      }
      const e = google.events[id];
      if (method === 'DELETE' && googleDeleteDown > 0) { googleDeleteDown -= 1; return Response.json({ error: { message: 'Backend Error' } }, { status: 503 }); }
      if (!e) return Response.json({ error: { message: 'Not Found' } }, { status: 404 });
      if (method === 'DELETE') { if (e.status === 'cancelled') return Response.json({ error: { message: 'Resource has been deleted' } }, { status: 410 }); e.status = 'cancelled'; google.deletes += 1; return new Response(null, { status: 204 }); }
      if (method === 'PATCH' || method === 'PUT') Object.assign(e, body);
      return Response.json(e);
    }
    return new Response('{}', { status: 503 });
  };
});
afterEach(() => { globalThis.fetch = realFetch; fault = null; slow = 0; before = null; });

/** A route behind the real sign-in middleware, as `who`; what it left running is finished before it answers here */
async function route(handler, path, who, { method = 'GET', body = null, form = null } = {}) {
  const request = new Request(`https://sunshineonaranneyday.com${path}`, {
    method,
    headers: { 'CF-Access-JWT-Assertion': await signIn(who), Origin: 'https://sunshineonaranneyday.com', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: form || (body ? JSON.stringify(body) : undefined),
  });
  const own = [];
  const ctx = { request, env, data: {}, waitUntil: (p) => { own.push(p); } };
  ctx.next = async () => (method === 'GET' ? handler.onRequestGet(ctx) : handler.onRequestPost(ctx));
  const res = await onRequest(ctx);
  const was = fault;
  fault = null;
  const bytes = new Uint8Array(await res.arrayBuffer());
  await Promise.allSettled(own);
  fault = was;
  const text = new TextDecoder().decode(bytes);
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: json, text, bytes };
}
const api = (body, who = FOUNDER) => route(admin, '/api/board-admin', who, { method: 'POST', body });
const page = (who, body) => route(portal, '/api/board-portal', who, { method: 'POST', body });
const upload = (handler, path, who, fields) => {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  return route(handler, path, who, { method: 'POST', form });
};
const pdf = (name, words = 'signed') => new File([new TextEncoder().encode(`%PDF-1.4 ${words}\n%%EOF`)], name, { type: 'application/pdf' });
const sql = async (q, ...b) => (await raw.prepare(q).bind(...b).all()).results || [];
const one = async (q, ...b) => (await sql(q, ...b))[0] || null;
const said = (r) => `${r?.body?.error || ''} ${r?.body?.later || ''}`.trim();
const looks = async (n = 3) => { for (let i = 0; i < n; i++) await maybeRunSigning(env); };
const quietly = async (fn) => { const was = fault; const b = before; fault = null; before = null; try { return await fn(); } finally { fault = was; before = b; } };

const saveState = () => ({ bytes: raw._db.export(), mail: [...mail], files: new Map(files), keys: new Map(resendKeys), google: structuredClone(google) });
async function restore(s) {
  raw = await createD1({ bytes: s.bytes });
  mail = [...s.mail];
  files.clear();
  for (const [k, v] of s.files) files.set(k, v);
  resendKeys = new Map(s.keys);
  google = structuredClone(s.google);
  googleDeleteDown = 0;
  slow = 0;
  before = null;
  fault = null;
}
async function later(ms, fn) {
  const back = holdClockAt(Date.now() + ms);
  try { return await fn(); } finally { back(); }
}

// ─── The world ──────────────────────────────────────────────────────
// Papers nobody has signed yet (Whistleblower Policy in words; Board Pledge with one point to initial; Gift Acceptance
// Policy read as its file), Board Member Expectations Alex signed, Conflict of Interest read as its file Alex and Kim
// signed. Meetings: one 9 days ahead with its invite out, one far ahead with none, approved minutes for the secretary
// to sign, a meeting held two months ago with no minutes (the secretary's Word file, and the same file in Board to read
// in). Sam and Taylor have never agreed to sign electronically, so an agreement only comes with a signature

const MARK = (name, initials) => ({ type: 'typed', text: name, style: 0, initials });
const SAM_MARK = MARK('Sam Ortiz', 'SO');
const TAYLOR_MARK = MARK('Taylor Nguyen', 'TN');
const WHISTLE_1 = '### Whistleblower Policy\n\n- Board members report concerns to the chair.';
const WHISTLE_2 = '### Whistleblower Policy\n\n- Board members report concerns to the chair, or to the audit committee if the chair is involved.\n- Retaliation is grounds for removal.';
const PLEDGE_1 = '### Board Pledge\n\nI read the bylaws this year. {initials}';
const PLEDGE_2 = '### Board Pledge\n\nI read the bylaws this year. {initials}\n\nI read the conflict of interest policy. {initials}\n\nWhich committee will I serve on? {answer}';
const GIFT_2027 = 'Gift Acceptance Policy 2027.pdf';
const roll = (status = 'present') => EMAILS.map(([slug]) => ({ slug, key: slug, name: PEOPLE.find((x) => x[0] === slug)[1].name, kind: 'board', status }));
const docNamed = async (title) => (await board.listDocs(env.DB)).find((d) => d.title === title);
const signAs = async (who, name, initials, doc) => {
  await page(who, { action: 'opened', docId: doc.id });
  const r = await page(who, { action: 'sign', docId: doc.id, name, mark: MARK(name, initials), consent: true, version: doc.version, year: YEAR });
  assert.equal(r.status, 200, r.text);
};

/** The minutes template for a meeting, as the secretary fills it in: Alex and Sam there, a note under its first item */
async function minutesWord(m) {
  const { minutesDocx, zip } = await import('../public/admin/board-minutes-template.js');
  const { unzip } = await import('../public/admin/board-shared.js');
  let doc = new TextDecoder().decode((await unzip(minutesDocx(m), ['word/document.xml']))['word/document.xml']);
  for (const name of ['Alex Rivera', 'Sam Ortiz']) doc = doc.replace(new RegExp(`(<w:tr>(?:(?!</w:tr>)[\\s\\S])*?<w:jc w:val="center"/></w:pPr>)(</w:p>(?:(?!</w:tr>)[\\s\\S])*?>${name}<)`), '$1<w:r><w:t>x</w:t></w:r>$2');
  doc = doc.replace(/(<w:pStyle w:val="Note"\/>(?:(?!<\/w:p>)[\s\S])*?<\/w:pPr>)(<\/w:p>)/, '$1<w:r><w:t>Reserves grew this quarter.</w:t></w:r>$2');
  const all = ['[Content_Types].xml', '_rels/.rels', 'word/document.xml', 'word/_rels/document.xml.rels', 'word/styles.xml', 'word/numbering.xml', 'docProps/core.xml'];
  const parts = await unzip(minutesDocx(m), all);
  return zip(all.map((n) => [n, n === 'word/document.xml' ? doc : new TextDecoder().decode(parts[n])]));
}
const word = (bytes, name = 'Minutes final.docx') => new File([bytes], name, { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });

/** Every table with a meeting_id column, as the database has them (so one added later is in it too) */
async function meetingTables() {
  const out = [];
  for (const { name } of await sql("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")) {
    if ((await sql(`PRAGMA table_info(${name})`)).some((c) => c.name === 'meeting_id')) out.push(name);
  }
  return out;
}
/** A row in every table with a meeting_id column for the meeting `id`: its other required columns filled with words */
async function rowsBeside(id) {
  for (const t of await meetingTables()) {
    const cols = (await sql(`PRAGMA table_info(${t})`)).filter((c) => c.name === 'meeting_id' || ((c.notnull || c.pk) && c.dflt_value == null));
    const vals = cols.map((c) => (c.name === 'meeting_id' ? id : /INT/i.test(c.type) ? 1 : `PRIVATE-${t}-${c.name}-${id}`));
    await raw.prepare(`INSERT OR IGNORE INTO ${t} (${cols.map((c) => c.name).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).bind(...vals).run();
  }
}

async function world() {
  const whistle = await board.saveDoc(env.DB, { title: 'Whistleblower Policy', kind: 'policy', sign: true, body: WHISTLE_1 }, { by: FOUNDER });
  const pledge = await board.saveDoc(env.DB, { title: 'Board Pledge', kind: 'policy', sign: true, body: PLEDGE_1 }, { by: FOUNDER });
  const gift = await upload(admin, '/api/board-admin', FOUNDER, { saveDoc: JSON.stringify({ doc: { title: 'Gift Acceptance Policy', kind: 'policy', sign: true } }), file: pdf('Gift Acceptance Policy.pdf', 'gifts 2026') });
  assert.equal(gift.status, 200, gift.text);
  const expect = await board.saveDoc(env.DB, { title: 'Board Member Expectations', kind: 'policy', sign: true, body: '### Expectations\n\n- Come to three of four meetings' }, { by: FOUNDER });
  const coi = await upload(admin, '/api/board-admin', FOUNDER, { saveDoc: JSON.stringify({ doc: { title: 'Conflict of Interest Policy', kind: 'policy', sign: true } }), file: pdf('Conflict of Interest.pdf', 'coi 2026') });
  assert.equal(coi.status, 200, coi.text);
  await raw.prepare("INSERT OR REPLACE INTO board_state (key, data, updated_at) VALUES ('welcome', ?, ?)").bind(JSON.stringify({ sentAt: new Date().toISOString() }), new Date().toISOString()).run();
  await signAs(ALEX, 'Alex Rivera', 'AR', expect);
  await signAs(ALEX, 'Alex Rivera', 'AR', coi.body.doc);
  await signAs(KIM, 'Kim Park', 'KP', coi.body.doc);
  await looks();
  // A meeting 9 days ahead with its invite out, and one far ahead with none: each with files and a row in every table
  // kept beside a meeting
  const ahead = (await api({ action: 'new-meeting', date: inDays(9) })).body.meeting;
  const placed = await api({ action: 'save-meeting', base: ahead.updatedAt, meeting: { ...ahead, location: 'Example Hall', address: '100 Example Street', start: '08:00', end: '10:00' } });
  assert.equal(placed.status, 200, placed.text);
  assert.equal((await api({ action: 'approve-agenda', id: ahead.id })).status, 200);
  assert.equal((await api({ action: 'send-invite', id: ahead.id })).status, 200);
  const far = (await api({ action: 'new-meeting', date: inDays(60) })).body.meeting;
  for (const m of [ahead, far]) {
    for (const name of ['Board Packet.pdf', 'Budget notes.pdf']) assert.equal((await upload(admin, '/api/board-admin', FOUNDER, { ownerType: 'meeting', ownerId: m.id, kind: 'other', file: pdf(name, name) })).status, 200);
    await rowsBeside(m.id);
  }
  // Approved minutes, shared, for the secretary to sign
  const approved = await board.saveMeeting(env.DB, cleanMeeting({ date: inDays(-10), start: '08:00', end: '10:00', shared: true, minutes: 'approved', approvedOn: todayEastern(), minutesFrom: { typed: true, name: 'Typed', at: new Date().toISOString() }, attendance: roll(), sections: [{ title: 'New business', items: [{ title: 'Budget', notes: 'The budget passed.' }] }] }), { by: 'test' });
  // A meeting held two months ago with no minutes yet: the secretary's Word file, and the same file in Board to read in
  const plain = await board.saveMeeting(env.DB, cleanMeeting({ date: inDays(-60), start: '08:00', end: '10:00', shared: true, attendance: roll(''), sections: [{ title: 'Committee reports', items: [{ title: 'Financial' }] }] }), { by: 'test' });
  const minutes = await minutesWord(plain);
  const put = await upload(admin, '/api/board-admin', FOUNDER, { ownerType: 'meeting', ownerId: plain.id, kind: 'other', file: word(minutes, 'Minutes typed.docx') });
  assert.equal(put.status, 200, put.text);
  google.calls = [];
  return {
    whistle, pledge, gift: await docNamed('Gift Acceptance Policy'), expect: await docNamed('Board Member Expectations'), coi: await docNamed('Conflict of Interest Policy'),
    ahead: await board.getMeeting(env.DB, ahead.id), far: await board.getMeeting(env.DB, far.id), approved, plain: await board.getMeeting(env.DB, plain.id), minutes, fileId: put.body.file.id,
    from: saveState(),
  };
}

// ─── What a press changed, judged against what it said ──────────────

const CACHES = /^(cash|cash-now|numbers|projects|finance|books|gifts|costs|runs|makeover-costs|calendar|access|access-runs|mail|board-mail|asks|asks-once|attendance-runs|group:|board-group|reveals|events|live-|invite-moved-look|invite-notes)/;
const NOISE = /^(rate_limits|board_seen|board_signins|board_activity|board_activity_reports|audit_log|board_saves|board_ask_mail|sqlite_sequence)$/;
async function snapshot() {
  const tables = (await sql("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")).map((t) => t.name).filter((t) => !NOISE.test(t));
  const out = {};
  for (const t of tables) {
    let rows = await sql(`SELECT * FROM ${t}`);
    if (t === 'board_state') rows = rows.filter((r) => !CACHES.test(r.key) && !/^(board-deleting:|board-invite-sending:|board-send-claim|rate:)/.test(r.key));
    out[t] = JSON.stringify(rows.map((r) => JSON.stringify(r)).sort());
  }
  out.files = JSON.stringify([...files.keys()].sort());
  out.google = JSON.stringify([google.calls.length, google.deletes]);
  return out;
}
const changedIn = (a, b) => Object.keys({ ...a, ...b }).filter((k) => a[k] !== b[k]);

/** A press swept: the control, then every statement failing once in turn, then each write landing with its answer lost */
async function sweep(from, press, judge, { modes = ['fail', 'lost'], max = 400, prep = null } = {}) {
  const problems = [];
  let runs = 0;
  for (const mode of modes) {
    for (let k = mode === 'fail' ? -1 : 0; k < max; k++) {
      await restore(from);
      const ctx = prep ? await quietly(prep) : {};
      const s0 = await snapshot();
      fault = k < 0 ? null : { k, seen: 0, failed: [], mode, only: mode === 'lost' ? WRITES : null };
      let r;
      try { r = await press(ctx); } catch (err) { r = { status: 'threw', body: { error: String(err?.message || err) } }; }
      const failed = fault?.failed?.[0] || '';
      fault = null;
      if (k >= 0 && !failed) break;
      runs += 1;
      const did = changedIn(s0, await snapshot());
      const why = await judge({ r, k, mode, failed, did, ctx });
      if (why) problems.push(`${mode} k=${k} [${failed.replace(/\s+/g, ' ').slice(0, 90) || 'control'}] → ${r.status} ${JSON.stringify(r.body || {}).slice(0, 200)}${did.length ? ` (changed ${did.join(',')})` : ''}: ${why}`);
    }
  }
  return { problems, runs };
}
const report = (name, out, at = 1) => {
  console.log(`# ${name}: ${out.runs} runs, ${out.problems.length} wrong`);
  assert.ok(out.runs >= at, `${name}: only ${out.runs} runs`);
  assert.deepEqual(out.problems, [], `${name}: ${out.problems.length} problems in ${out.runs} runs:\n${out.problems.slice(0, 12).join('\n')}`);
};
/**
 * The words judged against what happened. Done (anything changed): 200, in words that don't say otherwise, never "can't
 * tell". Not done: refused in words that say so (503 "…nothing was changed / signed"). Never "Something went wrong"
 */
function wordsFor(r, did) {
  const words = said(r);
  if (WRONG.test(words) || r.status === 500) return `said ${r.status} “${words}”`;
  if (r.status === 'threw') return `threw ${words}`;
  if (did.length) return r.status === 200 && !NOTHING.test(words) && !UNSURE.test(words) ? '' : `it landed, and it answered ${r.status} “${words}”`;
  if (typeof r.status !== 'number' || r.status < 400) return `nothing landed, and it answered ${r.status} “${words}”`;
  return NOTHING.test(words) ? '' : `nothing landed, and it said ${r.status} “${words}”`;
}

/** `press` with the `nth` statement matching `pick(sql, params)` failing once, or landing with its answer lost → { r, hit } */
async function withOne(pick, press, { nth = 0, mode = 'fail' } = {}) {
  let n = 0;
  let hitIt = false;
  const was = raw;
  const test1 = typeof pick === 'function' ? pick : (q) => pick.test(String(q || ''));
  const chosen = (q, p) => { if (!test1(String(q || ''), p || [])) return false; if (n++ !== nth) return false; hitIt = true; return true; };
  const wrapOne = (st) => new Proxy(st, {
    get: (o, m) => (['run', 'first', 'all'].includes(m) ? async (...a) => { if (!chosen(o._sql, o._params)) return o[m](...a); if (mode === 'lost') await o[m](...a); throw LOST(); }
      : m === 'bind' ? (...a) => wrapOne(o.bind(...a)) : typeof o[m] === 'function' ? o[m].bind(o) : o[m]),
  });
  raw = new Proxy(was, {
    get: (s, m) => (m === 'prepare' ? (q) => wrapOne(s.prepare(q))
      : m === 'batch' ? async (stmts) => { const p = stmts.some((x) => chosen(x._sql, x._params)); if (p && mode !== 'lost') throw LOST(); const r = await s.batch(stmts); if (p) throw LOST(); return r; }
        : typeof s[m] === 'function' ? s[m].bind(s) : s[m]),
  });
  try { return { r: await press(), hit: hitIt }; } finally { raw = was; }
}

/** A ZIP read by hand from its central directory: its names, and each one's bytes as words */
function unzip(bytes) {
  const buf = Buffer.from(bytes || []);
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(end >= 0, 'a whole ZIP');
  const entries = {};
  for (let n = buf.readUInt16LE(end + 10), k = 0, p = buf.readUInt32LE(end + 16); k < n; k++) {
    const len = buf.readUInt16LE(p + 28);
    entries[buf.subarray(p + 46, p + 46 + len).toString('utf8')] = { size: buf.readUInt32LE(p + 20), offset: buf.readUInt32LE(p + 42) };
    p += 46 + len + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  return { names: Object.keys(entries), at: (name) => { const e = entries[name]; const start = e.offset + 30 + buf.readUInt16LE(e.offset + 26) + buf.readUInt16LE(e.offset + 28); return buf.subarray(start, start + e.size).toString('utf8'); } };
}
/** The auditor's download of a paper's signatures this year: Sam's line in it */
const samInRecord = async (docId) => {
  const r = await quietly(() => route(admin, `/api/board-admin?record=${docId}&year=${YEAR}`, FOUNDER));
  if (r.status !== 200) return `the download answered ${r.status}`;
  return unzip(r.bytes).at('signatures.csv').split('\r\n').find((l) => l.includes('Sam Ortiz')) || '';
};
const counting = async (docId) => Object.keys((await board.listDocs(env.DB)).find((x) => x.id === docId)?.signed || {}).sort();
const paperRow = async (id) => { const r = await one('SELECT data FROM board_docs WHERE id = ?', id); return r ? JSON.parse(r.data) : null; };
const samsEvents = async (docId) => (await sql("SELECT kind FROM board_sign_events WHERE doc_id = ? AND slug = 'sam-ortiz' AND kind IN ('signed', 'consented')", docId)).map((x) => x.kind).sort();
const agreed = async (slug) => !!(await one('SELECT consent_at FROM board_member_marks WHERE slug = ?', slug))?.consent_at;

// ─── Two presses at once ────────────────────────────────────────────

const tick = () => new Promise((r) => setImmediate(r));
/**
 * `a` and `b` at once, every call a round trip (yield 1, 3 and 6), every interleaving made (`a` first by 0 to 46 turns,
 * then `b`), and then each one run whole just before each call of the other: `judge(ra, rb, where)` →
 * { outcome, problems } for each run. → { problems, seen: { outcome: runs } }
 */
async function race(start, a, b, judge, { yields = [1, 3, 6], gaps = 24, max = 300 } = {}) {
  const problems = [];
  const seen = {};
  const note = async (ra, rb, where) => {
    const out = await quietly(() => judge(ra, rb, where));
    seen[out.outcome] = (seen[out.outcome] || 0) + 1;
    for (const p of out.problems) problems.push(`${where}: ${p} (${ra?.status} “${said(ra)}” / ${rb?.status} “${said(rb)}”)`);
  };
  const after = async (fn, wait) => { for (let i = 0; i < wait; i++) await tick(); return fn(); };
  for (const n of yields) {
    for (const [first, delay] of [...Array.from({ length: gaps }, (_, i) => ['a', i * 2]), ...Array.from({ length: gaps }, (_, i) => ['b', i * 2])]) {
      await restore(start);
      slow = n;
      const [ra, rb] = await Promise.all(first === 'a' ? [a(), after(b, delay)] : [after(a, delay), b()]);
      slow = 0;
      await note(ra, rb, `yield ${n}, ${first} first by ${delay}`);
    }
  }
  for (const [outer, inner] of [['a', 'b'], ['b', 'a']]) {
    for (let k = 0; k < max; k++) {
      await restore(start);
      before = { k, seen: 0, fn: inner === 'a' ? a : b, busy: false, ran: false, out: null };
      const r = await (outer === 'a' ? a() : b());
      const { ran, out } = before;
      before = null;
      if (!ran) break;
      await note(outer === 'a' ? r : out, outer === 'a' ? out : r, `${inner} whole before ${outer}’s call ${k}`);
    }
  }
  return { problems, seen };
}
const raced = (name, out, outcomes) => {
  console.log(`# ${name}: ${JSON.stringify(out.seen)}, ${out.problems.length} wrong`);
  assert.deepEqual(out.problems, [], `${name}: ${out.problems.length} wrong:\n${out.problems.slice(0, 15).join('\n')}`);
  for (const o of outcomes) assert.ok(out.seen[o] > 0, `${name}: “${o}” made (${JSON.stringify(out.seen)})`);
};

// ─── F1: a signature and a new wording at the same moment ──────────

/** Jane's save of new words, as Board's editor sends it: from the wording it opened, nobody signed when it opened (askAgain null) */
const saveWords = (doc, body) => () => api({ action: 'save-doc', doc: { ...doc, body, shared: undefined }, base: doc.version, askAgain: null });
/**
 * Exactly one of Sam's signature on wording `doc.version` and Jane's new wording lands. Signed first: the save asked
 * "Do they sign the new version?" naming Sam, the paper as it was, Sam counted on the wording he signed, its SHA-256 in
 * the auditor's download. Saved first: Sam told "It changed while you had it open", no signature, event or agreement
 * of his kept, and nobody counted. `how`: the signature's kind; `fields`: the points it marked
 */
const signedOrSaved = (doc, { how = 'typed', fields = 0, newFile = null } = {}) => async (s, v) => {
  const p = [];
  const now = await paperRow(doc.id);
  const sig = await one('SELECT version, hash, how, fields, file_id FROM board_signatures WHERE doc_id = ? AND slug = ?', doc.id, 'sam-ortiz');
  const ev = await samsEvents(doc.id);
  const counted = (await counting(doc.id)).includes('sam-ortiz');
  const moved = now.version > doc.version;
  const line = await samInRecord(doc.id);
  const wording = await one('SELECT hash, file_id FROM board_doc_versions WHERE doc_id = ? AND version = ?', doc.id, doc.version);
  if (!(await checkChain(env.DB)).ok) p.push('the chain is broken');
  if (sig && moved) { p.push(`both landed: Sam’s signature on wording ${sig.version}, the paper at ${now.version} (signFrom ${now.signFrom}, readFrom ${now.readFrom}), counted: ${counted}`); return { outcome: 'both', problems: p }; }
  if (!sig && !moved) { p.push('neither landed'); return { outcome: 'neither', problems: p }; }
  if (sig) {
    if (s.status !== 200) p.push(`signed, and the signature answered ${s.status}`);
    if (v.status !== 409 || v.body?.error !== ASKED || !(v.body?.ask?.names || []).includes('Sam Ortiz')) p.push(`signed first, and the save answered ${v.status} “${said(v)}” ${JSON.stringify(v.body?.ask || null)}`);
    if (Number(sig.version) !== doc.version || sig.how !== how) p.push(`his signature is ${sig.how} on wording ${sig.version}`);
    if ((JSON.parse(sig.fields || '[]') || []).length !== fields) p.push(`his signature marks ${(JSON.parse(sig.fields || '[]') || []).length} points`);
    if (!counted) p.push('signed first, and Board doesn’t count him');
    if (ev.join() !== 'consented,signed') p.push(`signed, with events ${ev.join()}`);
    if (!line.includes(sig.hash) || (wording?.hash && sig.hash !== wording.hash)) p.push(`the auditor’s download says “${line.slice(0, 120)}”, his signature’s SHA-256 ${String(sig.hash).slice(0, 12)}`);
    if (newFile && (await sql("SELECT 1 AS x FROM board_files WHERE owner_type = 'doc' AND owner_id = ? AND name = ?", doc.id, newFile)).length) p.push('the save was refused, and its new file’s row was kept');
  } else {
    if (v.status !== 200) p.push(`saved, and the save answered ${v.status} “${said(v)}”`);
    if (s.status !== 409 || s.body?.error !== CHANGED) p.push(`saved first, and the signature answered ${s.status} “${said(s)}”`);
    if (ev.length || await agreed('sam-ortiz')) p.push(`refused, and his events (${ev.join()}) or his agreement were kept`);
    if (counted) p.push('refused, and Board counts him');
    if (line && !/Not signed/.test(line)) p.push(`the auditor’s download says “${line.slice(0, 120)}”`);
    if ((await sql("SELECT 1 AS x FROM board_files WHERE owner_type = 'signed' AND owner_id = ? AND slug = 'sam-ortiz'", doc.id)).length) p.push('refused, and his signed copy’s row was kept');
  }
  // (a staged file that didn't land leaves no bytes: every paper's and copy's bytes are a row's)
  const named = new Set((await sql('SELECT r2_key FROM board_files')).map((x) => x.r2_key));
  for (const k of files.keys()) if (/^board\/(doc|signed)\//.test(k) && !named.has(k)) p.push(`bytes nobody names: ${k}`);
  return { outcome: sig ? 'signed first' : 'saved first', problems: p };
};

test('F1: Sam signs Whistleblower Policy (wording 1, nobody has signed) as Jane saves new words, every interleaving: exactly one lands, the save asked “Do they sign the new version?” naming Sam or Sam told “It changed while you had it open”; Board, his board page and the auditor’s download agree', async () => {
  const w = await world();
  await restore(w.from);
  await page(SAM, { action: 'opened', docId: w.whistle.id });
  const start = saveState();
  const sign = () => page(SAM, { action: 'sign', docId: w.whistle.id, name: 'Sam Ortiz', mark: SAM_MARK, consent: true, version: w.whistle.version, year: YEAR });
  raced('F1 words', await race(start, sign, saveWords(w.whistle, WHISTLE_2), signedOrSaved(w.whistle)), ['signed first', 'saved first']);
});

test('F1: Sam initials Board Pledge (one point) as Jane saves words asking a second initial and an answer: exactly one lands; a signature with one initial never counts on a paper asking two and an answer', async () => {
  const w = await world();
  await restore(w.from);
  await page(SAM, { action: 'opened', docId: w.pledge.id });
  const start = saveState();
  const sign = () => page(SAM, { action: 'sign', docId: w.pledge.id, name: 'Sam Ortiz', mark: SAM_MARK, fields: { 1: 'SO' }, consent: true, version: w.pledge.version, year: YEAR });
  raced('F1 initials', await race(start, sign, saveWords(w.pledge, PLEDGE_2), signedOrSaved(w.pledge, { fields: 1 }), { yields: [1, 3] }), ['signed first', 'saved first']);
});

test('F1: Sam signs Gift Acceptance Policy (read as its file) as Jane saves “Gift Acceptance Policy 2027.pdf” as its new file: exactly one lands; a save refused keeps no new file and no loose bytes', async () => {
  const w = await world();
  await restore(w.from);
  await page(SAM, { action: 'opened', docId: w.gift.id });
  const start = saveState();
  const sign = () => page(SAM, { action: 'sign', docId: w.gift.id, name: 'Sam Ortiz', mark: SAM_MARK, consent: true, version: w.gift.version, year: YEAR });
  const save = () => upload(admin, '/api/board-admin', FOUNDER, { saveDoc: JSON.stringify({ doc: { ...w.gift, shared: undefined }, askAgain: null }), file: pdf(GIFT_2027, 'gifts 2027') });
  const judge = signedOrSaved(w.gift, { newFile: GIFT_2027 });
  raced('F1 its file', await race(start, sign, save, async (s, v, where) => {
    const out = await judge(s, v, where);
    const d = await docNamed('Gift Acceptance Policy');
    if (out.outcome === 'signed first' && d.file?.name !== 'Gift Acceptance Policy.pdf') out.problems.push(`signed first, and its file is ${d.file?.name}`);
    if (out.outcome === 'saved first' && (d.file?.name !== GIFT_2027 || d.readFrom !== 1)) out.problems.push(`saved first, and it is ${d.file?.name} read from ${d.readFrom}`);
    return out;
  }, { yields: [1, 3] }), ['signed first', 'saved first']);
});

test('F1: Sam’s own signed copy of Whistleblower Policy (wording 1) as Jane saves new words: exactly one lands; a copy refused keeps no row and no bytes', async () => {
  const w = await world();
  await restore(w.from);
  await page(SAM, { action: 'opened', docId: w.whistle.id });
  const start = saveState();
  const copy = () => upload(portal, `/api/board-portal?signed=${w.whistle.id}`, SAM, { file: pdf('Whistleblower signed.pdf', 'signed on paper'), version: String(w.whistle.version) });
  const judge = signedOrSaved(w.whistle, { how: 'copy' });
  raced('F1 a signed copy', await race(start, copy, saveWords(w.whistle, WHISTLE_2), async (s, v, where) => {
    const out = await judge(s, v, where);
    // (a copy carries no agreement to sign electronically: its events are its own)
    out.problems = out.problems.filter((x) => !/^signed, with events signed$/.test(x));
    return out;
  }, { yields: [1, 3] }), ['signed first', 'saved first']);
});

test('F1: one press after the other, as before: signed then saved asks “Do they sign the new version?” naming Sam; saved then signed says “It changed while you had it open”; a small change kept (sign again: no) still takes his signature on the wording he read', async () => {
  const w = await world();
  await restore(w.from);
  const sign = () => page(SAM, { action: 'sign', docId: w.whistle.id, name: 'Sam Ortiz', mark: SAM_MARK, consent: true, version: 1, year: YEAR });
  assert.equal((await sign()).status, 200);
  const v = await saveWords(w.whistle, WHISTLE_2)();
  assert.equal(v.status, 409, v.text);
  assert.deepEqual([v.body.error, v.body.ask.names], [ASKED, ['Sam Ortiz']]);
  await restore(w.from);
  assert.equal((await saveWords(w.whistle, WHISTLE_2)()).status, 200);
  const s = await sign();
  assert.deepEqual([s.status, s.body.error], [409, CHANGED]);
  // (a typo fixed, the board told it doesn't need signing again: a page on wording 1 still signs wording 1)
  await restore(w.from);
  const typo = await api({ action: 'save-doc', doc: { ...w.whistle, body: `${WHISTLE_1.replace('chair.', 'Chair.')}` }, base: 1, askAgain: false });
  assert.equal(typo.status, 200, typo.text);
  const s2 = await sign();
  assert.equal(s2.status, 200, s2.text);
  assert.equal(s2.body.version, 1);
  assert.deepEqual(await counting(w.whistle.id), ['sam-ortiz']);
});

// ─── F1: the presses swept ──────────────────────────────────────────

/** What's wrong with the papers as the site has them ('' when nothing): a wording kept with no paper or past its own, a paper with no row for its wording, a file's row with no bytes, bytes no row names */
async function papersWhole() {
  const docs = (await sql('SELECT id, data FROM board_docs')).map((r) => ({ id: r.id, ...JSON.parse(r.data) }));
  const ids = new Set(docs.map((d) => d.id));
  const versions = await sql('SELECT doc_id, version FROM board_doc_versions');
  const out = [];
  for (const v of versions) if (!ids.has(v.doc_id)) out.push(`wording ${v.version} of ${v.doc_id} kept with no paper`);
  for (const d of docs) {
    const mine = versions.filter((v) => v.doc_id === d.id);
    if (mine.some((v) => Number(v.version) > Number(d.version || 0))) out.push(`${d.title}: a wording past its own`);
    if (!mine.some((v) => Number(v.version) === Number(d.version || 0))) out.push(`${d.title}: no row for its wording ${d.version}`);
  }
  const named = new Set((await sql('SELECT r2_key FROM board_files')).map((x) => x.r2_key));
  for (const k of named) if (!files.has(k)) out.push(`bytes missing for ${k}`);
  for (const k of files.keys()) if (/^board\/(doc|signed)\//.test(k) && !named.has(k)) out.push(`bytes nobody names: ${k}`);
  return out.join('; ');
}

test('F1: the paper’s save swept (new words, sign again on and off, and nobody signed yet; a new file, sign again on and off): every statement failing once and each write lost, the words what happened, the papers whole, and signatures counting only when the save didn’t land or kept them', async () => {
  const w = await world();
  const cases = [
    ['Whistleblower Policy, new words, nobody signed', saveWords(w.whistle, WHISTLE_2), w.whistle, []],
    ['Board Member Expectations, new words, sign again', () => api({ action: 'save-doc', doc: { ...w.expect, body: '### Expectations\n\n- Come to every meeting' }, base: w.expect.version, askAgain: true }), w.expect, ['alex-rivera']],
    ['Board Member Expectations, new words, keep the signature', () => api({ action: 'save-doc', doc: { ...w.expect, body: '### Expectations\n\n- Come to three of four meetings.' }, base: w.expect.version, askAgain: false }), w.expect, ['alex-rivera']],
    ['Conflict of Interest, a new file, sign again', () => upload(admin, '/api/board-admin', FOUNDER, { saveDoc: JSON.stringify({ doc: w.coi, askAgain: true }), file: pdf('Conflict of Interest 2027.pdf', 'coi 2027') }), w.coi, ['alex-rivera', 'kim-park']],
    ['Conflict of Interest, a new file, keep their signatures', () => upload(admin, '/api/board-admin', FOUNDER, { saveDoc: JSON.stringify({ doc: w.coi, askAgain: false }), file: pdf('Conflict of Interest 2027.pdf', 'coi 2027') }), w.coi, ['alex-rivera', 'kim-park']],
  ];
  const all = [];
  for (const [name, press, doc, signers] of cases) {
    const out = await sweep(w.from, press, async ({ r, did }) => {
      const words = wordsFor(r, did);
      if (words) return words;
      const whole = await papersWhole();
      if (whole) return whole;
      const now = await paperRow(doc.id);
      const moved = now.version > doc.version;
      if (moved !== (r.status === 200)) return `the paper at ${now.version}, answered ${r.status}`;
      const counts = await counting(doc.id);
      const keeps = !moved || /keep/.test(name);
      if (keeps && JSON.stringify(counts) !== JSON.stringify(signers)) return `${counts.join(',')} counting, ${signers.join(',')} signed`;
      if (!keeps && counts.length) return `signed again asked, and ${counts.join(',')} still counting`;
      return '';
    });
    try { report(`F1 save-doc: ${name}`, out, 10); } catch (err) { all.push(String(err.message).split('\n').slice(0, 10).join('\n')); }
  }
  assert.deepEqual(all, [], all.join('\n\n'));
});

test('F1: Sam’s typed signature and his own signed copy swept: a signature lands with its agreement and its events whole, only on a paper still taking it, or not at all, said so; no copy’s row or bytes kept for one that didn’t land', async () => {
  const w = await world();
  await restore(w.from);
  await page(SAM, { action: 'opened', docId: w.whistle.id });
  const start = saveState();
  const all = [];
  for (const [name, press, how] of [
    ['typed', () => page(SAM, { action: 'sign', docId: w.whistle.id, name: 'Sam Ortiz', mark: SAM_MARK, consent: true, version: w.whistle.version, year: YEAR }), 'typed'],
    ['initials', () => page(SAM, { action: 'sign', docId: w.pledge.id, name: 'Sam Ortiz', mark: SAM_MARK, fields: { 1: 'SO' }, consent: true, version: w.pledge.version, year: YEAR }), 'typed'],
    ['his own signed copy', () => upload(portal, `/api/board-portal?signed=${w.whistle.id}`, SAM, { file: pdf('Whistleblower signed.pdf', 'signed on paper'), version: String(w.whistle.version) }), 'copy'],
  ]) {
    const docId = name === 'initials' ? w.pledge.id : w.whistle.id;
    const out = await sweep(start, press, async ({ r, did }) => {
      const words = wordsFor(r, did);
      if (words) return words;
      const sig = await one('SELECT how FROM board_signatures WHERE doc_id = ? AND slug = ?', docId, 'sam-ortiz');
      const ev = await samsEvents(docId);
      const rows = (await sql("SELECT 1 AS x FROM board_files WHERE owner_type = 'signed' AND owner_id = ? AND slug = 'sam-ortiz'", docId)).length;
      if (!!sig !== (r.status === 200)) return `signed: ${!!sig}, answered ${r.status}`;
      if (sig && sig.how !== how) return `signed ${sig.how}`;
      if (sig && how === 'typed' && ev.join() !== 'consented,signed') return `signed, with events ${ev.join()}`;
      if (!sig && (ev.length || await agreed('sam-ortiz'))) return `not signed, with events ${ev.join()} or his agreement kept`;
      if (how === 'copy' && rows !== (sig ? 1 : 0)) return `signed: ${!!sig}, with ${rows} copies kept`;
      if (!(await checkChain(env.DB)).ok) return 'the chain is broken';
      return papersWhole();
    });
    try { report(`F1 sign: ${name}`, out, 10); } catch (err) { all.push(String(err.message).split('\n').slice(0, 10).join('\n')); }
  }
  assert.deepEqual(all, [], all.join('\n\n'));
});

// ─── F2: the secretary's signature and Delete this meeting ─────────

const signMinutes = (w) => () => page(TAYLOR, { action: 'sign-minutes', meetingId: w.approved.id, mark: TAYLOR_MARK, consent: true });
const minutesEvents = async (id) => (await sql("SELECT kind FROM board_sign_events WHERE doc_id = ? AND kind IN ('signed', 'consented')", `minutes:${id}`)).map((x) => x.kind).sort();

test('F2: Taylor signs the approved minutes as Jane deletes their meeting, every interleaving: the delete always lands; the signature landed first and went with it, or was refused in words with no event or agreement kept; nothing left for a meeting that’s gone', async () => {
  const w = await world();
  await restore(w.from);
  const start = saveState();
  const del = () => api({ action: 'delete-meeting', id: w.approved.id });
  raced('F2 sign vs delete', await race(start, signMinutes(w), del, async (sg, d) => {
    const p = [];
    if (await board.getMeeting(env.DB, w.approved.id)) p.push('the meeting stayed');
    if (d.status !== 200) p.push(`the delete answered ${d.status} “${said(d)}”`);
    if (await one('SELECT 1 AS x FROM board_minutes_signed WHERE meeting_id = ?', w.approved.id)) p.push('its signature stayed for a meeting that’s gone');
    const ev = await minutesEvents(w.approved.id);
    // (what the pages and the signed copy's maker go by: nothing for it)
    if ((await signedMinutes(env.DB))[w.approved.id]) p.push('the pages say its minutes are signed');
    if (!(await checkChain(env.DB)).ok) p.push('the chain is broken');
    if (sg.status === 200) {
      if (ev.join() !== 'consented,signed') p.push(`signed, with events ${ev.join()}`);
      return { outcome: 'signed first', problems: p };
    }
    if (sg.status !== 404 || !/^(That meeting was deleted a moment ago, so there’s nothing to sign\.|That meeting isn’t on the board page)$/.test(said(sg))) p.push(`the signature answered ${sg.status} “${said(sg)}”`);
    if (ev.length || await agreed('taylor-nguyen')) p.push(`refused, and its events (${ev.join()}) or her agreement were kept`);
    return { outcome: 'deleted first', problems: p };
  }), ['signed first', 'deleted first']);
});

test('F2: the secretary’s signature swept: it lands with its event, the event’s hash on it and her agreement whole, or not at all, said so', async () => {
  const w = await world();
  const out = await sweep(w.from, signMinutes(w), async ({ r, did }) => {
    const words = wordsFor(r, did);
    if (words) return words;
    const row = await one('SELECT event_hash FROM board_minutes_signed WHERE meeting_id = ?', w.approved.id);
    const ev = await minutesEvents(w.approved.id);
    if (!!row !== (r.status === 200)) return `signed: ${!!row}, answered ${r.status}`;
    if (row && (ev.join() !== 'consented,signed' || !row.event_hash || !(await agreed('taylor-nguyen')))) return `signed, with events ${ev.join()}, its hash ${row.event_hash}`;
    if (!row && (ev.length || await agreed('taylor-nguyen'))) return `not signed, with events ${ev.join()} or her agreement`;
    return (await checkChain(env.DB)).ok ? '' : 'the chain is broken';
  });
  report('F2 sign-minutes', out, 10);
});

// ─── F3: a press on a meeting that's gone ──────────────────────────

/**
 * board_state rows naming a meeting that may outlive it, each for its reason: a send's record (who had a send is kept for
 * good, Board QA round 12), a claim holding no words that lets go by itself (the delete's own mark, a send's), and the
 * staff's "couldn't reach its invite" (taken just after the delete, when it tells them)
 */
const OUTLIVES = /^(board-send:|board-deleting:|board-invite-sending:|invite-told:)/;
/** What a meeting that's gone left anywhere ('' when nothing): rows in every table naming it, its files and bytes (once the heartbeat has taken what's marked to go), its board_state rows, its saves */
async function leftOf(id, { cancel = false } = {}) {
  const out = [];
  await quietly(() => board.finishBytesOff(env));
  for (const t of await meetingTables()) { const n = (await sql(`SELECT 1 AS x FROM ${t} WHERE meeting_id = ?`, id)).length; if (n) out.push(`${t} ${n}`); }
  if ((await sql("SELECT 1 AS x FROM board_files WHERE owner_type = 'meeting' AND owner_id = ?", id)).length) out.push('board_files');
  const keys = (await sql('SELECT key FROM board_state WHERE instr(key, ?) > 0', id)).map((x) => x.key).filter((k) => !OUTLIVES.test(k) && !(cancel && k === `invite-cancel:${id}`));
  if (keys.length) out.push(`board_state ${keys.join(', ')}`);
  if ((await sql('SELECT 1 AS x FROM board_saves WHERE record = ?', `board_meetings:${id}`)).length) out.push('board_saves');
  const bytes = [...files.keys()].filter((k) => k.includes(`/${id}/`));
  if (bytes.length) out.push(`bytes ${bytes.join(', ')}`);
  return out.join('; ');
}
/** The other meetings exactly as they were */
const othersOf = async (id) => JSON.stringify(await sql('SELECT id, data FROM board_meetings WHERE id <> ? ORDER BY id', id));

/** A press racing Delete this meeting: it landed first (200, then everything went with the meeting), or it was refused in words, never “Something went wrong”, with nothing left */
const pressOrGone = (id, { others = null, okWords = null } = {}) => async (r, d) => {
  const p = [];
  if (await board.getMeeting(env.DB, id)) p.push('the meeting stayed');
  if (d.status !== 200) p.push(`the delete answered ${d.status} “${said(d)}”`);
  if (WRONG.test(said(r)) || r.status === 500 || r.status === 'threw') p.push(`the press said ${r.status} “${said(r)}”`);
  const left = await leftOf(id);
  if (left) p.push(`left behind: ${left}`);
  if (others && (await othersOf(id)) !== others) p.push('another meeting changed');
  if (r.status === 200) return { outcome: 'press first', problems: p };
  if (r.status !== 404 || !(okWords || GONE_WORDS).test(said(r))) p.push(`refused as ${r.status} “${said(r)}”`);
  return { outcome: 'deleted first', problems: p };
};

test('F3: Jane reads the minutes in, and the secretary sends hers, as the meeting is deleted, every interleaving: read in first and everything (its Undo record too) went with the meeting, or refused 404 in words, never a 500; no file, bytes or later step left behind, the other meetings as they were', async () => {
  const w = await world();
  await restore(w.from);
  const start = saveState();
  const others = await othersOf(w.plain.id);
  const del = () => api({ action: 'delete-meeting', id: w.plain.id });
  const read = () => api({ action: 'read-minutes', id: w.plain.id, fileId: w.fileId });
  const send = () => upload(portal, `/api/board-portal?minutes=${w.plain.id}&anyway=1`, TAYLOR, { file: word(w.minutes) });
  raced('F3 read-minutes vs delete', await race(start, read, del, pressOrGone(w.plain.id, { others }), { yields: [1, 3] }), ['press first', 'deleted first']);
  raced('F3 Send the minutes vs delete', await race(start, send, del, pressOrGone(w.plain.id, { others, okWords: /^(That meeting was deleted a moment ago\.|That meeting isn’t on the board page)( It wasn’t kept\.)?$/ }), { yields: [1, 3] }), ['press first', 'deleted first']);
});

test('F3/F4: Undo of the minutes’ read, keep the agenda, a presenter’s report, motion, slides and line note, a chair note and the agenda’s approval, each with the meeting deleted just before each of its calls: done before it, or refused 404 in words, never a 500, nothing left behind the meeting', async () => {
  const w = await world();
  await restore(w.from);
  assert.equal((await api({ action: 'read-minutes', id: w.plain.id, fileId: w.fileId })).status, 200);
  const readIn = saveState();
  // (Sam presents an item on the meeting 9 days ahead, shared)
  await restore(w.from);
  const m = await board.getMeeting(env.DB, w.ahead.id);
  const sections = m.sections.map((s, k) => ({ ...s, items: s.items.map((i, j) => (k === 0 && j === 0 ? { ...i, title: 'Budget', who: ['sam-ortiz'], presenter: 'Sam Ortiz' } : i)) }));
  const saved = await api({ action: 'save-meeting', base: m.updatedAt, meeting: { ...m, sections, shared: true } });
  assert.equal(saved.status, 200, saved.text);
  const item = saved.body.meeting.sections[0].items[0].id;
  const presenting = saveState();
  const all = [];
  for (const [name, from, id, press] of [
    ['Undo of the minutes’ read', readIn, w.plain.id, () => api({ action: 'undo-minutes', id: w.plain.id, fileId: w.fileId })],
    ['Keep this agenda', w.from, w.far.id, () => api({ action: 'keep-agenda', id: w.far.id })],
    ['Sam’s report', presenting, w.ahead.id, () => page(SAM, { action: 'report', meetingId: w.ahead.id, itemId: item, text: 'Revenue is up 4% on last year.' })],
    ['Sam’s motion', presenting, w.ahead.id, () => page(SAM, { action: 'motion', meetingId: w.ahead.id, itemId: item, text: 'Approve the 2027 budget' })],
    ['Sam’s slides in order', presenting, w.ahead.id, () => page(SAM, { action: 'slide-order', meetingId: w.ahead.id, itemId: item, order: ['report'] })],
    // (rows kept beside the meeting: written only while it's there, so none is left behind it)
    ['Sam’s note on a line of his budget', presenting, w.ahead.id, () => page(SAM, { action: 'line-note', meetingId: w.ahead.id, itemId: item, key: 'bud|Total Income', line: 'Total Income', text: 'PRIVATE-LINE-NOTE: up 4% on last year' })],
    ['Jane’s chair note', presenting, w.ahead.id, () => page(FOUNDER, { action: 'chair-note', meetingId: w.ahead.id, itemId: item, text: 'PRIVATE-CHAIR-NOTE: ten minutes' })],
    ['Jane approves the agenda far ahead', w.from, w.far.id, () => api({ action: 'approve-agenda', id: w.far.id })],
  ]) {
    const judge = pressOrGone(id);
    const problems = [];
    let runs = 0;
    for (let k = 0; k < 300; k++) {
      await restore(from);
      before = { k, seen: 0, fn: () => api({ action: 'delete-meeting', id }), busy: false, ran: false, out: null };
      const r = await press();
      const { ran, out } = before;
      before = null;
      if (!ran) break;
      runs += 1;
      const o = await quietly(() => judge(r, out));
      for (const x of o.problems) problems.push(`deleted before call ${k}: ${x} (${r.status} “${said(r)}”)`);
    }
    console.log(`# F3 ${name}: ${runs} runs, ${problems.length} wrong`);
    if (runs < 3 || problems.length) all.push(`${name}: ${runs} runs\n${problems.slice(0, 8).join('\n')}`);
  }
  assert.deepEqual(all, [], all.join('\n\n'));
});

test('F3: patchMeeting meets a meeting that’s gone: a press is refused in words (404 “That meeting was deleted a moment ago.”) and nothing is written; a step that goes on to the next meeting asks for null and gets it', async () => {
  const w = await world();
  await restore(w.from);
  await board.deleteMeeting(env, w.far.id);
  let ran = false;
  await assert.rejects(board.patchMeeting(env.DB, w.far.id, (cur) => { ran = true; return cur; }), (err) => err.status === 404 && err.message === board.MEETING_GONE_NOW);
  assert.equal(await board.patchMeeting(env.DB, w.far.id, (cur) => { ran = true; return cur; }, { orNull: true }), null);
  assert.equal(ran, false, 'nothing made from a meeting that isn’t there');
});

test('F3: read-minutes and Send the minutes swept: every statement failing once and each write lost, read in and answered so, or nothing kept and said so; no file or bytes kept for minutes that weren’t read in', async () => {
  const w = await world();
  const all = [];
  for (const [name, press] of [
    ['read-minutes', () => api({ action: 'read-minutes', id: w.plain.id, fileId: w.fileId })],
    ['Send the minutes', () => upload(portal, `/api/board-portal?minutes=${w.plain.id}&anyway=1`, TAYLOR, { file: word(w.minutes) })],
  ]) {
    const out = await sweep(w.from, press, async ({ r, did }) => {
      const words = wordsFor(r, did);
      if (words) return words;
      const m = await board.getMeeting(env.DB, w.plain.id);
      const readIn = !!m.minutesFrom?.name;
      if (readIn !== (r.status === 200)) return `read in: ${readIn}, answered ${r.status}`;
      const rows = (await sql("SELECT name FROM board_files WHERE owner_type = 'meeting' AND owner_id = ?", w.plain.id)).map((x) => x.name);
      if (name === 'Send the minutes' && !readIn && rows.includes('Minutes final.docx')) return 'not read in, and its file was kept';
      if (!readIn && (await one('SELECT 1 AS x FROM board_state WHERE key = ?', `minutes-undo:${w.plain.id}`))) return 'not read in, and an Undo record was kept';
      await quietly(() => board.finishBytesOff(env));
      const named = new Set((await sql('SELECT r2_key FROM board_files')).map((x) => x.r2_key));
      for (const k of files.keys()) if (k.includes(`/${w.plain.id}/`) && !named.has(k)) return `bytes nobody names: ${k}`;
      return '';
    });
    try { report(`F3 ${name}`, out, 10); } catch (err) { all.push(String(err.message).split('\n').slice(0, 10).join('\n')); }
  }
  assert.deepEqual(all, [], all.join('\n\n'));
});

// ─── F4: Delete this meeting takes everything kept beside it ───────

/**
 * Every board_state key the site makes from a meeting's id, as the source writes them (`prefix:${id}`, a named prefix
 * too), and those Delete leaves on purpose, each with why: the cancel its own write owes, the delete's own mark and a
 * send's claim (each let go by its press), the staff's "couldn't reach its invite" (read just after the write to tell
 * them it went), and keys made from other ids
 */
const LEFT_ON_PURPOSE = {
  'invite-cancel:': 'owed by the delete’s own write, gone once Google has it',
  'board-deleting:': 'the delete’s own mark, let go as it finishes',
  'board-invite-sending:': 'a send’s claim, let go by the send',
  'invite-told:': 'read just after the write, to tell the staff the meeting went',
  'family-files:': 'a family’s files, by the family’s id',
  'minutes:': 'the signing chain’s name for the minutes (append-only), never board_state',
  'cancel:': 'a Slack alert’s key, never board_state',
  'refresh:': 'a Slack alert’s key, never board_state',
};
function keyMakers() {
  const out = new Set();
  const dir = new URL('../functions/api/', import.meta.url);
  // (Board's own modules: every board_state key a meeting's id makes is theirs)
  for (const f of readdirSync(dir).filter((x) => /^_?board[-.]/.test(x) && x.endsWith('.js'))) {
    const src = readFileSync(new URL(f, dir), 'utf8');
    const consts = Object.fromEntries([...src.matchAll(/const ([A-Z_]+) = '([a-z][a-z-]*)';/g)].map((m) => [m[1], m[2]]));
    for (const m of src.matchAll(/`([a-z][a-z-]*:)\$\{(?:id|m\.id|meetingId|meeting\.id|mid)\}`/g)) out.add(m[1]);
    for (const m of src.matchAll(/`\$\{([A-Z_]+)\}:\$\{(?:id|m\.id|meetingId|meeting\.id|mid)\}`/g)) if (consts[m[1]]) out.add(`${consts[m[1]]}:`);
  }
  return [...out].sort();
}

test('F4: Delete this meeting takes everything kept beside it: a row in every table with a meeting_id column, every board_state row made from its id, its files and bytes and its saves, in its one write; the source’s every such key is taken or left on purpose for a reason', async () => {
  const makers = keyMakers();
  for (const k of ['minutes-undo:', 'invite-pending:', 'agenda-email:', 'invite-cancel:']) assert.ok(makers.includes(k), `the source makes ${k} (${makers.join(' ')})`);
  const w = await world();
  for (const [name, m] of [['far ahead, no invite', w.far], ['9 days ahead, its invite out', w.ahead]]) {
    await restore(w.from);
    // (a row in every table that names a meeting, and every board_state row made from its id but those left on purpose)
    await rowsBeside(m.id);
    for (const k of makers.filter((x) => !LEFT_ON_PURPOSE[x])) await raw.prepare('INSERT OR REPLACE INTO board_state (key, data, updated_at) VALUES (?, ?, ?)').bind(`${k}${m.id}`, JSON.stringify({ words: 'PRIVATE' }), new Date().toISOString()).run();
    const tables = await meetingTables();
    for (const t of ['board_line_notes', 'board_chair_notes', 'board_ask_questions', 'board_asks', 'board_minutes_signed', 'board_rsvps']) assert.ok(tables.includes(t), `${t} found`);
    for (const t of tables) assert.ok((await sql(`SELECT 1 AS x FROM ${t} WHERE meeting_id = ?`, m.id)).length, `${name}: ${t} has a row before`);
    const r = await api({ action: 'delete-meeting', id: m.id });
    assert.equal(r.status, 200, r.text);
    assert.equal(await leftOf(m.id, { cancel: true }), '', `${name}: everything went with it`);
    await quietly(() => later(6 * MIN, () => invites.maybeRefreshInvites(env, { now: Date.now() })));
    assert.equal(await leftOf(m.id), '', `${name}: and its cancel, once Google had it`);
  }
});

test('F4: a line note, and the minutes read in (their Undo record: the meeting as it was), then Delete this meeting: none of it stays, after the heartbeat and two days on', async () => {
  const w = await world();
  await restore(w.from);
  await raw.prepare("INSERT INTO board_line_notes (meeting_id, item_id, key, line, text, by_slug, by_name, at) VALUES (?, 'i_x', 'bud|Total Income', 'Total Income', 'PRIVATE-LINE-NOTE: up 4%', 'sam-ortiz', 'Sam Ortiz', ?)").bind(w.plain.id, new Date().toISOString()).run();
  assert.equal((await api({ action: 'read-minutes', id: w.plain.id, fileId: w.fileId })).status, 200);
  assert.ok(await one('SELECT 1 AS x FROM board_state WHERE key = ?', `minutes-undo:${w.plain.id}`), 'its Undo record, before');
  assert.equal((await api({ action: 'delete-meeting', id: w.plain.id })).status, 200);
  await quietly(() => later(2 * DAY, () => invites.maybeRefreshInvites(env, { now: Date.now() })));
  assert.equal(await leftOf(w.plain.id), '');
});

// ─── F4 and F5: Delete this meeting swept ──────────────────────────

test('F4/F5: Delete this meeting swept, for one with no invite and for one with its invite out: it goes whole with everything beside it, or not at all, said so; words about its invite only when its own write owed a cancel that hasn’t gone yet, and Google asked only then', async () => {
  const w = await world();
  const all = [];
  for (const [name, m] of [['far ahead, no invite', w.far], ['9 days ahead, its invite out', w.ahead]]) {
    const press = () => api({ action: 'delete-meeting', id: m.id });
    const out = await sweep(w.from, press, async ({ r, did }) => {
      const words = wordsFor(r, did);
      if (words) return words;
      const there = !!(await board.getMeeting(env.DB, m.id));
      if (there) return r.status === 503 ? (google.calls.length ? 'kept, and Google was asked' : '') : `kept, answered ${r.status}`;
      if (r.status !== 200) return `deleted, answered ${r.status}`;
      const left = await leftOf(m.id, { cancel: true });
      if (left) return `deleted, and left behind: ${left}`;
      if (!m.invite) {
        if (r.body.later || r.body.cancelled) return `no invite, and it said “${r.body.later || 'cancelled'}”`;
        if (google.calls.length) return 'no invite, and Google was asked';
        return '';
      }
      const gone = google.events[m.invite.eventId].status === 'cancelled';
      if (gone === !!r.body.later) return `its invite ${gone ? 'off' : 'still out'}, and it said “${r.body.later || ''}”`;
      await quietly(() => later(6 * MIN, () => invites.maybeRefreshInvites(env, { now: Date.now() })));
      if (google.events[m.invite.eventId].status !== 'cancelled' || google.deletes !== 1) return `after the heartbeat: ${google.events[m.invite.eventId].status}, cancelled ${google.deletes} times`;
      return leftOf(m.id);
    });
    try { report(`F4 delete-meeting: ${name}`, out, 12); } catch (err) { all.push(String(err.message).split('\n').slice(0, 10).join('\n')); }
  }
  assert.deepEqual(all, [], all.join('\n\n'));
});

test('F5: the meeting with no invite deleted, the read of a board_state row after its write failing (the tester’s 3rd read): 200, no words about an invite, Google never asked', async () => {
  const w = await world();
  for (let nth = 0; nth < 6; nth++) {
    await restore(w.from);
    const { r, hit } = await withOne(/^SELECT data FROM board_state WHERE key = \?$/, () => api({ action: 'delete-meeting', id: w.far.id }), { nth });
    if (!hit) break;
    if (await board.getMeeting(env.DB, w.far.id)) { assert.equal(r.status, 503, r.text); continue; }
    assert.equal(r.status, 200, `read ${nth}: ${r.text}`);
    assert.equal(r.body.later, undefined, `read ${nth}: ${r.text}`);
    assert.equal(r.body.cancelled, false);
    assert.equal(google.calls.length, 0, 'Google never asked');
  }
});

test('F5: the meeting with its invite out deleted with Google refusing just now: the words say so, and the heartbeat takes it off once; with Google answering, no words', async () => {
  const w = await world();
  await restore(w.from);
  googleDeleteDown = 1;
  const r = await api({ action: 'delete-meeting', id: w.ahead.id });
  assert.equal(r.status, 200, r.text);
  assert.match(String(r.body.later || ''), /tries again by itself/);
  await quietly(() => later(6 * MIN, () => invites.maybeRefreshInvites(env, { now: Date.now() })));
  assert.equal(google.events[w.ahead.invite.eventId].status, 'cancelled');
  assert.equal(google.deletes, 1);
  await restore(w.from);
  const ok = await api({ action: 'delete-meeting', id: w.ahead.id });
  assert.deepEqual([ok.status, ok.body.cancelled, ok.body.later], [200, true, undefined]);
});

// ─── The other presses the brief names, swept: Documents' delete ───

test('F1: deleting Whistleblower Policy (nobody signed it) swept: it goes whole with its wordings, or not at all, said so', async () => {
  const w = await world();
  const out = await sweep(w.from, () => api({ action: 'delete-doc', id: w.whistle.id }), async ({ r, did }) => {
    const words = wordsFor(r, did);
    if (words) return words;
    const there = !!(await paperRow(w.whistle.id));
    if (there === (r.status === 200)) return `there: ${there}, answered ${r.status}`;
    if (!there && (await sql('SELECT 1 AS x FROM board_doc_versions WHERE doc_id = ?', w.whistle.id)).length) return 'deleted, and its wordings left';
    return papersWhole();
  });
  report('F1 delete-doc', out, 6);
});

