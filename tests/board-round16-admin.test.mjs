/**
 * Board QA round 16 (Nov 29 2026), the admin tester's two findings and the members' tester's first.
 *   D1  A signed copy put in by hand is held to the words it was put in against: the site keeps, with the copy, the
 *       fingerprint of the minutes a signature carries (./_board-minutes-sign.js minutesHash), and judges every signed
 *       copy by it (functions/api/_board.js withCopies: `signedNow`). It's "the minutes, signed" only while they're
 *       approved and their words are as they were when it was put in; otherwise it's "An earlier signed copy": the board
 *       page says the minutes changed after it, Print prints the Word file, Board's card doesn't tick it, and the secretary
 *       is asked to sign again (board-shared.js minutesDocOf, minutesToSign: one rule). A copy put in before the
 *       fingerprint was kept has none: it stands for approved minutes until they're next marked as draft, when the
 *       draft's own write marks it an earlier copy (copiesToDraft), and it's one from then on
 *   D2  A clash with approved minutes is never a question: a save that meets the site's copy (its 409) with the minutes
 *       approved there asks nothing about what they state (board-meeting.js siteMerge); it goes as typed, and the site
 *       refuses it in MINUTES_STAY's words, the page keeping what was typed. A clash in what they don't state still asks
 *   D3  Signed again: a signed copy, made from a signature or put in by hand, is "the minutes, signed" only when it was
 *       made or put in for the words as they stand and for the signature now on record. While the new signature's copy is
 *       being made, the board page, Print and Documents give the Word file, and the copy made from the first signature is
 *       "An earlier signed copy"; once the new one is made, it's the minutes, signed
 * The words are written out, so a run on the code before fails on what it says, never on an import.
 * Made-up people only (the repo is public). Run: node --test tests/board-round16-admin.test.mjs
 */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';
import { createD1 } from './lib/d1-shim.mjs';
import { onRequest, _resetKeyCacheForTests } from '../functions/api/_middleware.js';
import * as portal from '../functions/api/board-portal.js';
import * as admin from '../functions/api/board-admin.js';
import * as board from '../functions/api/_board.js';
import { saveNotes } from '../functions/api/_board-notes.js';
import { buildMinutesRecord } from '../functions/api/_board-minutes-sign.js';
import { stateReady } from '../functions/api/_board-roles.js';
import { ensureAsks } from '../functions/api/_board-asks.js';
import * as shared from '../public/admin/board-shared.js';
import * as editor from '../public/admin/board-meeting.js';
import * as print from '../public/admin/board/print.js';
import { typedOver } from '../public/admin/board-minutes-template.js';

const { cleanMeeting, todayEastern, minutesFileOf } = shared;
const TEAM = 'soard';
const AUD = 'aud-tag';
const ISS = `https://${TEAM}.cloudflareaccess.com`;
const FOUNDER = 'jane@soardcharity.com';
const ALEX = 'alex.board@example.com';
const SAM = 'sam.board@example.org';
const TAYLOR = 'taylor.board@example.net';
const KIM = 'kim.board@example.com';
// The words decided (written out, so a run on the code before them fails on what it says, never on an import)
const MINUTES_STAY = 'These minutes are approved, so they can’t change here. Mark them as draft first to change them.';
const SIGNED = 'The minutes, signed';
const WRITTEN = 'The minutes as written';
const EARLIER = 'An earlier signed copy';
const SIGN_IN_DOWN = 'We couldn’t check your sign-in just now. Please try again in a moment.';
const SETUP_DOWN = 'The site couldn’t open the board’s records just now. Please try again in a moment.';
const NOTHING = /nothing was (sent|changed|saved)/i;
const b64u = (bytes) => Buffer.from(bytes).toString('base64url');
const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const jwk = { ...(await crypto.subtle.exportKey('jwk', pair.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
async function signIn(email) {
  const now = Math.floor(Date.now() / 1000);
  const h = b64u(JSON.stringify({ alg: 'RS256', kid: 'k1', typ: 'JWT' }));
  const p = b64u(JSON.stringify({ iss: ISS, aud: [AUD], email, iat: now, nbf: now, exp: now + 3600 }));
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, new TextEncoder().encode(`${h}.${p}`));
  return `${h}.${p}.${b64u(new Uint8Array(sig))}`;
}
const inDays = (n) => new Date(Date.parse(`${todayEastern()}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const PEOPLE = [
  ['jane-doe', { name: 'Jane Doe', group: 'team', title: 'Co-Founder/President', role: 'founder' }],
  ['alex-rivera', { name: 'Alex Rivera', group: 'board', title: 'Board Chair', seat: 'chair' }],
  ['sam-ortiz', { name: 'Sam Ortiz', group: 'board', title: 'Board Treasurer' }],
  ['taylor-nguyen', { name: 'Taylor Nguyen', group: 'board', title: 'Board Secretary', seat: 'secretary' }],
  ['kim-park', { name: 'Kim Park', group: 'board', title: 'Board Member' }],
];
const EMAILS = [['alex-rivera', ALEX], ['sam-ortiz', SAM], ['taylor-nguyen', TAYLOR], ['kim-park', KIM]];
const TAYLOR_W = { member: { slug: 'taylor-nguyen', name: 'Taylor Nguyen', email: TAYLOR, seat: 'secretary' }, admin: false };

// ─── The database not answering, once (round 14's) ──────────────────
// `fail`: the k-th statement the press makes fails before it runs. `lose`: the k-th write lands, and its answer is lost
let raw;
let fault = null; // { mode, k, seen, failed }
const isWrite = (sql) => !/^\s*SELECT\b/i.test(String(sql || ''));
function hit(sql, write) {
  if (!fault || (fault.mode === 'lose' && !write)) return false;
  const i = fault.seen++;
  if (i !== fault.k) return false;
  fault.failed.push(`${fault.mode === 'lose' ? 'lost: ' : ''}${String(sql)}`);
  return true;
}
const LOST = () => new Error('D1_ERROR: Network connection lost.');
const wrap = (st) => new Proxy(st, {
  get: (s, m) => (['all', 'first', 'run'].includes(m) ? async (...a) => {
    if (fault?.mode !== 'lose') { if (hit(s._sql, isWrite(s._sql))) throw LOST(); return s[m](...a); }
    const out = await s[m](...a);
    if (hit(s._sql, isWrite(s._sql))) throw LOST();
    return out;
  } : m === 'bind' ? (...a) => wrap(s.bind(...a)) : typeof s[m] === 'function' ? s[m].bind(s) : s[m]),
});
const hookedDB = () => new Proxy({}, {
  get: (_, k) => (k === 'prepare' ? (sql) => wrap(raw.prepare(sql))
    : k === 'batch' ? async (stmts) => {
      if (fault?.mode !== 'lose') { for (const s of stmts) if (hit(s._sql, isWrite(s._sql))) throw LOST(); return raw.batch(stmts); }
      const out = await raw.batch(stmts);
      if (hit(`batch: ${stmts[0]?._sql}`, true)) throw LOST();
      return out;
    }
      : typeof raw[k] === 'function' ? raw[k].bind(raw) : raw[k]),
});

let env;
const files = new Map();
let mail = [];
let later = [];
const realFetch = globalThis.fetch;
const asBytes = async (v) => new Uint8Array(typeof v === 'string' ? new TextEncoder().encode(v) : v instanceof ArrayBuffer ? v : v instanceof Uint8Array ? v : await new Response(v).arrayBuffer());
const siteFetch = async (input, init = {}) => {
  const url = String(input?.url || input);
  if (url === `${ISS}/cdn-cgi/access/certs`) return Response.json({ keys: [jwk] });
  if (url.startsWith('https://api.resend.com/')) {
    const body = JSON.parse(init.body);
    for (const e of [].concat(body)) mail.push({ to: [].concat(e.to).map((x) => String(x).toLowerCase()), kind: (e.tags || []).find((t) => t.name === 'kind')?.value || '', subject: e.subject || '' });
    return Response.json(Array.isArray(body) ? { data: body.map((_, i) => ({ id: `em_${mail.length}_${i}` })) } : { id: `em_${mail.length}` });
  }
  return new Response('{}', { status: 503 });
};
beforeEach(async () => {
  fault = null;
  raw = await createD1();
  files.clear();
  env = {
    DB: hookedDB(), CF_ACCESS_TEAM_DOMAIN: TEAM, CF_ACCESS_AUD: AUD, RESEND_API_KEY: 're_test',
    FILES: {
      get: async (k) => (files.has(k) ? { body: new Blob([files.get(k)]).stream(), size: files.get(k).length, httpMetadata: {} } : null),
      put: async (k, v) => { files.set(k, await asBytes(v)); },
      delete: async (k) => { files.delete(k); },
      list: async ({ prefix = '' } = {}) => ({ objects: [...files.keys()].filter((k) => k.startsWith(prefix)).sort().map((key) => ({ key, size: files.get(key).length, uploaded: new Date() })), truncated: false }),
    },
  };
  for (const sql of [
    'CREATE TABLE team (slug TEXT PRIMARY KEY, name TEXT, "group" TEXT, order_num INTEGER, data TEXT NOT NULL, updated_at TEXT)',
    'CREATE TABLE reveal_board_emails (slug TEXT PRIMARY KEY, email TEXT NOT NULL, updated_at TEXT)',
    'CREATE TABLE site_config (key TEXT PRIMARY KEY, data TEXT, updated_at TEXT)',
    'CREATE TABLE audit_log (id INTEGER PRIMARY KEY, user_email TEXT, action TEXT, entity_type TEXT, entity_slug TEXT, entity_name TEXT, changes TEXT, path TEXT, git_status TEXT, created_at TEXT)',
  ]) await raw.exec(sql);
  for (const [slug, d] of PEOPLE) await raw.prepare('INSERT INTO team (slug, name, "group", data) VALUES (?, ?, ?, ?)').bind(slug, d.name, d.group, JSON.stringify({ slug, status: 'active', ...d })).run();
  for (const [slug, email] of EMAILS) await raw.prepare('INSERT INTO reveal_board_emails (slug, email) VALUES (?, ?)').bind(slug, email).run();
  await board.ensureSchema(env.DB);
  await stateReady(env.DB);
  await ensureAsks(env.DB);
  _resetKeyCacheForTests();
  later = [];
  mail = [];
  globalThis.fetch = siteFetch;
});
afterEach(() => { globalThis.fetch = realFetch; fault = null; });

/** A route behind the real sign-in middleware, as `who`; what it left running is finished before it answers here */
async function route(handler, path, who, { method = 'GET', body = null, form = null } = {}) {
  const request = new Request(`https://sunshineonaranneyday.com${path}`, {
    method, headers: { 'CF-Access-JWT-Assertion': await signIn(who), Origin: 'https://sunshineonaranneyday.com', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: form || (body ? JSON.stringify(body) : undefined),
  });
  const ctx = { request, env, data: {}, waitUntil: (p) => { later.push(p); } };
  ctx.next = async () => (method === 'GET' ? handler.onRequestGet(ctx) : handler.onRequestPost(ctx));
  const res = await onRequest(ctx);
  const text = await res.text();
  await Promise.allSettled(later.splice(0));
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: json };
}
const onPortal = (who, body) => route(portal, '/api/board-portal', who, { method: 'POST', body });
const onAdmin = (body) => route(admin, '/api/board-admin', FOUNDER, { method: 'POST', body });
const sql = async (q, ...b) => (await raw.prepare(q).bind(...b).all()).results || [];
const meetingRow = async (id) => { const r = (await sql('SELECT data FROM board_meetings WHERE id = ?', id))[0]; return r ? JSON.parse(r.data) : null; };
const said = (r) => `${r.body?.error || ''} ${r.body?.later || ''}`.trim();
const PDF = () => new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0x45, 0x4f, 0x46]);
const uploadTo = async (id, name, kind, { staffOnly = false } = {}) => {
  const form = new FormData();
  form.set('file', new File([PDF()], name, { type: 'application/pdf' }));
  form.set('ownerType', 'meeting'); form.set('ownerId', id); form.set('kind', kind); form.set('staffOnly', String(staffOnly));
  return route(admin, '/api/board-admin?upload=1', FOUNDER, { method: 'POST', form });
};
/** Alex's board page: the meeting as the board has it, who signed its minutes, and the parts not read */
async function alexPage(id) {
  const r = await route(portal, '/api/board-portal', ALEX);
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
  return { m: r.body.meetings.find((x) => x.id === id) || null, data: r.body };
}

const saveState = () => ({ bytes: raw._db.export(), files: new Map(files) });
async function restore(s) {
  raw = await createD1({ bytes: s.bytes });
  files.clear();
  for (const [k, v] of s.files) files.set(k, v);
  later = [];
  mail = [];
}
/**
 * The press from `from`: cleanly (the control), then in each mode with its k-th statement going wrong once, k = 0, 1, …
 * until none is left. `judge({ mode, k, r, failed, before, after, control })` → '' or what's wrong
 */
async function sweep(name, from, press, judge, { observe, modes = ['fail', 'lose'], max = 400 }) {
  const problems = [];
  const failedSql = [];
  let runs = 0;
  let control = null;
  for (const mode of [null, ...modes]) {
    for (let k = mode ? 0 : -1; k < (mode ? max : 0); k++) {
      await restore(from);
      const before = await observe();
      fault = mode ? { mode, k, seen: 0, failed: [] } : null;
      let r;
      try { r = await press(); } catch (err) { r = { status: 'threw', body: { error: String(err?.message || err) } }; }
      const f = fault;
      fault = null;
      const failed = f?.failed?.[0] || '';
      if (mode && !failed) break;
      const after = await observe();
      if (!mode) control = { r, before, after };
      const why = await judge({ mode, k, r, failed, before, after, control });
      if (why) problems.push(`${name} ${mode || 'control'} k=${k} [${failed.replace(/\s+/g, ' ').slice(0, 90)}] → ${r.status} ${JSON.stringify(r.body || {}).slice(0, 220)}: ${why}`);
      runs += 1;
      if (failed) failedSql.push(failed);
    }
  }
  return { problems, runs, failedSql };
}
const report = (out, least = 2) => {
  console.log(`# swept: ${out.runs} runs, ${out.problems.length} wrong`);
  assert.deepEqual(out.problems, [], `${out.problems.length} of ${out.runs} runs:\n${out.problems.join('\n')}`);
  assert.ok(out.runs > least, `swept every statement (${out.runs})`);
};
/** A refusal that says nothing was done, in `words` (or the sign-in's, the setup's, People's): never "something went wrong" */
function refused(r, words = null) {
  if (typeof r.status !== 'number' || r.status < 400) return `nothing landed, and it answered ${r.status}`;
  if (r.body?.ok !== false && r.body?.success !== false) return 'nothing landed, and it didn’t say no';
  const w = said(r);
  if ([SIGN_IN_DOWN, SETUP_DOWN].includes(w) || (r.status === 503 && /People just now, so nothing was changed/.test(w))) return '';
  if (words && w !== words) return `nothing landed, and it said “${w}”, not “${words}”`;
  if (!words && (r.status === 500 || /Something went wrong/i.test(w) || !NOTHING.test(w))) return `nothing landed, and it said “${w}”`;
  return '';
}

// ─── The meetings ───────────────────────────────────────────────────

const V1 = 'Budget passed at forty thousand.';
const V2 = 'Budget passed at fifty thousand.';
const V45 = 'Budget passed at forty-five thousand.';
const withWords = (words) => (x) => ({ ...x, sections: x.sections.map((s) => ({ ...s, items: s.items.map((it) => (it.id === 'i_budget' ? { ...it, notes: words } : it)) })) });
const withNote = (note) => (x) => ({ ...x, sections: x.sections.map((s) => ({ ...s, items: s.items.map((it) => (it.id === 'i_budget' ? { ...it, staffNote: note } : it)) })) });
const saveAs = async (id, change) => {
  const m = await board.getMeeting(env.DB, id);
  const r = await onAdmin({ action: 'save-meeting', meeting: change(m), base: m.updatedAt });
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
  return r.body.meeting;
};
const approve = async (id) => {
  const r = await onAdmin({ action: 'approve-minutes', id, on: inDays(0) });
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
  return r.body.meeting;
};
const toDraft = (id) => saveAs(id, (x) => ({ ...x, minutes: 'draft', approvedOn: '' }));
const signAsTaylor = async (id) => {
  const r = await onPortal(TAYLOR, { action: 'sign-minutes', meetingId: id, mark: { type: 'typed', text: 'Taylor Nguyen', style: 'script' }, consent: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};
const blank = async () => { const d = await PDFDocument.create(); d.addPage([612, 792]); return d.save(); };
/** The signed copy made from the signature now on record, as the site's browser makes it after the answer (a stand-in printer) */
const makeCopy = async (id) => {
  const built = await buildMinutesRecord(env, id, { render: blank });
  assert.equal(built.built, true, JSON.stringify(built));
  return built.id;
};
/** The Dec 3 meeting moved to yesterday: Taylor's typed notes sent, the Word file the send kept saying "forty thousand" */
async function heldSent() {
  const m = await board.saveMeeting(env.DB, cleanMeeting({
    date: inDays(-1), start: '08:00', end: '10:00', shared: true,
    attendance: EMAILS.map(([slug]) => ({ slug, name: PEOPLE.find((x) => x[0] === slug)[1].name, kind: 'board' })),
    sections: [{ id: 's_fin', title: 'Finance', items: [{ id: 'i_ytd', title: 'Year to date' }, { id: 'i_budget', title: 'The 2027 budget' }] }],
  }), { by: 'test' });
  await saveNotes(env, m.id, { changes: { 'r:alex-rivera': 'present', 'r:sam-ortiz': 'present', 'r:taylor-nguyen': 'present', 'n:i_budget': V1 } }, TAYLOR_W);
  const sent = await onPortal(TAYLOR, { action: 'notes-send', meetingId: m.id });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  const now = await board.getMeeting(env.DB, m.id);
  const file = now.files.find((f) => f.kind === 'minutes');
  assert.ok(file, 'the send kept a Word file');
  return { m: now, wordId: file.id };
}
/** What Print it all prints as the minutes for Alex (print.js minutesDocs, from the board page's data), and the rule's answer */
async function printed(id) {
  const { m, data } = await alexPage(id);
  const signature = data.minutesSigned?.[id] || null;
  const doc = shared.minutesDocOf(m, signature, { known: true });
  return { m, docs: print.minutesDocs(m, data).map((x) => [x.label, x.f.id]), doc, signature, copy: m.files.filter((f) => f.kind === 'signed').at(-1) || null };
}
/** Whether Taylor is asked to sign them (Home's For you and the meeting's Sign the minutes: board-shared.js minutesToSign, as the board page asks) */
async function taylorAsked(id) {
  const r = await route(portal, '/api/board-portal', TAYLOR);
  assert.equal(r.status, 200);
  const m = r.body.meetings.find((x) => x.id === id);
  return shared.minutesToSign(m, r.body.minutesSigned?.[id] || null);
}
/** Board's card as the founders have it: the copy kept for the minutes as they stand (board-shared.js minutesDocOf's `current`), by the admin's data */
async function cardOf(id) {
  const r = await route(admin, '/api/board-admin', FOUNDER);
  assert.equal(r.status, 200);
  const m = r.body.meetings.find((x) => x.id === id);
  const signature = r.body.minutesSigned?.[id] || null;
  const doc = shared.minutesDocOf(m, signature);
  return { m, signature, current: doc.current, copy: doc.copy, words: doc.copyWords };
}
// (the code before round 16 has no fingerprint column: read as none there, so its run fails on what the page does)
const copyRow = async (id) => { const r = (await sql('SELECT * FROM board_files WHERE id = ?', id))[0]; return r ? { ...r, minutes_hash: r.minutes_hash ?? null } : null; };

// ─── D1: a signed copy put in by hand is held to the words it was put in against ─

test('D1: the tester’s walk, a signed copy put in by hand with no signature on record: the minutes, signed while approved as it was put in; marked as draft, a word fixed and approved again, it’s an earlier copy on the board page, in Print and on Board’s card, and Taylor is asked to sign again', async () => {
  const { m, wordId } = await heldSent();
  await approve(m.id);
  const up = await uploadTo(m.id, 'Signed minutes, Q4 2026 Board Meeting.pdf', 'signed');
  assert.equal(up.status, 200, JSON.stringify(up.body));
  const hand = up.body.file.id;
  assert.equal(up.body.file.kind, 'signed');
  let p = await printed(m.id);
  assert.deepEqual(p.docs, [[SIGNED, hand]], 'approved, as it was put in: the signed copy is the minutes');
  assert.equal(p.signature, null, 'no signature on record');
  assert.equal(await taylorAsked(m.id), false, 'a copy for the words as they stand ends the asking');
  // Mark as draft: the Word file, the copy only as an earlier one (round 15's)
  await toDraft(m.id);
  p = await printed(m.id);
  assert.deepEqual(p.docs, [[WRITTEN, wordId], [EARLIER, hand]]);
  // A word fixed, then approved again with Board's Approve
  await saveAs(m.id, withWords(V2));
  await approve(m.id);
  p = await printed(m.id);
  assert.equal(p.m.minutes, 'approved');
  assert.equal(p.m.sections[0].items[1].notes, V2);
  assert.deepEqual(p.docs, [[WRITTEN, wordId], [EARLIER, hand]], 'approved again on other words: the Word file is the minutes, the copy put in by hand an earlier one, never “The minutes, signed”');
  assert.equal(p.doc.file?.id, minutesFileOf(p.m)?.id, 'the board page’s “The minutes as written”');
  assert.equal(p.doc.copyWords, EARLIER, 'the board page’s link to it');
  assert.equal(await taylorAsked(m.id), true, 'Taylor is asked to sign again, as with her own signature on record');
  assert.equal(p.copy?.signedNow, undefined, 'the board page says the minutes changed after it (no signedNow)');
  assert.equal(p.copy?.earlier, undefined, 'and that they changed, not only that they were marked as draft');
  const card = await cardOf(m.id);
  assert.equal(card.current, null, 'Board’s card doesn’t tick “Signed copy kept” for it');
  assert.equal(card.words, EARLIER);
  // (how it's told: the fingerprint of the words it was put in against, kept with it; the upload's answer said it was
  // for the words as they stood then, so the card ticked it at once)
  assert.equal(up.body.file.signedNow, true);
  assert.ok((await copyRow(hand)).minutes_hash);
});

test('D1: the control, Taylor’s own signature on record through the same steps, goes by the same rule: an earlier copy, and she’s asked again', async () => {
  const { m, wordId } = await heldSent();
  await approve(m.id);
  await signAsTaylor(m.id);
  const made = await makeCopy(m.id);
  assert.deepEqual((await printed(m.id)).docs, [[SIGNED, made]]);
  await toDraft(m.id);
  await saveAs(m.id, withWords(V2));
  await approve(m.id);
  const p = await printed(m.id);
  assert.equal(p.signature?.changed, true);
  assert.deepEqual(p.docs, [[WRITTEN, wordId], [EARLIER, made]]);
  assert.equal(await taylorAsked(m.id), true);
});

test('D1: held to its words exactly as a signature is: marked as draft and approved again with nothing changed, the copy put in by hand is the minutes, signed again', async () => {
  const { m } = await heldSent();
  await approve(m.id);
  const hand = (await uploadTo(m.id, 'Signed minutes.pdf', 'signed')).body.file.id;
  const fp = (await copyRow(hand)).minutes_hash;
  await toDraft(m.id);
  assert.equal((await copyRow(hand)).minutes_hash, fp, 'a copy with its fingerprint keeps it: marking them as draft never touches it');
  assert.deepEqual((await printed(m.id)).docs.map((x) => x[0]), [WRITTEN, EARLIER]);
  await approve(m.id);
  assert.deepEqual((await printed(m.id)).docs, [[SIGNED, hand]], 'the words as it was put in: the minutes, signed');
  assert.equal(await taylorAsked(m.id), false);
});

test('D1: a copy put in before the fingerprint was kept: it stands for approved minutes until they’re next marked as draft; that write marks it an earlier copy, which it stays, approved again or not', async () => {
  const { m, wordId } = await heldSent();
  await approve(m.id);
  // (as an upload before round 16 left it: kind signed, no fingerprint)
  const old = await board.putFile(env, { ownerType: 'meeting', ownerId: m.id, file: new File([PDF()], 'Signed minutes, scanned.pdf', { type: 'application/pdf' }), kind: 'signed', by: FOUNDER });
  assert.equal((await copyRow(old.id)).minutes_hash, null, 'no record of its words');
  let p = await printed(m.id);
  assert.deepEqual(p.docs, [[SIGNED, old.id]], 'approved, as ever: it stands for them');
  assert.equal(await taylorAsked(m.id), false);
  await toDraft(m.id);
  p = await printed(m.id);
  assert.deepEqual(p.docs, [[WRITTEN, wordId], [EARLIER, old.id]]);
  // approved again, not a word changed: still an earlier copy, and Taylor is asked
  await approve(m.id);
  p = await printed(m.id);
  assert.deepEqual(p.docs, [[WRITTEN, wordId], [EARLIER, old.id]], 'approved again: never the minutes, signed');
  assert.equal(await taylorAsked(m.id), true);
  assert.equal((await cardOf(m.id)).current, null);
  // (how it's told: the draft's own write marked it an earlier copy, so the board page says they were marked as draft
  // after it, which is all the site knows of it)
  assert.equal((await copyRow(old.id)).minutes_hash, 'earlier');
  assert.equal(p.copy.earlier, 'draft');
});

test('D1: marked as draft with a copy from before the fingerprint, each statement failing once in turn and each write landing with its answer lost: the mark goes with the draft or neither does', async () => {
  const { m } = await heldSent();
  await approve(m.id);
  const old = await board.putFile(env, { ownerType: 'meeting', ownerId: m.id, file: new File([PDF()], 'Signed minutes, scanned.pdf', { type: 'application/pdf' }), kind: 'signed', by: FOUNDER });
  const cur = await board.getMeeting(env.DB, m.id);
  const from = saveState();
  const observe = async () => ({ minutes: (await meetingRow(m.id)).minutes, mark: (await copyRow(old.id)).minutes_hash });
  const out = await sweep('Mark as draft', from, () => onAdmin({ action: 'save-meeting', meeting: { ...cur, minutes: 'draft', approvedOn: '' }, base: cur.updatedAt }), ({ after }) => {
    if (after.minutes === 'draft' && after.mark !== 'earlier') return 'marked as draft, the copy still stands for them';
    if (after.minutes === 'approved' && after.mark !== null) return 'still approved, and the copy marked an earlier one';
    return '';
  }, { observe });
  report(out);
});

test('D1: filed as Signed minutes in Every file: put in by hand now, so held to the words as they stand', async () => {
  const { m, wordId } = await heldSent();
  await approve(m.id);
  const other = await uploadTo(m.id, 'Scan from the meeting.pdf', 'other');
  const r = await onAdmin({ action: 'update-file', id: other.body.file.id, kind: 'signed' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual((await printed(m.id)).docs, [[SIGNED, other.body.file.id]]);
  await toDraft(m.id);
  await saveAs(m.id, withWords(V2));
  await approve(m.id);
  assert.deepEqual((await printed(m.id)).docs, [[WRITTEN, wordId], [EARLIER, other.body.file.id]]);
  assert.equal(r.body.file.signedNow, true, 'its answer: for the words as they stood then');
  assert.ok((await copyRow(other.body.file.id)).minutes_hash);
});

// ─── D2: a clash with approved minutes is never a question ──────────

test('D2: the tester’s two tabs: tab B fixed the words and approved them; tab A types “fifty” over the same words. Nothing is asked; it goes as typed and the site refuses it in the approved-minutes words, nothing changed, the typing kept to copy', async () => {
  const { m } = await heldSent();
  const was = cleanMeeting(await board.getMeeting(env.DB, m.id));
  await saveAs(m.id, withWords(V45));
  await approve(m.id);
  const theirs = cleanMeeting(await board.getMeeting(env.DB, m.id));
  const mine = cleanMeeting(withWords(V2)(was));
  // (the old merge asked about it: the same item's words changed both ways)
  assert.deepEqual(shared.mergeMeeting(was, mine, theirs).clashes, ['“The 2027 budget”']);
  assert.equal(typeof editor.siteMerge, 'function', 'board-meeting.js siteMerge: the save’s merge with the site’s copy');
  const sm = editor.siteMerge(was, mine, theirs);
  assert.deepEqual(sm.ask, [], 'approved on the site: no question about what they state');
  const sent = sm.merged('mine');
  assert.equal(sent.sections[0].items[1].notes, V2, 'it goes as typed');
  const r = await onAdmin({ action: 'save-meeting', meeting: sent, base: theirs.updatedAt });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, MINUTES_STAY);
  assert.deepEqual(r.body.refused, ['stated']);
  assert.equal((await meetingRow(m.id)).sections[0].items[1].notes, V45, 'nothing changed');
  assert.ok(typedOver(sent, theirs).some((x) => x.text === V2), '“fifty” kept in Typed here and not saved');
});

test('D2: a clash in what approved minutes don’t state (a private note) still asks, about that only; its answer is only for it, and the words typed still go for the site to refuse', async () => {
  const { m } = await heldSent();
  const was = cleanMeeting(await board.getMeeting(env.DB, m.id));
  await saveAs(m.id, (x) => withNote('Theirs: ask the bank')(withWords(V45)(x)));
  await approve(m.id);
  const theirs = cleanMeeting(await board.getMeeting(env.DB, m.id));
  const mine = cleanMeeting(withNote('Mine: ask Sam')(withWords(V2)(was)));
  assert.equal(typeof editor.siteMerge, 'function', 'board-meeting.js siteMerge: the save’s merge with the site’s copy');
  const sm = editor.siteMerge(was, mine, theirs);
  assert.deepEqual(sm.ask, ['“The 2027 budget”'], 'the private note clashes: asked');
  const took = sm.merged('theirs');
  assert.equal(took.sections[0].items[1].staffNote, 'Theirs: ask the bank', 'Take the other tab’s: their private note');
  assert.equal(took.sections[0].items[1].notes, V2, 'what the minutes state still goes as typed, for the site to refuse and the page to keep');
  const kept = sm.merged('mine');
  assert.equal(kept.sections[0].items[1].staffNote, 'Mine: ask Sam');
  // A draft on the site: the question as ever, for everything
  const { m: m2 } = await heldSent();
  const was2 = cleanMeeting(await board.getMeeting(env.DB, m2.id));
  await saveAs(m2.id, withWords(V45));
  const theirs2 = cleanMeeting(await board.getMeeting(env.DB, m2.id));
  assert.deepEqual(editor.siteMerge(was2, cleanMeeting(withWords(V2)(was2)), theirs2).ask, ['“The 2027 budget”'], 'draft minutes: their words are asked about, as ever');
});

// ─── D3: signed again, the copy made from the first signature is an earlier one ─

test('D3: signed, marked as draft, changed, approved again and signed again: until the new copy is made, the board page, Print and Documents give the Word file and call the first copy an earlier one; once it’s made, the new copy is the minutes, signed', async () => {
  const { m, wordId } = await heldSent();
  await approve(m.id);
  await signAsTaylor(m.id);
  const first = await makeCopy(m.id);
  assert.deepEqual((await printed(m.id)).docs, [[SIGNED, first]]);
  await toDraft(m.id);
  await saveAs(m.id, withWords(V2));
  await approve(m.id);
  assert.deepEqual((await printed(m.id)).docs, [[WRITTEN, wordId], [EARLIER, first]]);
  // Taylor signs again: her signature is on the words as they stand, its copy not made yet
  await signAsTaylor(m.id);
  let p = await printed(m.id);
  assert.equal(p.signature?.changed, false);
  assert.equal(p.signature?.made, false, 'the signed copy is being made');
  assert.deepEqual(p.docs, [[WRITTEN, wordId], [EARLIER, first]], 'the copy made from the first signature is never the minutes, signed');
  assert.equal(p.doc.copyWords, EARLIER, 'the board page’s link to it');
  assert.equal(p.doc.wordsOf(p.m.files.find((f) => f.id === first)), EARLIER, 'Documents calls it the same');
  assert.equal(await taylorAsked(m.id), false, 'her signature ends the asking, never waiting on its copy');
  const card = await cardOf(m.id);
  assert.equal(card.current, null, 'Board’s card: signed by Taylor, the copy being made, the first one an earlier copy');
  assert.equal(card.signature?.changed, false);
  // The new copy made: it's the minutes, signed, and the first stays an earlier one
  const second = await makeCopy(m.id);
  p = await printed(m.id);
  assert.deepEqual(p.docs, [[SIGNED, second]]);
  assert.equal(p.doc.wordsOf(p.m.files.find((f) => f.id === first)), EARLIER);
  assert.equal(p.doc.wordsOf(p.m.files.find((f) => f.id === second)), 'The signed copy');
  assert.equal((await cardOf(m.id)).current?.id, second);
});

test('D3: the rule on the page: a copy from before the signature now on record is never taken for the minutes, so a page that has just signed again doesn’t wait on its next look; a copy put in by hand after the signature, on its words, is the minutes, signed (round 15’s)', () => {
  const base = cleanMeeting({ id: 'm_page', date: inDays(-1), minutes: 'approved', approvedOn: inDays(0), files: [
    { id: 'f_word01', name: 'Minutes.docx', kind: 'minutes', at: '2026-11-29T10:00:00.000Z' },
    { id: 'f_sign01', name: 'Signed minutes.pdf', kind: 'signed', at: '2026-11-29T10:05:00.000Z', signedNow: true },
  ] });
  const before = { name: 'Taylor Nguyen', at: '2026-11-29T10:01:00.000Z', made: true, changed: false };
  const again = { name: 'Taylor Nguyen', at: '2026-11-29T11:00:00.000Z', made: false, changed: false };
  assert.equal(shared.minutesDocOf(base, again).signed, false, 'signed again just now: the copy from before isn’t the minutes');
  assert.equal(base.files[1].signedNow, true, 'cleanMeeting keeps the site’s word on it');
  assert.equal(shared.minutesDocOf(base, before).signed, true);
  assert.equal(shared.minutesDocOf(base, again).copyWords, EARLIER);
  assert.equal(shared.minutesToSign(base, again), false, 'her signature ends the asking');
  const changed = { ...again, changed: true };
  assert.equal(shared.minutesToSign(base, changed), true, 'changed after it, and no copy since: asked');
  // (none on record: the copy the site says is for the words as they stand)
  assert.equal(shared.minutesDocOf(base, null).signed, true);
  assert.equal(shared.minutesToSign(base, null), false);
  const stale = cleanMeeting({ ...base, files: base.files.map((f) => ({ ...f, signedNow: false })) });
  assert.equal(shared.minutesDocOf(stale, null).signed, false, 'not for the words as they stand: never the minutes');
  assert.equal(shared.minutesToSign(stale, null), true);
});
