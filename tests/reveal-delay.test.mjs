/**
 * Reveal time changes & same-day delays
 * Covers:
 *   - _reveal-delay.js (resolveTargetTime + moveRevealTime writing JobTread & syncing task, state, calendar)
 *   - _broadcast.js (movedFrom, delayNote, debounced same-day push vs email, hour re-arm >90m, preflight reset >2h)
 *   - _broadcast-schedule.js (buildMovedAlert Facebook Live Producer warning, free D1 reveals cache refresh)
 *   - _reveal-invites.js (effectiveRevealWhen reads FIELD_REVEAL_DATE when confirmed, endTime reset when moved earlier)
 *   - _reveal-invite-kit.js & _reveal-press.js (post-send update drafts on >=2h / new-day moves, draftIsSafe check)
 *   - src/utils/live-hero-text.ts (timeUpdateText + watchWords)
 */
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { createD1 } from './lib/d1-shim.mjs';
import { fakeKitTags } from './lib/fake-kit-tags.mjs';
import { resolveTargetTime, moveRevealTime } from '../functions/api/_reveal-delay.js';
import { FIELD_REVEAL_DATE, FIELD_REVEAL_CONFIRMED, SOARD_ORG_ID, easternToUtcIso, easternParts, cachedReveals } from '../functions/api/_reveals.js';
import { planInvite, effectiveRevealWhen, REVEAL_TASK_TYPE } from '../functions/api/_reveal-invites.js';
import { buildMovedAlert, syncBroadcastSchedule } from '../functions/api/_broadcast-schedule.js';
import { significantWhenChange, revealUpdateEmail } from '../functions/api/_reveal-invite-kit.js';
import { pressUpdateEmail } from '../functions/api/_reveal-press.js';
import { reminderEmail, reminderPush } from '../functions/api/_broadcast-notify.js';
import * as b from '../functions/api/_broadcast.js';

const load = (entry) => import(`data:text/javascript,${encodeURIComponent(buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent', packages: 'external' }).outputFiles[0].text)}`);
const { timeUpdateText, watchWords } = await load('src/utils/live-hero-text.ts');

const H = 3600e3;
const M = 60e3;

test('resolveTargetTime computes from max(scheduledAt, now) and rejects midnight ET / past', () => {
  const now = Date.parse('2026-12-18T20:10:00.000Z'); // 3:10 PM EST
  const pastSched = '2026-12-18T20:00:00.000Z';       // 3:00 PM EST (10m ago)
  const r = resolveTargetTime({ deltaMinutes: 30 }, pastSched, now);
  assert.equal(r.ok, true);
  assert.equal(r.date, '2026-12-18');
  assert.equal(r.time, '15:40', '+30m from now (3:10 PM), not from past 3:00 PM');

  const futureSched = '2026-12-18T21:00:00.000Z';     // 4:00 PM EST
  const r2 = resolveTargetTime({ deltaMinutes: 15 }, futureSched, now);
  assert.equal(r2.ok, true);
  assert.equal(r2.time, '16:15', '+15m from future scheduledAt');

  const mid = resolveTargetTime({ date: '2026-12-19', time: '00:00' }, futureSched, now);
  assert.equal(mid.ok, false, 'midnight ET rejected');
  assert.match(mid.error, /Midnight Eastern/i);

  const past = resolveTargetTime({ date: '2026-12-18', time: '14:00' }, futureSched, now);
  assert.equal(past.ok, false, 'past time rejected');
});

test('effectiveRevealWhen & planInvite prefer FIELD_REVEAL_DATE when confirmed and reset stale endTime', () => {
  const now = Date.parse('2026-12-18T20:05:00.000Z'); // 3:05 PM EST (5 min after old 3:00 PM start)
  const newIso = easternToUtcIso('2026-12-18', '16:30'); // moved to 4:30 PM EST
  const job = {
    id: '22PJobDelay01',
    name: 'Max Sample (2026)',
    closedOn: null,
    organization: { id: SOARD_ORG_ID },
    location: { address: '123 Main St, Roswell, GA 30076', account: { contacts: { nodes: [] } } },
    customFieldValues: { nodes: [
      { value: 'Yes', customField: { id: FIELD_REVEAL_CONFIRMED } },
      { value: newIso, customField: { id: FIELD_REVEAL_DATE } },
    ] },
    tasks: { nodes: [{
      id: 'taskRev1', taskType: { id: REVEAL_TASK_TYPE }, progress: 0,
      // Stale task still at old 3:00 PM start
      startDate: '2026-12-18', startTime: '15:00:00', endDate: '2026-12-18', endTime: '16:00:00',
    }] },
    aces: { nodes: [] },
    demoDone: { count: 1 },
  };
  const eff = effectiveRevealWhen({ [FIELD_REVEAL_DATE]: newIso }, job.tasks.nodes[0], true);
  assert.deepEqual(eff, { date: '2026-12-18', start: '16:30' });

  const plan = planInvite(job, [{ name: 'Peter', email: 'peter@soardcharity.com' }], { now });
  assert.equal(plan.action, 'upsert', 'does not skip as already-happened when FIELD_REVEAL_DATE moved forward');
  assert.equal(plan.event.start.dateTime, '2026-12-18T16:30:00');
  assert.equal(plan.event.end.dateTime, '2026-12-18T17:30:00');

  // Moved earlier (from 16:00-17:00 to 13:00): should not keep 17:00 as a 4-hour block
  const earlierIso = easternToUtcIso('2026-12-19', '13:00');
  const earlierJob = {
    ...job,
    customFieldValues: { nodes: [
      { value: 'Yes', customField: { id: FIELD_REVEAL_CONFIRMED } },
      { value: earlierIso, customField: { id: FIELD_REVEAL_DATE } },
    ] },
    tasks: { nodes: [{ id: 'taskRev1', taskType: { id: REVEAL_TASK_TYPE }, progress: 0, startDate: '2026-12-19', startTime: '16:00:00', endDate: '2026-12-19', endTime: '17:00:00' }] },
  };
  const earlierPlan = planInvite(earlierJob, [{ name: 'Peter', email: 'peter@soardcharity.com' }], { now });
  assert.equal(earlierPlan.event.start.dateTime, '2026-12-19T13:00:00');
  assert.equal(earlierPlan.event.end.dateTime, '2026-12-19T14:00:00', 'stale endTime replaced with +1 hour');
});

test('buildMovedAlert warns about Facebook Live Producer in persistent mode and omits it in API mode', () => {
  const now = Date.parse('2026-12-18T18:00:00.000Z');
  const fromIso = easternToUtcIso('2026-12-18', '15:00');
  const toIso = easternToUtcIso('2026-12-18', '16:00');

  const pers = buildMovedAlert({ name: 'Max', jobId: '22PJob01', fromIso, toIso, config: { facebook: { mode: 'persistent' } }, now });
  assert.equal(pers.level, 'warn');
  assert.match(pers.detail, /Live Producer/);
  assert.match(pers.detail, /time-update email and browser alert/);
  assert.ok(pers.links.some((l) => l.url.includes('facebook.com/live/producer')));

  const api = buildMovedAlert({ name: 'Max', jobId: '22PJob01', fromIso, toIso, config: { facebook: { mode: 'api' } }, now });
  assert.equal(api.level, 'info');
  assert.doesNotMatch(api.detail, /Live Producer/);
});

test('timeUpdateText & watchWords format same-day move, multi-day move, and delayNote', () => {
  const now = Date.parse('2026-12-18T18:00:00.000Z');
  const from = easternToUtcIso('2026-12-18', '15:00');
  const to = easternToUtcIso('2026-12-18', '16:30');
  const same = timeUpdateText({ scheduledAt: to, movedFrom: from, delayNote: 'Finishing final touches!', tz: 'America/New_York', now });
  assert.equal(same, 'Time update: moved from 3:00 PM to 4:30 PM · Finishing final touches!');

  const tiny = timeUpdateText({ scheduledAt: easternToUtcIso('2026-12-18', '15:10'), movedFrom: from, tz: 'America/New_York', now });
  assert.equal(tiny, '', 'shifts under 15 minutes stay quiet');

  const ww = watchWords({ view: 'upcoming', scheduledAt: to, movedFrom: from, delayNote: null, pageKid: 'max', tz: 'America/New_York', now });
  assert.equal(ww.update, 'Time update: moved from 3:00 PM to 4:30 PM');
});

test('significantWhenChange & post-send update emails', () => {
  assert.equal(significantWhenChange({ date: '2026-12-18', start: '15:00' }, { date: '2026-12-18', start: '15:45' }), false, '45m same-day does not create Kit/press update drafts');
  assert.equal(significantWhenChange({ date: '2026-12-18', start: '15:00' }, { date: '2026-12-18', start: '17:00' }), true, '2h same-day triggers update draft');
  assert.equal(significantWhenChange({ date: '2026-12-18', start: '15:00' }, { date: '2026-12-19', start: '15:00' }), true, 'day change triggers update draft');

  const kitMail = revealUpdateEmail({ name: 'Max', was: { date: '2026-12-18', start: '15:00' }, f: { date: '2026-12-18', start: '17:00', address: '123 Main St, Roswell, GA 30076' }, slug: 'max' });
  assert.match(kitMail.subject, /Time update: Max/);
  assert.match(kitMail.html, /5:00 PM/);
  assert.match(kitMail.html, /3:00 PM/);
  assert.match(kitMail.html, /123 Main St/);

  const pressMail = pressUpdateEmail({ name: 'Max', was: { date: '2026-12-18', start: '15:00' }, f: { date: '2026-12-19', start: '14:00', address: '123 Main St, Roswell, GA 30076' } });
  assert.match(pressMail.subject, /MEDIA UPDATE: Max’s Room Reveal \(New Date\)/);
  assert.match(pressMail.text, /previously Friday, December 18, at 3:00 p\.m\./);
});

test('reminderEmail & reminderPush render time-update cleanly', () => {
  const from = easternToUtcIso('2026-12-18', '15:00');
  const to = easternToUtcIso('2026-12-18', '16:30');
  const mail = reminderEmail({ kind: 'time-update', kidName: 'Max', kidSlug: 'max', scheduledAt: to, movedFrom: from, delayNote: 'Traffic delay.', liveUrl: 'https://sunshineonaranneyday.com/live/max/', unsubscribeUrl: '{{ unsubscribe_url }}', tz: 'America/New_York', list: true, asked: true, now: Date.parse('2026-12-18T18:00:00Z') });
  assert.match(mail.subject, /Time update: Max’s reveal is now at 4:30 PM/);
  assert.match(mail.text, /moved from 3:00 PM EST to 4:30 PM EST/);
  assert.match(mail.text, /Traffic delay\./);

  const push = reminderPush({ kind: 'time-update', kidName: 'Max', scheduledAt: to, movedFrom: from, tz: 'America/New_York', liveUrl: 'https://sunshineonaranneyday.com/live/max/' });
  assert.equal(push.title, 'Reveal time update');
  assert.match(push.body, /4:30 PM/);
  assert.match(push.body, /3:00 PM/);
});

let sharedDB;
before(async () => {
  sharedDB = await createD1({ schemaFiles: ['scripts/schema.sql'] });
  await b.ensureSchema(sharedDB);
  await sharedDB.prepare('INSERT INTO kids (slug, data, name, year, status) VALUES (?, ?, ?, ?, ?)')
    .bind('max', JSON.stringify({ name: 'Max', slug: 'max' }), 'Max', 2026, 'building').run();
});
beforeEach(async () => {
  for (const t of ['broadcasts', 'broadcast_sends', 'broadcast_events', 'broadcast_locks', 'broadcast_claims', 'site_config']) {
    await sharedDB.prepare(`DELETE FROM ${t}`).run().catch(() => {});
  }
});

test('same-day debounce, chained moves keep original movedFrom, and push-only vs email+push', async () => {
  const realNow = Date.now;
  const realFetch = globalThis.fetch;
  const kitTags = fakeKitTags();
  const kitBroadcasts = [];
  let clock = Date.parse('2026-12-18T18:00:00.000Z'); // 1:00 PM EST
  Date.now = () => clock;
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith('https://api.kit.com/v4/') && !u.startsWith('https://api.kit.com/v4/broadcasts')) {
      const hit = await kitTags.answer(u, init.method || 'GET', init.body && init.body !== '{}' ? JSON.parse(init.body) : null);
      if (hit) return hit;
    }
    if (u.startsWith('https://api.kit.com/v4/broadcasts')) {
      const body = init.body ? JSON.parse(init.body) : null;
      kitBroadcasts.push(body);
      return Response.json({ broadcast: { id: 900 + kitBroadcasts.length } }, { status: 201 });
    }
    return Response.json({ ok: true });
  };
  try {
    const DB = sharedDB;
    const env = { DB, KIT_API_KEY: 'kit_test' };

    const t1 = easternToUtcIso('2026-12-18', '15:00'); // 3:00 PM EST
    const t2 = easternToUtcIso('2026-12-18', '15:20'); // +20m (push only)
    const t3 = easternToUtcIso('2026-12-18', '16:00'); // +60m from original (email + push)

    await b.adminAction(env, 'schedule', { kidSlug: 'max', scheduledAt: t1, jobId: '22PJob0001' }, 'JobTread');
    await b.adminAction(env, 'update', { scheduledAt: t2, delayNote: 'Running 20 min behind' }, 'peter@soardcharity.com');
    let st = await b.readState(DB);
    assert.equal(st.movedFrom, t1);
    assert.equal(st.delayNote, 'Running 20 min behind');
    assert.deepEqual(st.pendingMove.channels, ['push'], '20m shift queues push only');

    // Second move within 2 min: keeps original t1 and upgrades to email+push
    clock += 30e3;
    await b.adminAction(env, 'update', { scheduledAt: t3 }, 'peter@soardcharity.com');
    st = await b.readState(DB);
    assert.equal(st.movedFrom, t1, 'chained move preserves original 3:00 PM');
    assert.deepEqual(st.pendingMove.channels, ['kit-signups', 'push'], 'total 60m shift upgrades to email + push');
    assert.equal(kitBroadcasts.length, 0, 'not sent before debounce settles');

    // After 2-min debounce, tick sends one time-update email to all reveal sign-ups
    clock += 130e3;
    await b.runTick(env, { source: 'test', force: true });
    st = await b.readState(DB);
    assert.equal(st.pendingMove, null, 'pendingMove cleared after send');
    const tu = kitBroadcasts.filter((x) => /time-update/.test(x?.description || ''));
    assert.equal(tu.length, 1, 'exactly one debounced time-update sent');
    assert.match(tu[0].subject, /Time update: Max’s reveal is now at 4:00 PM/);
  } finally {
    Date.now = realNow;
    globalThis.fetch = realFetch;
  }
});

test('moveRevealTime writes JobTread Reveal Date, syncs Reveal task, updates D1 state, and flags persistent FB', async () => {
  const realNow = Date.now;
  const realFetch = globalThis.fetch;
  let clock = Date.parse('2026-12-18T19:00:00.000Z'); // 2:00 PM EST
  Date.now = () => clock;
  const t1 = easternToUtcIso('2026-12-18', '15:00');
  const jtCalls = [];
  let jtRevealDate = t1;
  let jtTaskStart = '15:00:00';
  const jtFetch = async (url, init = {}) => {
    const u = String(url);
    if (u === 'https://api.jobtread.com/pave') {
      const q = JSON.parse(init.body).query;
      jtCalls.push(Object.keys(q).filter((k) => k !== '$'));
      if (q.updateJob) {
        jtRevealDate = q.updateJob.$.customFieldValues[FIELD_REVEAL_DATE];
        return Response.json({ updateJob: { job: { id: q.updateJob.$.id } } });
      }
      if (q.updateTask) {
        jtTaskStart = q.updateTask.$.startTime;
        return Response.json({ updateTask: { task: { id: q.updateTask.$.id } } });
      }
      if (q.job) {
        return Response.json({
          job: {
            id: '22PJobMove1', name: 'Max Sample (2026)', closedOn: null, organization: { id: SOARD_ORG_ID },
            location: { address: '123 Main St', account: { contacts: { nodes: [] } } },
            customFieldValues: { nodes: [
              { value: 'Yes', customField: { id: FIELD_REVEAL_CONFIRMED } },
              { value: jtRevealDate, customField: { id: FIELD_REVEAL_DATE } },
            ] },
            tasks: { nodes: [{ id: 'taskRev1', name: 'Reveal', taskType: { id: REVEAL_TASK_TYPE }, startDate: '2026-12-18', startTime: jtTaskStart, endDate: '2026-12-18', endTime: '16:00:00', progress: 0 }] },
            aces: { nodes: [] }, demoDone: { count: 1 },
          },
        });
      }
      if (q.organization?.jobs) {
        return Response.json({ organization: { jobs: { nextPage: null, nodes: [{
          id: '22PJobMove1', name: 'Max Sample (2026)',
          customFieldValues: { nodes: [
            { value: 'Yes', customField: { id: FIELD_REVEAL_CONFIRMED } },
            { value: jtRevealDate, customField: { id: FIELD_REVEAL_DATE } },
          ] },
        }] } } });
      }
      if (q.organization?.memberships) {
        return Response.json({ organization: { memberships: { nodes: [] } } });
      }
    }
    return Response.json({ ok: true });
  };
  globalThis.fetch = jtFetch;
  try {
    const DB = sharedDB;
    const env = { DB, JOBTREAD_GRANT_KEY: 'grant' };

    await b.adminAction(env, 'schedule', { kidSlug: 'max', scheduledAt: t1, jobId: '22PJobMove1' }, 'JobTread');
    const r = await moveRevealTime(env, { deltaMinutes: 30, delayNote: 'Starting at 3:30!' }, 'peter@soardcharity.com', { fetchImpl: jtFetch, now: clock });

    assert.equal(r.success, true, r.error);
    assert.equal(r.time, '15:30');
    assert.equal(jtTaskStart, '15:30', 'JobTread Reveal task updated directly');
    assert.equal(r.jobtread.taskAction, 'field-to-task');
    assert.equal(r.facebookPersistent, true);
    assert.equal(r.liveProducerUrl, 'https://www.facebook.com/live/producer');

    const st = await b.readState(DB);
    assert.equal(st.scheduledAt, easternToUtcIso('2026-12-18', '15:30'));
    assert.equal(st.movedFrom, t1);
    assert.equal(st.delayNote, 'Starting at 3:30!');

    // D1 reveals cache was refreshed for free during syncBroadcastSchedule
    const cached = await cachedReveals(env, clock);
    assert.equal(cached.reveals[0]?.time, '15:30', 'public reveals D1 cache updated immediately');
  } finally {
    Date.now = realNow;
    globalThis.fetch = realFetch;
  }
});

test('relativeUntil shows hours + minutes under 6h, and /reveals/ + banner show movedFrom', async () => {
  const { relativeUntil } = await load('src/utils/live-when.ts');
  const { revealsWatch } = await load('src/utils/reveals-watch.ts');
  const { bannerWords, bannerStage } = await load('src/utils/live-banner.ts');

  const tz = 'America/New_York';
  const at5pm = easternToUtcIso('2026-12-18', '17:00');
  const at4pm = easternToUtcIso('2026-12-18', '16:00');
  const now334 = Date.parse('2026-12-18T20:34:00Z'); // 3:34 PM EST = 1 hr 26 min before 5 PM

  assert.equal(relativeUntil(at5pm, now334, tz), 'in 1 hr 26 min');
  assert.equal(relativeUntil(at5pm, Date.parse('2026-12-18T21:00:00Z'), tz), 'in 1 hour');
  assert.equal(relativeUntil(at5pm, Date.parse('2026-12-18T20:00:00Z'), tz), 'in 2 hours');
  assert.equal(relativeUntil(at5pm, Date.parse('2026-12-18T19:45:00Z'), tz), 'in 2 hr 15 min');

  const rev = { slug: 'peter', name: 'Peter', confirmed: true, date: '2026-12-18', time: '17:00', startsAt: at5pm, liveUrl: '/live/peter/' };
  const w = revealsWatch(rev, { upcoming: true, kidSlug: 'peter', scheduledAt: at5pm, movedFrom: at4pm, delayNote: null }, tz, now334);
  assert.equal(w.sub, 'in 1 hr 26 min');
  assert.match(w.update || '', /Time update: moved from 4:00 PM to 5:00 PM/);

  const st = { id: 'live-1', live: false, upcoming: true, replay: false, kidSlug: 'peter', kidName: 'Peter', title: "Peter's room reveal", message: '', scheduledAt: at5pm, movedFrom: at4pm, endedAt: null };
  const bw = bannerWords(st, bannerStage(st, now334), [], { now: now334 });
  assert.match(bw.next, /Moved from 4:00\sPM\./);
});
