/**
 * Move / delay a confirmed reveal from the admin, keeping JobTread as the source of truth
 * =======================================================================================
 * Writes JobTread's "Reveal Date" custom field first, then runs the downstream steps directly:
 *   1. syncJob (field → Reveal task): JobTread workflows skip events made by the site's own
 *      grant (isSiteEvent), so relying on a webhook would leave the Reveal task stale.
 *   2. adminAction('update'): updates D1 state (movedFrom, delayNote, pendingMove) and pushes
 *      to every open /live page through the real-time hub within a second.
 *   3. reconcileJob: updates the Google Calendar invite (emailing guests) and Kit/press drafts.
 *   4. Background (waitUntil): alerts staff (with a Facebook Live Producer warning in persistent
 *      mode), refreshes D1's public reveals cache, and runs a tick so YouTube updates right away.
 */

import { FIELD_REVEAL_DATE, easternParts, easternToUtcIso, pave } from './_reveals.js';
import { syncJob } from './_reveal-sync.js';
import { reconcileJob } from './_reveal-invites.js';
import { adminAction, readState, readConfig, runTick, ensureSchema } from './_broadcast.js';
import { syncBroadcastSchedule, buildMovedAlert } from './_broadcast-schedule.js';
import { alertAdmins } from './_broadcast-notify.js';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^\d{2}:\d{2}$/;
const FB_PRODUCER_URL = 'https://www.facebook.com/live/producer';

/**
 * Compute the target UTC ISO from either { deltaMinutes } or { date, time } (Eastern).
 * Rejects midnight Eastern (which means "no time yet" in JobTread sync) and past times.
 * → { ok: true, iso, date, time } | { ok: false, error }
 */
export function resolveTargetTime({ deltaMinutes, date, time }, scheduledAt, now = Date.now()) {
  if (deltaMinutes !== undefined && deltaMinutes !== null && deltaMinutes !== '') {
    const mins = Number(deltaMinutes);
    if (!Number.isFinite(mins) || mins < 5 || mins > 480) {
      return { ok: false, error: 'Delay must be between 5 and 480 minutes' };
    }
    const base = Math.max(Date.parse(scheduledAt || '') || 0, now);
    const targetMs = Math.ceil((base + mins * 60e3) / 60e3) * 60e3;
    const parts = easternParts(new Date(targetMs).toISOString());
    if (!parts?.date || !parts.time) {
      return { ok: false, error: 'That lands on midnight Eastern, which JobTread treats as no time set. Pick another time.' };
    }
    return { ok: true, iso: easternToUtcIso(parts.date, parts.time), date: parts.date, time: parts.time };
  }
  const d = String(date || '').trim();
  const t = String(time || '').trim();
  if (!DATE_RE.test(d) || !TIME_RE.test(t)) {
    return { ok: false, error: 'Give a date (YYYY-MM-DD) and time (HH:MM), or a delay in minutes' };
  }
  const [hh, mm] = t.split(':').map(Number);
  if (hh > 23 || mm > 59) return { ok: false, error: 'Time must be a valid 24-hour clock time' };
  if (t === '00:00') {
    return { ok: false, error: 'Midnight Eastern means "no time yet" in JobTread. Pick a real start time.' };
  }
  const iso = easternToUtcIso(d, t);
  if (Date.parse(iso) <= now - 60e3) return { ok: false, error: 'Pick a time in the future' };
  return { ok: true, iso, date: d, time: t };
}

/**
 * Move the currently scheduled/armed reveal's time in JobTread and sync every downstream channel.
 * When only `delayNote` is sent (no deltaMinutes/date/time), updates the /live viewer note without touching JobTread.
 */
export async function moveRevealTime(env, body = {}, userEmail = 'unknown', { fetchImpl = fetch, now = Date.now(), waitUntil = null } = {}) {
  await ensureSchema(env.DB);
  const [state, config] = await Promise.all([readState(env.DB), readConfig(env.DB)]);
  const fail = (error, status = 400) => ({ success: false, error, status });

  if (!['scheduled', 'armed'].includes(state.phase)) {
    return fail('Only a scheduled reveal can have its time moved');
  }
  const wantsMove = body.deltaMinutes != null && body.deltaMinutes !== '' || body.date || body.time;
  const hasNote = body.delayNote !== undefined;

  if (!wantsMove) {
    if (!hasNote) return fail('Choose a new time or enter a note for viewers');
    return adminAction(env, 'update', { delayNote: body.delayNote }, userEmail);
  }

  if (!state.jobId) return fail('This reveal is not linked to a JobTread job; update it in JobTread');
  if (!env.JOBTREAD_GRANT_KEY) return fail('JOBTREAD_GRANT_KEY is not set', 503);

  const target = resolveTargetTime(body, state.scheduledAt, now);
  if (!target.ok) return fail(target.error, 400);

  const fromIso = state.scheduledAt;
  const jobId = state.jobId;

  // 1. Write Reveal Date to JobTread (source of truth)
  await pave(env.JOBTREAD_GRANT_KEY, {
    updateJob: { $: { id: jobId, customFieldValues: { [FIELD_REVEAL_DATE]: target.iso } } },
  }, fetchImpl);

  // 2. Sync JobTread's Reveal task directly (JobTread skips webhooks from the site's grant)
  const taskSync = await syncJob(env, { jobId, source: 'field' }, { fetchImpl, now })
    .catch((err) => ({ action: 'error', error: err.message }));

  // 3. Update D1 broadcast state (sets movedFrom, delayNote, pendingMove) and push to /live via LiveHub
  const updateBody = { scheduledAt: target.iso, jobId, ...(hasNote ? { delayNote: body.delayNote } : {}) };
  const updated = await adminAction(env, 'update', updateBody, userEmail);
  if (!updated.success) return updated;

  // 4. Update Google Calendar invite (and Kit/press update drafts under the job lock)
  const calendar = await reconcileJob(env, jobId, { fetchImpl, now })
    .catch((err) => ({ action: 'error', error: err.message }));

  // 5. Notify staff, refresh D1 reveals cache, and push YouTube update
  const background = async () => {
    const alert = buildMovedAlert({
      name: state.kidName || state.title || 'the reveal',
      jobId,
      fromIso,
      toIso: target.iso,
      test: !!state.test,
      source: 'Admin (saved to JobTread)',
      config,
      now,
    });
    await Promise.allSettled([
      alertAdmins(env, config, alert),
      syncBroadcastSchedule(env, { fetchImpl, now, force: true }),
      runTick(env, { source: 'admin:moveTime', force: true, by: userEmail }),
    ]);
  };
  if (typeof waitUntil === 'function') waitUntil(background());
  else await background();

  const fbPersistent = !state.test && config?.facebook?.mode !== 'api';
  return {
    success: true,
    state: updated.state,
    from: fromIso,
    to: target.iso,
    date: target.date,
    time: target.time,
    jobtread: { taskAction: taskSync?.action || 'none', ...(taskSync?.error ? { error: taskSync.error } : {}) },
    calendar: { action: calendar?.action || 'skip', guests: calendar?.guests ?? null, ...(calendar?.error ? { error: calendar.error } : {}) },
    facebookPersistent: fbPersistent,
    liveProducerUrl: fbPersistent ? FB_PRODUCER_URL : null,
  };
}
