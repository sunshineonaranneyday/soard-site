/**
 * Advisory Board QA round 28 (Nov 29 2026): how the public application reads a name, findings 1 to 4 of the round 28
 * public tester (test-results/qa28-public: p03 with names-q05, q09, q15 and q17, q04, q08, q10, q13, q14, e02). The
 * greeting greets only on positive evidence: a missed name is fine, a wrong one is the finding. Add to Advisory Board's
 * web address and People's name never take a place, a company, a job, pronouns or letters, and never drop a word that may
 * be the person's name; two different people are never offered as one because of what the code doesn't know, and the same
 * person is offered whatever extras are typed around their name. Made-up people only (the repo is public).
 * (Read through the modules' namespaces, so on the code before round 28 each test fails on its own.)
 * Run: node --test tests/advisory-round28-names.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import * as F from '../functions/api/_advisory-form.js';
import * as G from '../functions/api/_given-names.js';
import { applicantEmail, readHeadshot, submitApplication } from '../functions/api/_advisory-applications.js';
import { slugOf } from '../public/admin/team-shared.js';
import { createD1 } from './lib/d1-shim.mjs';

// Each row: [full name, preferred name, the greeting]; the applicant's copy's first line says the same
const say = (rows) => {
  const bad = [];
  for (const [fullName, preferredName, want] of rows) {
    const got = F.greetName({ fullName, preferredName });
    const copy = applicantEmail({ answers: { fullName, preferredName }, headshot: null }).text.split('\n')[0];
    if (got !== want || copy !== (want ? `Thank you, ${want}.` : 'Thank you.')) bad.push(`${fullName}|${preferredName} → ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  }
  assert.deepEqual(bad, []);
};
const addressOf = (n) => { const r = F.readName(n); return slugOf((r.address || r.words).join(' ')); };
const shownOf = (n) => F.readName(n).shown;
const cap = (w) => w.split(' ').map((x) => x.charAt(0).toUpperCase() + x.slice(1)).join(' ');

// A made-up applicant world for Add: each application stored as the public form stores it, then planned by the real admin
async function addWorld() {
  const jpg = new Uint8Array(await sharp({ create: { width: 900, height: 1200, channels: 3, background: '#c4aa8c' } }).jpeg().toBuffer());
  const shot = (await readHeadshot(new File([jpg], 'h.jpg', { type: 'image/jpeg' }))).headshot;
  const adminApi = await import('../functions/api/advisory-applications-admin.js');
  const env = { DB: await createD1(), CF_ACCOUNT_ID: 'acct', CF_IMAGES_TOKEN: 't', RESEND_API_KEY: 'r' };
  await env.DB.exec('CREATE TABLE team (slug TEXT PRIMARY KEY, name TEXT, "group" TEXT, order_num INTEGER, data TEXT NOT NULL, updated_at TEXT)');
  await env.DB.exec('CREATE TABLE reveal_board_emails (slug TEXT PRIMARY KEY, email TEXT NOT NULL, updated_at TEXT)');
  await env.DB.exec('CREATE TABLE audit_log (id INTEGER PRIMARY KEY AUTOINCREMENT, user_email TEXT, action TEXT, entity_type TEXT, entity_slug TEXT, entity_name TEXT, changes TEXT, path TEXT, git_status TEXT, created_at TEXT)');
  const BASE = { phone: '(770) 555-0142', heardFrom: 'A friend', why: 'To help.', connection: 'Neighbors.', involved: 'No', strengths: 'Events.', fundraising: 'A match.',
    introductions: 'Yes', networks: 'No', conflict: 'No', hostEvent: 'No', meetings: 'Yes', ambassador: 'Yes', refName: 'Sam Lee', refRelationship: 'Former manager', refEmail: 'sam@example.org', acknowledge: true };
  let k = 0;
  const applied = async (fullName) => (await submitApplication(env, { ...BASE, fullName, email: `r28n.${++k}@example.org`, signature: fullName }, { headshot: shot })).app;
  const ctx = (method, body, query = '') => ({ env, request: new Request(`https://site.test/api/advisory-applications-admin${query}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }), data: { userEmail: 'linzi@soardcharity.com' }, waitUntil: () => {} });
  const plan = async (id) => (await (await adminApi.onRequestGet(ctx('GET', undefined, `?plan=${id}`))).json()).plan;
  const addNew = async (app) => { const p = await plan(app.id); const r = await (await adminApi.onRequestPost(ctx('POST', { add: { id: app.id, as: 'new', seen: p.key } }))).json(); assert.equal(r.success, true, r.error); return p; };
  return { applied, plan, addNew };
}
const withFakes = async (fn) => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    if (url.pathname.includes('/images/v1') && init.method === 'POST') { const id = init.body.get('id'); return Response.json({ success: true, result: { id, variants: [`https://imagedelivery.net/x/${id}/public`] } }); }
    if (url.host === 'api.resend.com') { const b = [JSON.parse(init.body)].flat(); return Response.json({ data: b.map((_, i) => ({ id: `e${i}` })) }); }
    throw new Error(`no route for ${url.href}`);
  };
  try { await fn(); } finally { globalThis.fetch = realFetch; }
};
const plans = (p) => JSON.stringify([p.kind, p.person?.slug || null, p.slug, p.asName || null]);

// ─── Finding 1: a word that may be the family name is never cut on its own as a place, a country or a business word ──

// (every word the build cuts on its own as a place, a country, a business word or a town, their other numbers among them:
// the military's and work's own words and letters aside, which are never a name, "Mary Beth Navy", "Mary Beth Retired")
const cutAlone = () => {
  const L = F.placeLists();
  const own = new Set(L.onItsOwn);
  return [...new Set([...L.standalone, ...L.wheres, ...L.namedCities, ...L.named])].filter((w) => !own.has(w) && /^\p{L}+$/u.test(w));
};

test('finding 1 (the root): no reading drops the only word that could be the family name, swept over every word the build cuts on its own as a place, a country, a business word or a town, after common given names of one and two words; after a family name the word is still cut', () => {
  const words = cutAlone();
  assert.ok(words.length > 2000, `the words cut on their own (${words.length})`);
  for (const w of ['jardine', 'formosa', 'taller', 'medico', 'brasil', 'puerta', 'puertas', 'bodega', 'cercas', 'gaza', 'lao', 'salud', 'malaya', 'blackshear', 'chamblee', 'monaco', 'dublin']) assert.ok(words.includes(w), w);
  const bad = [];
  for (const w of words) for (const g of ['Mary Beth', 'Ana Paula', 'Mei Ling', 'Juan Carlos', 'María José', 'Mary Ann', 'Jordan Ann', 'Jordan', 'Mohamed']) {
    const n = `${g} ${cap(w)}`;
    if (addressOf(n) !== slugOf(n) || shownOf(n) !== n) bad.push(`${n} → ${addressOf(n)}`);
  }
  assert.deepEqual(bad.slice(0, 40), [], `${bad.length} readings drop the only word that could be the family name`);
  // (after a family name, as before: "Jordan Ames Atlanta" is Jordan Ames. A city that's a family name too only before its
  // state's letters, and the countries that are common family names never, as rounds 22 to 27 have them)
  const L = F.placeLists();
  const named = new Set([...L.namedCities, ...L.never]);
  const kept = words.filter((w) => !named.has(w)).filter((w) => addressOf(`Jordan Ames ${cap(w)}`) !== 'jordan-ames');
  assert.deepEqual(kept.slice(0, 40), [], `${kept.length} not cut after a family name`);
});

test('finding 1: the tester\'s names are read whole, as the live site read them before round 25; a place is still cut on positive evidence, and after a family name', () => {
  const tails = ['Jardine', 'Formosa', 'Taller', 'Medico', 'Médico', 'Brasil', 'Puerta', 'Puertas', 'Bodega', 'Cercas', 'Gaza', 'Lao', 'Salud', 'Malaya', 'Blackshear', 'Chamblee', 'Surrency',
    'Braselton', 'Pooler', 'Demorest', 'Lyerly', 'Varnell', 'Fairburn', 'Hazlehurst', 'Stockbridge', 'Summerhill', 'Bowdon', 'Broxton', 'Clarkston', 'Austell', 'Acworth', 'Winder', 'Jesup',
    'Gwinnett', 'Lilburn', 'Monaco', 'Cairo', 'Sacramento', 'Laredo', 'Alamo', 'Fresno', 'Springfield', 'Dublin', 'Phoenix', 'Lubbock'];
  const bad = [];
  for (const t of tails) for (const g of ['Mary Beth', 'Ana Paula', 'Mei Ling']) {
    const n = `${g} ${t}`;
    if (addressOf(n) !== slugOf(n) || shownOf(n) !== n) bad.push(`${n} → ${addressOf(n)} ${JSON.stringify(shownOf(n))}`);
  }
  assert.deepEqual(bad, []);
  for (const [n, a] of [['Mary Beth Jardine', 'mary-beth-jardine'], ['Ana Paula Formosa', 'ana-paula-formosa'], ['Mary Beth Blackshear', 'mary-beth-blackshear'], ['Mei Ling Lao', 'mei-ling-lao'],
    // (the other order the same: one person, one address)
    ['Jardine, Mary Beth', 'mary-beth-jardine'], ['Formosa, Ana Paula', 'ana-paula-formosa'], ['Lao, Mei Ling', 'mei-ling-lao'],
    // (a word after a given name that's only a given name is no family name: "Mary Beth Ann Jardine")
    ['Mary Beth Ann Jardine', 'mary-beth-ann-jardine'], ['Mary Beth Jardine Atlanta', 'mary-beth-jardine'], ['Mary Beth - Jardine', 'mary-beth-jardine'],
    // (positive evidence: a comma, a join, a state or country after it, a place of more words, the military's own words)
    ['Mary Beth Blackshear GA', 'mary-beth'], ['Mary Beth Atlanta, GA', 'mary-beth'], ['Mary Beth Atlanta Georgia', 'mary-beth'], ['Mary Beth Cairo Egypt', 'mary-beth'],
    ['Mary Beth of Atlanta', 'mary-beth'], ['Mary Beth from Blackshear', 'mary-beth'], ['Mary Beth, Atlanta', 'mary-beth'], ['Mary Beth Peachtree City', 'mary-beth'], ['Mary Beth Fulton County', 'mary-beth'],
    ['Mary Beth Fort Bragg', 'mary-beth'], ['Mary Beth City of Atlanta', 'mary-beth'], ['Mary Beth Vietnam Veteran', 'mary-beth'], ['Mary Beth US Navy', 'mary-beth'],
    ['Mary Beth Realtor', 'mary-beth'], ['Mary Beth USMC', 'mary-beth'],
    // (and after a family name, before a comma or in the name: Jordan Ames, Mary Beth Ames)
    ['Jordan Ames Atlanta', 'jordan-ames'], ['Jordan Ames Formosa', 'jordan-ames'], ['Jordan Ames Jardine', 'jordan-ames'], ['Jordan Ames Blackshear', 'jordan-ames'],
    ['Ames, Mary Beth Atlanta', 'mary-beth-ames'], ['Ames, Jordan Brasil', 'jordan-ames']]) {
    assert.equal(addressOf(n), a, n);
  }
});

test('finding 1: through Add, the tester\'s names are added at their whole names, nobody else is offered as them, and the same person is still offered', () => withFakes(async () => {
  const bad = [];
  const check = (label, p, want) => { if (plans(p) !== JSON.stringify(want)) bad.push(`${label}: ${plans(p)}`); };
  for (const [who, others] of [
    ['Mary Beth Jardine', ['Mary Beth', 'Mary Beth Taller', 'Mary Beth Formosa', 'Mary Beth Smith']],
    ['Ana Paula Formosa', ['Ana Paula Medico', 'Ana Paula']],
    ['Mary Beth Blackshear', ['Mary Beth Chamblee', 'Mary Beth Monaco']],
    ['Mei Ling Lao', ['Mei Ling']],
  ]) {
    const w = await addWorld();
    const a = await w.addNew(await w.applied(who));
    check(`${who} added`, a, ['new', null, slugOf(who), null]);
    for (const n of others) check(`${n} after ${who}`, await w.plan((await w.applied(n)).id), ['new', null, slugOf(n), null]);
    // (the same person, whatever the order, is asked about)
    for (const n of [who, `${who.split(' ').pop()}, ${who.split(' ').slice(0, -1).join(' ')}`]) {
      const p = await w.plan((await w.applied(n)).id);
      if (p.kind !== 'choose' || p.person?.slug !== slugOf(who)) bad.push(`${n} again: ${plans(p)}`);
    }
  }
  assert.deepEqual(bad, []);
}));

// ─── Finding 2: an organisation read back from its last word, a word that ends a name on its own ──

const ENDS = ['Corps', 'Airlines', 'Airline', 'Airways', 'Army', 'Navy', 'Marines', 'Military', 'Group', 'Realty', 'Company', 'Co', 'Inc', 'LLC', 'Air Force', 'Coast Guard', 'Marine Corps', 'Space Force', 'National Guard'];

test('finding 2: every one of the given names organisations are named by, before a word that names an organisation\'s kind and ends a name on its own, is the organisation\'s, in both orders: "Jordan Ames", never a mix', () => {
  const L = F.placeLists();
  const named = L.orgNames.filter((w) => G.onTheLists(w) || G.familyNameLast(w));
  assert.ok(named.length >= 26, `the ones that are given or family names (${named.length})`);
  for (const w of ['grace', 'mercy', 'hope', 'faith', 'trinity', 'joy', 'destiny', 'royal', 'sterling', 'golden', 'magnolia', 'eagle']) assert.ok(named.includes(w), w);
  const bad = [];
  for (const o of L.orgNames) for (const t of ENDS) {
    const a = `Ames, Jordan ${cap(o)} ${t}`;
    if (JSON.stringify([shownOf(a), addressOf(a)]) !== JSON.stringify(['Jordan Ames', 'jordan-ames'])) bad.push(`${a}: ${JSON.stringify([shownOf(a), addressOf(a)])}`);
    const b = `Jordan Ames ${cap(o)} ${t}`;
    if (addressOf(b) !== 'jordan-ames' || shownOf(b) !== b) bad.push(`${b}: ${addressOf(b)}`);
  }
  assert.deepEqual(bad.slice(0, 40), [], `${bad.length} mixes`);
  // (the tester's, by name)
  for (const n of ['Ames, Jordan Mercy Corps', 'Ames, Jordan Royal Navy', 'Ames, Jordan Royal Air Force', 'Ames, Jordan Royal Marines', 'Ames, Jordan Hope Realty', 'Ames, Jordan Grace Realty',
    'Ames, Jordan Trinity Group', 'Ames, Jordan Sterling Group', 'Ames, Jordan Magnolia Realty', 'Ames, Jordan Golden Company', 'Ames, Jordan Eagle Airlines', 'Ames, Jordan Peace Corps']) {
    assert.deepEqual([shownOf(n), addressOf(n)], ['Jordan Ames', 'jordan-ames'], n);
  }
  for (const n of ['Jordan Ames Mercy Corps', 'Jordan Ames Royal Navy', 'Jordan Ames Hope Realty', 'Jordan Ames Trinity Group', 'Jordan Ames Peace Corps']) assert.equal(addressOf(n), 'jordan-ames', n);
  // (when nothing is sure, exactly as typed: the organisation's word among the name's first words; round 27's reading of
  // one in its natural order, the word kept for the name; and one whose word may be her family name, "Mary Beth Hope Realty")
  for (const [n, shown, a] of [['Ames, Mercy Corps', 'Ames, Mercy Corps', 'ames'], ['Ames, Royal Navy', 'Ames, Royal Navy', 'ames'], ['Jordan Mercy Corps', 'Jordan Mercy Corps', 'jordan-mercy'],
    ['Jordan Grace Church of God', 'Jordan Grace Church of God', 'jordan-grace'], ['Mary Beth Hope Realty', 'Mary Beth Hope Realty', 'mary-beth-hope-realty'],
    ['Ames, Jordan Mercy Hospital of Atlanta', 'Jordan Ames', 'jordan-ames'], ['Jordan Ames Mercy Hospital', 'Jordan Ames Mercy Hospital', 'jordan-ames-mercy-hospital']]) {
    assert.deepEqual([shownOf(n), addressOf(n)], [shown, a], n);
  }
});

test('finding 2: through Add, each one is offered as Jordan Ames at jordan-ames-2, People\'s name "Jordan Ames" after a comma', () => withFakes(async () => {
  const w = await addWorld();
  await w.addNew(await w.applied('Jordan Ames'));
  const bad = [];
  for (const o of ['Mercy Corps', 'Royal Navy', 'Royal Air Force', 'Royal Marines', 'Hope Realty', 'Grace Realty', 'Trinity Group', 'Sterling Group', 'Magnolia Realty', 'Golden Company',
    'Eagle Airlines', 'Mercy Airlines', 'Peace Corps']) {
    const b = await w.plan((await w.applied(`Ames, Jordan ${o}`)).id);
    if (plans(b) !== JSON.stringify(['choose', 'jordan-ames', 'jordan-ames-2', 'Jordan Ames'])) bad.push(`Ames, Jordan ${o}: ${plans(b)}`);
    const c = await w.plan((await w.applied(`Jordan Ames ${o}`)).id);
    if (plans(c) !== JSON.stringify(['choose', 'jordan-ames', 'jordan-ames-2', null])) bad.push(`Jordan Ames ${o}: ${plans(c)}`);
  }
  assert.deepEqual(bad, []);
}));

// ─── Finding 3: couples written last name first, and firms with "&" ──

test('finding 3: a couple written last name first keeps each one\'s given names, whole and in order; a firm with "&" is never a couple', () => {
  for (const [n, shown, a] of [['Smith, Mary Beth & John', 'Mary Beth & John Smith', 'mary-beth-smith'], ['Smith, Mary Beth and John', 'Mary Beth & John Smith', 'mary-beth-smith'],
    ['Smith, John Paul & Mary', 'John Paul & Mary Smith', 'john-paul-smith'], ['Garcia, Maria Jose & Juan', 'Maria Jose & Juan Garcia', 'maria-jose-garcia'],
    ['Ames, Jordan Lee & Amy Beth', 'Jordan Lee & Amy Beth Ames', 'jordan-lee-ames'], ['Ames, Jordan Lee & Amy', 'Jordan Lee & Amy Ames', 'jordan-lee-ames'],
    ['Rowe, Mary Beth & Sam', 'Mary Beth & Sam Rowe', 'mary-beth-rowe'], ['Quill, T. J. & Amy', 'T. J. & Amy Quill', 't-j-quill'], ['Smith, Mary Beth & Dr. John', 'Mary Beth & Dr. John Smith', 'mary-beth-smith'],
    // (as before: one first name, "Rowe, Jordan & Amy"; a word after theirs that may be a family name of their own, as typed)
    ['Rowe, Jordan & Amy', 'Jordan & Amy Rowe', 'jordan-rowe'], ['Smith, Mary Beth & John Jones', 'Smith, Mary Beth & John Jones', 'smith-mary-beth-john-jones']]) {
    assert.deepEqual([shownOf(n), addressOf(n)], [shown, a], n);
  }
  // (the other one's own whole name, to match them on People: Amy Beth Ames)
  assert.deepEqual(F.readName('Ames, Jordan Lee & Amy Beth').partnerWhole, ['Amy', 'Beth', 'Ames']);
  const firms = ['Ernst & Young', 'Ernst and Young', 'King & Spalding', 'Alston & Bird', 'Johnson & Johnson', 'Procter & Gamble', 'Barnes & Noble', 'Smith & Wesson', 'Marsh & McLennan'];
  for (const f of firms) {
    assert.deepEqual([shownOf(`Ames, Jordan ${f}`), addressOf(`Ames, Jordan ${f}`)], ['Jordan Ames', 'jordan-ames'], f);
    assert.deepEqual([shownOf(`Jordan Ames ${f}`), addressOf(`Jordan Ames ${f}`)], [`Jordan Ames ${f}`, 'jordan-ames'], f);
    // (nothing sure: as typed, the family name alone the address)
    assert.deepEqual([shownOf(`Ames, ${f}`), addressOf(`Ames, ${f}`)], [`Ames, ${f}`, 'ames'], f);
    assert.equal(F.readName(`Ames, Jordan ${f}`).partner, null, f);
  }
  // (a couple of given names is one still, and "& family" nobody)
  for (const [n, shown] of [['Rowe, Amy & Sam', 'Amy & Sam Rowe'], ['Garcia Lopez, Maria & Jose', 'Garcia Lopez, Maria & Jose'], ['Rowe, Jordan & family', 'Jordan Rowe']]) assert.equal(shownOf(n), shown, n);
});

test('finding 3: through Add, the couple is offered as the first one, People\'s name with each one\'s given names whole; a firm\'s name never makes a second person', () => withFakes(async () => {
  const w = await addWorld();
  await w.addNew(await w.applied('Jordan Lee Ames'));
  const bad = [];
  for (const [n, asName] of [['Ames, Jordan Lee & Amy Beth', 'Jordan Lee & Amy Beth Ames'], ['Ames, Jordan Lee & Amy', 'Jordan Lee & Amy Ames']]) {
    const p = await w.plan((await w.applied(n)).id);
    if (plans(p) !== JSON.stringify(['choose', 'jordan-lee-ames', 'jordan-lee-ames-2', asName])) bad.push(`${n}: ${plans(p)}`);
  }
  const v = await addWorld();
  await v.addNew(await v.applied('Jordan Ames'));
  for (const f of ['Ernst & Young', 'King & Spalding', 'Alston & Bird', 'Johnson & Johnson']) {
    const p = await v.plan((await v.applied(`Ames, Jordan ${f}`)).id);
    if (plans(p) !== JSON.stringify(['choose', 'jordan-ames', 'jordan-ames-2', 'Jordan Ames'])) bad.push(`Ames, Jordan ${f}: ${plans(p)}`);
  }
  assert.deepEqual(bad, []);
}));

// ─── Finding 4: the US military, whole ──

test('finding 4: the bases by their words, and the military\'s and veterans\' groups, are never greeted after a given name', () => {
  const tails = ['JBLM', 'JBSA', 'IAVA', 'MCRD', 'Schofield Barracks', 'Marine Barracks', 'NGAUS', 'VAMC', 'AUSA', 'MOPH', 'CAP', 'Ramstein', 'Twentynine Palms', 'Fisher House',
    'Operation Homefront', 'Green Beret', 'Coast Guardsman', 'NAS Atlanta', 'NAVSTA Norfolk', 'JB Charleston', 'MCAS Miramar', 'AFB', 'OIF Veteran', 'OEF Veteran', 'Gulf War Veteran',
    'Folds of Honor', 'Tunnel to Towers', 'Navy League', 'Semper Fi Fund', 'Hire Heroes USA'];
  const bad = [];
  for (const t of tails) for (const f of ['Hope', 'Grace', 'Joy', 'Jordan']) if (F.greetName({ fullName: `${f} ${t}` })) bad.push(`${f} ${t}`);
  assert.deepEqual(bad, []);
  say([['Hope JBLM', '', ''], ['Grace IAVA', '', ''], ['Hope MCRD', '', ''], ['Joy Schofield Barracks', '', ''], ['Hope NGAUS', '', ''], ['Grace VAMC', '', ''],
    // (the controls: a word that's a name, "Cap" and "Nas" only in capitals; a family name before a word that's no base's)
    ['Jordan Cap', '', 'Jordan'], ['Jordan Nas', '', 'Jordan'], ['Hope Ramsey', '', 'Hope']]);
});

const BEFORE = ['CWO2', 'CWO3', 'CWO4', 'CWO5', 'PV1', 'PV2', 'SP4', 'SP5', 'Sp4', 'Spc1', 'Spc2', 'Spc3', 'Spc4', 'WO', 'WO1', 'AB', 'SN', 'SA', 'SR', 'Gunny', 'Chief', '2d Lt', '2d Lt.',
  'GySgt', 'SSgt', 'MSgt', 'SMSgt', 'CMSgt', 'LtCol', '2ndLt', 'E-7', 'O-3', 'W-2', 'Command Sgt. Maj.', 'Sgt. Maj.'];
const AFTER = ['GySgt', 'SSgt', 'MSgt', 'SMSgt', 'CMSgt', 'TSgt', 'LtCol', '2ndLt', '1stLt', 'SrA', 'Amn', 'LCpl', 'Cpl', 'Sgt', 'Capt', 'Maj', 'Col', 'CWO3', 'SP4', 'PV2', 'Spc3',
  '2d Lt', '2d Lt.', 'Command Sgt. Maj.', 'Sgt. Maj.', 'GEN', 'BG', 'MG', 'SA', 'SN', 'AB', 'WO', 'E-7', 'LTC', 'Col.'];

test('finding 4: every branch\'s ranks and pay grades, as each branch writes them, before and after a name, read the same way by the greeting and by Add', () => {
  const bad = [];
  for (const r of BEFORE) {
    const n = `${r} Jordan Ames`;
    if (addressOf(n) !== 'jordan-ames' || !['Jordan', ''].includes(F.greetName({ fullName: n }))) bad.push(`${n}: ${addressOf(n)} ${JSON.stringify(F.greetName({ fullName: n }))}`);
  }
  for (const r of AFTER) {
    for (const n of [`Jordan Ames ${r}`, `Jordan Ames, ${r}`]) if (addressOf(n) !== 'jordan-ames' || F.greetName({ fullName: n }) !== 'Jordan') bad.push(`${n}: ${addressOf(n)} ${JSON.stringify(F.greetName({ fullName: n }))}`);
    const c = `Ames, Jordan ${r}`;
    if (addressOf(c) !== 'jordan-ames' || !shownOf(c).startsWith('Jordan Ames')) bad.push(`${c}: ${addressOf(c)} ${JSON.stringify(shownOf(c))}`);
  }
  assert.deepEqual(bad, []);
  // (the numbered ranks and the pay grades, written by rule)
  const { ranks, phrases, grades } = F.rankLists();
  for (const g of ['cwo2', 'cwo5', 'pv1', 'pv2', 'sp4', 'sp9', 'spc1', 'spc4', 'po1', 'e1', 'e9', 'w1', 'w5', 'o1', 'o10']) assert.ok(grades.includes(g), g);
  // (one place: every rank written as the branches write one after a name, in capitals or with its dot, and every one of more
  // words, is set apart by Add and by the greeting alike, after the name and after its comma)
  // ("^" ones, letters of two that are a name or initials as often, only in capitals: "SA", never "Sa." or "S.A.")
  const forms = [...ranks, ...grades].flatMap((r) => (r.startsWith('^') ? [r.slice(1).toUpperCase()] : [r.replace(/^[=~%]/, '').toUpperCase(), `${cap(r.replace(/^[=~%]/, ''))}.`])).concat(phrases.map(cap));
  const apart = [];
  for (const r of forms) for (const n of [`Jordan Ames ${r}`, `Jordan Ames, ${r}`]) {
    if (addressOf(n) !== 'jordan-ames' || F.greetName({ fullName: n }) !== 'Jordan') apart.push(`${n}: ${addressOf(n)} ${JSON.stringify(F.greetName({ fullName: n }))}`);
  }
  assert.deepEqual(apart.slice(0, 40), [], `${apart.length} of ${forms.length * 2}`);
  // (never a name, a word of a title of more words, or initials: "Jordan Ames Major", "Solicitor General", "S.R. Lindqvist")
  for (const [n, a] of [['Jordan Ames Major', 'jordan-ames-major'], ['Jordan Gen', 'jordan-gen'], ['Maria Sá', 'maria-sa'], ['S.R. Lindqvist', 's-r-lindqvist'], ['M.G. Ames', 'm-g-ames'],
    ['Ames, Solicitor General', 'solicitor-general-ames'], ['Jordan Staff Sgt', 'jordan-staff-sgt'], ['Chief Justice Jordan Ames', 'chief-justice-jordan-ames'], ['SA de CV', 'sa-de-cv']]) {
    assert.equal(addressOf(n), a, n);
  }
  say([['Jordan Ames GEN', '', 'Jordan'], ['Jordan Ames GySgt', '', 'Jordan'], ['CWO3 Jordan Ames', '', 'Jordan'], ['Maria Sá', '', 'Maria'], ['Sr. Mary Ames', '', ''], ['Jordan Ames Major', '', '']]);
});

test('finding 4: the military after a name in both orders: the address the name\'s alone, People\'s name never a mix', () => {
  const tails = ['NAS Atlanta', 'Gulf War Veteran', 'OIF Veteran', 'OEF Veteran', 'OEF', 'Folds of Honor', "USNA '98", 'USMA 2004', 'JBLM', 'IAVA', 'Green Beret', 'Airman', 'Tunnel to Towers',
    'Schofield Barracks', 'MCRD', 'NGAUS', 'VAMC', 'AUSA', 'MOPH', 'CAP', 'Ramstein', 'Twentynine Palms', 'Fisher House', 'Operation Homefront', 'Coast Guardsman', 'NAVSTA Norfolk', 'AFB'];
  const bad = [];
  for (const t of tails) {
    const got = [addressOf(`Jordan Ames ${t}`), addressOf(`Ames, Jordan ${t}`), shownOf(`Ames, Jordan ${t}`), addressOf(`Jordan Ames, ${t}`)];
    if (JSON.stringify(got) !== JSON.stringify(['jordan-ames', 'jordan-ames', 'Jordan Ames', 'jordan-ames'])) bad.push(`${t}: ${JSON.stringify(got)}`);
  }
  assert.deepEqual(bad, []);
});

test('finding 4: through Add, every one is offered as Jordan Ames at jordan-ames-2; two people with a rank in capitals after their names are never one', () => withFakes(async () => {
  const w = await addWorld();
  await w.addNew(await w.applied('Jordan Ames'));
  const bad = [];
  for (const n of ['CWO3 Jordan Ames', 'SP4 Jordan Ames', '2d Lt Jordan Ames', 'PV2 Jordan Ames', 'Gunny Jordan Ames', 'Chief Jordan Ames', 'SN Jordan Ames', 'Jordan Ames GySgt',
    'Jordan Ames SSgt', 'Jordan Ames 2d Lt.', 'Jordan Ames Command Sgt. Maj.', 'Jordan Ames GEN', 'Jordan Ames NAS Atlanta', "Jordan Ames USNA '98", 'Jordan Ames Gulf War Veteran',
    'Jordan Ames OIF Veteran', 'Jordan Ames Folds of Honor']) {
    const p = await w.plan((await w.applied(n)).id);
    if (plans(p) !== JSON.stringify(['choose', 'jordan-ames', 'jordan-ames-2', null])) bad.push(`${n}: ${plans(p)}`);
  }
  for (const n of ['Ames, Jordan JBLM', 'Ames, Jordan IAVA', 'Ames, Jordan Green Beret', 'Ames, Jordan Airman', 'Ames, Jordan Tunnel to Towers']) {
    const p = await w.plan((await w.applied(n)).id);
    if (plans(p) !== JSON.stringify(['choose', 'jordan-ames', 'jordan-ames-2', 'Jordan Ames'])) bad.push(`${n}: ${plans(p)}`);
  }
  // (a rank kept for matching, as letters that are names too are, never makes two names one: "Jordan Smith GEN")
  const v = await addWorld();
  await v.addNew(await v.applied('Jordan Smith GEN'));
  const p = await v.plan((await v.applied('Jordan Ames GEN')).id);
  if (p.kind !== 'new' || p.person) bad.push(`Jordan Ames GEN after Jordan Smith GEN: ${plans(p)}`);
  assert.deepEqual(bad, []);
}));
