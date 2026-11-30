/**
 * Advisory Board QA round 28: every press this round touches, swept. After a clean control run, the database fails at
 * each of the press's statements in turn: once before it runs (nothing of it lands), and, for each write, once after it
 * runs (it landed, its answer lost). Then the press runs with Resend answering 502, 429 or its own 422 for one person
 * (the 422 every time it's asked), or taking the email and the answer being lost; with the site's email not set up; and
 * with the person's email changed on People between the press's write and its send. At every point the answer's words
 * match what the database and the fake email service show; pressed again as the words say, then the heartbeat 3 minutes,
 * 11 minutes, 2 days and 3 days on (Resend forgetting its keys after the first day): nobody gets an email twice, each
 * goes to the address its person has, and nothing owed is lost silently (it went once; or it may not have gone, or didn't
 * go, and is on Run it with why, and Send it again, once it can go, sends it once).
 * The presses: the monthly ask put out and emailed, Email it, Email it again to those it didn't reach, an introduction's
 * and a fundraiser's status, a member's introduction (its notice to whoever runs the group), a member's sign-in email from
 * their row, Add's welcome, Send it again, and the heartbeat at 3 minutes, 11 minutes, 2 days and 3 days.
 * Made-up people only (the repo is public); nothing leaves this machine.
 * Run: node --test tests/advisory-round28-sweeps.test.mjs
 */
import { test, after as afterAll } from 'node:test';
import assert from 'node:assert/strict';
import {
  world, press, runIt, faulty, isWrite, quietly, resend, mails, restoreFetch, MEMBERS, resendClear, WELCOME, LEAD, signInKnows,
  memberPress, memberMakes, refuse, once, refuseClear, forget, beat, beats, MIN, DAY, outboxRows, emailsSet, setEmail, after, owesMail, noKey, setUp, lists,
} from './lib/advisory-r28-world.mjs';

afterAll(restoreFetch);

const [ONA, REX] = MEMBERS;
const ASK = /^This month’s ask: /;
const UPDATE = /^(An update on |Your fundraiser: )/;
const INTRO_NOTICE = /made an introduction$/;
const NEW = 'rex.movedqa@example.org';
const FIXED = 'rex.fixedqa@example.org';
const MODES = [502, 429, 422, 'lose', 'nokey', 'email'];
const NOT_SENT = /nothing was (sent|changed)|isn’t out and nothing was sent|can’t tell yet|couldn’t check/;
// (a welcome's claim, the write that makes it owed: its waiting entry with its key)
const CLAIM = (sql) => /^UPDATE board_state SET data = json_set\(/.test(sql) && /"waiting"/.test(sql) && /sending/.test(sql) === false && /reveal_board_emails/.test(sql);

/**
 * `go(env, w)` on a fresh world (`setup`) with each statement failing in turn, then with each of `modes`. target: the
 * person whose email the mode is about ({ slug, email }); between: the statement after which their email changes ('email')
 */
async function sweep({ setup, go, check, target, modes = MODES, between = owesMail }) {
  const c = await setup();
  const f0 = faulty(c.env.DB);
  const r0 = await quietly(() => go({ ...c.env, DB: f0.DB }, c));
  assert.equal(r0.status, 200, `the control press: ${r0.error}`);
  const trace = f0.state.trace;
  const points = [];
  for (let k = 1; k <= trace.length; k++) {
    points.push({ k, how: 'before' });
    if (isWrite(trace[k - 1])) points.push({ k, how: 'after' });
  }
  const bad = [];
  let hit = 0;
  for (const p of points) {
    const w = await setup();
    const f = faulty(w.env.DB, (sql, n) => (n === p.k ? p.how : null));
    const r1 = await quietly(() => go({ ...w.env, DB: f.DB }, w));
    if (!f.state.hit.length) continue;
    hit += 1;
    const where = `#${p.k} ${p.how} "${f.state.hit[0].slice(0, 70)}"`;
    try { await check(w, r1, { mode: null, to: target.email, again: () => quietly(() => go(w.env, w)) }); } catch (e) { bad.push(`${where}: ${e.message.split('\n')[0]} (${r1.status} ${r1.error || r1.said || JSON.stringify(r1).slice(0, 80)})`); }
  }
  for (const mode of modes) {
    const w = await setup();
    let env = w.env;
    let to = target.email;
    if (mode === 422) refuse.set(target.email, 422);
    else if (mode === 'nokey') noKey(w.env);
    else if (mode === 'email') { to = NEW; env = { ...w.env, DB: after(w.env.DB, between, () => setEmail(w.env, target.slug, NEW)) }; }
    else once.set(target.email, mode);
    const r1 = await quietly(() => go(env, w));
    hit += 1;
    try { await check(w, r1, { mode, to, again: () => quietly(() => go(w.env, w)) }); } catch (e) { bad.push(`${mode}: ${e.message.split('\n')[0]} (${r1.status} ${r1.error || r1.said || JSON.stringify(r1).slice(0, 80)})`); }
  }
  return { points: points.length + modes.length, hit, bad };
}
const report = (name, r) => {
  console.log(`[sweep] ${name}: ${r.hit} points hit (${r.points} run), ${r.bad.length} BAD${r.bad.length ? `:\n  ${r.bad.join('\n  ')}` : ''}`);
  assert.deepEqual(r.bad, [], `${r.bad.length} of ${r.hit} points`);
};
const mailState = async (DB) => (await import('../functions/api/_board-roles.js')).readState(DB, 'advisory-mail');
/**
 * Nothing owed left, and every email that may not have gone, or didn't go, on Run it: the outbox's on its lists, with
 * why; a welcome's on their row (never lost silently)
 */
async function nothingLost(env, { now = Date.now() } = {}) {
  const mail = await import('../functions/api/_advisory-mail.js');
  // (one an earlier try of which may have reached Resend stays owed while the site's email isn't set up: whether it went
  // can't be told until it is. Every other is sent, or on Run it)
  const ready = !!env.RESEND_API_KEY;
  const rows = await outboxRows(env.DB);
  assert.deepEqual(rows.filter((r) => !r.sent_at && !r.outcome && (ready || !r.lost_at)).map((r) => r.key), [], 'nothing left owed');
  const { unsure, unsent, g } = await lists(env);
  assert.deepEqual(unsure.map((u) => u.key).sort(), rows.filter((r) => r.outcome === 'unsure').map((r) => r.key).sort(), 'each one that may not have gone is on Run it');
  const didnt = rows.filter((r) => !r.sent_at && (r.outcome === 'refused' || (/^skipped:/.test(r.outcome || '') && !['skipped:left', 'skipped:closed'].includes(r.outcome))));
  assert.deepEqual(unsent.flatMap((u) => u.keys).sort(), didnt.map((r) => r.key).sort(), 'each one that didn’t go is on Run it, with why');
  const log = await mailState(env.DB);
  // (a welcome still written down as waiting is one that may not have gone, on their row, as of `now`: never one left owed)
  const owedWelcomes = Object.keys(log.waiting || {}).filter((slug) => {
    const a = g.advisors.find((x) => x.slug === slug);
    if (!a || (!ready && log.waiting[slug]?.lost)) return false;
    return !mail.welcomeOf(log.welcomed?.[slug], a.email, now, log.waiting[slug], true).unsure;
  });
  assert.deepEqual(owedWelcomes, [], 'no welcome left owed');
  for (const slug of Object.keys(log.unsent || {})) {
    const a = g.advisors.find((x) => x.slug === slug);
    if (a && !a.welcome.at) assert.ok(a.welcome.notSent || a.welcome.unsure, `${slug}'s welcome that didn't go is on their row`);
  }
}
/**
 * Send it again on every line on Run it that didn't go (the site's email set up again, Resend taking it), then the
 * heartbeat. (Those that may not have gone are swept on their own: Send it again's own sweep)
 */
async function sendAgainAll(env) {
  refuse.clear();
  setUp(env);
  const { unsent, g } = await lists(env);
  for (const u of unsent) {
    assert.ok(u.canGo, `${u.said}: Send it again once it can go`);
    assert.equal((await press(env, { action: 'send-again', keys: u.keys })).status, 200, 'Send it again');
  }
  for (const a of g.advisors) if (a.welcome?.notSent) await press(env, { action: 'send-welcome-to', slug: a.slug });
  await beats(env, { from: 4 * DAY });
}

// ─── The monthly ask, put out and emailed; Email it; Email it again ───

const ID = 'ask_qqsweepqaa';
const many = (n) => (n === 1 ? '1 Advisory Board member' : `${n} Advisory Board members`);
/** The ask's words as decided (round 26's, with rounds 27 and 28's refusals) */
const askSaid = ({ sent, owed, refused, setup }, out) => {
  const no = !refused.length ? '' : setup ? ` The site’s email isn’t set up, so the email to ${refused.join(' and ')} didn’t go.`
    : ` The email service refused the email${refused.length > 1 ? 's' : ''} to ${refused.join(' and ')}, so ${refused.length > 1 ? 'they' : 'it'} didn’t go. Check their email${refused.length > 1 ? 's' : ''} on People.`;
  if (!sent && !owed) return `${out ? 'It’s on the page, but its email didn’t go.' : 'Nothing went out.'}${no}`;
  if (!owed) return `${out ? 'It’s out, and emailed to' : 'Emailed to'} ${many(sent)}.${no}`;
  if (!sent) return `${out ? 'The ask is out. Its email goes to' : 'Its email goes to'} ${many(owed)} in a few minutes.${no}`;
  return `${out ? 'The ask is out. ' : ''}It went to ${many(sent)}; ${refused.length ? `${owed} more` : `the other ${owed}`} ${owed === 1 ? 'gets' : 'get'} it in a few minutes.${no}`;
};
/** members: who it's for here ({ m, at }: each member and the address they have once the press is done) */
const askCheck = (out, { members = () => MEMBERS, had = [] } = {}) => async (w, r1, { mode, to, again }) => {
  let r = r1;
  if (r.status !== 200) {
    assert.match(r.error || '', NOT_SENT, 'a failure in true words');
    r = await again();
    assert.equal(r.status, 200, 'pressed again, as the words say');
  }
  const list = members().map((m) => ({ m, at: m === REX || m.slug === REX.slug ? (mode === 'email' ? NEW : to) : m.email }));
  const now = list.map((x) => mails(x.at, ASK));
  assert.ok(now.every((n) => n <= 1), 'never twice');
  if (mode === 'email') assert.equal(mails(REX.email, ASK), 0, 'never to an address he left');
  const rows = (await outboxRows(w.env.DB)).filter((x) => x.kind === 'ask' && x.ref === ID && !had.includes(JSON.parse(x.msg).slug));
  const refusedRows = rows.filter((x) => x.outcome === 'refused');
  const refused = refusedRows.map((x) => JSON.parse(x.msg).name.split(' ')[0]);
  const setup = refusedRows.length > 0 && refusedRows.every((x) => JSON.parse(x.msg).refused?.why === 'setup');
  const lost = mode === 'lose' ? 1 : 0;
  const sent = now.filter((n) => n === 1).length - lost;
  if (r !== r1 || !/already had this email/.test(r.said)) assert.equal(r.said, askSaid({ sent, owed: list.length - sent - refused.length, refused, setup }, out), 'its words: what went, what goes in a few minutes, what didn’t go');
  await beats(w.env);
  const end = list.map((x) => mails(x.at, ASK));
  if (mode === 422) assert.deepEqual(end, list.map((x) => (x.m.slug === REX.slug ? 0 : 1)), 'Rex refused: never sent by itself');
  else if (mode === 'nokey') assert.deepEqual(end, list.map(() => 0), 'email not set up: nothing goes by itself');
  else assert.deepEqual(end, list.map(() => 1), 'once each in the end, never twice, never lost');
  await nothingLost(w.env);
  await sendAgainAll(w.env);
  assert.deepEqual(list.map((x) => mails(x.at, ASK)), list.map(() => 1), 'Send it again, once it can go: once each');
  await nothingLost(w.env);
};
const askSetup = async ({ emails = true } = {}) => {
  resendClear(); refuseClear();
  const env = await world({ emails });
  assert.equal((await press(env, { action: 'save-ask', ask: { id: ID, title: 'Do you know a roofer?', body: 'Can you share this?', link: '' } })).status, 200);
  return env;
};

test('sweep: the monthly ask put out and emailed to the Advisory Board', async () => {
  report('the ask put out and emailed', await sweep({
    target: REX,
    setup: async () => ({ env: await askSetup() }),
    go: (env) => press(env, { action: 'send-ask', id: ID, emailsOk: true }),
    check: askCheck(true),
  }));
});

test('sweep: Email it, for an ask that went out while emails were off', async () => {
  report('Email it', await sweep({
    target: REX,
    setup: async () => {
      const env = await askSetup({ emails: false });
      assert.equal((await press(env, { action: 'send-ask', id: ID })).status, 200);
      await emailsSet(env, true);
      return { env };
    },
    go: (env) => press(env, { action: 'email-ask', id: ID }),
    check: askCheck(false),
  }));
});

test('sweep: Email it again, to Rex alone, whose email the service refused and staff then fixed on People', async () => {
  report('Email it again, to those it didn’t reach', await sweep({
    target: { slug: REX.slug, email: FIXED },
    setup: async () => {
      const env = await askSetup();
      refuse.set(REX.email, 422);
      assert.match((await press(env, { action: 'send-ask', id: ID, emailsOk: true })).said, /refused the email to Rex/);
      refuse.clear();
      await setEmail(env, REX.slug, FIXED);
      return { env };
    },
    go: (env) => press(env, { action: 'email-ask', id: ID }),
    check: async (w, r1, ctx) => {
      // (Ona had it from the first press: never a second)
      let r = r1;
      if (r.status !== 200) { assert.match(r.error || '', NOT_SENT); r = await ctx.again(); assert.equal(r.status, 200); }
      assert.ok(!/already had this email/.test(r.said), `"${r.said}" said with Rex not having it`);
      const at = ctx.mode === 'email' ? NEW : ctx.to;
      const now = mails(at, ASK);
      if (/^Emailed to 1 /.test(r.said)) assert.equal(now, 1);
      else if (/goes to 1 Advisory Board member in a few minutes/.test(r.said)) assert.ok(now <= 1);
      else if (/refused the email to Rex|isn’t set up/.test(r.said)) assert.equal(now, 0);
      else assert.fail(`words that aren't what happened: "${r.said}"`);
      await beats(w.env);
      assert.equal(mails(ONA.email, ASK), 1, 'Ona: once');
      assert.equal(mails(at, ASK), ['nokey', 422].includes(ctx.mode) ? 0 : 1, 'Rex: once at the address he has, unless it can’t go');
      await nothingLost(w.env);
      await sendAgainAll(w.env);
      assert.deepEqual([mails(ONA.email, ASK), mails(at, ASK)], [1, 1]);
    },
  }));
});

// ─── An introduction's and a fundraiser's status ──────────────────────

for (const kind of ['intro', 'hosted']) {
  test(`sweep: ${kind === 'intro' ? 'an introduction' : 'a fundraiser request'}'s status, its update email to the member`, async () => {
    report(`the ${kind} status`, await sweep({
      target: REX,
      setup: async () => {
        resendClear(); refuseClear();
        const env = await world();
        const x = await memberMakes(env, REX, kind);
        return { env, id: x.id };
      },
      go: (env, w) => press(env, kind === 'intro' ? { action: 'intro-status', id: w.id, status: 'talking', note: 'We called them.' } : { action: 'hosted-status', id: w.id, status: 'not-now', note: 'Next year.' }),
      check: async (w, r1, { mode, to, again }) => {
        let r = r1;
        if (r.status !== 200) {
          assert.match(r.error || '', NOT_SENT, 'a failure in true words');
          if (!/can’t tell yet/.test(r.error)) assert.equal(mails(to, UPDATE), 0, `said "${r.error}", but it went`);
          r = await again();
          assert.equal(r.status, 200);
        }
        const n = mails(to, UPDATE);
        const row = (await outboxRows(w.env.DB)).find((x) => x.key === `update:${kind}:${w.id}`);
        if (r.said === 'Rex was emailed.') assert.equal(n, 1, 'said emailed: it went');
        else if (r.said === 'Rex’s email goes in a few minutes.') assert.ok(row && !row.sent_at && !row.outcome, 'said in a few minutes: it is owed');
        else if (r.said === 'The email service refused the email to Rex, so it didn’t go. Check their email on People.') assert.deepEqual([row?.outcome, JSON.parse(row.msg).refused?.why], ['refused', 'refused']);
        else if (r.said === 'The site’s email isn’t set up, so the email to Rex didn’t go.') assert.deepEqual([row?.outcome, JSON.parse(row.msg).refused?.why], ['refused', 'setup']);
        else if (r.said === '') assert.ok(r !== r1 && (n === 1 || row?.outcome === 'sent' || (row && !row.sent_at && !row.outcome)), 'pressed again with nothing new: the first press’s email went or is owed');
        else assert.fail(`words that aren't what happened: "${r.said}"`);
        assert.ok(n <= 1, 'never twice');
        if (mode === 'email') assert.equal(mails(REX.email, UPDATE), 0, 'never to the address he left');
        await beats(w.env);
        assert.equal(mails(to, UPDATE), [422, 'nokey'].includes(mode) ? 0 : 1, 'once in the end, unless it can’t go');
        await nothingLost(w.env);
        await sendAgainAll(w.env);
        assert.equal(mails(to, UPDATE), 1, 'Send it again, once it can go: once');
      },
    }));
  });
}

// ─── A member's introduction: its notice to whoever runs the group ────

test('sweep: a member\'s introduction, its notice to whoever runs the group', async () => {
  report('the introduction’s notice', await sweep({
    target: { slug: '', email: LEAD },
    modes: [502, 429, 422, 'lose', 'nokey'],
    setup: async () => { resendClear(); refuseClear(); return { env: await world() }; },
    go: (env) => memberPress(env, REX, { action: 'intro', name: 'Pat Introqa', company: 'Testco', email: '', how: 'A neighbor', help: ['donor'] }),
    check: async (w, r1, { mode, again }) => {
      if (r1.status !== 200) assert.equal((await again()).status, 200, 'pressed again');
      const told = () => resend.delivered.filter((m) => [m.to].flat().includes(LEAD) && INTRO_NOTICE.test(m.subject || '')).length;
      const intros = (await w.env.DB.prepare('SELECT COUNT(*) AS n FROM advisory_intros').first()).n;
      assert.ok(told() <= intros, 'never two for one');
      await beats(w.env);
      assert.equal(told(), [422, 'nokey'].includes(mode) ? 0 : intros, 'one for each, unless it can’t go');
      await nothingLost(w.env);
      await sendAgainAll(w.env);
      assert.equal(told(), intros, 'Send it again, once it can go: one for each');
    },
  }));
});

// ─── A member's sign-in email from their row; Add's welcome ───────────

const signInCheck = (kind) => async (w, r1, { mode, to, again }) => {
  const n = () => mails(to, WELCOME);
  const k = r1.welcome || r1;
  if (r1.status === 200 && k.sent) assert.equal(n(), 1, 'said sent: it went');
  else if (r1.status === 200 && (k.owed || k.waiting)) assert.ok(n() <= 1 && (await mailState(w.env.DB)).waiting?.[ONA.slug], 'said in a few minutes: it is owed');
  else if (r1.status === 200 && k.refused) {
    assert.equal(n(), 0, 'said refused: nothing went');
    assert.equal(!!k.setup, mode === 'nokey', 'said as the site’s email not set up only when it isn’t');
  } else if (r1.status === 200 && (k.notReady || k.changed || k.going || k.already)) assert.ok(n() <= 1);
  else if (r1.status === 200) assert.fail(`an answer that isn't what happened: ${JSON.stringify(k)}`);
  else {
    assert.match(r1.error || '', NOT_SENT);
    if (!/can’t tell yet/.test(r1.error)) assert.equal(n(), 0, 'said nothing was sent, but it went');
  }
  if (mode === 'email') assert.equal(mails(ONA.email, WELCOME), 0, 'never to the address she left');
  if (kind === 'row' && !(r1.status === 200 && (k.sent || k.refused || k.owed))) await again();
  await beats(w.env);
  assert.equal(n(), [422, 'nokey'].includes(mode) ? 0 : 1, 'once in the end, unless it can’t go');
  await nothingLost(w.env);
  await sendAgainAll(w.env);
  assert.equal(n(), 1, 'her row’s press, once it can go: once');
};
const ONA_TARGET = { slug: ONA.slug, email: ONA.email };

test('sweep: a member\'s sign-in email from their row', async () => {
  report('the row\'s sign-in email', await sweep({
    target: ONA_TARGET,
    between: CLAIM,
    setup: async () => { resendClear(); refuseClear(); const env = await world(); await signInKnows(env); return { env }; },
    go: (env) => press(env, { action: 'send-welcome-to', slug: ONA.slug }),
    check: signInCheck('row'),
  }));
});

test('sweep: Add\'s welcome (as Add sends it, once their sign-in knows them)', async () => {
  const mail = await import('../functions/api/_advisory-mail.js');
  report('Add\'s welcome', await sweep({
    target: ONA_TARGET,
    between: CLAIM,
    // (as Add leaves it: written down as waiting before the application is marked Joined, ./_advisory-add.js)
    setup: async () => { resendClear(); refuseClear(); const env = await world(); await signInKnows(env); await mail.queueWelcome(env.DB, ONA.slug, { by: 'quinn.founderqa@soardcharity.com', greet: 'Ona' }); return { env }; },
    // (as Add calls it: one that throws is a welcome waiting for the heartbeat, ./_advisory-add.js)
    go: async (env) => ({ status: 200, welcome: await mail.welcomeOnJoin(env, ONA.slug, { by: 'quinn.founderqa@soardcharity.com' }).catch(() => ({ waiting: true, why: 'send' })) }),
    check: signInCheck('add'),
  }));
});

// ─── Send it again ────────────────────────────────────────────────────

test('sweep: Send it again, on the ask’s email to Rex that may not have gone', async () => {
  report('Send it again', await sweep({
    target: REX,
    setup: async () => {
      const env = await askSetup();
      once.set(REX.email, 'lose');
      await quietly(() => press(env, { action: 'send-ask', id: ID, emailsOk: true }));
      forget();
      await beat(env, 2 * DAY);
      const key = (await outboxRows(env.DB)).find((x) => x.kind === 'ask' && JSON.parse(x.msg).slug === REX.slug).key;
      assert.equal((await lists(env)).unsure.length, 1);
      return { env, key };
    },
    go: (env, w) => press(env, { action: 'send-again', key: w.key }),
    check: async (w, r1, { mode, to, again }) => {
      // (one that may have gone: the email Resend took and whose answer was lost)
      const before = mode === 'email' ? 0 : 1;
      let r = r1;
      if (r.status !== 200) {
        assert.match(r.error || '', NOT_SENT, 'a failure in true words');
        if (!/can’t tell yet/.test(r.error)) { assert.equal(mails(to, ASK), before, 'said nothing was sent, but it went'); r = await again(); assert.equal(r.status, 200); }
      }
      const row = (await outboxRows(w.env.DB)).find((x) => x.key === w.key);
      if (r.status === 200) {
        if (r.said === 'Sent to Rex.') assert.equal(mails(to, ASK), before + 1, 'said sent: it went');
        else if (r.said === 'The email to Rex goes in a few minutes.') assert.ok(!row.sent_at && !row.outcome, 'said in a few minutes: owed');
        else if (r.said === 'The email service refused the email to Rex, so it didn’t go. Check their email on People.') assert.deepEqual([row.outcome, JSON.parse(row.msg).refused.why], ['refused', 'refused']);
        else if (r.said === 'The site’s email isn’t set up, so the email to Rex didn’t go.') assert.deepEqual([row.outcome, JSON.parse(row.msg).refused.why], ['refused', 'setup']);
        else if (r.gone) assert.ok(r !== r1 && (row.sent_at || !row.outcome), 'pressed again: the first one went or is owed');
        else assert.fail(`words that aren't what happened: "${r.said}"`);
      }
      if (mode === 'email') assert.equal(mails(REX.email, ASK), 1, 'never again to the address he left');
      await beats(w.env, { from: 2 * DAY });
      assert.equal(mails(to, ASK), [422, 'nokey'].includes(mode) ? before : before + 1, 'sent again once, unless it can’t go');
      await nothingLost(w.env);
      await sendAgainAll(w.env);
      assert.equal(mails(to, ASK), before + 1, 'once it can go: once');
    },
  }));
});

// ─── The heartbeat, 3 minutes, 11 minutes, 2 days and 3 days on ───────

for (const [label, ahead] of [['3 minutes', 3 * MIN], ['11 minutes', 11 * MIN], ['2 days', 2 * DAY], ['3 days', 3 * DAY]]) {
  test(`sweep: the heartbeat ${label} on, with an ask, an update and a notice owed after Resend's 502, and a welcome whose answer was lost`, async () => {
    report(`the heartbeat ${label} on`, await sweep({
      target: REX,
      modes: [502, 429, 422, 'lose', 'nokey', 'email'],
      setup: async () => {
        resendClear(); refuseClear();
        const env = await world();
        await signInKnows(env);
        await press(env, { action: 'save-ask', ask: { id: ID, title: 'Do you know a roofer?', body: '', link: '' } });
        once.set(REX.email, 502);
        await press(env, { action: 'send-ask', id: ID, emailsOk: true });
        const intro = await memberMakes(env, REX, 'intro');
        once.set(REX.email, 502);
        await press(env, { action: 'intro-status', id: intro.id, status: 'talking', note: '' });
        once.set(LEAD, 502);
        await memberPress(env, ONA, { action: 'intro', name: 'Pat Introqa', company: 'Testco', email: '', how: 'A neighbor', help: ['donor'] });
        const mail = await import('../functions/api/_advisory-mail.js');
        once.set(ONA.email, 'lose');
        await quietly(() => mail.welcomeOnJoin(env, ONA.slug, { by: 'x' }));
        refuseClear();
        if (ahead > DAY) forget();
        return { env };
      },
      // ('email': Rex's email changed on People as the heartbeat starts, after the presses that owed his emails)
      between: () => true,
      go: async (env, w) => { await beat(env, ahead); return { status: 200 }; },
      check: async (w, r1, { mode }) => {
        const at = mode === 'email' ? NEW : REX.email;
        const told = () => resend.delivered.filter((m) => [m.to].flat().includes(LEAD) && INTRO_NOTICE.test(m.subject || '')).length;
        assert.ok(mails(at, ASK) <= 1 && mails(at, UPDATE) <= 1 && mails(ONA.email, WELCOME) <= 1 && told() <= 1, 'never twice');
        await beats(w.env, { from: ahead });
        await beat(w.env, ahead + 4 * DAY);
        const cant = mode === 422 || mode === 'nokey';
        assert.equal(mails(at, ASK), cant ? 0 : 1, 'the ask: once when it can');
        assert.equal(mails(at, UPDATE), cant ? 0 : 1, 'the update: once when it can');
        assert.equal(told(), mode === 'nokey' ? 0 : 1, 'the notice: once when it can');
        assert.equal(mails(ONA.email, WELCOME), 1, 'the welcome that may have gone: never a second by itself');
        if (mode === 'email') assert.deepEqual([mails(REX.email, ASK), mails(REX.email, UPDATE)], [0, 0], 'never to the address he left');
        await nothingLost(w.env, { now: Date.now() + ahead + 4 * DAY });
        await sendAgainAll(w.env);
        assert.deepEqual([mails(at, ASK), mails(at, UPDATE), told()], [1, 1, 1], 'once it can go: once each');
      },
    }));
  });
}
