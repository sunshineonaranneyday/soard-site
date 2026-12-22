/**
 * POST /api/broadcast-hooks — heartbeat from the real-time hub
 * =============================================================
 * The soard-live-hub Durable Object calls this every few seconds with a
 * one-time nonce in X-Hub-Nonce (a UUID; anything else is refused before the
 * hub is asked). We verify the nonce back over the private
 * LIVE_HUB binding (only this Pages project can reach it), run a tick, and
 * return the public state; the hub pushes it to every open socket if it
 * changed. The answer comes within 10 s (the hub gives up at 15): a slower
 * tick finishes after the reply and publishes its own change. No shared
 * secret exists anywhere. The same heartbeat wakes the
 * reveal checks, the reveal invite sweep and guest check, the demo day
 * invite check, the JobTread
 * schedule check, the makeover application sweep and the Zeffy gift check
 * (see below).
 */

import { runTick, verifyHubNonce, publishToHub, publicPayload, publicState, backupQuietState, readState, readConfig, hubStatus, overAskDueIn } from './_broadcast.js';
import { clientIp } from './_secure.js';
import { maybeRefreshRevealStats } from './_reveal-stats.js';
import { maybeNudge } from './_reveal-nudges.js';
import { maybeSweep, maybeCheckGuests, runOwedWakes, readConfig as readInviteConfig } from './_reveal-invites.js';
import { maybeCheckDemos } from './_demo-invites.js';
import { maybeRunRevealDesigns } from './_reveal-design-auto.js';
import { syncBroadcastSchedule } from './_broadcast-schedule.js';
import { maybeSweepApplications } from './_applications.js';
import { maybeSyncKidStatuses } from './_kid-status.js';
import { maybeSyncKidPartners } from './_kid-partners.js';
import { maybeSyncVendorAccess } from './_vendor-access.js';
import { maybeSyncCredits } from './_room-credits.js';
import { maybeSweepZeffy } from './_zeffy.js';
import { maybeSyncDonors } from './_kit-donors.js';
import { maybeReadDonors } from './_donors.js';
import { maybeRunWaitlist } from './_application-waitlist.js';
import { maybeRunPress } from './_press.js';
import { maybeSlackPreview } from './_slack-preview.js';
import { maybeRunEventRecaps } from './_event-recap.js';
import { maybeRunNewsletterDrafts } from './_newsletter-drafts.js';
import { maybeRunCompanyCam } from './_companycam-sync.js';
import { maybeKeepTags } from './_file-tags.js';
import { maybeSortPhotos } from './_photo-stages.js';
import { maybeRunPastPhotos } from './_past-photos.js';
import { maybeRunPastPapers } from './_past-papers.js';
import { maybeRunMediaIndex } from './_media-index.js';
import { maybeNameInDrive } from './_drive-names.js';
import { describeSome } from './_media-describe.js';
import { buildVocab } from './_media-search.js';
import { maybeRunInbox } from './_media-inbox.js';
import { maybeMoveTags } from './_tag-moves.js';
import { maybeCheckJobs } from './_companycam-jobs.js';
import { maybeCapSelfTest } from './_application-cap.js';
import { maybeTrackEmails } from './_email-log.js';
import { maybeRunSpend } from './_spend.js';
import { maybeRunChecks } from './_check-gifts.js';
import { maybeRunFinance } from './_finance.js';
import { maybeRunVendors } from './_vendors.js';
import { maybeRunInsuranceAudit } from './_insurance-audit.js';
import { maybeRefreshProcess } from './_process-docs.js';
import { alertAdmins } from './_broadcast-notify.js';
import { maybeRunBoard } from './_board.js';
import { maybeRunSigning } from './_board-sign.js';
import { maybeRunAsks } from './_board-asks.js';
import { maybeSyncStaff } from './_staff-access.js';
import { maybeSweepMail } from './_mail-sweep.js';
import { maybeSweepOrders } from './_order-sweep.js';
import { maybeReadSelections } from './_selection-parts.js';
import { maybeWriteKidItems } from './_kid-jt.js';
import { maybePrintWaiting } from './_kid-print.js';
import { maybeRunQuiet } from './_kit-quiet.js';
import { syncSignups } from './_reveal-signups.js';
import { maybeGuardAudiences } from './_kit-audience-guard.js';
import { maybeRunBackfill } from './_coi-backfill.js';
import { maybeCheckOrgFacts } from './_org-facts.js';
import { maybeRunAiWatch } from './_ai-watch.js';
import { maybeBackupChores } from './_backup.js';

// The hub gives up on this call after 15 s: answer within 10, and let a slower tick finish after the reply
const HUB_ANSWER_MS = 10 * 1000;
// What runs after the reply (waitUntil) has about 30 s from it; counted from the call's start, with some to spare
const AFTER_MS = 28 * 1000;
// Cheap per-IP guard against unauthenticated callers flooding random UUID nonces at the LiveHub Durable Object
const BAD_NONCE_LIMIT = 20;
const BAD_NONCE_WINDOW_MS = 60 * 1000;
const BAD_NONCE_MAX_IPS = 1000;
const badNonces = new Map();
function pruneBadNonces(now) {
  if (badNonces.size <= 500) return;
  for (const [k, v] of badNonces) if (now >= v.resetAt) badNonces.delete(k);
  while (badNonces.size > BAD_NONCE_MAX_IPS) {
    const oldest = badNonces.keys().next().value;
    if (oldest === undefined) break;
    badNonces.delete(oldest);
  }
}
function tooManyBadNonces(request) {
  const ip = clientIp(request) || 'unknown';
  const now = Date.now();
  const hit = badNonces.get(ip);
  if (hit && now < hit.resetAt && hit.count >= BAD_NONCE_LIMIT) return true;
  pruneBadNonces(now);
  return false;
}
function noteBadNonce(request) {
  const ip = clientIp(request) || 'unknown';
  const now = Date.now();
  pruneBadNonces(now);
  const hit = badNonces.get(ip);
  if (!hit || now >= hit.resetAt) badNonces.set(ip, { count: 1, resetAt: now + BAD_NONCE_WINDOW_MS });
  else hit.count += 1;
}

export async function onRequestPost(context) {
  const { env, request } = context;
  const deadline = Date.now() + AFTER_MS;
  const nonce = request.headers.get('x-hub-nonce');
  if (!env.LIVE_HUB) return Response.json({ ok: false, error: 'LIVE_HUB binding missing' }, { status: 503 });
  if (tooManyBadNonces(request)) return Response.json({ ok: false, error: 'rate limited' }, { status: 429 });
  if (!(await verifyHubNonce(env, nonce))) { noteBadNonce(request); return Response.json({ ok: false, error: 'invalid nonce' }, { status: 401 }); }

  let body = {};
  try { body = await request.json(); } catch { /* empty */ }
  try {
    // While the nightly backup is taking a single-bookmark snapshot of D1, skip idle/quiescent alarm heartbeats
    // so minute chores don't write mid-read and abort the snapshot. Active/upcoming reveals and forced ticks never pause.
    if (!body.force && body.source === 'alarm') {
      const quiet = await backupQuietState(env);
      if (quiet) {
        return Response.json({ ok: true, state: publicState(quiet.state, quiet.config), reason: 'tick', work: [], changed: false, cached: true, busy: false });
      }
    }
    const ticking = runTick(env, { source: body.source ? `hub:${body.source}` : 'hub', force: !!body.force });
    let answered = false;
    // A tick that outlasts the answer still finishes (waitUntil), and pushes what it changed to the hub itself
    context.waitUntil(ticking.then(async (t) => {
      if (answered && t.changed) await publishToHub(env, await readState(env.DB), await readConfig(env.DB), 'tick');
    }).catch(() => {}));
    // "Is the reveal over?" 10 s after the phone stops, not at the next heartbeat (up to 8 s later): one more tick
    // at that moment (_broadcast.js overAskDueIn), still inside this call's time after the reply
    context.waitUntil(ticking.then(async () => {
      const due = await overAskDueIn(env);
      if (due == null || Date.now() + due + 5000 > deadline) return;
      await new Promise((resolve) => setTimeout(resolve, due + 250));
      const t = await runTick(env, { source: 'hub:over-ask', force: true });
      if (t.changed) await publishToHub(env, await readState(env.DB), await readConfig(env.DB), 'tick');
    }).catch(() => {}));
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(() => { answered = true; resolve(null); }, HUB_ANSWER_MS); });
    const r = await Promise.race([ticking, late]).finally(() => clearTimeout(timer));
    // During an active reveal (armed, live, ending) or when a tick outlasted HUB_ANSWER_MS (!r),
    // keep the isolate, D1 writer, and 6-connection fetch pool dedicated to the broadcast.
    const livePhase = r?.state?.phase;
    const onAirOrSlow = !r || livePhase === 'live' || livePhase === 'ending';
    const inReveal = onAirOrSlow || livePhase === 'armed';
    // Reveal stats always run (hearts + live viewer samples while live or on replay)
    context.waitUntil(maybeRefreshRevealStats(env, { readState, hubStatus: () => hubStatus(env) }));
    // Keep reveal sign-ups, owed calendar wake-ups, and JobTread schedule checks alive during armed (30 min pre-show), pausing only while on air
    if (!onAirOrSlow) {
      context.waitUntil(readConfig(env.DB).then((config) => syncSignups(env, { alert: (o) => alertAdmins(env, config, o) })).catch(() => {}));
      context.waitUntil(syncBroadcastSchedule(env));
      context.waitUntil(runOwedWakes(env));
    }
    if (!inReveal) {
      context.waitUntil(maybeNudge(env));
      context.waitUntil(maybeSweep(env));
      context.waitUntil(maybeCheckGuests(env));
      // Every 4 minutes: an email written in Kit, set to go to all subscribers, that would reach people who asked for
      // reveal emails or the applications opening only; the reviewers hear once (see _kit-audience-guard.js)
      context.waitUntil(readInviteConfig(env.DB).then((config) => maybeGuardAudiences(env, { config })).catch(() => {}));
      // Each confirmed reveal's design (before photos, drawings, board) brought in from JobTread before it, and staff told
      // 3 days and 1 day out whether it's ready (every 10 minutes; see _reveal-design-auto.js)
      context.waitUntil(maybeRunRevealDesigns(env));
      // Demo day invites: a Demo task that moved, a sponsor set, a wake-up JobTread missed (every 5 minutes; see _demo-invites.js)
      context.waitUntil(maybeCheckDemos(env));
      context.waitUntil(maybeSweepApplications(env));
      context.waitUntil(maybeSyncKidStatuses(env));
      context.waitUntil(maybeSyncKidPartners(env).catch(() => null).then(() => maybeSyncCredits(env, { deadline })));
      context.waitUntil(maybeSyncVendorAccess(env));
      context.waitUntil(maybeSweepZeffy(env));
      context.waitUntil(maybeReadDonors(env));
      context.waitUntil(maybeSyncDonors(env, { alert: async (e, card) => alertAdmins(e, await readConfig(e.DB), card) }));
      context.waitUntil(maybeRunWaitlist(env));
      context.waitUntil(maybeRunPress(env));
      context.waitUntil(maybeRunEventRecaps(env));
      context.waitUntil(maybeRunNewsletterDrafts(env));
      context.waitUntil(maybeRunCompanyCam(env));
      context.waitUntil(maybeKeepTags(env));
      context.waitUntil(maybeSortPhotos(env, { deadline }));
      context.waitUntil(maybeRunPastPhotos(env, { deadline }).catch(() => null).then(() => maybeRunPastPapers(env, { deadline })));
      context.waitUntil(maybeRunMediaIndex(env, { deadline, describe: describeSome, vocab: buildVocab }));
      context.waitUntil(maybeNameInDrive(env, { deadline }));
      context.waitUntil(maybeRunInbox(env, { deadline }));
      context.waitUntil(maybeMoveTags(env, { deadline }));
      context.waitUntil(maybeBackupChores(env, { deadline, alert: async (card) => alertAdmins(env, await readConfig(env.DB), card) }));
      context.waitUntil(maybeCheckJobs(env));
      context.waitUntil(maybeSlackPreview(env));
      context.waitUntil(maybeCapSelfTest(env));
      context.waitUntil(maybeTrackEmails(env, { alert: async (e, card) => alertAdmins(e, await readConfig(e.DB), card) }));
      context.waitUntil(maybeRunSpend(env));
      context.waitUntil(maybeRunChecks(env));
      context.waitUntil(maybeRunFinance(env));
      context.waitUntil(maybeRunVendors(env));
      context.waitUntil(maybeRunQuiet(env));
      context.waitUntil(maybeRunInsuranceAudit(env));
      context.waitUntil(maybeRunBoard(env));
      context.waitUntil(maybeRunSigning(env));
      context.waitUntil(maybeRunAsks(env));
      context.waitUntil(maybeSyncStaff(env));
      context.waitUntil(maybeSweepMail(env));
      context.waitUntil(Promise.all([maybeSweepOrders(env), maybeReadSelections(env), maybeWriteKidItems(env), maybePrintWaiting(env)]));
      context.waitUntil(maybeRunBackfill(env));
      context.waitUntil(maybeRefreshProcess(env));
      context.waitUntil(maybeCheckOrgFacts(env));
      context.waitUntil(maybeRunAiWatch(env));
    }
    // The hub passes `reason` to every open page and keeps `work` in its status, so both go
    // as kinds only ('email', 'kid', 'auto-start'), never kid slugs or send counts
    if (!r) return Response.json({ ok: true, state: (await publicPayload(env)).state, reason: 'tick', work: [], changed: false, cached: false, busy: true });
    const work = [...new Set((r.work || []).map((w) => String(w).split(':')[0]))];
    return Response.json({ ok: true, state: r.state, reason: 'tick', work, changed: r.changed, cached: !!r.cached, busy: !!r.busy });
  } catch (err) {
    return Response.json({ ok: false, error: err.message }, { status: 500 });
  }
}

export async function onRequestGet() {
  return Response.json({ ok: true, endpoint: 'broadcast-hooks', method: 'POST' });
}
