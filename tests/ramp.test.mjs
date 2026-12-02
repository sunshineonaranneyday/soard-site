/**
 * Ramp bills to a vendor whose W-9 or insurance isn't current: listed, never held (functions/api/_ramp.js)
 * (Peter, Dec 2 2026: "in ramp payments keep unscheduling that were approved and scheduled", then "Stop holding Ramp bills")
 * Run: node --test tests/
 */
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { createD1 } from './lib/d1-shim.mjs';
import { asksOn } from './lib/vendor-asks.mjs';
import { writeSlackConfig } from '../functions/api/_broadcast-notify.js';
import { ensureSpendSchema } from '../functions/api/_spend.js';
import { ensureBillPaySchema, releaseVendorHolds } from '../functions/api/_bill-pay.js';
import { jtSetup, ensureVendorSchema, vendorsThatNeedDocs, maybeRunVendors } from '../functions/api/_vendors.js';
import { matchRampBill, runRamp, maybeRunRamp, rampView, ensureRampSchema, forgetRampToken, RAMP_BASE } from '../functions/api/_ramp.js';

const NOW = Date.parse('2026-10-29T15:00:00Z');
const MIN = 60e3;
const HOUR = 60 * MIN;
const TKO = 'ACC-TKO';
const DEPOT = 'ACC-DEPOT';

// ─── A pretend Ramp, JobTread, Resend and Slack ─────────────────────

let world;
const fresh = () => ({
  fields: [{ id: 'F-W9', name: 'W-9', type: 'boolean', options: null }],
  tags: [],
  vendors: {
    [TKO]: { name: 'TKO Plumbing', email: 'office@tko.example', values: {} },
    [DEPOT]: { name: 'Home Depot', email: 'pro@depot.example', values: {} },
  },
  comments: [], pinned: [], emails: [], slack: [],
  bills: [], writes: [], tokens: 0, tokenStatus: 200,
});
const rampBill = (o) => ({ id: 'RB1', vendor: 'TKO Plumbing', cents: 185000, invoice: 'INV-77', status: 'PAYMENT_SCHEDULED', issued: '2026-10-20T00:00:00+00:00', ...o });
const apiBill = (b) => ({
  id: b.id, vendor: { name: b.vendor }, amount: { amount: b.cents, currency_code: 'USD', minor_unit_conversion_rate: 100 },
  invoice_number: b.invoice, issued_at: b.issued, status: b.paid ? 'PAID' : 'OPEN', status_summary: b.status, archived_at: null,
});

function accountOf(id) {
  const v = world.vendors[id];
  if (!v) return null;
  const email = { nodes: v.email ? [{ value: v.email }] : [] };
  return {
    id, name: v.name, type: 'vendor', archivedAt: null,
    customFieldValues: { nodes: Object.entries(v.values).map(([fid, value]) => ({ value, customField: { id: fid } })) },
    primaryContact: { id: 'CON1', customFieldValues: email }, contacts: { nodes: [{ id: 'CON1', customFieldValues: email }] },
  };
}

const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url);
  if (url.href.startsWith(RAMP_BASE)) {
    const p = url.pathname.replace('/developer/v1', '');
    if (p === '/token') {
      world.tokens++;
      assert.equal(init.headers.Authorization, `Basic ${btoa('ramp-id:ramp-secret')}`);
      assert.match(init.body, /grant_type=client_credentials/);
      assert.match(decodeURIComponent(init.body.replace(/\+/g, ' ')), /scope=bills:read$/, 'read only: the site never changes a Ramp bill');
      if (world.tokenStatus !== 200) return new Response('{"error":"invalid_client"}', { status: world.tokenStatus });
      return Response.json({ access_token: 'tok', expires_in: 864000 });
    }
    assert.equal(init.headers.Authorization, 'Bearer tok');
    if (p === '/bills') {
      assert.equal(url.searchParams.get('payment_status'), 'OPEN');
      return Response.json({ data: world.bills.map(apiBill), page: { next: null } });
    }
    // Nothing the site does may change a bill in Ramp: a hold takes an approved payment off Ramp's schedule
    if ((init.method || 'GET') !== 'GET') { world.writes.push(`${init.method} ${p}`); return new Response('{"error":"no"}', { status: 400 }); }
    throw new Error(`Ramp doesn't know ${p}`);
  }
  if (url.host === 'api.jobtread.com') {
    const { query } = JSON.parse(init.body);
    if (query.organization?.customFields) return Response.json({ organization: { customFields: { nodes: world.fields }, fileTags: { nodes: world.tags } } });
    if (query.createCustomField) {
      const f = { id: `F-${query.createCustomField.$.name}`, ...query.createCustomField.$ };
      world.fields.push(f);
      return Response.json({ createCustomField: { createdCustomField: { id: f.id } } });
    }
    if (query.updateCustomField) return Response.json({});
    if (query.createFileTag) {
      const t = { id: `T-${query.createFileTag.$.name}`, name: query.createFileTag.$.name };
      world.tags.push(t);
      return Response.json({ createFileTag: { createdFileTag: { id: t.id } } });
    }
    if (query.account) return Response.json({ account: accountOf(query.account.$.id) });
    if (query.updateAccount) { Object.assign(world.vendors[query.updateAccount.$.id].values, query.updateAccount.$.customFieldValues); return Response.json({}); }
    if (query.createComment) { world.comments.push(query.createComment.$); return Response.json({ createComment: { createdComment: { id: `C${world.comments.length}` } } }); }
    if (query.updateComment) { world.pinned.push(query.updateComment.$); return Response.json({}); }
    throw new Error(`JobTread doesn't know ${JSON.stringify(Object.keys(query))}`);
  }
  if (url.host === 'api.resend.com') { world.emails.push(...JSON.parse(init.body)); return Response.json({ data: [{ id: 'em1' }] }); }
  if (url.host === 'slack.com') { world.slack.push(JSON.parse(init.body)); return Response.json({ ok: true, channel: 'CFIN', ts: `${world.slack.length}.1` }); }
  throw new Error(`unexpected fetch ${url.href}`);
};
after(() => { globalThis.fetch = realFetch; });

let env;
beforeEach(async () => {
  world = fresh();
  forgetRampToken();
  const DB = await createD1({ schemaSql: ['CREATE TABLE site_config (key TEXT PRIMARY KEY, data TEXT, updated_at TEXT)'] });
  env = { DB, JOBTREAD_GRANT_KEY: 'jt', RESEND_API_KEY: 're_test', SLACK_BOT_TOKEN: 'xoxb-test', RAMP_CLIENT_ID: 'ramp-id', RAMP_CLIENT_SECRET: 'ramp-secret' };
  await ensureSpendSchema(DB);
  await ensureBillPaySchema(DB);
  await ensureVendorSchema(DB);
  await asksOn(DB);
  await ensureRampSchema(DB);
  await writeSlackConfig(DB, { channel: { id: 'CNEWS', name: 'news' }, finance: { id: 'CFIN', name: 'finance' } });
  await jtSetup(env);
  // Ramp's copy of TKO's bill in JobTread, and the cached vendors
  await DB.prepare('INSERT INTO spend_bills (id, job_id, vendor, cents, date, created_at, status, number, lines, account_id, paid, balance) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind('JTB1', 'J1', 'TKO Plumbing LLC', 185000, '2026-10-20', new Date(NOW - 5 * 86400e3).toISOString(), 'approved', '12', '[]', TKO, 0, 185000).run();
  for (const [id, v] of Object.entries(world.vendors)) {
    await DB.prepare('INSERT INTO vendors (id, name, vkey, jt_id, facts, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(`jt_${id}`, v.name, v.name.toLowerCase(), id, '{}', '', '').run();
  }
});

const fieldId = (name) => world.fields.find((f) => f.name === name)?.id;
const current = (id) => Object.assign(world.vendors[id].values, { 'F-W9': true, [fieldId('Liability Expires')]: '2027-06-01', [fieldId('Workers\' Comp Expires')]: '2027-06-01' });
const row = (id) => env.DB.prepare('SELECT * FROM ramp_holds WHERE ramp_id = ?').bind(id).first();
const slackText = () => JSON.stringify(world.slack);

// ─── Which JobTread vendor ──────────────────────────────────────────

test('a Ramp bill finds its JobTread vendor: the copy of the bill, the vendor alone, or nothing it could be wrong about', () => {
  const jt = [
    { id: 'B1', vendor: 'TKO Plumbing LLC', cents: 185000, number: '12', accountId: 'A1' },
    { id: 'B2', vendor: 'Sparks Electric', cents: 50000, number: 'INV-9', accountId: 'A2' },
    { id: 'B3', vendor: 'Sparks Electric', cents: 50000, number: 'INV-10', accountId: 'A2' },
    { id: 'B4', vendor: 'Rivera Roofing', cents: 90000, number: '1', accountId: 'A3' },
    { id: 'B5', vendor: 'Rivera Roofing Co', cents: 90000, number: '2', accountId: 'A4' },
  ];
  const vendors = [{ jtId: 'A5', name: 'Bright Paint' }, { jtId: 'A6', name: 'Cool Air' }, { jtId: 'A7', name: 'Cool Air' }];
  assert.deepEqual(matchRampBill({ vendor: 'TKO Plumbing', cents: 185000, invoice: 'X' }, jt, vendors), { accountId: 'A1', jtBillId: 'B1' });
  // The same amount twice: the invoice number picks the bill; without one, still the one vendor
  assert.deepEqual(matchRampBill({ vendor: 'Sparks Electric', cents: 50000, invoice: 'inv 10' }, jt, vendors), { accountId: 'A2', jtBillId: 'B3' });
  assert.deepEqual(matchRampBill({ vendor: 'Sparks Electric', cents: 50000, invoice: null }, jt, vendors), { accountId: 'A2', jtBillId: null });
  // No copy in JobTread: the vendor by its name
  assert.deepEqual(matchRampBill({ vendor: 'Bright Paint', cents: 1, invoice: null }, jt, vendors), { accountId: 'A5', jtBillId: null });
  // Two vendors it could be: neither
  assert.equal(matchRampBill({ vendor: 'Rivera Roofing', cents: 90000, invoice: null }, jt, vendors), null);
  assert.equal(matchRampBill({ vendor: 'Cool Air', cents: 5, invoice: null }, jt, vendors), null);
  assert.equal(matchRampBill({ vendor: 'Nobody Known', cents: 5, invoice: null }, jt, vendors), null);
});

// ─── Listed, never held ─────────────────────────────────────────────

test('a scheduled Ramp bill to a vendor without papers stays scheduled: listed in Bills, the Finance channel told once, nothing sent to Ramp', async () => {
  world.bills = [rampBill()];
  const r = await runRamp(env, { now: NOW });
  assert.equal(r.open, 1);
  assert.equal(r.missing, 1);
  assert.deepEqual(world.writes, [], 'no hold, no release, nothing written to Ramp');
  assert.equal(world.bills[0].status, 'PAYMENT_SCHEDULED');
  assert.equal(world.emails.length, 0, 'no “a payment is waiting” email: nothing is waiting');
  assert.equal(world.comments.filter((c) => c.targetId === 'JTB1').length, 0, 'no “held in Ramp” note on the JobTread bill');
  const h = await row('RB1');
  assert.equal(h.state, 'missing');
  assert.equal(h.reason, 'No W-9, no general liability insurance, no workers’ compensation insurance');
  assert.equal(h.jt_bill_id, 'JTB1');
  assert.equal(h.issued_at, '2026-10-20');
  assert.equal(world.slack.length, 1);
  assert.match(slackText(), /TKO Plumbing: a Ramp bill without current papers/);
  assert.match(slackText(), /doesn’t hold Ramp bills, so Ramp pays it once approved and scheduled/);
  assert.doesNotMatch(slackText(), /on hold|emailed/i);

  // The next runs (and the hourly read) leave it be: one card, still nothing to Ramp
  await runRamp(env, { now: NOW + 15 * MIN });
  await runRamp(env, { now: NOW + 2 * HOUR });
  assert.equal(world.slack.length, 1);
  assert.deepEqual(world.writes, []);
  assert.equal(world.tokens, 1, 'one token, kept between calls');

  const v = await rampView(env);
  assert.equal(v.connected, true);
  assert.equal(v.missing.length, 1);
  assert.equal(v.missing[0].status, 'PAYMENT_SCHEDULED');
  assert.equal(v.held, undefined);
});

test('a second bill for the same vendor joins their card instead of a new one; a vendor set to Not needed is clear', async () => {
  world.bills = [rampBill(), rampBill({ id: 'RB2', vendor: 'Home Depot', cents: 4210, invoice: null })];
  world.vendors[DEPOT].values[fieldId('Documents')] = 'Not needed';
  await runRamp(env, { now: NOW });
  assert.equal((await row('RB2')).state, 'clear');
  world.bills.push(rampBill({ id: 'RB3', invoice: 'INV-78', cents: 99000, status: 'APPROVAL_PENDING' }));
  const r = await runRamp(env, { now: NOW + 15 * MIN });
  assert.equal(r.missing, 2);
  assert.equal((await row('RB3')).state, 'missing');
  assert.equal(world.slack.length, 1, 'TKO’s card is still open: no second post');
  assert.deepEqual(world.writes, []);
});

test('their papers check out (an upload, or the hourly read): off the list, the card resolved, Ramp untouched', async () => {
  world.bills = [rampBill()];
  await runRamp(env, { now: NOW });
  current(TKO);
  // What an upload that checks out runs (fileUpload → releaseVendorHolds)
  assert.equal(await releaseVendorHolds(env, TKO, { now: NOW + HOUR }), 0, 'no bill was held, so none is let go');
  assert.equal((await row('RB1')).state, 'clear');
  assert.match(slackText(), /Their W-9 and insurance are current now/);
  assert.deepEqual(world.writes, []);

  // The same by the hourly read, for another bill of theirs
  world = { ...world, slack: [] };
  delete world.vendors[TKO].values['F-W9'];
  world.bills = [rampBill({ id: 'RB4', invoice: 'INV-80' })];
  await runRamp(env, { now: NOW + 2 * HOUR });
  assert.equal((await row('RB4')).state, 'missing');
  current(TKO);
  await runRamp(env, { now: NOW + 4 * HOUR });
  assert.equal((await row('RB4')).state, 'clear');
  assert.match(slackText(), /papers in/);
  assert.equal((await rampView(env)).missing.length, 0);
});

test('a bill Ramp pays or archives: gone, and the vendor’s card resolved once none is left', async () => {
  world.bills = [rampBill()];
  await runRamp(env, { now: NOW });
  world.bills = [];
  await runRamp(env, { now: NOW + 15 * MIN });
  assert.equal((await row('RB1')).state, 'gone');
  assert.match(slackText(), /Ramp has no unpaid bill of theirs now/);
  assert.equal((await rampView(env)).missing.length, 0);
});

test('bills people already dealt with while the site held bills are listed without a card; a new one of theirs gets one', async () => {
  world.bills = [rampBill({ status: 'PAYMENT_NOT_INSTRUCTED' })];
  await env.DB.prepare("INSERT INTO ramp_holds (ramp_id, account_id, jt_bill_id, vendor, cents, invoice, state, status, held_at, released_at, updated_at) VALUES ('RB1', ?, 'JTB1', 'TKO Plumbing', 185000, 'INV-77', 'override', 'PAYMENT_SCHEDULED', ?, ?, ?)")
    .bind(TKO, new Date(NOW - 5 * 86400e3).toISOString(), new Date(NOW - 4 * 86400e3).toISOString(), new Date(NOW - HOUR).toISOString()).run();
  await runRamp(env, { now: NOW });
  const h = await row('RB1');
  assert.equal(h.state, 'missing');
  assert.equal(h.status, 'PAYMENT_NOT_INSTRUCTED', 'shown as approved with no payment scheduled, for a person to schedule in Ramp');
  assert.equal(world.slack.length, 0);
  world.bills.push(rampBill({ id: 'RB5', invoice: 'INV-81', cents: 9900 }));
  await runRamp(env, { now: NOW + 15 * MIN });
  assert.equal(world.slack.length, 1);
  assert.match(slackText(), /TKO Plumbing: 2 Ramp bills without current papers/);
  assert.deepEqual(world.writes, []);
});

test('a Ramp bill without papers is a reason to ask its vendor, never a held bill', async () => {
  world.bills = [rampBill()];
  await runRamp(env, { now: NOW });
  const who = await vendorsThatNeedDocs(env.DB, { now: NOW });
  assert.equal(who.get(TKO).why, 'bill');
  assert.equal(who.get(TKO).bill.ramp, true);
});

test('a vendor JobTread doesn’t have is listed as not checked', async () => {
  world.bills = [rampBill({ id: 'RB5', vendor: 'Mystery Movers', cents: 777 })];
  const r = await runRamp(env, { now: NOW });
  assert.equal(r.unmatched, 1);
  assert.deepEqual(world.writes, []);
  const v = await rampView(env);
  assert.equal(v.unmatched[0].vendor, 'Mystery Movers');
});

// ─── When Ramp says no ──────────────────────────────────────────────

test('wrong keys say which ones, and with no keys Ramp is never called', async () => {
  world.tokenStatus = 401;
  const r = await maybeRunRamp(env, { now: NOW });
  assert.match(r.error, /RAMP_CLIENT_ID and RAMP_CLIENT_SECRET/);
  assert.match((await rampView(env)).error.error, /RAMP_CLIENT_ID/);
  world.tokenStatus = 200;
  forgetRampToken();
  await maybeRunRamp(env, { now: NOW + 15 * MIN });
  assert.equal((await rampView(env)).error, null);

  const bare = { ...env, RAMP_CLIENT_ID: '', RAMP_CLIENT_SECRET: '' };
  world.tokens = 0;
  assert.equal(await maybeRunRamp(bare, { now: NOW }), null);
  await maybeRunVendors(bare, { now: NOW, force: true });
  assert.equal(world.tokens, 0);
  assert.deepEqual(await rampView(bare), { connected: false });
});
