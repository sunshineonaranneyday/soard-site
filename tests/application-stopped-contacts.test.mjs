/**
 * Families the form stops ("we can't help this time": a rented home, a home far
 * outside the service area) never reach JobTread, so Insights is where staff
 * find them. The form asks for the parent's contact before any answer that can
 * end it (Peter, Dec 9 2026: "we need to gather the parents contact before they
 * are stopped or denied"), and Insights lists that contact for every stopped
 * family. Their drafts keep it when they expire, and nothing else. And the order
 * can't go back: a form that could stop a family before it asks won't go live
 * (Peter: "Make the form refuse it").
 * Run: node --test tests/
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createD1 } from './lib/d1-shim.mjs';
import { fakeApplicantWorld } from './lib/fake-applicant-world.mjs';
import {
  createDraft, getDraft, saveDraft, insights, expireDrafts, contactOf, stoppedKeeps, testAnswers, testOrgAnswers, DRAFT_TTL_DAYS,
} from '../functions/api/_applications.js';
import { clearFormCache, getLiveForm, getDraftForm, saveDraftForm, putDraftLive, restoreFormVersion } from '../functions/api/_application-forms.js';
import { DEFAULT_DEFINITION, ORG_DEFAULT_DEFINITION, normalizeDefinition, validateDefinition } from '../functions/api/_application-form.js';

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

// ── The order can't go back ─────────────────────────────────────────

const clone = (o) => JSON.parse(JSON.stringify(o));
const fieldsOf = (def, pageId) => def.pages.find((p) => p.id === pageId).fields;
const movePage = (def, id, to) => { const [pg] = def.pages.splice(def.pages.findIndex((p) => p.id === id), 1); def.pages.splice(to, 0, pg); return def; };
const moveField = (def, pageId, id, to) => { const fs = fieldsOf(def, pageId); const [f] = fs.splice(fs.findIndex((x) => x.id === id), 1); fs.splice(to, 0, f); return def; };
/** Where the form says a question that can end it comes too early */
const tooEarly = (def) => validateDefinition(normalizeDefinition(def)).filter((e) => /can end the application/.test(e.message)).map((e) => e.where);

test('the built-in form asks for the parent before anything can stop a family', () => {
  assert.deepEqual(DEFAULT_DEFINITION.pages.slice(0, 3).map((p) => p.id), ['welcome', 'parents', 'service-area']);
  assert.deepEqual(validateDefinition(normalizeDefinition(DEFAULT_DEFINITION)), []);
  assert.deepEqual(tooEarly(DEFAULT_DEFINITION), [], 'the rental question below the contact on the same page is fine');
});

test('Service Area dragged back above Parents’ Information: the draft saves, says why, and can’t go live', async () => {
  const back = movePage(clone(DEFAULT_DEFINITION), 'service-area', 1);
  // Settings only warn families far out today, and the check still counts: Settings can switch it to stop at once
  assert.equal(back.serviceArea?.beyond ?? 'warn', 'warn');
  assert.deepEqual(tooEarly(back), ['service-area/boundary']);
  const saved = await saveDraftForm(env.DB, back, { user: 'staff@soardcharity.com' });
  const said = saved.errors.find((e) => e.where === 'service-area/boundary');
  assert.equal(said?.message, 'The service-area check can end the application, so it has to come after the parent’s name, email and phone. That way we can still reach a family it stops.');
  assert.ok(await getDraftForm(env.DB), 'nothing they did is lost');
  const put = await putDraftLive(env.DB, { user: 'staff@soardcharity.com' });
  assert.equal(put.ok, false);
  assert.equal((await getLiveForm(env.DB, { fresh: true })).version, 0, 'families keep the form that asks first');
});

test('a question that ends the application can’t sit above the parent’s name, email or phone, even on the same page', () => {
  assert.deepEqual(tooEarly(moveField(clone(DEFAULT_DEFINITION), 'parents', 'ownership', 0)), ['parents/ownership']);
  assert.deepEqual(tooEarly(moveField(clone(DEFAULT_DEFINITION), 'parents', 'parentPhone', 10)), ['parents/ownership'], 'the phone moved below it');
  const both = movePage(moveField(clone(DEFAULT_DEFINITION), 'parents', 'parentEmail', 10), 'parents', 3);
  assert.deepEqual(tooEarly(both), ['service-area/boundary', 'parents/ownership'], 'each one is named, in form order');
  // A new question staff add with a stop screen is held to the same rule
  const added = clone(DEFAULT_DEFINITION);
  fieldsOf(added, 'welcome').push({ id: 'qnew001', type: 'radio', required: true, label: 'Is the child under 18?', options: ['Yes', 'No'], stops: { No: 'rental' } });
  assert.deepEqual(tooEarly(added), ['welcome/qnew001']);
  // What only shows the parent's later questions (second parent, relationship) can move freely
  assert.deepEqual(tooEarly(moveField(clone(DEFAULT_DEFINITION), 'parents', 'parent2Name', 10)), []);
});

test('an old version in the earlier order can be looked at and restored to the draft, never put live', async () => {
  await getLiveForm(env.DB);
  const old = movePage(clone(DEFAULT_DEFINITION), 'parents', 3);
  const at = new Date().toISOString();
  await env.DB.prepare("INSERT INTO application_form_versions (state, kind, definition, note, created_at, updated_at) VALUES ('old', 'family', ?, 'before Dec 9', ?, ?)").bind(JSON.stringify(normalizeDefinition(old)), at, at).run();
  const { version } = await env.DB.prepare("SELECT MAX(version) AS version FROM application_form_versions WHERE note = 'before Dec 9'").first();
  const restored = await restoreFormVersion(env.DB, version, { user: 'staff@soardcharity.com' });
  assert.equal(restored.ok, true);
  assert.deepEqual((await getDraftForm(env.DB)).definition.pages.slice(0, 4).map((p) => p.id), ['welcome', 'service-area', 'basic', 'parents'], 'the old order is in the draft');
  assert.deepEqual(restored.errors.filter((e) => /can end the application/.test(e.message)).map((e) => e.where), ['service-area/boundary']);
  assert.equal((await putDraftLive(env.DB)).ok, false);
  assert.equal((await getLiveForm(env.DB, { fresh: true })).version, 0);
});

test('the community project form isn’t held to it', () => {
  assert.deepEqual(tooEarly(ORG_DEFAULT_DEFINITION), [], 'its location comes before the contact, and its area check is a Settings switch');
});
