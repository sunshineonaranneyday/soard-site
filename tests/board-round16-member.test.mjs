/**
 * Board QA round 16 (Nov 29 2026), the members' board page, findings 2 to 7: each part of a read its own, said in its
 * place, and the rest drawn.
 *   2  Makeovers reads its own parts again with the page's reads (./family-parts.js useLook, the page's `pageRead`): a
 *      read that failed comes back by itself, the list, a family's page, Home's Makeovers card and the map's card alike
 *   3  A look never answers in a save's words: every GET of /api/board-portal that the database didn't answer says so
 *      in its own words, a 503 (functions/api/_board.js errorAnswer `look`, LOOK_DOWN), and the page offers Try again
 *   4  The scores are a part of their own (functions/api/_board-families.js `unread.scores`): never "Not scored yet" or
 *      "Nobody has scored this family yet" from a read that failed, and the list's ranked line isn't drawn from it
 *   5  The reveal days are their own part (`reveals`, never `projects`): Home's Makeovers board and its tile, Makeovers,
 *      the meeting's items, Print and the screen draw the makeovers that loaded and say only that the days didn't load
 *   6  The meeting as it's held (?live) draws the meeting without the board's settings (no quorum said), and without who's
 *      here, the last meeting or a past meeting's list of the meetings, each said in its place (liveReads)
 *   7  "Since we last met" says the last meeting's minutes as they stand, by the item's own rule (./minutes.js
 *      minutesStandLine on minutesState), never "up for approval next" for approved minutes
 * The page's own components are drawn by preact on a small DOM below (their hooks and effects running), against the real
 * handlers behind the real sign-in on the D1 shim. The page itself, one read failing at a time at 1280 and 390:
 * scripts/test-board-round16-member.mjs. Made-up people only (the repo is public).
 * Run: node --test tests/board-round16-member.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// ─── A small DOM, enough for preact to draw the page's own components (set up before preact loads) ─
const ON = ['click', 'input', 'change', 'keydown', 'focus', 'blur', 'toggle', 'error', 'load', 'mouseenter', 'mouseleave', 'scroll', 'submit', 'pointerdown'];
class Nd {
  constructor(type) { this.nodeType = type; this.childNodes = []; this.parentNode = null; }
  get firstChild() { return this.childNodes[0] || null; }
  get lastChild() { return this.childNodes.at(-1) || null; }
  get nextSibling() { const p = this.parentNode; return p ? p.childNodes[p.childNodes.indexOf(this) + 1] || null : null; }
  get previousSibling() { const p = this.parentNode; return p ? p.childNodes[p.childNodes.indexOf(this) - 1] || null : null; }
  appendChild(c) { return this.insertBefore(c, null); }
  insertBefore(c, ref) {
    if (c.parentNode) c.parentNode.removeChild(c);
    const i = ref ? this.childNodes.indexOf(ref) : -1;
    if (i < 0) this.childNodes.push(c); else this.childNodes.splice(i, 0, c);
    c.parentNode = this;
    return c;
  }
  removeChild(c) { const i = this.childNodes.indexOf(c); if (i >= 0) this.childNodes.splice(i, 1); c.parentNode = null; return c; }
  remove() { this.parentNode?.removeChild(this); }
  append(...cs) { for (const c of cs) this.appendChild(typeof c === 'string' ? new Tx(c) : c); }
  contains(x) { for (let n = x; n; n = n.parentNode) if (n === this) return true; return false; }
  get textContent() { return this.nodeType === 3 ? this.data : this.childNodes.map((c) => c.textContent).join(' '); }
  set textContent(v) { this.childNodes = []; if (v) this.appendChild(new Tx(v)); }
}
class Tx extends Nd { constructor(d) { super(3); this.data = String(d); } get nodeValue() { return this.data; } }
class El extends Nd {
  constructor(tag) {
    super(1);
    this.localName = String(tag).toLowerCase();
    this.nodeName = this.tagName = this.localName.toUpperCase();
    this.attributes = {};
    this.style = { setProperty(k, v) { this[k] = v; }, removeProperty(k) { delete this[k]; } };
    this.listeners = {};
  }
  setAttribute(k, v) { this.attributes[k] = String(v); }
  getAttribute(k) { return k in this.attributes ? this.attributes[k] : null; }
  hasAttribute(k) { return k in this.attributes; }
  removeAttribute(k) { delete this.attributes[k]; }
  addEventListener(t, f) { (this.listeners[t.toLowerCase()] ||= []).push(f); }
  removeEventListener(t, f) { this.listeners[t.toLowerCase()] = (this.listeners[t.toLowerCase()] || []).filter((x) => x !== f); }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  closest() { return null; }
  focus() {}
  scrollTo() {}
  getBoundingClientRect() { return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
}
for (const e of ON) El.prototype[`on${e}`] = null;
const document = { createElement: (t) => new El(t), createElementNS: (ns, t) => new El(t), createTextNode: (d) => new Tx(d), title: '', activeElement: null, addEventListener() {}, removeEventListener() {},
  documentElement: new El('html'), body: new El('body'), head: new El('head'), getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], visibilityState: 'visible' };
Object.assign(globalThis, {
  document, requestAnimationFrame: (f) => setTimeout(f, 0), cancelAnimationFrame: (t) => clearTimeout(t),
  history: { state: {}, replaceState(s) { this.state = s; } }, dispatchEvent: () => true, addEventListener() {}, removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }), innerWidth: 1280, innerHeight: 900,
});

const { render, h } = await import('../public/admin/vendor.js');
const unread = await import('../public/admin/board/unread.js');
const familyParts = await import('../public/admin/board/family-parts.js');
const { FamiliesPage, FamilyPage } = await import('../public/admin/board/families.js');
const lifecycle = await import('../public/admin/board/lifecycle.js');
const kanban = await import('../public/admin/board/kanban.js');
const figures = await import('../public/admin/board/figures.js');
const minutes = await import('../public/admin/board/minutes.js');
const shared = await import('../public/admin/board-shared.js');
const { criteriaOf, rubricOfSeason } = await import('../public/admin/scoring-shared.js');
const { createD1 } = await import('./lib/d1-shim.mjs');
const { onRequest, _resetKeyCacheForTests } = await import('../functions/api/_middleware.js');
const portal = await import('../functions/api/board-portal.js');
const board = await import('../functions/api/_board.js');
const { stateReady, writeState } = await import('../functions/api/_board-roles.js');
const { ensureAsks } = await import('../functions/api/_board-asks.js');
const { ensureApplicantSchema } = await import('../functions/api/_applicants.js');
const { ensureScoreSchema } = await import('../functions/api/_applicant-scores.js');
const families = await import('../functions/api/_board-families.js');

Error.stackTraceLimit = 80;
const { cleanMeeting, todayEastern } = shared;
const ROOT = new URL('..', import.meta.url).pathname;
const src = (f) => readFileSync(`${ROOT}${f}`, 'utf8');
const day = (n) => new Date(Date.parse(`${todayEastern()}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const Y0 = Number(day(0).slice(0, 4));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Draw `vnode` into a fresh root, its effects and their reads run out */
const settle = async () => { for (let i = 0; i < 6; i++) await sleep(15); };
async function draw(vnode, root = new El('div')) { render(vnode, root); await settle(); return root; }
const words = (root) => root.textContent.replace(/\s+/g, ' ').trim();
/** Every element under `root` that `pick` says */
const all = (root, pick, out = []) => { for (const c of root.childNodes || []) { if (c.nodeType === 1) { if (pick(c)) out.push(c); all(c, pick, out); } } return out; };
const unreadSaid = (root) => all(root, (e) => e.hasAttribute('data-unread')).map((e) => [e.getAttribute('data-unread'), words(e)]);
async function press(button) { for (const f of button.listeners.click || []) f.call(button, { type: 'click', currentTarget: button, target: button, preventDefault() {}, stopPropagation() {} }); await settle(); }
/** The words a vnode tree says, function components without hooks drawn */
function textOf(v) {
  if (v == null || v === false || v === true) return '';
  if (typeof v === 'string' || typeof v === 'number') return String(v);
  if (Array.isArray(v)) return v.map(textOf).join(' ').replace(/\s+/g, ' ').trim();
  if (typeof v.type === 'function') return textOf(v.type(v.props));
  return textOf(v.props?.children);
}

// ─── The world: a board, its meetings and makeovers, two families scored (made up), behind the real sign-in ─
const TEAM = 'soard';
const AUD = 'aud-tag';
const ISS = `https://${TEAM}.cloudflareaccess.com`;
const FOUNDER = 'jane@soardcharity.com';
const SAM = 'sam.board@example.org';
const MARIA = 'maria.board@example.com';
const PEOPLE = [
  ['jane-doe', { name: 'Jane Doe', group: 'team', title: 'Co-Founder/President', role: 'founder' }],
  ['alex-rivera', { name: 'Alex Rivera', group: 'board', title: 'Board Chair', seat: 'chair' }],
  ['sam-ortiz', { name: 'Sam Ortiz', group: 'board', title: 'Board Treasurer' }],
  ['taylor-nguyen', { name: 'Taylor Nguyen', group: 'board', title: 'Board Secretary', seat: 'secretary' }],
  ['maria-example', { name: 'Maria Example', group: 'board', title: 'Board Member' }],
];
const EMAILS = [['alex-rivera', 'alex.board@example.com'], ['sam-ortiz', SAM], ['taylor-nguyen', 'taylor.board@example.net'], ['maria-example', MARIA]];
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
// The database not answering the statements `fault.test(sql, args, stack)` picks (each failing, every time)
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
/** The outside world: the sign-in's keys, and the page's own reads answered by the handlers here (`asked`: each one) */
const asked = [];
let pageWho = SAM;
function fakeFetch() {
  globalThis.fetch = async (input) => {
    const url = String(input?.url || input);
    if (url === `${ISS}/cdn-cgi/access/certs`) return Response.json({ keys: [jwk] });
    if (url.startsWith('/api/board-portal')) { asked.push(url); return routeRes(url, pageWho); }
    return new Response('{}', { status: 503 });
  };
}
const REVEALS = [{ slug: `maya-${Y0}`, name: 'Maya', confirmed: true, date: day(9), time: '10:00' }, { slug: `leo-${Y0}`, name: 'Leo', confirmed: false, window: { label: 'mid December' } }];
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
    'CREATE TABLE audit_log (id INTEGER PRIMARY KEY, user_email TEXT, action TEXT, entity_type TEXT, entity_slug TEXT, entity_name TEXT, changes TEXT, path TEXT, git_status TEXT, created_at TEXT)',
  ]) await raw.exec(sql);
  for (const [slug, d] of PEOPLE) await raw.prepare('INSERT INTO team (slug, name, "group", data) VALUES (?, ?, ?, ?)').bind(slug, d.name, d.group, JSON.stringify({ slug, status: 'active', ...d })).run();
  for (const [slug, email] of EMAILS) await raw.prepare('INSERT INTO reveal_board_emails (slug, email) VALUES (?, ?)').bind(slug, email).run();
  for (const [slug, name] of [[`maya-${Y0}`, 'Maya'], [`leo-${Y0}`, 'Leo']]) await raw.prepare('INSERT INTO kids (slug, name, year, data) VALUES (?, ?, ?, ?)').bind(slug, name, Y0, JSON.stringify({ name, year: Y0, childCount: 1, roomCount: 1 })).run();
  for (const [key, data] of [['settings', { name: 'Example Charity' }], ['reveals', { reveals: [], upcoming: REVEALS.map((r) => ({ ...r, kidUrl: `/kids/${r.slug}/` })), past: [], updatedAt: new Date().toISOString() }]]) await raw.prepare('INSERT INTO site_config (key, data) VALUES (?, ?)').bind(key, JSON.stringify(data)).run();
  await board.ensureSchema(env.DB);
  await ensureApplicantSchema(env.DB);
  await ensureScoreSchema(env.DB);
  await stateReady(env.DB);
  await ensureAsks(env.DB);
  await writeState(env.DB, 'settings', { quorum: 3, admins: [FOUNDER], invitesFrom: FOUNDER, asks: 'on' });
  const at = new Date().toISOString();
  await writeState(env.DB, 'projects', { at, value: { byStatus: { Build: 1, Design: 1 }, building: [{ jobId: 'j1', name: 'Maya', slug: `maya-${Y0}`, status: 'Build' }, { jobId: 'j2', name: 'Leo', slug: `leo-${Y0}`, status: 'Design' }], waiting: [], open: { j1: 'Build', j2: 'Design' } } });
  // Two families applying for next season, each scored by both scorers (Iris 3s and 4s, Jay 2s and 3s: made up), and
  // Maya's application, whose makeover is being built
  const season = String(Y0 + 1);
  for (const [id, name, status, yr, job] of [['acctIris01', 'Iris Example', 'Approved', season, null], ['acctJay001', 'Jay Example', 'In Review', season, null], ['acctMaya01', 'Maya Example', 'Approved', String(Y0), 'j1']]) {
    await raw.prepare('INSERT INTO applicants (account_id, name, status, year, types, fields, city, county, created_at, synced_at, job_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(id, name, status, yr, JSON.stringify(['Bedroom']), JSON.stringify({ diagnosis: 'An example diagnosis', birthday: '2017-05-01', language: 'English' }), 'Roswell', 'Fulton', `${day(-20)}T14:00:00Z`, at, job).run();
  }
  const crit = (n) => Object.fromEntries(criteriaOf(rubricOfSeason(season)).map((c) => [c.key, n]));
  for (const [acct, who, n] of [['acctIris01', 'lin.smith@soardcharity.com', 3], ['acctIris01', 'pat@soardcharity.com', 4], ['acctJay001', 'lin.smith@soardcharity.com', 2], ['acctJay001', 'pat@soardcharity.com', 3]]) {
    await raw.prepare('INSERT INTO applicant_scores (account_id, evaluator, evaluator_name, scores, notes, rubric, source, created_at, updated_at, completed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(acct, who, who.split('@')[0], JSON.stringify(crit(n)), '{}', rubricOfSeason(season), 'web', at, at, at).run();
  }
  const board5 = EMAILS.map(([slug]) => ({ slug, name: PEOPLE.find((x) => x[0] === slug)[1].name, kind: 'board' }));
  // The last meeting, its minutes approved; the next one, shared, approving them first, then the makeovers and reveals
  const last = await board.saveMeeting(env.DB, cleanMeeting({ date: day(-60), start: '08:00', end: '10:00', shared: true, minutes: 'approved', approvedOn: day(-1) >= shared.MINUTES_SIGN_FROM ? day(-1) : shared.MINUTES_SIGN_FROM,
    minutesFrom: { typed: true, name: 'Minutes typed on the board page', at }, attendance: board5.map((p) => ({ ...p, status: 'present' })), sections: [{ title: 'Reports', items: [{ title: 'Treasurer', notes: 'The treasurer reported.' }] }] }), { by: 'test' });
  const next = await board.saveMeeting(env.DB, cleanMeeting({ date: day(9), start: '08:00', end: '10:00', shared: true, attendance: board5,
    sections: [{ id: 's_open', title: 'Call to order', items: [{ id: 'i_min', title: 'Approve the minutes', live: 'minutes', about: last.id }] },
      { id: 's_prog', title: 'Programs', items: [{ id: 'i_proj', title: 'Makeovers in progress', live: 'projects' }, { id: 'i_rev', title: 'Upcoming reveals', live: 'reveals' }] }] }), { by: 'test' });
  // …and one held today, shared, for a check-in (made up)
  const today = await board.saveMeeting(env.DB, cleanMeeting({ date: day(0), start: '08:00', end: '23:59', shared: true, attendance: board5, sections: [{ title: 'Agenda', items: [{ title: 'Roll call' }] }] }), { by: 'test' });
  _resetKeyCacheForTests();
  // (one read first, as a running site has had: the tables each part makes on its first read are there)
  const was = globalThis.fetch;
  fakeFetch();
  try { await route('/api/board-portal', SAM); await route('/api/board-portal?families', SAM); await route(`/api/board-portal?live=${today.id}`, SAM); } finally { globalThis.fetch = was; }
  return { next, last, today, bytes: raw._db.export() };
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
/** `path` read as `who` with the statements `when` picks failing (each, every time), and which failed */
async function readWith(path, who, when, bytes, init = {}) {
  raw = await createD1({ bytes });
  _resetKeyCacheForTests();
  fault = { test: when, failed: [] };
  try { return { ...(await route(path, who, init)), failed: fault.failed }; } finally { fault = null; }
}
const SAVE_WORDS = /see what was saved/i;
const SCORES = (sql) => /FROM applicant_scores/.test(sql);
const APPLICANTS = (sql) => /FROM applicants\b/.test(sql) && !/applicant_scores/.test(sql);
const REVEALS_READ = (sql, a) => /FROM site_config WHERE key/.test(sql) && a[0] === 'reveals';

// ─── 2: Makeovers reads its own parts again with the page's reads ───
test('r16 2: a read Makeovers makes for itself is made again with each of the page’s reads, and one that failed comes back by itself', async () => {
  // The mechanism, alone: the families read, failing, then the page reads again (its `pageRead` goes up)
  const answers = [{ status: 503, body: { ok: false, error: 'The makeovers couldn’t load just now. Reload in a moment.' } }, { status: 200, body: { ok: true, families: [{ id: 'a1', name: 'Ana Example' }] } }, { status: 503, body: { ok: false, error: 'down' } }];
  let n = 0;
  globalThis.fetch = async () => { const a = answers[Math.min(n++, answers.length - 1)]; return Response.json(a.body, { status: a.status }); };
  try {
    const seen = [];
    const Probe = ({ again }) => { const { got, err } = familyParts.useLook('families', again); seen.push({ again, got: got?.families?.[0]?.name || '', err: err?.text || '' }); return h('p', null, got ? got.families[0].name : err ? err.text : 'Opening'); };
    const root = new El('div');
    await draw(h(Probe, { again: 1 }), root);
    assert.equal(n, 1, 'read once as it opens');
    assert.equal(words(root), 'The makeovers couldn’t load just now. Reload in a moment.');
    await draw(h(Probe, { again: 1 }), root);
    assert.equal(n, 1, 'never a timer of its own: drawn again, it doesn’t read again');
    await draw(h(Probe, { again: 2 }), root);
    assert.equal(n, 2, 'the page read again: so does it');
    assert.equal(words(root), 'Ana Example', 'the read that failed came back by itself');
    await draw(h(Probe, { again: 3 }), root);
    assert.equal(n, 3);
    assert.equal(words(root), 'Ana Example', 'a read again that fails leaves what was read, as the page’s own reads do');
    render(null, root);
  } finally { globalThis.fetch = realFetch; }
  // Every read Makeovers makes for itself goes by it: the list, a family's page, Home's card, the map's card
  for (const [f, re] of [['public/admin/board/families.js', /useLook\('families', again/], ['public/admin/board/families.js', /useLook\(`family=\$\{encodeURIComponent\(id\)\}`, again/], ['public/admin/board/lifecycle.js', /useLook\('families', again/], ['public/admin/board/family-map.js', /useLook\(`family=\$\{encodeURIComponent\(f\.id\)\}`, again/]]) {
    assert.match(src(f), re, f);
  }
  for (const f of ['public/admin/board/families.js', 'public/admin/board/lifecycle.js', 'public/admin/board/family-map.js']) assert.ok(!/\bread\((['`])famil/.test(src(f)), `${f}: no read of its own outside useLook`);
  // …and the page's reads are what it goes by: each answer to the page's own read counted (call), the count handed down
  const page = src('public/admin/board/portal.js');
  assert.match(page, /if \(!body && j\.ok !== false\) j\.pageRead = \+\+pageReads;/);
  assert.match(page, /<\$\{FamiliesPage\}[^`]*again=\$\{ctx\.data\?\.pageRead \|\| 0\}/);
  assert.match(page, /<\$\{FamilyPage\}[^`]*again=\$\{ctx\.data\?\.pageRead \|\| 0\}/);
  assert.match(page, /<\$\{MakeoversCard\} n=\$\{data\.numbers\}[^`]*again=\$\{data\.pageRead \|\| 0\}/);
  // (the page's own read again on coming back to the tab, as before: the one cadence)
  assert.match(page, /const back = \(\) => \{ if \(document\.visibilityState === 'visible' && Date\.now\(\) - at > 10 \* 1000\) \{ at = Date\.now\(\); call\(\)\.then/);
});

test('r16 2: Makeovers, a family’s page and Home’s card drawn on the real handlers: the families not read, then read when the page reads again, as the page with nothing failing', async () => {
  fakeFetch();
  pageWho = SAM;
  try {
    const w = await world();
    raw = await createD1({ bytes: w.bytes });
    familyParts.cache.list = null; familyParts.cache.one.clear();
    // Control: the list with nothing failing
    const control = words(await draw(h(FamiliesPage, { view: 'list', again: 1, projects: null })));
    assert.match(control, /Iris Example/);
    familyParts.cache.list = null; familyParts.cache.one.clear();
    // The applicants' read failing (every time): the list says so, a family's page too, Home's card too
    fault = { test: APPLICANTS, failed: [] };
    const list = new El('div');
    await draw(h(FamiliesPage, { view: 'list', again: 1, projects: null }), list);
    const one = new El('div');
    await draw(h(FamilyPage, { id: 'acctIris01', again: 1 }), one);
    const home = new El('div');
    await draw(h(lifecycle.MakeoversCard, { n: { projects: null, reveals: [] }, again: 1 }), home);
    assert.ok(fault.failed.length >= 3, 'each read failed');
    for (const [name, r] of [['list', list], ['family', one], ['home', home]]) assert.match(words(r), /The makeovers couldn’t load just now\./, `${name}: ${words(r).slice(0, 200)}`);
    assert.ok(!/Iris Example/.test(words(list)));
    // The failure over; the page reads again (its count up): each comes back by itself, as with nothing failing
    fault = null;
    await draw(h(FamiliesPage, { view: 'list', again: 2, projects: null }), list);
    await draw(h(FamilyPage, { id: 'acctIris01', again: 2 }), one);
    await draw(h(lifecycle.MakeoversCard, { n: { projects: null, reveals: [] }, again: 2 }), home);
    assert.equal(words(list), control, 'the list as it is with nothing failing');
    assert.match(words(one), /Iris Example/);
    assert.ok(!/couldn’t load/.test(words(one)), words(one).slice(0, 300));
    assert.ok(!/couldn’t load/.test(words(home)) && /Iris Example|Applying|applying/.test(words(home)), words(home).slice(0, 300));
    for (const r of [list, one, home]) render(null, r);
  } finally { globalThis.fetch = realFetch; fault = null; }
});

// ─── 3: a look never answers in a save's words ───
test('r16 3: every look of the board page the database didn’t answer says so in its own words, a 503, never a save’s words', async () => {
  fakeFetch();
  try {
    const w = await world();
    // Each look, its first read failing: the families, a family, the meeting as it's held, the notes, the calendar file
    const LOOKS = [
      ['?families', SAM, APPLICANTS, 'The makeovers couldn’t load just now. Reload in a moment.'],
      ['?family=acctIris01', SAM, APPLICANTS, 'The makeovers couldn’t load just now. Reload in a moment.'],
      [`?live=${w.next.id}`, SAM, (sql, a) => /FROM board_meetings WHERE id = \?/.test(sql) && a[0] === w.next.id, 'The meeting couldn’t load just now. Reload in a moment.'],
      [`?notes=${w.last.id}`, 'taylor.board@example.net', (sql) => /FROM board_minutes_notes/.test(sql), 'The notes typed for the minutes couldn’t load just now. Reload in a moment.'],
      [`?ics=${w.next.id}`, SAM, (sql, a) => /FROM board_meetings WHERE id = \?/.test(sql), 'The calendar file couldn’t load just now. Please try again in a moment.'],
    ];
    for (const [q, who, when, want] of LOOKS) {
      const r = await readWith(`/api/board-portal${q}`, who, when, w.bytes);
      assert.ok(r.failed.length, `${q}: the read failed`);
      assert.ok(!SAVE_WORDS.test(r.body?.error || ''), `${q}: ${r.status} ${r.body?.error}`);
      assert.equal(r.status, 503, `${q}: ${r.status} ${JSON.stringify(r.body)}`);
      assert.equal(r.body?.error, want, q);
    }
  } finally { globalThis.fetch = realFetch; fault = null; }
  // Where the answer is chosen: a look's words for the database, and a program's own error never a save's either
  const db = await board.errorAnswer(new Error('D1_ERROR: Network connection lost.'), { look: board.LOOK_DOWN.families });
  assert.equal(db.status, 503);
  assert.deepEqual(await db.json(), { ok: false, error: 'The makeovers couldn’t load just now. Reload in a moment.' });
  const own = await board.errorAnswer(new TypeError('x is undefined'), { look: board.LOOK_DOWN.families });
  assert.equal(own.status, 500);
  const said = (await own.json()).error;
  assert.ok(!SAVE_WORDS.test(said), said);
  assert.equal(said, board.LOOK_WRONG);
  assert.ok(!SAVE_WORDS.test(board.sayable(new Error('D1_ERROR: x'), { look: true })));
  // (a press keeps its own words: nothing changed here)
  assert.match(board.sayable(new TypeError('x')), /see what was saved/);
  for (const w of [...Object.values(board.LOOK_DOWN), board.LOOK_WRONG]) { assert.ok(!/[–—]/.test(w) && !SAVE_WORDS.test(w) && !/advisor/i.test(w), w); }
});

test('r16 3: Makeovers and a family’s page say a look’s words and offer Try again, which reads again', async () => {
  fakeFetch();
  pageWho = MARIA;
  try {
    const w = await world();
    raw = await createD1({ bytes: w.bytes });
    familyParts.cache.list = null; familyParts.cache.one.clear();
    fault = { test: APPLICANTS, failed: [] };
    const list = await draw(h(FamiliesPage, { view: 'board', again: 1, projects: null }));
    const one = await draw(h(FamilyPage, { id: 'acctIris01', again: 1 }));
    for (const [name, r] of [['list', list], ['family', one]]) {
      assert.ok(!SAVE_WORDS.test(words(r)), `${name}: ${words(r)}`);
      assert.match(words(r), /The makeovers couldn’t load just now\. Reload in a moment\./, name);
      assert.ok(all(r, (e) => e.localName === 'button' && words(e) === 'Try again').length === 1, `${name}: Try again offered`);
    }
    assert.match(words(one), /That family didn’t open/);
    // Try again, the failure over: they open
    fault = null;
    const before = asked.length;
    await press(all(list, (e) => e.localName === 'button' && words(e) === 'Try again')[0]);
    await press(all(one, (e) => e.localName === 'button' && words(e) === 'Try again')[0]);
    assert.equal(asked.length - before, 2, 'each read again');
    assert.ok(!/couldn’t load/.test(words(list)) && /families applying|Applying/.test(words(list)), words(list).slice(0, 200));
    assert.match(words(one), /Iris Example/);
    for (const r of [list, one]) render(null, r);
  } finally { globalThis.fetch = realFetch; fault = null; pageWho = SAM; }
});

// ─── 4: the scores, a part of their own ───
test('r16 4: the scores not read are said where they go, never “Not scored yet” or “Nobody has scored this family yet”, and the ranked line isn’t drawn from them', async () => {
  fakeFetch();
  try {
    const w = await world();
    // The answers: the control ranks both; with the scores not read, the list and the family say so (`unread.scores`)
    raw = await createD1({ bytes: w.bytes });
    const c = await route('/api/board-portal?families', SAM);
    const iris = c.body.families.find((f) => f.id === 'acctIris01');
    assert.ok(iris.score?.ranked && iris.score.total > 0, JSON.stringify(iris.score));
    assert.equal(c.body.unread, undefined, 'a clean read marks nothing');
    const r = await readWith('/api/board-portal?families', SAM, SCORES, w.bytes);
    assert.ok(r.failed.length);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.unread, { scores: true });
    assert.equal(r.body.families.length, c.body.families.length, 'every family is there');
    const one = await readWith('/api/board-portal?family=acctIris01', SAM, SCORES, w.bytes);
    assert.equal(one.status, 200);
    assert.deepEqual(one.body.unread, { scores: true });
    assert.deepEqual([one.body.family.score, one.body.family.cards], [null, []]);
    // As the page draws them: the list and Iris's page, read in full and with the scores not read
    const drawn = async (scoresFail) => {
      raw = await createD1({ bytes: w.bytes });
      familyParts.cache.list = null; familyParts.cache.one.clear();
      fault = scoresFail ? { test: SCORES, failed: [] } : null;
      const list = await draw(h(FamiliesPage, { view: 'list', again: 1, projects: null }));
      const fam = await draw(h(FamilyPage, { id: 'acctIris01', again: 1 }));
      fault = null;
      const out = { list: words(list), fam: words(fam), said: [...unreadSaid(list), ...unreadSaid(fam)] };
      render(null, list); render(null, fam);
      return out;
    };
    const C = await drawn(false);
    assert.match(C.list, /2 ranked/, C.list);
    assert.match(C.fam, /2 scorers finished/);
    const F = await drawn(true);
    for (const t of [F.list, F.fam]) {
      assert.ok(!/Not scored yet/.test(t), t.slice(0, 400));
      assert.ok(!/Nobody has scored/.test(t), t.slice(0, 400));
    }
    assert.ok(!/ranked/.test(F.list), `no ranked line from scores not read: ${F.list.slice(0, 300)}`);
    assert.match(F.list, /\b4 families\b/, 'the families are counted, as they loaded (Leo’s makeover among them)');
    assert.match(C.list, /\b4 families · 2 ranked\b/, C.list.slice(0, 600));
    assert.ok(F.said.some(([p, t]) => p === 'scores' && t === 'The scores couldn’t load just now. Reload in a moment.'), JSON.stringify(F.said));
    assert.ok(F.said.filter(([p, t]) => p === 'scores' && t === 'Score couldn’t load').length >= 3, 'each scored family’s place says it');
    assert.match(F.fam, /The scores couldn’t load just now\./);
    // The map's card too (its Score)
    assert.equal(textOf(familyParts.Score({ s: null, lost: true })), 'Score couldn’t load');
    assert.equal(textOf(familyParts.Score({ s: null })), 'Not scored yet', 'read, and none: as before');
    assert.match(src('public/admin/board/family-map.js'), /<\$\{Score\} s=\$\{f\.score\} lost=\$\{scoresLost\} \/>/);
  } finally { globalThis.fetch = realFetch; fault = null; }
});

// ─── 5: the reveal days, their own part ───
test('r16 5: the reveals not read mark the reveal days, never the makeovers: JobTread’s projects stand, and every place goes by one flag', async () => {
  fakeFetch();
  try {
    const w = await world();
    raw = await createD1({ bytes: w.bytes });
    const control = await route('/api/board-portal', SAM);
    assert.deepEqual(control.body.unread, {});
    const r = await readWith('/api/board-portal', SAM, REVEALS_READ, w.bytes);
    assert.ok(r.failed.length);
    assert.deepEqual(r.body.unread, { reveals: true }, JSON.stringify(r.body.unread));
    assert.deepEqual(r.body.numbers.projects, control.body.numbers.projects, 'the makeovers, read apart, are whole');
    const data = r.body;
    assert.equal(unread.failed(data, 'projects'), false);
    assert.deepEqual(unread.lostOn(data, 'home'), ['reveals']);
    assert.deepEqual(unread.lostOn(data, 'families'), ['reveals']);
    assert.equal(unread.unreadWords('reveals'), 'The reveal days couldn’t load just now. Reload in a moment.');
    // The meeting's items: the reveals item says it; the makeovers item draws every makeover, no day on a card, and says it
    assert.equal(unread.liveLost('reveals', data.numbers), 'reveals');
    assert.equal(unread.liveLost('projects', data.numbers), '');
    assert.deepEqual(unread.liveBeside('projects', data.numbers), ['reveals']);
    const agenda = textOf(kanban.Kanban({ projects: data.numbers.projects, reveals: data.numbers.reveals, revealsLost: true, variant: 'agenda' }));
    assert.match(agenda, /Maya/);
    assert.ok(!/Reveal/.test(agenda), agenda);
    assert.match(textOf(kanban.Kanban({ projects: control.body.numbers.projects, reveals: control.body.numbers.reveals, variant: 'agenda' })), /Reveal /, 'read: each card its day');
    // Home's tile: the makeovers underway counted, the next reveal not said, that the days didn't load said
    const cash = { live: true, total: 375000, asOf: 'Nov 29', today: true, at: new Date().toISOString(), prior: null, accounts: [], owed: [], banks: [], stale: [] };
    const rev = { revenue: { actual: 100, budget: 200 }, expenses: { actual: 50, budget: 100 }, year: String(Y0), live: true };
    const tile = figures.figureTiles({ data, cash, budget: rev }).find((t) => t.key === 'build');
    assert.equal(tile.value, '2', JSON.stringify(tile));
    assert.ok(!tile.unread, 'never “The makeovers couldn’t load” on the tile');
    assert.equal(tile.note, 'The reveal days couldn’t load just now.');
    assert.equal(tile.noteUnread, 'reveals');
    assert.match(figures.figureTiles({ data: control.body, cash, budget: rev }).find((t) => t.key === 'build').note, /^Next reveal /);
    // (no budget: the reveals ahead tile says it, the makeovers' stands)
    const tiles = figures.figureTiles({ data, cash, budget: null });
    assert.equal(tiles.find((t) => t.key === 'reveals')?.unread, 'reveals');
    assert.equal(tiles.find((t) => t.key === 'build')?.unread, undefined);
    // Home's Makeovers card and Makeovers draw every makeover and family, and say only that the days didn't load
    familyParts.cache.list = null;
    const homeCard = await draw(h(lifecycle.MakeoversCard, { n: data.numbers, revealsLost: unread.failed(data, 'reveals'), again: 1 }));
    const fam = await draw(h(FamiliesPage, { view: 'board', again: 1, projects: data.numbers.projects, reveals: data.numbers.reveals, lost: unread.failed(data, 'projects'), revealsLost: unread.failed(data, 'reveals') }));
    for (const [name, root] of [['home', homeCard], ['families', fam]]) {
      const t = words(root);
      assert.deepEqual(unreadSaid(root), [['reveals', 'The reveal days couldn’t load just now. Reload in a moment.']], `${name}: ${JSON.stringify(unreadSaid(root))}`);
      assert.match(t, /Maya/, name);
      assert.ok(!/Reveal date to come|Reveal (mid|Dec|Nov|Jan)/.test(t), `${name}: no day said: ${t.slice(0, 300)}`);
      assert.ok(!/The makeovers couldn’t load/.test(t), name);
      render(null, root);
    }
    // The page draws Home's card whole, with the flag (never its "couldn't load" card for the reveals)
    const page = src('public/admin/board/portal.js');
    assert.match(page, /\$\{failed\(data, 'projects'\) \? html`<section class="bp-card lc"[^`]*<\$\{CouldntLoad\} part="projects" \/><\/section>` : html`<\$\{MakeoversCard\} n=\$\{data\.numbers\} revealsLost=\$\{failed\(data, 'reveals'\)\}/);
    assert.match(page, /body = html`\$\{liveBeside\(kind, n\)\.map\(\(p\) => html`<\$\{CouldntLoad\} part=\$\{p\} key=\$\{p\} \/>`\)\}<\$\{Kanban\} projects=\$\{n\.projects\} reveals=\$\{n\.reveals\} revealsLost=\$\{liveBeside\(kind, n\)\.includes\('reveals'\)\}/);
    assert.match(src('public/admin/board/print.js'), /const beside = liveBeside\(kind, n\);\s+const board = makeoversBox\(n, beside\.includes\('reveals'\)\);/);
    assert.match(src('public/admin/board/screen.js'), /const beside = liveBeside\(kind, n\);\s+const pipe = html`<\$\{Pipeline\} projects=\$\{n\.projects\} reveals=\$\{n\.reveals \|\| \[\]\} revealsLost=\$\{beside\.includes\('reveals'\)\} \/>`;/);
    assert.match(src('public/admin/board/screen.js'), /const lost = \{ reveals: !priorLost && !!n\?\.unread\?\.reveals,/);
    // Search finds no reveal from a read that failed, and the makeovers still
    assert.match(page, /for \(const r of lost\.reveals \? \[\] : data\.numbers\.reveals\)/);
  } finally { globalThis.fetch = realFetch; fault = null; }
});

// ─── 6: the meeting as it's held, each part its own ───
test('r16 6: the board’s settings not read: the meeting as it’s held is drawn, no quorum said (never a majority guessed), and a check-in still goes in', async () => {
  fakeFetch();
  try {
    const w = await world();
    const SETTINGS = (sql, a) => /FROM board_state WHERE key/.test(sql) && a[0] === 'settings';
    raw = await createD1({ bytes: w.bytes });
    const c = await route(`/api/board-portal?live=${w.next.id}`, SAM);
    assert.equal(c.status, 200);
    assert.equal(c.body.here.quorum, 3);
    assert.equal(c.body.unread, undefined);
    // (only the live view's own read of them: Sam's sign-in reads none)
    const r = await readWith(`/api/board-portal?live=${w.next.id}`, SAM, SETTINGS, w.bytes);
    assert.ok(r.failed.length);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.unread, { settings: true });
    assert.deepEqual([r.body.here.quorum, r.body.here.met], [0, null], 'no quorum, never one guessed');
    assert.deepEqual(r.body.sections.map((s) => s.id), c.body.sections.map((s) => s.id), 'the meeting whole');
    assert.deepEqual(r.body.prior, c.body.prior);
    // The founder presenting, the second read of the settings in the request failing (the tester's nth=1)
    let k = 0;
    const second = await readWith(`/api/board-portal?live=${w.next.id}`, FOUNDER, (sql, a) => SETTINGS(sql, a) && k++ === 1, w.bytes);
    assert.equal(second.status, 200, JSON.stringify(second.body));
    assert.deepEqual(second.body.unread, { settings: true });
    // A press with them not read (a check-in on the meeting's day): it goes in, and its answer says no quorum either
    const ci = await readWith('/api/board-portal', SAM, SETTINGS, w.bytes, { method: 'POST', body: JSON.stringify({ action: 'checkin', meetingId: w.today.id, how: 'present' }) });
    assert.equal(ci.status, 200, JSON.stringify(ci.body));
    assert.equal(ci.body.me?.how, 'present', 'checked in');
    assert.deepEqual([ci.body.unread, ci.body.here.quorum, ci.body.here.met], [{ settings: true }, 0, null]);
    // The screen and the page's live room say it where the quorum goes
    const screen = src('public/admin/board/screen.js');
    assert.match(screen, /: v\.unread\?\.settings \? html`<span class="bs-roll__q" role="status" data-unread="settings">\$\{unreadWords\('settings', 'quorum'\)\}<\/span>`/);
    assert.match(src('public/admin/board/portal.js'), /const quorumLost = v\.unread\?\.settings && !hereLost && !ended \?/);
    assert.equal(unread.unreadWords('settings', 'quorum'), 'The board’s settings couldn’t load just now, so the quorum isn’t said here.');
  } finally { globalThis.fetch = realFetch; fault = null; }
});

test('r16 6: the live view’s other parts, swept: who’s here, the last meeting and a past meeting’s list of meetings each marked and said, the rest drawn; the meeting itself is a look’s words', async () => {
  fakeFetch();
  try {
    const w = await world();
    raw = await createD1({ bytes: w.bytes });
    const c = await route(`/api/board-portal?live=${w.next.id}`, SAM);
    assert.equal(c.body.prior.length, 1, 'the last meeting, for its minutes and since');
    // Who's here and the votes
    const here = await readWith(`/api/board-portal?live=${w.next.id}`, SAM, (sql) => /FROM board_checkins|FROM board_votes/.test(sql), w.bytes);
    assert.equal(here.status, 200, JSON.stringify(here.body));
    assert.deepEqual(here.body.unread, { here: true });
    assert.equal(here.body.here.board, null, 'never “0 here”');
    assert.equal(here.body.here.met, null);
    assert.equal(here.body.me.how, '', 'never said checked in or not');
    // …but a press still reads them first (round 14): nothing changed, in words
    const ci = await readWith('/api/board-portal', SAM, (sql) => /SELECT slug, name, how, at FROM board_checkins/.test(sql), w.bytes, { method: 'POST', body: JSON.stringify({ action: 'checkin', meetingId: w.today.id, how: 'present' }) });
    assert.equal(ci.status, 503, JSON.stringify(ci.body));
    assert.match(ci.body.error, /nothing was changed/);
    // The last meeting
    const prior = await readWith(`/api/board-portal?live=${w.next.id}`, SAM, (sql, a) => /FROM board_meetings WHERE id = \?/.test(sql) && a[0] === w.last.id, w.bytes);
    assert.equal(prior.status, 200, JSON.stringify(prior.body));
    assert.deepEqual(prior.body.unread, { prior: true });
    assert.deepEqual(prior.body.prior, []);
    assert.deepEqual(prior.body.sections, c.body.sections);
    // The screen says each where it's drawn, and no press is offered from who's here not read
    const screen = src('public/admin/board/screen.js');
    assert.match(screen, /if \(v\.unread\?\.here\) return html`<div class="bs-roll"><span class="bs-quiet" role="status" data-unread="here">/);
    assert.match(screen, /: html`<p class="bs-quiet" role="status" data-unread="here">\$\{unreadWords\('here', 'vote'\)\}<\/p>`/);
    assert.match(screen, /const priorLost = item\.live === 'minutes' && v\.unread\?\.prior \?/);
    assert.match(screen, /\$\{priorLost \? html`<p class="bs-quiet" role="status" data-unread="prior">\$\{unreadWords\('prior', 'since'\)\}<\/p>` : null\}/);
    const page = src('public/admin/board/portal.js');
    assert.match(page, /\$\{v\.me\.canAct && !v\.me\.how && !ended && !hereLost \? html`<section class="bp-checkin"/);
    assert.match(page, /if \(!c\) \{\s+return html`<section class="bp-vote"/);
    // The meeting itself not read: a look's words, a 503
    const gone = await readWith(`/api/board-portal?live=${w.next.id}`, SAM, (sql, a) => /FROM board_meetings WHERE id = \?/.test(sql) && a[0] === w.next.id, w.bytes);
    assert.deepEqual([gone.status, gone.body.error], [503, 'The meeting couldn’t load just now. Reload in a moment.']);
    for (const p of ['here', 'prior']) assert.ok(unread.UNREAD_WORDS[p] && !/[–—]/.test(unread.UNREAD_WORDS[p]), p);
    for (const k of ['here:roll', 'here:vote', 'settings:quorum', 'prior:minutes', 'prior:since', 'reveals:next', 'scores:one']) assert.ok(unread.UNREAD_PLACE[k] && !/[–—]/.test(unread.UNREAD_PLACE[k]), k);
  } finally { globalThis.fetch = realFetch; fault = null; }
});

test('r16 6: a past meeting’s locked numbers whose meetings can’t be checked: the list of the meetings is its own part, the rest as locked', async () => {
  fakeFetch();
  try {
    const w = await world();
    raw = await createD1({ bytes: w.bytes });
    // A held meeting with numbers locked, listing the next meeting among those ahead (made up)
    const snap = { at: new Date().toISOString(), meetings: [{ id: w.next.id, name: 'Next', date: day(9), start: '08:00', shared: true }], thisYear: [], projects: null, reveals: [], unread: {} };
    const held = await board.saveMeeting(env.DB, cleanMeeting({ date: day(-5), start: '08:00', end: '10:00', shared: true, attendance: [], sections: [{ title: 'Calendar', items: [{ title: 'Board meetings ahead', live: 'meetings' }] }] }), { by: 'test' });
    await board.patchMeeting(env.DB, held.id, (cur) => ({ ...cur, snapshot: snap }));
    const bytes = raw._db.export();
    const r = await readWith(`/api/board-portal?live=${held.id}`, SAM, (sql) => /FROM board_meetings WHERE id IN \(/.test(sql), bytes);
    assert.ok(r.failed.length, 'the locked numbers’ meetings were read, and failed');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.snapshot.unread, { meetingDates: true });
    assert.deepEqual(r.body.snapshot.meetings, [], 'never a meeting the board may not see');
    assert.equal(unread.liveLost('meetings', r.body.snapshot), 'meetingDates', 'the item says so, by the one list');
  } finally { globalThis.fetch = realFetch; fault = null; }
});

// ─── 7: "Since we last met" says the minutes as they stand ───
test('r16 7: the screen’s line about the last meeting’s minutes goes by the item’s own rule: approved, up for approval, or not written yet', () => {
  const at = new Date().toISOString();
  const base = { id: 'm_prev0001', date: day(-60), start: '08:00', end: '10:00', shared: true, sections: [{ title: 'Reports', items: [{ title: 'Treasurer' }] }] };
  const approved = cleanMeeting({ ...base, minutes: 'approved', approvedOn: shared.MINUTES_SIGN_FROM, minutesFrom: { typed: true, name: 'Minutes typed on the board page', at } });
  const draft = cleanMeeting({ ...base, minutesFrom: { typed: true, name: 'Minutes typed on the board page', at } });
  const none = cleanMeeting(base);
  const name = 'Q3 2026 Board Meeting';
  assert.deepEqual([approved, draft, none].map(minutes.minutesState), ['approved', 'draft', 'none']);
  assert.equal(minutes.minutesStandLine(approved, name), 'The Q3 2026 Board Meeting’s minutes are approved.');
  assert.equal(minutes.minutesStandLine(draft, name), 'The Q3 2026 Board Meeting’s minutes are up for approval next.');
  assert.equal(minutes.minutesStandLine(none, name), 'The Q3 2026 Board Meeting’s minutes aren’t written yet.');
  assert.equal(minutes.minutesStandLine(null, name), '', 'no meeting to go by: nothing said of its minutes');
  for (const m of [approved, draft, none]) assert.ok(!/[–—]/.test(minutes.minutesStandLine(m, name)));
  // The screen says it of the page's own copy of that meeting, the one the item's chip goes by
  const screen = src('public/admin/board/screen.js');
  assert.match(screen, /\(prev && minutesStandLine\(meetings\.find\(\(x\) => x\.id === prev\.id\), prev\.name\)\) \|\| 'The agenda is next\.'/);
  assert.match(screen, /<\$\{SinceSlide\} v=\$\{v\} n=\$\{data\.numbers\} meeting=\$\{meeting\} meetings=\$\{data\.meetings\} \/>/);
  assert.ok(!/minutes are up for approval next/.test(screen), 'no line of its own');
  const page = src('public/admin/board/portal.js');
  assert.match(page, /\$\{aboutPrev \? \(minutesState\(aboutPrev\) === 'approved' \? html`<span class="bp-chip bp-chip--ok">/);
});
