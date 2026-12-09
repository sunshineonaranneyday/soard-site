/**
 * Families the form stops ("we can't help this time": a rented home, a home far
 * outside the service area) never reach JobTread, so Insights is where staff
 * find them. The form asks for the parent's contact before any answer that can
 * end it (Peter, Dec 9 2026: "we need to gather the parents contact before they
 * are stopped or denied"), and Insights lists that contact for every stopped
 * family. Their drafts keep it when they expire, and nothing else.
 * Run: node --test tests/
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createD1 } from './lib/d1-shim.mjs';
import { fakeApplicantWorld } from './lib/fake-applicant-world.mjs';
import {
  createDraft, getDraft, saveDraft, insights, expireDrafts, contactOf, stoppedKeeps, testAnswers, testOrgAnswers, DRAFT_TTL_DAYS,
} from '../functions/api/_applications.js';
import { clearFormCache } from '../functions/api/_application-forms.js';

const YEAR = '2027';
const RENTED = 'No, the property is rented.';
let w;
let env;
beforeEach(async () => {
  w = fakeApplicantWorld();
  env = { ...w.env, DB: await createD1() };
  globalThis.fetch = w.fetchImpl;
  clearFormCache();
});

async function draftWith(answers, { page = 'parents', kind = 'family' } = {}) {
  const id = await createDraft(env.DB, { year: YEAR, ipHash: 'ip', verified: true, kind });
  await saveDraft(env.DB, await getDraft(env.DB, id), { answers, page });
  return id;
}
const family = (over = {}) => ({ ...testAnswers('mom@example.com', YEAR), childName: { first: 'Avery', last: 'Stone' }, parentName: { first: 'Jordan', last: 'Stone' }, ...over });
const person = async (id, now) => (await insights(env.DB, { year: YEAR, now })).people.find((p) => p.id === id);

test('a family the form stopped is listed with their contact; no one else carries one', async () => {
  const stopped = await draftWith(family({ ownership: RENTED }));
  const working = await draftWith(family({ childName: { first: 'Mila', last: 'Brooks' } }));
  const row = await env.DB.prepare('SELECT stop_key FROM application_drafts WHERE id = ?').bind(stopped).first();
  assert.equal(row.stop_key, 'rental', 'the rented home stopped it (the form, not the test)');
  const p = await person(stopped);
  assert.equal(p.state, 'stopped');
  assert.equal(p.name, 'Avery Stone');
  assert.deepEqual(p.contact, { name: 'Jordan Stone', relation: 'Mother', email: 'mom@example.com', phone: '(404) 555-0100', tel: '+14045550100' });
  assert.equal((await person(working)).contact, null, 'still working: they are on their way, not lost');
});

test('stopped before the form asked: no contact, said as nothing rather than made up', async () => {
  const id = await draftWith({ childName: { first: 'Avery', last: 'Stone' } }, { page: 'service-area' });
  await env.DB.prepare("UPDATE application_drafts SET stop_key = 'outside' WHERE id = ?").bind(id).run();
  const p = await person(id);
  assert.equal(p.state, 'stopped');
  assert.equal(p.contact, null);
});

test('the contact as typed: blanks left out, a number that can’t be dialed has no tel link', () => {
  assert.equal(contactOf({}), null);
  assert.equal(contactOf({ parentName: { first: ' ', last: '' }, parentEmail: '  ' }), null);
  assert.deepEqual(contactOf({ parentEmail: 'mom@example.com' }), { name: null, relation: null, email: 'mom@example.com', phone: null, tel: null });
  assert.deepEqual(contactOf({ parentName: { first: 'Jordan', last: 'Stone' }, parentPhone: '555-01' }), { name: 'Jordan Stone', relation: null, email: null, phone: '555-01', tel: null });
});

test('an expired stopped draft keeps who it was for and the main contact, and nothing else', async () => {
  const stopped = await draftWith(family({ ownership: RENTED, parent2Name: { first: 'Sam', last: 'Stone' }, parent2Email: 'sam@example.com' }));
  const left = await draftWith(family({ childName: { first: 'Mila', last: 'Brooks' } }));
  const before = (await person(stopped)).contact;
  const later = Date.now() + (DRAFT_TTL_DAYS + 1) * 864e5;
  assert.equal(await expireDrafts(env, { now: later, fetchImpl: w.fetchImpl }), 2);
  const kept = JSON.parse((await env.DB.prepare('SELECT answers, email, cleared_at FROM application_drafts WHERE id = ?').bind(stopped).first()).answers);
  assert.deepEqual(Object.keys(kept).sort(), ['childName', 'parentEmail', 'parentName', 'parentPhone', 'parentRelation']);
  assert.equal((await env.DB.prepare('SELECT answers FROM application_drafts WHERE id = ?').bind(left).first()).answers, '{}', 'a family who left keeps nothing, as before');
  const p = await person(stopped, later);
  assert.deepEqual([p.state, p.name, p.contact], ['stopped', 'Avery Stone', before], 'Insights reads the same after expiry');
  assert.equal(await getDraft(env.DB, stopped), null, 'and the link still stops working');
});

test('a community project’s contact is its own main contact', async () => {
  const answers = testOrgAnswers('lead@example.org', YEAR);
  const id = await draftWith(answers, { page: 'contact', kind: 'organization' });
  await env.DB.prepare("UPDATE application_drafts SET stop_key = 'outside' WHERE id = ?").bind(id).run();
  const p = (await insights(env.DB, { year: YEAR, kind: 'organization' })).people.find((x) => x.id === id);
  assert.deepEqual(p.contact, { name: 'Test Contact', relation: 'Director', email: 'lead@example.org', phone: '(404) 555-0100', tel: '+14045550100' });
  assert.deepEqual(Object.keys(stoppedKeeps(answers, 'organization')).sort(), ['contactEmail', 'contactName', 'contactPhone', 'contactTitle', 'orgName']);
});
