/**
 * Board QA round 16, the coordinator's two items after findings 2 to 7 (Nov 29 2026)
 *   A  What makeovers cost: every read behind it beside JobTread's copy (the waiting families' scores, their
 *      applications, the sponsors' pledges and names, the season's plan; functions/api/_makeover-costs.js orderWaiting,
 *      nameUnderway, seasonPlan, partnerNames) is its own part when it fails: marked in today's numbers by its own name
 *      (functions/api/_board.js liveNumbers), said in its place on the card, the screen, Print and the meeting's item, and
 *      what rests on it not said (../public/admin/makeover-costs-shared.js costsKnown); never "not scored", a name or a
 *      pledge dropped without a word. A kid pages' read failing never rewrites the heartbeat's copy (loadCostRecords)
 *   B  Home's Makeovers card with JobTread's projects not read is drawn from the families' own read, each at their
 *      application's step, beside Makeovers' own words; only what comes from the projects says it couldn't load
 *      (../public/admin/board/lifecycle.js MakeoversCard, Track `jobsLost`)
 * The page's own components drawn by preact on a small DOM (./lib/mini-dom.mjs) against the real handlers behind the
 * real sign-in on the D1 shim. The page itself: scripts/test-board-round16-member.mjs (M8, M9).
 * Made-up people and money only (the repo is public). Run: node --test tests/board-round16-costs.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const { El, settle, words, all, unreadSaid } = await import('./lib/mini-dom.mjs');
const { render, h } = await import('../public/admin/vendor.js');
const unread = await import('../public/admin/board/unread.js');
const familyParts = await import('../public/admin/board/family-parts.js');
const lifecycle = await import('../public/admin/board/lifecycle.js');
const { FamiliesPage } = await import('../public/admin/board/families.js');
const costs = await import('../public/admin/board/costs.js');
const figures = await import('../public/admin/board/figures.js');
const costsShared = await import('../public/admin/makeover-costs-shared.js');
const shared = await import('../public/admin/board-shared.js');
const { createD1 } = await import('./lib/d1-shim.mjs');
const { onRequest, _resetKeyCacheForTests } = await import('../functions/api/_middleware.js');
const portal = await import('../functions/api/board-portal.js');
const board = await import('../functions/api/_board.js');
const { stateReady, writeState, readState } = await import('../functions/api/_board-roles.js');
const { ensureAsks } = await import('../functions/api/_board-asks.js');
const { ensureApplicantSchema } = await import('../functions/api/_applicants.js');
const { ensureScoreSchema, setCapacity } = await import('../functions/api/_applicant-scores.js');
const { savePledge } = await import('../functions/api/_sponsor-pledges.js');
const { loadCostRecords, makeoverCostsNow } = await import('../functions/api/_makeover-costs.js');
const { criteriaOf, rubricOfSeason } = await import('../public/admin/scoring-shared.js');

const { cleanMeeting, todayEastern } = shared;
const ROOT = new URL('..', import.meta.url).pathname;
const src = (f) => readFileSync(`${ROOT}${f}`, 'utf8');
const day = (n) => new Date(Date.parse(`${todayEastern()}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const Y0 = Number(day(0).slice(0, 4));
const SEASON = String(Y0 + 1);
async function draw(vnode, root = new El('div')) { render(vnode, root); await settle(); return root; }

// ─── The world: a board, What makeovers cost's copy with two families waiting and a makeover underway (made up) ───
const TEAM = 'soard';
const AUD = 'aud-tag';
const ISS = `https://${TEAM}.cloudflareaccess.com`;
const FOUNDER = 'jane@soardcharity.com';
const SAM = 'sam.board@example.org';
const PEOPLE = [
  ['jane-doe', { name: 'Jane Doe', group: 'team', title: 'Co-Founder/President', role: 'founder' }],
  ['sam-ortiz', { name: 'Sam Ortiz', group: 'board', title: 'Board Treasurer' }],
  ['alex-rivera', { name: 'Alex Rivera', group: 'board', title: 'Board Chair', seat: 'chair' }],
];
const EMAILS = [['sam-ortiz', SAM], ['alex-rivera', 'alex.board@example.com']];
const b64u = (bytes) => Buffer.from(bytes).toString('base64url');
const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const jwk = { ...(await crypto.subtle.exportKey('jwk', pair.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
async function signIn(email) {
  const now = Math.floor(Date.now() / 1000);
  const hd = b64u(JSON.stringify({ alg: 'RS256', kid: 'k1', typ: 'JWT' }));
  const p = b64u(JSON.stringify({ iss: ISS, aud: [AUD], email, iat: now, nbf: now, exp: now + 3600 }));
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, new TextEncoder().encode(`${hd}.${p}`));
  return `${hd}.${p}.${b64u(new Uint8Array(sig))}`;
}
let raw;
let env;
let fault = null;
const SETUP = /^\s*(CREATE|ALTER|PRAGMA)\b/i;
function check(sql, args) {
  if (!fault || SETUP.test(String(sql || ''))) return;
  if (!fault.test(String(sql || ''), args, new Error().stack)) return;
  fault.failed.push({ sql: String(sql), args });
  throw new Error('D1_ERROR: Network connection lost.');
}
const wrap = (st, args = []) => new Proxy(st, { get: (s, m) => (['all', 'first', 'run', 'raw'].includes(m) ? async (...a) => { check(s._sql, args); return s[m](...a); }
  : m === 'bind' ? (...a) => wrap(s.bind(...a), a) : typeof s[m] === 'function' ? s[m].bind(s) : s[m]) });
const hookedDB = () => new Proxy({}, {
  get: (_, k) => (k === 'prepare' ? (sql) => wrap(raw.prepare(sql))
    : k === 'batch' ? async (stmts) => { for (const s of stmts) check(s._sql, s._params || []); return raw.batch(stmts); }
      : typeof raw[k] === 'function' ? raw[k].bind(raw) : raw[k]),
});
const realFetch = globalThis.fetch;
function fakeFetch() {
  globalThis.fetch = async (input) => {
    const url = String(input?.url || input);
    if (url === `${ISS}/cdn-cgi/access/certs`) return Response.json({ keys: [jwk] });
    if (url.startsWith('/api/board-portal')) return routeRes(url, SAM);
    return new Response('{}', { status: 503 });
  };
}
async function world() {
  raw = await createD1();
  env = { DB: hookedDB(), CF_ACCESS_TEAM_DOMAIN: TEAM, CF_ACCESS_AUD: AUD };
  for (const sql of [
    'CREATE TABLE team (slug TEXT PRIMARY KEY, name TEXT, "group" TEXT, order_num INTEGER, data TEXT NOT NULL, updated_at TEXT)',
    'CREATE TABLE reveal_board_emails (slug TEXT PRIMARY KEY, email TEXT NOT NULL, updated_at TEXT)',
    'CREATE TABLE site_config (key TEXT PRIMARY KEY, data TEXT, updated_at TEXT)',
    'CREATE TABLE kids (slug TEXT PRIMARY KEY, name TEXT, year INTEGER, data TEXT)',
    'CREATE TABLE community (slug TEXT PRIMARY KEY, name TEXT, data TEXT)',
    'CREATE TABLE events (slug TEXT PRIMARY KEY, data TEXT)',
    'CREATE TABLE partners (slug TEXT PRIMARY KEY, data TEXT)',
    'CREATE TABLE audit_log (id INTEGER PRIMARY KEY, user_email TEXT, action TEXT, entity_type TEXT, entity_slug TEXT, entity_name TEXT, changes TEXT, path TEXT, git_status TEXT, created_at TEXT)',
  ]) await raw.exec(sql);
  for (const [slug, d] of PEOPLE) await raw.prepare('INSERT INTO team (slug, name, "group", data) VALUES (?, ?, ?, ?)').bind(slug, d.name, d.group, JSON.stringify({ slug, status: 'active', ...d })).run();
  for (const [slug, email] of EMAILS) await raw.prepare('INSERT INTO reveal_board_emails (slug, email) VALUES (?, ?)').bind(slug, email).run();
  for (const [slug, name] of [[`maya-${Y0}`, 'Maya'], [`leo-${Y0}`, 'Leo']]) await raw.prepare('INSERT INTO kids (slug, name, year, data) VALUES (?, ?, ?, ?)').bind(slug, name, Y0, JSON.stringify({ name, year: Y0, childCount: 1, roomCount: 1 })).run();
  await raw.prepare('INSERT INTO partners (slug, data) VALUES (?, ?)').bind('acme-example', JSON.stringify({ name: 'Acme Example Builders' })).run();
  await raw.prepare('INSERT INTO site_config (key, data) VALUES (?, ?)').bind('settings', JSON.stringify({ name: 'Example Charity', application: { year: SEASON, open: false } })).run();
  await raw.prepare('INSERT INTO site_config (key, data) VALUES (?, ?)').bind('reveals', JSON.stringify({ reveals: [], upcoming: [{ slug: `maya-${Y0}`, name: 'Maya', confirmed: true, date: day(9), kidUrl: `/kids/maya-${Y0}/` }], updatedAt: new Date().toISOString() })).run();
  await board.ensureSchema(env.DB);
  await ensureApplicantSchema(env.DB);
  await ensureScoreSchema(env.DB);
  await stateReady(env.DB);
  await ensureAsks(env.DB);
  await writeState(env.DB, 'settings', { quorum: 2, admins: [FOUNDER], invitesFrom: FOUNDER, asks: 'on', operatingBalance: 150000 });
  const at = new Date().toISOString();
  await writeState(env.DB, 'projects', { at, value: { byStatus: { Build: 1, 'Awaiting Funding': 1 }, building: [{ jobId: 'j1', name: 'Maya', slug: `maya-${Y0}`, status: 'Build' }], waiting: [{ jobId: 'jIris', name: 'Iris', slug: 'iris-example', status: 'Awaiting Funding' }], open: { j1: 'Build', jIris: 'Awaiting Funding' } } });
  // Two families applying for next season, each scored by two scorers, one with a page and a sponsor's pledge, one
  // with no page yet (named from Applicants); a makeover underway with no page (named from Applicants too)
  for (const [id, name, status, yr, job, types] of [['acctIris01', 'Iris Example', 'Approved', SEASON, 'jIris', ['Therapy Room']], ['acctJay001', 'Jay Example', 'Approved', SEASON, 'jJay', ['Bedroom']], ['acctKai001', 'Kai Example', 'Approved', String(Y0), 'jKai', ['Bathroom']], ['acctMaya01', 'Maya Example', 'Approved', String(Y0), 'j1', ['Bedroom']]]) {
    await raw.prepare('INSERT INTO applicants (account_id, name, status, year, types, fields, city, county, created_at, synced_at, job_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(id, name, status, yr, JSON.stringify(types), JSON.stringify({ language: 'English' }), 'Roswell', 'Fulton', `${day(-40)}T14:00:00Z`, at, job).run();
  }
  const crit = (n) => Object.fromEntries(criteriaOf(rubricOfSeason(SEASON)).map((c) => [c.key, n]));
  for (const [acct, who, n] of [['acctIris01', 'lin.smith@soardcharity.com', 3], ['acctIris01', 'pat@soardcharity.com', 4], ['acctJay001', 'lin.smith@soardcharity.com', 4], ['acctJay001', 'pat@soardcharity.com', 5]]) {
    await raw.prepare('INSERT INTO applicant_scores (account_id, evaluator, evaluator_name, scores, notes, rubric, source, created_at, updated_at, completed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(acct, who, who.split('@')[0], JSON.stringify(crit(n)), '{}', rubricOfSeason(SEASON), 'web', at, at, at).run();
  }
  await savePledge(env.DB, { kid: 'iris-example', partner: 'acme-example', pledged: 5000, received: 0 });
  await setCapacity(env.DB, SEASON, 6);
  const done = (key, name, season, rooms, cost) => ({ key, name, slug: null, kind: 'kid', season, rooms, roomCount: rooms.length, type: /Therapy/.test(rooms[0]) ? 'therapy' : /Bath/.test(rooms[0]) ? 'bathroom' : 'bedroom', cost, jobs: 1, closed: `${season}-10-01` });
  await writeState(env.DB, 'costs', { at, value: { at,
    makeovers: [done('k:ava', 'Ava', Y0, ['Therapy Room'], 21500), done('k:ben', 'Ben', Y0, ['Dream Bedroom'], 26400), done('k:cal', 'Cal', Y0 - 1, ['Therapy Room'], 18750), done('k:dee', 'Dee', Y0 - 1, ['Dream Bedroom'], 24000)],
    noBills: [], skipped: 0, reveals: [{ on: day(-20), done: true }, { on: day(9), done: false }],
    underway: [{ revealOn: day(9), season: Y0, key: 'u:j1', name: 'Maya', jobId: null, kind: 'kid', status: 'Build', rooms: ['Dream Bedroom'], type: 'bedroom', paid: 8200, budget: 23000 },
      { revealOn: null, season: Y0, key: 'u:jKai', name: '', jobId: 'jKai', kind: 'kid', status: 'Design', rooms: ['Accessible Bathroom'], type: 'bathroom', paid: 1200, budget: 30000 }],
    waiting: [{ key: 'k:iris-example', name: 'Iris', slug: 'iris-example', kind: 'kid', season: Number(SEASON), rooms: ['Therapy Room'], type: 'therapy', jobId: 'jIris', sponsors: ['acme-example'], since: `${day(-60)}T12:00:00Z` },
      { key: 'j:jJay', name: '', slug: null, kind: 'kid', season: Number(SEASON), rooms: [], type: 'mixed', jobId: 'jJay', sponsors: [], since: `${day(-90)}T12:00:00Z` }],
  } });
  // The next meeting, shared, with What makeovers cost on its agenda
  const next = await board.saveMeeting(env.DB, cleanMeeting({ date: day(9), start: '08:00', end: '10:00', shared: true, attendance: [{ slug: 'sam-ortiz', name: 'Sam Ortiz', kind: 'board' }],
    sections: [{ id: 's_q', title: 'Committees', items: [{ id: 'i_cost', title: 'What makeovers cost', live: 'costs' }, { id: 'i_proj', title: 'Makeovers in progress', live: 'projects' }] }] }), { by: 'test' });
  _resetKeyCacheForTests();
  const was = globalThis.fetch;
  fakeFetch();
  try { await route('/api/board-portal', SAM); await route('/api/board-portal?families', SAM); } finally { globalThis.fetch = was; }
  return { next, bytes: raw._db.export() };
}
async function routeRes(path, who, init = {}) {
  const request = new Request(`https://sunshineonaranneyday.com${path}`, { ...init, headers: { 'CF-Access-JWT-Assertion': await signIn(who), Origin: 'https://sunshineonaranneyday.com', ...(init.body ? { 'Content-Type': 'application/json' } : {}) } });
  const later = [];
  const ctx = { request, env, data: {}, waitUntil: (p) => { later.push(p); } };
  ctx.next = async () => (request.method === 'POST' ? portal.onRequestPost(ctx) : portal.onRequestGet(ctx));
  const res = await onRequest(ctx);
  await Promise.allSettled(later);
  return res;
}
async function route(path, who, init = {}) {
  const res = await routeRes(path, who, init);
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body };
}
async function readWith(path, who, when, bytes) {
  raw = await createD1({ bytes });
  _resetKeyCacheForTests();
  fault = when ? { test: when, failed: [] } : null;
  try { return { ...(await route(path, who)), failed: fault?.failed || [] }; } finally { fault = null; }
}
/** Each of What makeovers cost's reads beside the copy: [part, (sql, args) → true] */
const READS = [
  ['scores', (q) => /FROM applicant_scores/.test(q)],
  ['applicants', (q) => /FROM applicants WHERE job_id IN/.test(q)],
  ['pledges', (q) => /FROM sponsor_pledges/.test(q)],
  ['sponsors', (q) => /FROM partners WHERE slug IN/.test(q)],
  ['seasonPlan', (q) => /FROM applicant_score_settings/.test(q)],
  ['seasonPlan', (q) => /FROM site_config WHERE key = 'settings'/.test(q)],
];
const CASH = { total: 375000, at: new Date().toISOString(), accounts: [{ bank: 'Chase', name: 'Operating', balance: 375000 }], owed: [] };
/** The card as Financials draws it from the page's answer */
const card = async (data) => draw(h(costs.CostsCard, { data: { ...data, numbers: { ...data.numbers, cash: CASH } }, n: { ...data.numbers, cash: CASH }, variant: 'home' }));

// ─── A ───
test('r16 A: each read beside What makeovers cost’s copy that fails marks its own part in today’s numbers, never “not scored”, a name or a pledge dropped', async () => {
  fakeFetch();
  try {
    const w = await world();
    const control = await readWith('/api/board-portal', SAM, null, w.bytes);
    assert.equal(control.status, 200);
    assert.deepEqual(control.body.unread, {}, 'a clean read marks nothing');
    const c0 = control.body.numbers.costs;
    assert.equal(c0.unread, undefined, 'the flags are the numbers’, never kept on the costs too');
    assert.deepEqual(c0.waiting.map((x) => x.name), ['Jay Example', 'Iris'], 'best score first, Jay named from Applicants');
    assert.ok(c0.waiting.every((x) => x.score?.ranked), 'both scored');
    assert.equal(c0.waiting.find((x) => x.name === 'Iris').pledged, 5000);
    assert.deepEqual(c0.waiting.find((x) => x.name === 'Iris').sponsors.map((s) => s.name), ['Acme Example Builders']);
    assert.deepEqual(c0.underway.map((u) => u.name), ['Maya', 'Kai Example']);
    assert.deepEqual(c0.plan, { season: SEASON, capacity: { [SEASON]: 6 } });
    for (const [part, when] of READS) {
      const r = await readWith('/api/board-portal', SAM, (q, a) => when(q, a), w.bytes);
      assert.ok(r.failed.length, `${part}: its read was made, and failed`);
      assert.equal(r.status, 200);
      assert.deepEqual(r.body.unread, { [part]: true }, `${part}: its own part only: ${JSON.stringify(r.body.unread)}`);
      const c = r.body.numbers.costs;
      assert.ok(c && !c.unread, `${part}: What makeovers cost drawn, its flags the numbers’`);
      assert.equal(c.waiting.length, 2, `${part}: every family waiting`);
      assert.equal(c.underway.length, 2, `${part}: every makeover underway`);
      assert.equal(unread.failed(r.body, 'costs'), false, `${part}: never all of What makeovers cost`);
      if (part === 'scores') assert.ok(c.waiting.every((x) => x.score === null), 'no score, from a read that failed');
      if (part === 'applicants') { assert.ok(c.waiting.some((x) => x.name === 'A family') && c.underway.some((u) => u.name === 'A family'), 'names not read: “A family”, the card says why'); }
      if (part === 'pledges') assert.ok(c.waiting.every((x) => !x.pledged), 'none taken off');
      if (part === 'sponsors') { const s = c.waiting.find((x) => x.name === 'Iris').sponsors; assert.deepEqual(s.map((x) => [x.name, x.pledged]), [['', 5000]], 'its pledge kept, its name none, never its slug'); }
      if (part === 'seasonPlan') assert.ok(!c.plan.capacity[SEASON] || c.plan.season === null, JSON.stringify(c.plan));
    }
    // A press that locks today's numbers refuses them, by name
    raw = await createD1({ bytes: w.bytes });
    fault = { test: READS[0][1], failed: [] };
    const err = await board.takeSnapshot(env, w.next.id, { by: FOUNDER }).then(() => null, (e) => e);
    fault = null;
    assert.equal(err?.status, 503);
    assert.equal(err.message, 'We couldn’t read the waiting families’ scores just now, so nothing was changed. Please try again in a moment.');
    // One rule for what of the card can be said, and every part has its words
    assert.deepEqual(costsShared.costsKnown({ scores: true }), { pipe: true, order: 'scores', lost: ['scores'] });
    assert.deepEqual(costsShared.costsKnown({ seasonPlan: true }), { pipe: false, order: '', lost: ['seasonPlan'] });
    assert.deepEqual(costsShared.costsKnown({ sponsors: true }), { pipe: true, order: '', lost: ['sponsors'] });
    assert.deepEqual(unread.LIVE_BESIDE.costs, costsShared.COST_PARTS);
    for (const p of costsShared.COST_PARTS) {
      assert.ok(unread.NUMBERS_PARTS.includes(p) && unread.UNREAD_WORDS[p] && !/[–—]/.test(unread.UNREAD_WORDS[p]), p);
      assert.ok(unread.ROUTE_PARTS.financials.includes(p) && unread.ROUTE_PARTS.meeting.includes(p), p);
    }
    for (const p of ['scores', 'applicants', 'pledges']) assert.ok(unread.UNREAD_PLACE[`${p}:order`] && !/[–—]/.test(unread.UNREAD_PLACE[`${p}:order`]), p);
  } finally { globalThis.fetch = realFetch; fault = null; }
});

test('r16 A: a kid pages’ read failing never rewrites the heartbeat’s copy: loadCostRecords throws, and the last good copy stands', async () => {
  fakeFetch();
  try {
    const w = await world();
    raw = await createD1({ bytes: w.bytes });
    fault = { test: (q) => /FROM kids/.test(q), failed: [] };
    await assert.rejects(loadCostRecords(env.DB), /D1_ERROR/);
    fault = null;
    // (no such table is none, as before)
    const bare = await createD1();
    assert.deepEqual(await loadCostRecords(bare), []);
    // JobTread answers, the pages' read fails: the copy kept is the last good one
    const before = (await readState(env.DB, 'costs')).value;
    const jobs = { organization: { jobs: { nodes: [{ id: 'jX', name: 'Someone (2026)', closedOn: null, createdAt: `${Y0}-01-01T00:00:00Z`, customFieldValues: { nodes: [{ value: 'Closed Done', customField: { id: 'x' } }] }, actualCost: 9000 }], nextPage: null } } };
    fault = { test: (q) => /FROM kids/.test(q), failed: [] };
    const got = await makeoverCostsNow({ DB: env.DB, JOBTREAD_GRANT_KEY: 'jt-test' }, { fresh: true, fetchImpl: async () => Response.json(jobs) });
    fault = null;
    assert.deepEqual(got.makeovers.map((m) => m.name), before.makeovers.map((m) => m.name), 'the last good copy');
    assert.deepEqual((await readState(env.DB, 'costs')).value.makeovers, before.makeovers, 'never rewritten from a read that failed');
  } finally { globalThis.fetch = realFetch; fault = null; }
});

test('r16 A: the card says each part that couldn’t load in its place and draws everything that did; Print and search go by the same rule', async () => {
  fakeFetch();
  try {
    const w = await world();
    const C = await readWith('/api/board-portal', SAM, null, w.bytes);
    const control = await card(C.body);
    const ct = words(control);
    assert.match(ct, /Recommended pipeline, \d{4}/);
    assert.match(ct, /Waiting on the money\s*,\s*best score first/);
    assert.match(ct, /Jay Example/);
    assert.match(ct, /pledged by Acme Example Builders/);
    assert.match(ct, /Covered|Needs \$|After/);
    assert.deepEqual(unreadSaid(control), []);
    render(null, control);
    const lines0 = shared.costLines(C.body.numbers.cash ? C.body.numbers : { ...C.body.numbers, cash: CASH });
    assert.ok(lines0.some((l) => /^Recommended pipeline/.test(l)), lines0.join(' | '));
    for (const [part, when] of READS.slice(0, 5)) {
      const r = await readWith('/api/board-portal', SAM, (q, a) => when(q, a), w.bytes);
      const root = await card(r.body);
      const t = words(root);
      const said = unreadSaid(root);
      render(null, root);
      assert.ok(said.some(([p]) => p === part), `${part}: said in its place: ${JSON.stringify(said)}`);
      assert.ok(said.every(([p]) => p === part), `${part}: only it: ${JSON.stringify(said)}`);
      assert.ok(!/\bnot scored\b|Not scored yet/i.test(t), `${part}: never “not scored”`);
      assert.ok(!/acme-example/.test(t), `${part}: never a sponsor’s slug for a name`);
      // What loaded is drawn: the money free, the completed makeovers, the makeovers underway, every family waiting
      for (const re of [/For makeovers now/, /Each completed makeover, by room/, /Underway: 2 makeovers/, /Iris/]) assert.match(t, re, `${part}: ${re}`);
      const known = costsShared.costsKnown(r.body.numbers.unread);
      if (known.order) {
        assert.ok(said.some(([p, x]) => p === part && x === unread.unreadWords(part, 'order')), `${part}: who the money starts isn’t said, and why`);
        assert.ok(!/best score first/.test(t) && !/\bCovered\b|Needs \$[\d,]+ more|After that/.test(t), `${part}: no order said from a part not read`);
      }
      if (part === 'seasonPlan') assert.ok(!/Recommended pipeline, \d{4}/.test(t) && t.includes(unread.UNREAD_WORDS.seasonPlan));
      if (part === 'sponsors') assert.match(t, /less \$5,000 pledged;/, 'the pledge kept, no name said');
      if (part === 'pledges') assert.ok(!/pledged/.test(t.replace(unread.UNREAD_WORDS.pledges, '')), 'no pledge said from a read that failed');
      // Print's lines: what rests on it left out; search: nothing the card doesn't say
      const n = { ...r.body.numbers, cash: CASH };
      const lines = shared.costLines(n);
      if (!known.pipe) assert.ok(!lines.some((l) => /^Recommended pipeline/.test(l)), part);
      if (known.order) assert.ok(!lines.some((l) => /, covered$|more starts the next family|^Next, once|^Then room for/.test(l)), `${part}: ${lines.join(' | ')}`);
      const found = figures.moneyFigures({ ...r.body, numbers: n }, { cash: { total: 375000, accounts: [], owed: [] }, budget: null }).map((x) => x.key);
      if (known.order) assert.ok(!found.includes('costs:need') && !found.includes('costs:left'), `${part}: ${found.filter((k) => /need|left/.test(k))}`);
    }
    // The card, the screen, Print and the meeting's item all go by it
    assert.match(src('public/admin/board/costs.js'), /const known = costsKnown\(src\?\.unread\);/);
    assert.match(src('public/admin/board/print.js'), /const beside = liveBeside\(kind, n\);\n\s+if \(!lines\.length && !beside\.length\) return null;/);
    assert.match(src('public/admin/board-shared.js'), /const known = costsKnown\(n\?\.unread\);/);
    assert.match(src('public/admin/board/figures.js'), /const known = costsKnown\(lost\);/);
  } finally { globalThis.fetch = realFetch; fault = null; }
});

// ─── B ───
test('r16 B: Home’s Makeovers card with JobTread’s projects not read is drawn from the families, each at their application’s step, beside Makeovers’ own words', async () => {
  fakeFetch();
  try {
    const w = await world();
    const PROJECTS = (q, a) => /FROM board_state WHERE key/.test(q) && a[0] === 'projects';
    const r = await readWith('/api/board-portal', SAM, PROJECTS, w.bytes);
    assert.deepEqual(r.body.unread, { projects: true });
    // The families' own read with JobTread's projects not read either: each at their application's step
    raw = await createD1({ bytes: w.bytes });
    fault = { test: PROJECTS, failed: [] };
    familyParts.cache.list = null; familyParts.cache.one.clear();
    const home = await draw(h(lifecycle.MakeoversCard, { n: r.body.numbers, lost: unread.failed(r.body, 'projects'), revealsLost: false, again: 1 }));
    const fam = await draw(h(FamiliesPage, { view: 'board', again: 1, projects: null, reveals: [], lost: true }));
    fault = null;
    for (const [name, root] of [['Home', home], ['Makeovers', fam]]) {
      const t = words(root);
      const said = unreadSaid(root);
      assert.ok(all(root, (e) => /\blc-board\b/.test(e.getAttribute('class') || '')).length === 1, `${name}: the board is drawn: ${t.slice(0, 300)}`);
      assert.match(t, /Iris Example/, `${name}: the families, from their own read`);
      assert.ok(t.includes('JobTread can’t be reached right now, so each family’s step is their application’s.'), `${name}: Makeovers’ own words`);
      /* r16: where the families are drawn, only Makeovers' JobTread sentence, the projects part's words in its place, never
         "The makeovers couldn't load" over them (round 16 polish) */
      assert.ok(!said.some(([p, x]) => x === unread.UNREAD_WORDS.projects), `${name}: ${JSON.stringify(said)}`);
      assert.ok(said.some(([p, x]) => p === 'projects' && x === 'JobTread can’t be reached right now, so each family’s step is their application’s.'), `${name}: ${JSON.stringify(said)}`);
      assert.ok(said.some(([p, x]) => p === 'projects' && x === unread.unreadWords('projects', 'steps')), `${name}: JobTread’s steps said, never counted: ${JSON.stringify(said)}`);
      // never a JobTread step counted from a read that failed
      assert.ok(!/\b0\s+(Awaiting funding|Design|Approval|Mobilization|Build)\b/.test(t), `${name}: ${t.slice(0, 400)}`);
      assert.ok(!/Reveal date to come/.test(t));
      render(null, root);
    }
    // Before the families come, with the projects not read: no board said empty
    familyParts.cache.list = null;
    globalThis.fetch = async (input) => (String(input?.url || input).startsWith('/api/board-portal') ? new Promise(() => {}) : realFetch(input));
    const waiting = await draw(h(lifecycle.MakeoversCard, { n: r.body.numbers, lost: true, again: 1 }));
    assert.ok(!/Nobody here/.test(words(waiting)) && /Opening the families/.test(words(waiting)), words(waiting));
    render(null, waiting);
    fakeFetch();
    // Home draws the card whole, its flag given (never its "couldn't load" card in its place); the tile is the projects'
    const page = src('public/admin/board/portal.js');
    assert.match(page, /<\$\{MakeoversCard\} n=\$\{data\.numbers\} lost=\$\{failed\(data, 'projects'\)\}/);
    assert.ok(!/failed\(data, 'projects'\) \? html`<section class="bp-card lc"/.test(page));
    const tile = figures.figureTiles({ data: r.body, cash: { live: true, total: 375000, asOf: 'Nov 29', today: true, at: new Date().toISOString(), prior: null, accounts: [], owed: [], banks: [], stale: [] }, budget: null }).find((x) => x.key === 'build');
    assert.equal(tile.unread, 'projects', 'the Makeovers underway tile, from the projects, says it couldn’t load');
    // Makeovers and Home go by one Track
    assert.match(src('public/admin/board/families.js'), /<\$\{Track\}[^`]*jobsLost=\$\{data\.jobs === false\}/);
    assert.match(src('public/admin/board/lifecycle.js'), /<\$\{Track\}[^`]*jobsLost=\$\{fam\.jobs === false\}/);
  } finally { globalThis.fetch = realFetch; fault = null; }
});
