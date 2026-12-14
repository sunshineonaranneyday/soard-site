/**
 * Sunny & Ranney's store-buy receipts onto SOARD card charges
 * (functions/api/store-receipts.js, _store-receipts.js)
 * Run: node --test tests/store-receipts.test.mjs
 */
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { createD1 } from './lib/d1-shim.mjs';
import { MERCURY_BASE } from '../functions/api/_mercury.js';
import { ensureSpendSchema } from '../functions/api/_spend.js';
import { onRequestGet, onRequestPost } from '../functions/api/store-receipts.js';

const KEY = 'store-key:test';
const RELAY_KEY = 'relay-key:test';
let uploads;
let refuse;

const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url);
  if (url.origin !== MERCURY_BASE) throw new Error(`unexpected fetch ${url.href}`);
  if (init.headers?.['X-Relay-Key'] !== RELAY_KEY) return new Response('Forbidden', { status: 403 });
  const m = url.pathname.match(/^\/api\/v1\/transaction\/([^/]+)\/attachments$/);
  if (!m || init.method !== 'POST') throw new Error(`Mercury doesn't know ${init.method} ${url.pathname}`);
  if (refuse) return Response.json({ errors: { message: 'IP not allowed' } }, { status: 403 });
  const file = init.body.get('file');
  uploads.push({ id: m[1], type: init.body.get('attachmentType'), name: file.name, size: file.size, mime: file.type });
  return Response.json({ ok: true });
};
after(() => { globalThis.fetch = realFetch; });

let env;
const ago = (days) => new Date(Date.now() - days * 86400e3).toISOString();
async function charge(DB, o) {
  const c = { kind: 'debitCardTransaction', status: 'pending', cents: 9592, vendor: 'ROSS STORES #123', email: 'staci@soardcharity.com', created_at: ago(1), has_receipt: 0, bucket: null, bill_id: null, ...o };
  await DB.prepare('INSERT INTO spend_charges (id, kind, status, cents, vendor, email, created_at, has_receipt, bucket, bill_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(c.id, c.kind, c.status, c.cents, c.vendor, c.email, c.created_at, c.has_receipt, c.bucket, c.bill_id).run();
}

beforeEach(async () => {
  uploads = [];
  refuse = false;
  const DB = await createD1({ schemaSql: ['CREATE TABLE site_config (key TEXT PRIMARY KEY, data TEXT, updated_at TEXT)'] });
  await ensureSpendSchema(DB);
  env = { DB, STORE_RECEIPTS_KEY: KEY, MERCURY_API_TOKEN: 'secret-token:test', MERCURY_RELAY_KEY: RELAY_KEY };
  await charge(DB, { id: 'ross' });
  await charge(DB, { id: 'old', created_at: ago(45) });
  await charge(DB, { id: 'had', has_receipt: 1 });
  await charge(DB, { id: 'ach', kind: 'externalTransfer' });
  await charge(DB, { id: 'refund', cents: -1200 });
  await charge(DB, { id: 'job', vendor: 'THE HOME DEPOT', bill_id: 'bill-1', bucket: 'job', created_at: ago(2) });
});

const req = (method, body, key = KEY) => new Request('https://x/api/store-receipts', {
  method, headers: { 'Content-Type': 'application/json', ...(key ? { 'X-Store-Key': key } : {}) }, body: body ? JSON.stringify(body) : undefined,
});
const receipt = { type: 'image/jpeg', data: Buffer.from('a receipt photo').toString('base64') };

test('lists only recent card charges still missing a receipt, newest first', async () => {
  const res = await onRequestGet({ env, request: req('GET') });
  assert.equal(res.status, 200);
  const { charges } = await res.json();
  assert.deepEqual(charges.map((c) => c.id), ['ross', 'job']);
  assert.deepEqual({ ...charges[0], at: undefined }, { id: 'ross', vendor: 'ROSS STORES #123', cents: 9592, at: undefined, cardholder: 'Staci' });
});

test('refuses a missing or wrong key, and says so when the site has none', async () => {
  assert.equal((await onRequestGet({ env, request: req('GET', null, null) })).status, 401);
  assert.equal((await onRequestGet({ env, request: req('GET', null, 'wrong') })).status, 401);
  assert.equal((await onRequestPost({ env, request: req('POST', { charge_id: 'ross', receipt, name: 'x' }, 'wrong') })).status, 401);
  assert.equal(uploads.length, 0);
  const res = await onRequestGet({ env: { ...env, STORE_RECEIPTS_KEY: '' }, request: req('GET') });
  assert.equal(res.status, 503);
});

test('puts the receipt on the charge picked, sorts it as the store’s, and sends it once', async () => {
  const body = { charge_id: 'ross', receipt, name: 'store-buy-abc', by: 'staci@sunnyandranney.com' };
  const res = await onRequestPost({ env, request: req('POST', body) });
  assert.equal(res.status, 201);
  assert.deepEqual(uploads, [{ id: 'ross', type: 'receipt', name: 'store-buy-abc.jpg', size: 15, mime: 'image/jpeg' }]);
  const row = await env.DB.prepare('SELECT has_receipt, bucket, job_how, note_at FROM spend_charges WHERE id = ?').bind('ross').first();
  assert.deepEqual({ ...row }, { has_receipt: 1, bucket: 'store', job_how: 'staff', note_at: null });
  // job_how 'staff': sorted by a person, so the next webhook keeps it the store's, and note_at null: writeNotes puts "Sunny & Ranney (store)" on it
  // Gone from the list now it has its receipt
  const { charges } = await (await onRequestGet({ env, request: req('GET') })).json();
  assert.deepEqual(charges.map((c) => c.id), ['job']);
  // The page sent it again (a retry): Mercury isn't sent a second copy
  const again = await onRequestPost({ env, request: req('POST', body) });
  assert.equal(again.status, 200);
  assert.equal((await again.json()).already, true);
  assert.equal(uploads.length, 1);
});

test('a charge with a makeover bill keeps its job', async () => {
  const res = await onRequestPost({ env, request: req('POST', { charge_id: 'job', receipt, name: 'store-buy-def' }) });
  assert.equal(res.status, 201);
  const row = await env.DB.prepare('SELECT bucket, has_receipt FROM spend_charges WHERE id = ?').bind('job').first();
  assert.deepEqual({ ...row }, { bucket: 'job', has_receipt: 1 });
});

test('Mercury refusing the receipt changes nothing and says why', async () => {
  refuse = true;
  const res = await onRequestPost({ env, request: req('POST', { charge_id: 'ross', receipt, name: 'store-buy-abc' }) });
  assert.equal(res.status, 502);
  assert.match((await res.json()).error, /Mercury refused the receipt/);
  const row = await env.DB.prepare('SELECT has_receipt, bucket FROM spend_charges WHERE id = ?').bind('ross').first();
  assert.deepEqual({ ...row }, { has_receipt: 0, bucket: null });
});

test('refuses an unknown charge, a non-card one, and a bad photo', async () => {
  const post = (b) => onRequestPost({ env, request: req('POST', b) });
  assert.equal((await post({ charge_id: 'nope', receipt, name: 'n' })).status, 404);
  assert.equal((await post({ charge_id: 'ach', receipt, name: 'n' })).status, 404);
  assert.equal((await post({ charge_id: 'ross', receipt: { type: 'text/html', data: receipt.data }, name: 'n' })).status, 400);
  assert.equal((await post({ charge_id: 'ross', receipt: { type: 'image/jpeg', data: '' }, name: 'n' })).status, 400);
  assert.equal((await post({ charge_id: '', receipt, name: 'n' })).status, 400);
  assert.equal(uploads.length, 0);
});
