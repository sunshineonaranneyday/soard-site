/**
 * Advisory Board QA round 28 (Nov 29 2026), the admin tester's findings, on the server:
 *   1, 3, 4  an email that didn't go is never said or counted as gone: Resend's own no (a 4xx, not 429) or email not set
 *      up, found at the press or at the heartbeat, is written down as didn't go with why, on Run it in the words the press
 *      uses, with Send it again once it can go; the ask is emailed only to those it went to (its card offers Email it to
 *      just the ones it didn't reach, never "already had this email" when someone didn't); What's gone out lists an email
 *      once, when it went
 *   2  an email is owed to a person, never to an address: a member whose email changed on People between the press and
 *      the send gets it at the address they have then; "not on the Advisory Board by then" only of someone who left
 *   5  email not set up is said as that for the sign-in email (a row, the group, Add), never "the email service refused"
 *   7  nothing is offered that can't be done: an ask that has closed isn't on the list to send again
 *   8  an answer from the ask's own email proves it arrived: never "may not have gone", never sent again
 *   9  Send it again whose write lands with its answer lost looks, and says what's true
 *  10  words: a title's own ? ends its sentence; the emails switch says what still goes when it's off; Add's refusal names
 *      the button its box shows
 * 6 and 7's page behaviour (Waiting on you, the toast's kind): scripts/test-advisory-round28.mjs. Every press swept:
 * tests/advisory-round28-sweeps.test.mjs. Made-up people only (the repo is public); Resend and Access are faked, nothing
 * leaves this machine.
 * Run: node --test tests/advisory-round28.test.mjs
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  world, press, runIt, appsPress, quietly, resend, mails, restoreFetch, MEMBERS, resendClear, WELCOME, LEAD, signInKnows, memberPress, memberMakes,
  welcomeState, refuse, once, refuseClear, beat, beats, MIN, DAY, outboxRows, faulty, setEmail, after as afterStatement, noKey, setUp, lists, linkIn, pressLink, goneOut,
} from './lib/advisory-r28-world.mjs';

after(restoreFetch);

const [ONA, REX] = MEMBERS;
const ASK = /^This month’s ask: /;
const UPDATE = /^(An update on |Your fundraiser: )/;
const NEW = 'rex.newqa@example.org';
const fresh = async (opts) => { resendClear(); refuseClear(); return world(opts); };
const putAsk = async (env, id, title = 'Do you know a roofer?') => {
  assert.equal((await press(env, { action: 'save-ask', ask: { id, title, body: 'Can you share this?', link: '' } })).status, 200);
  return id;
};
const askRow = async (env, id, m) => (await outboxRows(env.DB)).find((r) => r.kind === 'ask' && r.ref === id && JSON.parse(r.msg).slug === m.slug);
const mailApi = () => import('../functions/api/_advisory-mail.js');
const words = () => import('../public/admin/advisory-words.js');

// ─── 1: refused, or email not set up, after the press: written down, and on Run it ─────

test('1: the ask owed after a 502, then Resend refusing Rex at the heartbeat: on Run it in the press’s words, the card offering Email it to Rex, What’s gone out never counting him', async () => {
  const env = await fresh();
  const id = await putAsk(env, 'ask_qqowedrefq');
  once.set(REX.email, 502);
  const r = await press(env, { action: 'send-ask', id, emailsOk: true });
  assert.equal(r.said, 'The ask is out. It went to 1 Advisory Board member; the other 1 gets it in a few minutes.');
  refuse.set(REX.email, 422);
  for (const ahead of [3 * MIN, 11 * MIN, 2 * DAY]) await beat(env, ahead);
  assert.equal(mails(REX.email, ASK), 0);
  const { unsent, unsure, g } = await lists(env);
  assert.deepEqual(unsure, []);
  assert.deepEqual(unsent.map((u) => [u.kind, u.ref, u.why, u.said, u.canGo]), [['ask', id, 'refused', 'The email service refused the email to Rex, so it didn’t go. Check their email on People.', true]], 'on Run it, in the press’s words');
  const card = g.asks.find((a) => a.id === id);
  assert.deepEqual([card.mailed, card.emailTo], [false, ['Rex']], 'the card: Email it, to Rex');
  assert.deepEqual(g.mail.filter((l) => l.kind === 'ask' && l.id === id).map((l) => l.sent), [1], 'What’s gone out: Ona’s, never Rex’s');
  refuse.clear();
  await setEmail(env, REX.slug, NEW);
  const e = await press(env, { action: 'email-ask', id });
  assert.deepEqual([e.status, e.said], [200, 'Emailed to 1 Advisory Board member.']);
  assert.deepEqual([mails(ONA.email, ASK), mails(REX.email, ASK), mails(NEW, ASK)], [1, 0, 1], 'to just Rex, at the address he has now');
  assert.deepEqual((await lists(env)).unsent, []);
});

test('1: an introduction’s update owed after a 502, then the site’s email not set up at the heartbeat: on Run it with why, Send it again only once it’s set up, then it goes once', async () => {
  const env = await fresh();
  const intro = await memberMakes(env, REX, 'intro');
  once.set(REX.email, 502);
  const r = await press(env, { action: 'intro-status', id: intro.id, status: 'talking', note: '' });
  assert.equal(r.said, 'Rex’s email goes in a few minutes.');
  noKey(env);
  for (const ahead of [3 * MIN, 11 * MIN, 2 * DAY]) await beat(env, ahead);
  const l1 = (await lists(env)).unsent;
  assert.deepEqual(l1.map((u) => [u.kind, u.key, u.why, u.said, u.canGo]), [['update', `update:intro:${intro.id}`, 'setup', 'The site’s email isn’t set up, so the email to Rex didn’t go.', false]]);
  setUp(env);
  const [l2] = (await lists(env)).unsent;
  assert.deepEqual([l2.said, l2.canGo], ['The site’s email wasn’t set up, so the email to Rex didn’t go.', true], 'once it is set up: Send it again');
  const a = await press(env, { action: 'send-again', keys: l2.keys });
  assert.deepEqual([a.status, a.said, a.sent], [200, 'Sent to Rex.', 1]);
  await beats(env);
  assert.equal(mails(REX.email, UPDATE), 1, 'once');
  assert.deepEqual((await lists(env)).unsent, []);
});

test('1: the notice to whoever runs the group owed after a 502, then refused at the heartbeat: on Run it, never only a count', async () => {
  const env = await fresh();
  once.set(LEAD, 502);
  assert.equal((await memberPress(env, REX, { action: 'intro', name: 'Pat Introqa', company: 'Testco', email: '', how: 'A neighbor', help: ['donor'] })).status, 200);
  refuse.set(LEAD, 422);
  const b = await beat(env, 3 * MIN);
  assert.equal(b.owed.refused, 1);
  const { unsent } = await lists(env);
  assert.deepEqual(unsent.map((u) => [u.kind, u.why, u.said, u.canGo]), [['notice', 'refused', 'The email service refused the email to whoever runs the group, so it didn’t go. Check their email on People.', true]]);
  assert.ok(!(await goneOut(env)).some((w) => /notice to whoever runs the group/i.test(w)), 'What’s gone out never lists it');
});

for (const then of ['refuse', 'nokey']) {
  test(`1: a welcome owed after a 502 (Add), then ${then === 'refuse' ? 'Resend refusing her' : 'the site’s email not set up'} at the heartbeat: her row says it didn’t go, and why; What’s gone out lists no welcome`, async () => {
    const env = await fresh();
    await signInKnows(env);
    once.set(ONA.email, 502);
    const w = await quietly(async () => (await mailApi()).welcomeOnJoin(env, ONA.slug, { by: 'quinn' }));
    assert.deepEqual(w, { waiting: true, why: 'owed' });
    if (then === 'refuse') refuse.set(ONA.email, 422); else noKey(env);
    await beat(env, 3 * MIN);
    await beat(env, 11 * MIN);
    assert.equal(mails(ONA.email, WELCOME), 0);
    const g = await runIt(env);
    const row = g.advisors.find((a) => a.slug === ONA.slug).welcome;
    assert.deepEqual(row.notSent && [row.notSent.why, row.notSent.canGo], then === 'refuse' ? ['refused', true] : ['setup', false]);
    assert.equal((await welcomeState(env.DB)).waiting[ONA.slug], undefined, 'never sent by itself');
    assert.ok(!g.mail.some((l) => l.kind === 'welcome'), 'What’s gone out lists no welcome');
    if (then === 'nokey') setUp(env);
    refuse.clear();
    // (her row's press, after the heartbeat's moment)
    assert.equal((await (await mailApi()).sendWelcomeTo(env, ONA.slug, { now: Date.now() + 12 * MIN })).sent, 1, 'her row’s press sends it');
    assert.equal((await runIt(env)).advisors.find((a) => a.slug === ONA.slug).welcome.notSent, undefined, 'and her row says it went');
  });
}

// ─── 2: owed to a person, never to an address ───────────────────────

test('2: the ask owed after a 502, Rex’s email changed on People, then the heartbeat: it goes to him at his new address, its link his', async () => {
  const env = await fresh();
  const id = await putAsk(env, 'ask_qqmovedqaa');
  once.set(REX.email, 502);
  await press(env, { action: 'send-ask', id, emailsOk: true });
  await setEmail(env, REX.slug, NEW);
  for (const ahead of [3 * MIN, 11 * MIN, 2 * DAY]) await beat(env, ahead);
  assert.deepEqual([mails(REX.email, ASK), mails(NEW, ASK)], [0, 1]);
  const row = await askRow(env, id, REX);
  assert.deepEqual([row.outcome, row.email], ['sent', NEW]);
  assert.equal((await pressLink(env, linkIn(NEW), 'yes')).status, 200);
  assert.equal((await env.DB.prepare('SELECT slug FROM advisory_answers WHERE ask_id = ?').bind(id).first()).slug, REX.slug, 'his link: his answer');
});

test('2: Rex’s email changed on People in the middle of "Put it out and email": the press says it went to both, and his went to his new address', async () => {
  const env = await fresh();
  const id = await putAsk(env, 'ask_qqmidqaaaa');
  const DB = afterStatement(env.DB, (sql) => /^\[batch\][\s\S]*INSERT INTO advisory_outbox/.test(sql), () => setEmail(env, REX.slug, NEW));
  const r = await press({ ...env, DB }, { action: 'send-ask', id, emailsOk: true });
  assert.deepEqual([r.status, r.said], [200, 'It’s out, and emailed to 2 Advisory Board members.']);
  assert.deepEqual([mails(ONA.email, ASK), mails(REX.email, ASK), mails(NEW, ASK)], [1, 0, 1]);
});

for (const how of ['mid-press', 'owed']) {
  test(`2: an introduction’s update, Rex’s email changed on People ${how === 'mid-press' ? 'in the middle of the press' : 'after a 502 left it owed'}: it goes to his new address`, async () => {
    const env = await fresh();
    const intro = await memberMakes(env, REX, 'intro');
    let r;
    if (how === 'mid-press') {
      const DB = afterStatement(env.DB, (sql) => /^\[batch\][\s\S]*advisory_outbox/.test(sql), () => setEmail(env, REX.slug, NEW));
      r = await press({ ...env, DB }, { action: 'intro-status', id: intro.id, status: 'talking', note: 'We called them.' });
      assert.equal(r.said, 'Rex was emailed.');
    } else {
      once.set(REX.email, 502);
      r = await press(env, { action: 'intro-status', id: intro.id, status: 'talking', note: 'We called them.' });
      assert.equal(r.said, 'Rex’s email goes in a few minutes.');
      await setEmail(env, REX.slug, NEW);
    }
    await beats(env);
    assert.deepEqual([mails(REX.email, UPDATE), mails(NEW, UPDATE)], [0, 1]);
  });
}

test('2: a member who really left before the heartbeat is "not on the Advisory Board by then", and isn’t offered to send again', async () => {
  const env = await fresh();
  const id = await putAsk(env, 'ask_qqleftqaaa');
  once.set(REX.email, 502);
  await press(env, { action: 'send-ask', id, emailsOk: true });
  await env.DB.prepare("UPDATE team SET data = json_set(data, '$.status', 'alumni') WHERE slug = ?").bind(REX.slug).run();
  await beat(env, 3 * MIN);
  assert.equal((await askRow(env, id, REX)).outcome, 'skipped:left');
  assert.deepEqual((await lists(env)).unsent, []);
});

// ─── 3: the ask emailed only to those it went to ────────────────────

test('3: the ask refused for Rex at the press, his email fixed on People: the card offers Email it to Rex, and it goes to just him, never "already had this email"', async () => {
  const env = await fresh();
  const id = await putAsk(env, 'ask_qqfixqaaaa');
  refuse.set(REX.email, 422);
  const r = await press(env, { action: 'send-ask', id, emailsOk: true });
  assert.equal(r.said, 'It’s out, and emailed to 1 Advisory Board member. The email service refused the email to Rex, so it didn’t go. Check their email on People.');
  // (Email it before it’s fixed: refused again, said so, nobody emailed twice)
  const e0 = await press(env, { action: 'email-ask', id });
  assert.equal(e0.said, 'Nothing went out. The email service refused the email to Rex, so it didn’t go. Check their email on People.');
  refuse.clear();
  await setEmail(env, REX.slug, NEW);
  await beat(env, 3 * MIN);
  const card = (await runIt(env)).asks.find((a) => a.id === id);
  assert.deepEqual([card.mailed, card.emailTo], [false, ['Rex']]);
  const e = await press(env, { action: 'email-ask', id });
  assert.deepEqual([e.status, e.said], [200, 'Emailed to 1 Advisory Board member.']);
  assert.deepEqual([mails(ONA.email, ASK), mails(NEW, ASK)], [1, 1]);
  const e2 = await press(env, { action: 'email-ask', id });
  assert.equal(e2.said, 'The Advisory Board already had this email.', 'now they all have');
  assert.equal((await runIt(env)).asks.find((a) => a.id === id).mailed, true);
});

test('3: the ask put out with the site’s email not set up, then set up: the card offers Email it to both, and each gets it once', async () => {
  const env = noKey(await fresh());
  const id = await putAsk(env, 'ask_qqnokeyqaa');
  const r = await press(env, { action: 'send-ask', id, emailsOk: true });
  assert.equal(r.said, 'It’s on the page, but its email didn’t go. The site’s email isn’t set up, so the email to Ona and Rex didn’t go.');
  const before = await runIt(env);
  assert.equal(before.asks.find((a) => a.id === id).mailed, true, 'nothing offered that would only be refused again');
  assert.deepEqual(before.unsent.map((u) => [u.names, u.said, u.canGo]), [[['Ona', 'Rex'], 'The site’s email isn’t set up, so the email to Ona and Rex didn’t go.', false]]);
  setUp(env);
  const card = (await runIt(env)).asks.find((a) => a.id === id);
  assert.deepEqual([card.mailed, card.emailTo], [false, ['Ona', 'Rex']]);
  const e = await press(env, { action: 'email-ask', id });
  assert.deepEqual([e.status, e.said], [200, 'Emailed to 2 Advisory Board members.']);
  await beats(env);
  assert.deepEqual([mails(ONA.email, ASK), mails(REX.email, ASK)], [1, 1]);
});

// ─── 4: What's gone out lists an email once, when it went ────────────

test('4: sign-in emails and notices that didn’t go are never listed in What’s gone out', async () => {
  const env = await fresh();
  await signInKnows(env);
  refuse.set(REX.email, 422);
  assert.equal((await press(env, { action: 'send-welcome-to', slug: REX.slug })).refused, 1);
  noKey(env);
  const g = await press(env, { action: 'send-welcome', slugs: [ONA.slug] });
  assert.equal(g.refused, 1);
  await memberPress(env, ONA, { action: 'intro', name: 'Pat Introqa', company: 'Testco', email: '', how: 'A neighbor', help: ['donor'] });
  const lines = await goneOut(env);
  assert.deepEqual(lines.filter((w) => /page is ready|notice to whoever/i.test(w)), [], lines.join(' | '));
});

test('4: a welcome owed at Add (a 502) and sent by the heartbeat is one line; an ask’s line at its press counts only what went', async () => {
  const env = await fresh();
  await signInKnows(env);
  once.set(ONA.email, 502);
  await quietly(async () => (await mailApi()).welcomeOnJoin(env, ONA.slug, { by: 'quinn' }));
  await beats(env);
  assert.equal(mails(ONA.email, WELCOME), 1);
  assert.deepEqual((await goneOut(env)).filter((w) => /page is ready/.test(w)), ['Your page is ready, to Ona Askqa']);
  const id = await putAsk(env, 'ask_qqlogqaaaa');
  once.set(REX.email, 502);
  await press(env, { action: 'send-ask', id, emailsOk: true });
  assert.deepEqual((await runIt(env)).mail.filter((l) => l.kind === 'ask' && l.id === id).map((l) => [l.sent, l.owed]), [[1, 1]], 'Ona’s went; Rex’s is listed when it goes');
});

// ─── 5: email not set up, said as that, for the sign-in email ────────

test('5: the site’s email not set up: a row’s sign-in email, the group’s and Add’s welcome each say so, never "the email service refused", and nothing to press', async () => {
  const env = noKey(await fresh());
  await signInKnows(env);
  const row = await press(env, { action: 'send-welcome-to', slug: REX.slug });
  assert.deepEqual([row.refused, row.setup], [1, true]);
  const group = await press(env, { action: 'send-welcome', slugs: [ONA.slug, REX.slug] });
  assert.equal(group.said, 'Nothing went out. The site’s email isn’t set up, so the sign-in emails to Ona and Rex didn’t go.');
  const env2 = noKey(await fresh());
  await signInKnows(env2);
  const add = await (await mailApi()).welcomeOnJoin(env2, ONA.slug, { by: 'quinn' });
  assert.deepEqual(add, { refused: true, setup: true });
  const { signInNotSent, ADD_REFUSED_THEN } = await words();
  assert.equal(signInNotSent({ names: ['Rex Askqa'], setup: row.setup }), 'The site’s email isn’t set up, so Rex Askqa’s sign-in email didn’t go.');
  assert.equal(signInNotSent({ their: true, setup: add.setup, then: ADD_REFUSED_THEN }), 'The site’s email isn’t set up, so their sign-in email didn’t go.', 'Add: no button to press that would be refused again');
  const g = await runIt(env);
  assert.deepEqual(g.advisors.find((a) => a.slug === REX.slug).welcome.notSent && [g.advisors.find((a) => a.slug === REX.slug).welcome.notSent.why, g.mailReady], ['setup', false], 'his row: why, and no Send until it’s set up');
});

// ─── 7: nothing offered that can't be done ──────────────────────────

test('7: an ask whose email to Rex may not have gone, then closed: it’s off the list to send again, and an old tab’s Send it again sends nothing', async () => {
  const env = await fresh();
  const id = await putAsk(env, 'ask_qqclosedqa');
  once.set(REX.email, 'lose');
  await quietly(() => press(env, { action: 'send-ask', id, emailsOk: true }));
  await beat(env, 2 * DAY);
  const key = (await askRow(env, id, REX)).key;
  assert.deepEqual((await lists(env)).unsure.map((u) => u.key), [key]);
  await press(env, { action: 'close-ask', id });
  assert.deepEqual((await lists(env)).unsure, [], 'a closed ask: nothing to send again');
  const a = await press(env, { action: 'send-again', key });
  assert.equal(a.gone, true);
  assert.equal(mails(REX.email, ASK), 1, 'only the one that may have gone');
});

// ─── 8: an answer from the email itself proves it arrived ────────────

for (const when of ['before', 'after']) {
  test(`8: Rex answers from the ask’s own email ${when === 'before' ? 'before' : 'after'} the heartbeat would call it "may not have gone": it’s had, never offered to send again`, async () => {
    const env = await fresh();
    const id = await putAsk(env, `ask_qqarrived${when === 'before' ? 'b' : 'a'}q`);
    once.set(REX.email, 'lose');
    await quietly(() => press(env, { action: 'send-ask', id, emailsOk: true }));
    const t = linkIn(REX.email);
    assert.ok(t, 'his email came, with its link');
    if (when === 'after') {
      await beat(env, 2 * DAY);
      assert.equal((await askRow(env, id, REX)).outcome, 'unsure');
    }
    assert.equal((await pressLink(env, t, 'yes')).status, 200);
    await beat(env, 3 * DAY);
    const row = await askRow(env, id, REX);
    assert.deepEqual([row.outcome, !!row.sent_at], ['sent', true]);
    assert.deepEqual((await lists(env)).unsure, []);
    assert.equal(mails(REX.email, ASK), 1, 'one copy');
  });
}

// ─── 9: Send it again whose write lands with its answer lost ─────────

async function unsureWorld(id) {
  const env = await fresh();
  await putAsk(env, id);
  once.set(REX.email, 'lose');
  await quietly(() => press(env, { action: 'send-ask', id, emailsOk: true }));
  await beat(env, 2 * DAY);
  return { env, key: (await askRow(env, id, REX)).key };
}
const AGAIN_WRITE = /SET idem = \?, outcome = NULL/;
test('9: Send it again, its write landing and its answer lost: looked at, and it goes ("Sent to Rex."), never "That didn’t go through"', async () => {
  const { env, key } = await unsureWorld('ask_qqlostwrqa');
  let n = 0;
  const f = faulty(env.DB, (sql) => (AGAIN_WRITE.test(sql) && !n++ ? 'after' : null));
  const r = await quietly(() => press({ ...env, DB: f.DB }, { action: 'send-again', key }));
  assert.deepEqual([r.status, r.said], [200, 'Sent to Rex.']);
  await beats(env, { from: 2 * DAY });
  assert.equal(mails(REX.email, ASK), 2, 'the one that may have gone, and the one sent again: never a third');
});

test('9: Send it again whose write never ran: 503, nothing was sent, and the line is still there; whose look fails too: 503, can’t tell yet, and it goes by itself', async () => {
  const { env, key } = await unsureWorld('ask_qqnowriteq');
  const f = faulty(env.DB, (sql) => (AGAIN_WRITE.test(sql) ? 'before' : null));
  const r = await quietly(() => press({ ...env, DB: f.DB }, { action: 'send-again', key }));
  assert.deepEqual([r.status, r.error], [503, 'The site’s database didn’t answer just now, so nothing was sent. Please try again in a moment.']);
  assert.deepEqual((await lists(env)).unsure.map((u) => u.key), [key]);
  let n = 0;
  const f2 = faulty(env.DB, (sql) => (AGAIN_WRITE.test(sql) && !n++ ? 'after' : /^SELECT key, idem FROM advisory_outbox WHERE key IN/.test(sql) ? 'before' : null));
  const r2 = await quietly(() => press({ ...env, DB: f2.DB }, { action: 'send-again', key }));
  assert.equal(r2.status, 503);
  assert.match(r2.error, /can’t tell yet whether it’s on its way\. If it is, it goes by itself in a few minutes/);
  await beat(env, 2 * DAY + 3 * MIN);
  assert.equal(mails(REX.email, ASK), 2, 'it went by itself, once');
});

// ─── 10: words ──────────────────────────────────────────────────────

test('10a: a title that ends in its own ? ends its sentence once, in What’s gone out and in the notice of a fundraiser', async () => {
  const env = await fresh();
  const id = await putAsk(env, 'ask_qqmarkqaaa', 'Do you know a roofer?');
  refuse.set(REX.email, 422);
  await press(env, { action: 'send-ask', id, emailsOk: true });
  assert.equal((await runIt(env)).mail.find((l) => l.id === id).what, 'This month’s ask: Do you know a roofer? Not sent to Rex Askqa (the email service refused it).');
  const { leadNotice } = await mailApi();
  assert.equal(leadNotice('host', { name: 'Ona Askqa', hosted: { title: 'A dinner at my place?' }, ref: 'h1' }).msg.line, 'Ona Askqa asked to host: A dinner at my place? It needs a yes or a not now.');
  assert.equal(leadNotice('intro', { name: 'Ona Askqa', intro: { name: 'Pat Introqa', company: 'Testco Inc.' }, ref: 'i1' }).msg.line, 'Ona Askqa introduced Pat Introqa at Testco Inc.');
});

test('10b: the emails switch says what still goes while it’s off: a sign-in email from someone’s row, and Send it again', () => {
  const page = readFileSync(new URL('../public/admin/advisory-admin.js', import.meta.url), 'utf8');
  const sub = /label="Email the Advisory Board" sub="([^"]+)"/.exec(page)?.[1] || '';
  assert.match(sub, /Off, it all stays on the page, except what someone sends by hand: a sign-in email sent from someone’s row under The Advisory Board, and Send it again on an email that didn’t go or may not have gone\.$/);
});

test('10c: Add refused because its box is out of date names the button the box shows: Link them, or the two choices', async () => {
  const env = await fresh();
  const { ensureAdvisorySchema } = await import('../functions/api/_advisory-applications.js');
  const { addPlan } = await import('../functions/api/_advisory-add.js');
  await ensureAdvisorySchema(env.DB);
  await signInKnows(env);
  const at = new Date().toISOString();
  // (the same person, by her email: Link them; someone with Rex's name and another email: The same person or A different person)
  await env.DB.prepare("INSERT INTO advisory_applications (id, source, name, email, answers, status, created_at, updated_at) VALUES ('adv-r28addqa-001', 'site', 'Ona Askqa', ?, '{}', 'new', ?, ?)").bind(ONA.email, at, at).run();
  await env.DB.prepare("INSERT INTO advisory_applications (id, source, name, email, answers, status, created_at, updated_at) VALUES ('adv-r28addqa-002', 'site', 'Rex Askqa', 'rex.other@example.org', '{}', 'new', ?, ?)").bind(at, at).run();
  const p1 = await addPlan(env, 'adv-r28addqa-001');
  const p2 = await addPlan(env, 'adv-r28addqa-002');
  assert.deepEqual([p1.kind, p2.kind], ['same', 'choose']);
  assert.equal((await press(env, { action: 'send-welcome-to', slug: ONA.slug })).sent, 1);
  assert.equal((await press(env, { action: 'send-welcome-to', slug: REX.slug })).sent, 1);
  const r1 = await quietly(() => appsPress(env, { add: { id: 'adv-r28addqa-001', as: 'same', seen: p1.key } }));
  assert.equal(r1.error, 'Ona Askqa was sent their sign-in email from Run it a moment ago. Read it again and press Link them.');
  const r2 = await quietly(() => appsPress(env, { add: { id: 'adv-r28addqa-002', as: 'same', seen: p2.key } }));
  assert.equal(r2.error, 'Rex Askqa was sent their sign-in email from Run it a moment ago. Read it again and press The same person or A different person.');
  const { ADD_BUTTONS } = await words();
  const page = readFileSync(new URL('../public/admin/advisory-applications.js', import.meta.url), 'utf8');
  assert.ok(ADD_BUTTONS.same === 'Link them' && /busy \? B\.linking : B\.same/.test(page), 'the box draws its button from the same words');
});
