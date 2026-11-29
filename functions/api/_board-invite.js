/**
 * A board meeting's calendar invite, from Holly's calendar, with Google Meet
 * ===========================================================================
 * "Send the invite" in Board puts the meeting on the organizer's Google
 * calendar (Board → Members: whose calendar invites come from; the president
 * among the founders until one is chosen) and Google sends the invitations:
 *   - guests: every active board member with an email on People → Board,
 *     and the Board area's admins (Holly and Peter)
 *   - Google Meet as the video call (no transcripts: SOARD's Google plan
 *     doesn't have them)
 *   - the place and address when the meeting has them; added later, or
 *     changed, the invite updates two minutes after the typing stops
 *     (one email from Google to every guest, not one per word)
 *   - notes (plain text): the way to the meeting's page, where the agenda
 *     and every document are (inviteNotes in ./_board.js); when only the
 *     notes change, they update without Google emailing anyone
 * Meetings are added in Board only, and Board is where their day, time and
 * place change (Peter, Nov 2 2026): a change goes onto the invite, and Google
 * emails the guests once. A meeting deleted in Board takes its invite off
 * the calendar, and Google tells the guests (cancelInvite).
 * A meeting older code took from the organizer's calendar keeps that event
 * as its invite: Board updates it the same way, and the organizer's own
 * notes stay above Board's. The answers come back by ./_board-calendar.js.
 *
 * Writes only to the organizer's own calendar, through the site's service
 * account (GOOGLE_CALENDAR_KEY, domain-wide delegation, calendar.events).
 */

import { accessToken, eventIdFor, parseServiceAccount } from './_google-calendar.js';
import { boardAdmins, activeBoard, peopleRows, readSettings, readState, writeState, normEmail, asSend, PEOPLE_DOWN, UNREAD_WARN_MS, organizerOf } from './_board-roles.js';
import { getMeeting, listMeetings, patchMeeting, setOnMeeting, deleteMeeting, inviteNotes, inviteTitle, NOTES_START, OLD_NOTES_STARTS, claimOwn, notWork, landedOr, INVITE_CANCEL } from './_board.js';
import { meetingName, timeRange, longDate, todayEastern, isDate, meetingHeld, inviteIsRecord, noInviteFor } from '../../public/admin/board-shared.js';
import { isEmail, alertAdmins, slackResolved } from './_broadcast-notify.js';
import { slackCard } from './_slack-cards.js';
import { readConfig } from './_broadcast.js';
import { easternParts } from './_reveals.js';

const CAL_API = 'https://www.googleapis.com/calendar/v3';
const TZ = 'America/New_York';

/** The service account's Google Cloud project (for the APIs it must have turned on), from its key */
export function projectOf(env) {
  try { const k = parseServiceAccount(env.GOOGLE_CALENDAR_KEY); return String(k.project_id || (k.client_email || '').split('@')[1]?.split('.')[0] || ''); } catch { return ''; }
}

/** Who sends the invite: the admin chosen on Board → Members, else the founder who's president, else the first admin */
export async function organizerFor(DB) {
  const s = await readSettings(DB);
  const admins = await boardAdmins(DB, s);
  if (s.invitesFrom && admins.includes(normEmail(s.invitesFrom))) return normEmail(s.invitesFrom);
  return organizerOf(s, admins, await peopleRows(DB));
}

/** Everyone the invite goes to: the active board (with an email) and the Board area's admins */
export async function guestsFor(DB) {
  const [board, admins] = await Promise.all([activeBoard(DB), boardAdmins(DB)]);
  return [...new Set([...board.map((p) => p.email).filter(Boolean), ...admins])];
}

export async function gcal(token, method, path, body, fetchImpl) {
  const res = await fetchImpl(`${CAL_API}${path}`, { method, headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000) });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw Object.assign(new Error(`Google Calendar answered ${res.status}: ${data?.error?.message || ''}`.trim()), { status: res.status });
  return data;
}

export const placeOf = (m) => [m.location, m.address].filter(Boolean).join(', ');
export const whenOf = (m) => `${m.date} ${m.start || ''}-${m.end || ''}`;

const CALL_LINK = /^https:\/\/\S*(zoom\.us|teams\.microsoft|teams\.live|webex)\S*$/i;
const dayAfter = (date) => new Date(Date.parse(`${date}T12:00:00Z`) + 86400000).toISOString().slice(0, 10);

export function times(m) {
  // An all-day event ends the day after (Google refuses one that ends the day it starts)
  if (!m.start) return { start: { date: m.date }, end: { date: dayAfter(m.date) } };
  const end = m.end || `${String(Math.min(23, Number(m.start.slice(0, 2)) + 2)).padStart(2, '0')}${m.start.slice(2)}`;
  return { start: { dateTime: `${m.date}T${m.start}:00`, timeZone: TZ }, end: { dateTime: `${m.date}T${end}:00`, timeZone: TZ } };
}

/** A start or end on an event, as "YYYY-MM-DDTHH:MM" in Atlanta (or "YYYY-MM-DD" all day): as Board writes it, or as Google answers with an offset */
function slotOf(t) {
  if (t?.date) return t.date;
  const s = String(t?.dateTime || '');
  if (!/(Z|[+-]\d\d:?\d\d)$/i.test(s)) return s.slice(0, 16);
  const p = easternParts(s);
  return p ? `${p.date}T${p.time || '00:00'}` : '';
}

/**
 * What someone changed on the invite in Google Calendar since Board last put it there: its day or time, or the place
 * Board gave it. '' when it's as Board left it (a change typed in Board and not sent yet isn't one: the event is
 * compared with what Board last sent, never with the meeting)
 */
export function driftOf(ev, m) {
  const inv = m?.invite;
  if (!ev?.start || !inv?.when) return '';
  const [date, span = ''] = String(inv.when).split(' ');
  const [start = '', end = ''] = span.split('-');
  const want = times({ date, start, end });
  const when = slotOf(ev.start) !== slotOf(want.start) || slotOf(ev.end) !== slotOf(want.end) ? `${slotOf(ev.start)}/${slotOf(ev.end)}` : '';
  const place = placeOf(m) && String(ev.location || '') !== (inv.location || inv.place) ? String(ev.location || '') : '';
  return when || place ? `${when}|${place}`.slice(0, 200) : '';
}

/**
 * An invite's notes with Board's part brought up to date: Board's own invite
 * is all Board's; on the organizer's own event, what they wrote stays, and
 * Board's part (from NOTES_START on) follows it. Google keeps notes edited in
 * Calendar as HTML, so Board's part goes in the same way there.
 */
export function withNotes(existing, notes) {
  const was = String(existing || '');
  const html = /<\/?(br|p|div|span|b|i|u|ul|ol|li|a)\b/i.test(was);
  // Board's part as it reads now, or as it read before (replaced the same way, never added twice)
  const at = [NOTES_START, ...OLD_NOTES_STARTS].map((k) => was.indexOf(k)).filter((i) => i >= 0).sort((a, b) => a - b)[0] ?? -1;
  const before = (at >= 0 ? was.slice(0, at) : was).replace(/(\s|&nbsp;|<br\s*\/?>|<(p|div|span)[^>]*>)+$/i, '');
  const ours = html ? notes.split('\n').map((l) => l.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')).join('<br>') : notes;
  return before ? `${before}${html ? '<br><br>' : '\n\n'}${ours}` : ours;
}

/**
 * The organizer's own notes without another call's joining details, since Google Meet is the board's call (Peter,
 * Nov 2 2026): Teams' block (between its two long rules), a line that's only a Teams, Zoom or Webex link, and a
 * "Teams link" in their words is the Google Meet link now
 */
export function withoutCall(text) {
  return String(text || '')
    .replace(/_{60,}(?:\s|&nbsp;|<br\s*\/?>|<\/?(?:p|div|span|b|strong|font)[^>]*>)*Microsoft Teams[\s\S]*?_{60,}/gi, '')
    .replace(/^[ \t]*https:\/\/\S*(?:zoom\.us|teams\.microsoft|teams\.live|webex)\S*[ \t]*$/gim, '')
    .replace(/\b(?:Microsoft )?Teams link\b/g, 'Google Meet link')
    .replace(/\n{3,}/g, '\n\n');
}
/** A short fingerprint of what Board puts on the invite quietly (its name and its notes), to see when either has changed since */
const notesKey = (m) => {
  let h = 0x811c9dc5;
  for (const c of `${inviteTitle(m)}\n${inviteNotes(m)}`) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0;
  return h.toString(36);
};

const meetCodeOf = (ev) => ev?.conferenceData?.conferenceId || (String(ev?.hangoutLink || '').match(/meet\.google\.com\/([a-z]{3}-[a-z]{4}-[a-z]{3})/) || [])[1] || '';

/** Google sometimes answers a new Meet as still being made: asked again (three times, a second apart) until it has its link */
export async function meetReady(token, path, ev, fetchImpl) {
  for (let i = 0; i < 3 && !ev?.hangoutLink && ev?.conferenceData?.createRequest?.status?.statusCode === 'pending'; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    ev = await gcal(token, 'GET', path, null, fetchImpl);
  }
  return ev;
}

/** When an invite went, in words: "a moment ago", "12 minutes ago", "on Nov 12" */
const sentWords = (iso, now) => {
  const ms = now - Date.parse(iso || '');
  if (!Number.isFinite(ms)) return '';
  const n = Math.floor(ms / 60000);
  if (n < 1) return 'a moment ago';
  if (n < 60) return n === 1 ? 'a minute ago' : `${n} minutes ago`;
  return `on ${longDate(easternParts(iso)?.date || String(iso).slice(0, 10)).replace(/^\w+, /, '').replace(/, \d{4}$/, '')}`;
};

/**
 * Send the meeting's invite, or bring the one it has (Board's, or the
 * organizer's own from the calendar) up to date: guests, Meet, the place,
 * and for Board's own invite the day and time. → the meeting
 * Google emails the guests only for a real change: someone new on it, its day, time or place, its Meet link, or one
 * coming back from cancelled. Its name or notes alone change quietly. `press`: a person pressed Send the invite; with
 * nothing to change on an invite already out (a second tab that never heard it went), nobody is emailed again and
 * they're told (409, `already`). Never for a meeting held whose invite is a record, nor a new one for a meeting held,
 * nor one kept off the board page (noInviteFor), nor one being deleted; one deleted while Google was answering has its
 * invite taken back off the calendar (404, `gone`). One send of a meeting's invite at a time (claimInvite): another
 * (two tabs, both founders, a press while the heartbeat sends the same change) is refused before anything is read
 * (409, `sending`), so Google emails the guests once
 */
export async function sendInvite(env, id, { fetchImpl = fetch, now = Date.now(), by = '', quiet = false, press = false } = {}) {
  if (!env.GOOGLE_CALENDAR_KEY) throw Object.assign(new Error('Google Calendar isn’t set up (GOOGLE_CALENDAR_KEY)'), { status: 503 });
  const mark = await claimInvite(env.DB, id, { now, by });
  if (!mark) {
    // (a send that finished, whose claim didn't come off: said as gone, never as going out. Board QA round 12)
    if (await claimFinished(env.DB, id)) throw Object.assign(new Error('The invite went a moment ago, so nobody was emailed again.'), { status: 409, extra: { already: true } });
    // (`lookAgain`: the invite is written on the meeting once Google has it, so the page looks again by itself. Round 12)
    throw Object.assign(new Error(await busyWords(env.DB, id)), { status: 409, extra: { sending: true, lookAgain: true } });
  }
  try {
    return await sendClaimed(env, id, { fetchImpl, now, quiet, press });
  } catch (err) {
    // (People not answering: nothing went to Google, said as nothing sent: Board QA round 10)
    throw asSend(err);
  } finally {
    await letGoOf(env.DB, id, mark);
  }
}

/** A send of a meeting's invite that never finished (the page closed, the Worker stopped) lets the next one go after this */
const INVITE_HOLD_MS = 2 * 60 * 1000;
const sendingKey = (id) => `board-invite-sending:${id}`;
/** Sent by itself (the heartbeat, the hourly put-back, the year's invites) rather than by a person's press */
const byBoard = (by) => !by || by === 'Board';
/**
 * The meeting's invite claimed for this send alone, as the board's emails are (./_board.js sendOnce): taken before
 * anything is read, so a second send waits for the first's answer and reads the meeting as it left it. → the claim's
 * own mark (only it is let go of), or '' while another send has it. A claim older than two minutes is taken over
 */
async function claimInvite(DB, id, { now, by }) {
  await readState(DB, sendingKey(id)); // (makes the table)
  const mark = JSON.stringify({ by: byBoard(by) ? 'Board' : String(by), n: crypto.randomUUID() });
  // (its answer lost: the claim there with this mark is this send's, and it goes on. Board QA round 14)
  const mine = await claimOwn(() => DB.prepare('INSERT INTO board_state (key, data, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at WHERE board_state.updated_at < ?')
    .bind(sendingKey(id), mark, new Date(now).toISOString(), new Date(now - INVITE_HOLD_MS).toISOString()).run(),
  async () => (await DB.prepare('SELECT data FROM board_state WHERE key = ?').bind(sendingKey(id)).first())?.data === mark);
  return mine ? mark : '';
}
/** Let go of this send's claim (never another's that took over a stale one): a claim that won't come off expires */
async function letGoOf(DB, id, mark) {
  await DB.prepare('DELETE FROM board_state WHERE key = ? AND data = ?').bind(sendingKey(id), mark).run().catch((err) => console.error('[board-invite] send claim', err.message));
}
/** Whether the send holding a meeting's invite claim has finished: the meeting's invite written at or after the claim */
async function claimFinished(DB, id) {
  const r = await DB.prepare("SELECT s.updated_at AS held, json_extract(m.data, '$.invite.updatedAt') AS wrote FROM board_state s JOIN board_meetings m ON m.id = ? WHERE s.key = ?")
    .bind(id, sendingKey(id)).first().catch(() => null);
  return !!r?.held && !!r.wrote && String(r.wrote) >= String(r.held);
}
/** What a press is told while another send of the same invite is under way */
async function busyWords(DB, id) {
  const other = (await readState(DB, sendingKey(id)).catch(() => ({}))).by;
  const from = !other ? 'from another tab or from Board' : byBoard(other) ? 'from Board by itself' : 'from another tab';
  return `This meeting’s invite is going out ${from} right now. Look again in a moment.`;
}

async function sendClaimed(env, id, { fetchImpl, now, quiet, press }) {
  const m = await getMeeting(env.DB, id);
  // (gone with its delete still under way: that's what stopped it. Its invite's cancel goes after the delete's own write
  // now, ./deleteWithInvite. Board QA round 15)
  if (!m) throw (await beingDeleted(env.DB, id, now)) ? Object.assign(new Error(BEING_DELETED), { status: 409 }) : Object.assign(new Error('That meeting is gone'), { status: 404 });
  if (!m.date) throw Object.assign(new Error('Give the meeting a date first'), { status: 400 });
  // (a tab left open on a meeting since held, or a request made by hand: read after the claim, so a send that finished a
  // moment ago is seen)
  const why = noInviteFor(m, now);
  if (why) throw Object.assign(new Error(why), { status: 409 });
  // Board's invite (sent before, or new), from whoever it came from
  const organizer = m.invite?.organizer || await organizerFor(env.DB);
  if (!organizer) throw Object.assign(new Error('No one to send it from: add yourself in Board → Members'), { status: 409 });
  const token = await accessToken(env, organizer, { fetchImpl, now });
  const cal = `/calendars/${encodeURIComponent(organizer)}/events`;
  const eventId = m.invite?.eventId || eventIdFor('board', m.id);
  const prior = m.invite;
  // A meeting held (moved to a day gone by, its invite on its way there) keeps the board of its day: nobody comes on or
  // off it (Board QA round 5). One still to be held follows People → Board in the same send, as the heartbeat's follow
  // would (followOf), or someone who left would stay on it for good, looking like a guest added by hand
  const held = meetingHeld(m, now);
  // Who is on the board and who runs Board, read for certain before Google is asked anything: one that didn't answer
  // throws (./_board-roles.js), so nothing is sent, never an invite to nobody nor its answers wiped (Board QA round 10)
  const [everyone, guests, admins] = await Promise.all([activeBoard(env.DB), held ? [] : guestsFor(env.DB), boardAdmins(env.DB)]);
  const board = everyone.map((p) => ({ slug: p.slug, email: normEmail(p.email) })).filter((p) => isEmail(p.email));
  const runs = new Set(admins.map(normEmail));
  let existing = null;
  try { existing = await gcal(token, 'GET', `${cal}/${encodeURIComponent(eventId)}`, null, fetchImpl); } catch (err) { if (err.status !== 404 && err.status !== 410) throw err; }
  // Google Meet is every board meeting's call (Peter, Nov 2 2026): a Teams or Zoom call on the organizer's event comes
  // off it first, without emailing anyone, so Meet replaces it instead of sitting beside it (Google's docs don't say a
  // Meet request alone swaps one out). Their notes lose its joining details below. Should Google refuse to take it off,
  // the invite still goes out with Meet asked for, as it did before, rather than not at all
  if (existing && !existing.hangoutLink && existing.conferenceData && existing.status !== 'cancelled') {
    try {
      existing = await gcal(token, 'PATCH', `${cal}/${encodeURIComponent(eventId)}?conferenceDataVersion=1&sendUpdates=none`, { conferenceData: null }, fetchImpl);
    } catch (err) { if (err.status !== 400 && err.status !== 403) throw err; }
  }
  // Board made the event, so its notes are all Board's; on the organizer's own event (taken from their calendar before
  // Nov 2 2026), their words stay above Board's
  const ours = eventId === eventIdFor('board', m.id);
  // Who Board put on and isn't on the board now (left, or a new address): off it, unless that's over half of them at
  // once (a bad read: nothing comes off, and the follow says so)
  const plan = prior && !held ? followOf(prior, board) : { add: [], drop: [] };
  const off = plan.drop.length && plan.drop.length <= Object.keys(prior?.who || {}).length / 2 ? new Set(plan.drop) : new Set();
  // ...and whoever Board put on as running Board (Settings → Who runs Board) and doesn't now, unless they're on the board
  // (Board QA round 6: taken off Who runs Board, they kept every invite and its Meet link)
  if (!held) for (const e of adminsOff(prior, runs, board)) off.add(e);
  const kept = (existing?.attendees || []).filter((a) => !off.has(normEmail(a.email)));
  const have = new Set(kept.map((a) => normEmail(a.email)));
  const added = guests.filter((e) => !have.has(e) && e !== organizer);
  const attendees = [...kept, ...added.map((email) => ({ email }))];
  const notes = ours ? inviteNotes(m) : withNotes(withoutCall(existing?.description), inviteNotes(m));
  const place = placeOf(m);
  // Its name says which meeting and how to come, on the organizer's own event too (Peter, Nov 2 2026)
  const title = inviteTitle(m);
  // A Teams or Zoom link written as the place: Google Meet is the call now, so the place is the place (or nothing)
  const callAsPlace = !existing?.hangoutLink && CALL_LINK.test(String(existing?.location || '').trim());
  // What the guests would be emailed about, against the event as Google has it now: someone new on it, its day or time,
  // its place, the Meet link it's getting, or its coming back from cancelled. Its name and notes alone aren't one
  const want = times(m);
  const live = existing && existing.status !== 'cancelled';
  const loud = !live || added.length > 0 || off.size > 0 || !existing.hangoutLink || slotOf(existing.start) !== slotOf(want.start) || slotOf(existing.end) !== slotOf(want.end)
    || (place ? String(existing.location || '') !== place : callAsPlace);
  // A person pressing it for an invite that's out with everything as it is now (the event as Google has it, and its name
  // and notes as Board last put them there): nothing goes, and they're told
  if (press && prior?.sentAt && !loud && notesKey(m) === prior.notes) {
    // Everything on it as it is now (made in Google by hand, say): Board's record of the invite says so too, and a change
    // waiting to go onto it is done, so the heartbeat never tries it again nor tells the staff it can't (Board QA round 7)
    if (prior.place !== (place || existing?.location || '') || prior.when !== whenOf(m)) {
      await setOnMeeting(env.DB, id, { invite: { ...prior, place: place || existing?.location || '', location: existing?.location || '', when: whenOf(m), updatedAt: new Date(now).toISOString() } }, { was: m });
    }
    await env.DB.prepare('DELETE FROM board_state WHERE key = ?').bind(pendingKey(id)).run().catch((err) => console.error('[board-invite] pending', err.message));
    // (a change the staff were told couldn't reach it has, so they hear it did)
    await sayChangeReached(env, id, `The change to ${inviteTitle(m)} is on its calendar invite now`);
    const when = sentWords(prior.sentAt, now);
    throw Object.assign(new Error(`The invite is already out${when ? ` (sent ${when})` : ''}, with everything as it is now, so nobody was emailed again.`), { status: 409, extra: { already: true } });
  }
  // Only the name or notes changed and nobody's new: the invite changes without Google emailing the board
  // (someone coming off hears from Google, as with the follow: only they're told when nothing else changed)
  const send = existing && (quiet ? !added.length && !off.size : !loud) ? 'none' : 'all';
  // The day, time and place are Board's, on the organizer's own event too (an event's own place stays while Board has none)
  const body = {
    attendees,
    ...(place ? { location: place } : callAsPlace ? { location: '' } : {}),
    ...(existing?.hangoutLink ? {} : { conferenceData: { createRequest: { requestId: `board-${m.id}-${now}`, conferenceSolutionKey: { type: 'hangoutsMeet' } } } }),
    summary: title,
    ...times(m),
    ...(notes !== (existing?.description || '') ? { description: notes } : {}),
    guestsCanSeeOtherGuests: true,
  };
  // A meeting being deleted gets nothing (deleteWithInvite): looked at last thing before Google emails anyone
  if (await beingDeleted(env.DB, id, now)) throw Object.assign(new Error(BEING_DELETED), { status: 409 });
  // A deleted event keeps its id at Google (as cancelled): it's brought back, never made again
  const written = existing
    ? await gcal(token, 'PATCH', `${cal}/${encodeURIComponent(eventId)}?conferenceDataVersion=1&sendUpdates=${send}`, existing.status === 'cancelled' ? { status: 'confirmed', ...times(m), summary: title, ...body } : body, fetchImpl)
    : await gcal(token, 'POST', `${cal}?conferenceDataVersion=1&sendUpdates=all`, { id: eventId, ...times(m), summary: title, ...body }, fetchImpl);
  // From here on Google has it (and has emailed the guests when it says so): nothing after this is said as nothing sent.
  // Its Meet link looked for a moment, and Google's answer to the write kept when that look doesn't answer
  const ev = await meetReady(token, `${cal}/${encodeURIComponent(eventId)}`, written, fetchImpl).catch((err) => { console.error('[board-invite] Meet link', id, err?.message || err); return written; });
  const meet = ev.hangoutLink || '';
  const at = new Date(now).toISOString();
  // Who's on it now and how they answered, by board member, as Google has it: someone just added is invited at once,
  // not only once the calendar is next read (up to an hour)
  const bySlug = Object.fromEntries(board.map((p) => [p.email, p.slug]));
  const replies = {};
  for (const a of ev.attendees || attendees) {
    const slug = bySlug[normEmail(a.email)];
    if (slug) replies[slug] = ['accepted', 'declined', 'tentative'].includes(a.responseStatus) ? a.responseStatus : 'invited';
  }
  const on = new Set((ev.attendees || attendees).map((a) => normEmail(a.email)));
  // Board's own on it: the board on it now, and anyone Board put on who's still there (one held, a bad read held back,
  // keeps their place in it, so the follow can take them off once it may)
  const who = {
    ...Object.fromEntries(Object.entries(prior?.who || {}).filter(([, e]) => on.has(e))),
    ...Object.fromEntries(Object.entries(bySlug).filter(([e]) => on.has(e)).map(([e, slug]) => [slug, e])),
  };
  const invite = {
    eventId: ev.id || eventId, organizer, sentAt: prior?.sentAt || at, updatedAt: at, meet, guests: (ev.attendees || attendees).length,
    emails: (ev.attendees || attendees).map((a) => normEmail(a.email)), place: place || ev.location || '', location: ev.location || '', when: whenOf(m), notes: notesKey(m),
    replies, who,
    // (who's on it as running Board: only they come off it once they don't, never a guest added by hand)
    admins: held ? (prior?.admins || []) : [...runs].filter((e) => on.has(e)),
  };
  // Google Meet is the meeting's video call from now on. Onto the meeting as it is now, in one write (setOnMeeting): a
  // save made meanwhile stays, and the invite that went is never lost to one. Tried three times (a database that didn't
  // answer for a moment); when even that can't be written, the invite went and the answer says so, never "something went
  // wrong … then try again": Google has it as it is now, so a press again finds nothing to email anyone and notes it,
  // and the heartbeat's look puts it on the meeting without emailing anyone (Board QA round 12, Nov 23 2026)
  let saved;
  for (let i = 0; ; i++) {
    try { saved = await setOnMeeting(env.DB, id, { invite, inviteGone: '', ...(meet ? { video: meet } : {}) }, { was: m }); break; } catch (err) {
      console.error('[board-invite] noting the invite', id, err?.message || err);
      if (i >= 2) throw Object.assign(new Error(send === 'all' ? INVITE_WENT_UNNOTED : INVITE_CHANGED_UNNOTED), { went: true });
      await new Promise((r) => setTimeout(r, 40 * (i + 1)));
    }
  }
  if (saved) {
    // (the staff, told a change couldn't reach it: it has now, however it went)
    await sayChangeReached(env, id, `The change to ${inviteTitle(saved)} is on its calendar invite now`);
    return saved;
  }
  // Deleted while Google was answering (another tab, the other admin): the invite it just sent comes back off the
  // calendar, and Google tells everyone on it, so nobody keeps a meeting that isn't there
  await takeBack(env, { ...m, invite }, { fetchImpl, now });
  throw Object.assign(new Error('This meeting was deleted while its invite was going out, so Board took the invite back off the calendar and Google told everyone on it.'), { status: 404, extra: { gone: true } });
}

/**
 * Why a meeting gets no calendar invite, and no change to the one it has ('' when it can): a new one for a meeting
 * already held (./board-shared.js meetingHeld: its day gone by, the chair ended it, or on its day its minutes are in or
 * its end time has passed); a change to one that's a record (inviteIsRecord: the meeting held, and the invite's own
 * slot held too); one kept off the board page (notBoard: a coffee, another organization's board), which isn't the
 * board's to be invited to. An invite still ahead of a meeting held (moved to a day gone by) is live: it goes with the
 * meeting to its day, and Google emails the guests (Board QA round 4, Nov 21 2026)
 */
// (the one rule, in the module Board's editor imports too, so it never offers what the site refuses)
export { noInviteFor };

const BEING_DELETED = 'This meeting is being deleted, so its invite didn’t go.';
/** Said when Google has the invite (and emailed the guests) and the site couldn't note it on the meeting just now */
export const INVITE_WENT_UNNOTED = 'Google emailed the guests. The site couldn’t note it on the meeting just now; this page shows it in a moment, and nobody is emailed it again.';
export const INVITE_CHANGED_UNNOTED = 'It’s on the calendar. The site couldn’t note it on the meeting just now; this page shows it in a moment.';
const deletingKey = (id) => `board-deleting:${id}`;
/** A delete under way (deleteWithInvite's mark, for as long as Google might take): two minutes at most, should it never finish */
async function beingDeleted(DB, id, now) {
  const row = await DB.prepare('SELECT updated_at FROM board_state WHERE key = ?').bind(deletingKey(id)).first().catch(() => null);
  return !!row && now - Date.parse(row.updated_at) < 2 * 60 * 1000;
}

/**
 * An invite whose meeting was deleted, off the calendar. Should Google refuse, the staff hear of it: it can't stay there
 * unsaid → whether it was cancelled (cancelInvite)
 */
async function takeBack(env, m, { fetchImpl, now }) {
  try {
    return await cancelInvite(env, m, { fetchImpl, now });
  } catch (err) {
    console.error('[board-invite] taking back', m.id, err.message);
    await sayInviteProblem(env, `orphan:${m.invite.eventId}`, {
      title: 'A deleted board meeting’s invite is still on the calendar',
      detail: `The meeting on ${m.date} was deleted while its invite was going out, and Google didn’t take the invite back off: ${String(err.message).replace(/\S+@\S+/g, '…').slice(0, 200)}`,
      fix: `Delete “${inviteTitle(m)}” from the organizer’s Google Calendar, and say yes to emailing the guests.`,
    });
    throw Object.assign(new Error(`This meeting was deleted while its invite was going out, and Google didn’t take the invite back off the calendar. Delete “${inviteTitle(m)}” from the organizer’s Google Calendar, and say yes to emailing the guests.`), { status: 502 });
  }
}

/**
 * A meeting deleted in Board, and its invite off the board's calendars (Google tells everyone on it). Marked as being
 * deleted first, so an invite pressed meanwhile doesn't go (sendInvite: a claim, no one's work, so a read failing after
 * it is said as nothing changed); then the meeting and everything kept beside it go in ONE write that also owes its
 * invite's cancel, taken from the meeting as that write finds it, so an invite recorded a moment before (Send the
 * invite landing just then) comes off too (_board.js deleteMeeting). The cancel goes once, after the write
 * (cancelOwed): Google refusing just now leaves it owed, tried again by the heartbeat, and the staff told after a day of
 * it, and again when it gets through, as a change that can't reach its invite is (Board QA round 15, Nov 26 2026: the
 * invite was cancelled, Google emailed everyone, and then the meeting's files, RSVPs and notes stayed with no meeting
 * when one of the steps after it failed). An invite whose Google write lands after the meeting has gone takes itself
 * back (sendInvite). → { meeting: the meeting deleted (null: gone already), cancelled, later: words when the cancel is
 * still to go }
 */
export async function deleteWithInvite(env, id, { fetchImpl = fetch, now = Date.now() } = {}) {
  await readState(env.DB, deletingKey(id)); // (makes the table)
  // (its answer lost: the mark there with this time is this delete's, and it goes on)
  const mark = new Date(now).toISOString();
  await notWork(() => landedOr(() => env.DB.prepare('INSERT INTO board_state (key, data, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET updated_at = excluded.updated_at')
    .bind(deletingKey(id), '{}', mark).run(), async () => (await env.DB.prepare('SELECT updated_at FROM board_state WHERE key = ?').bind(deletingKey(id)).first())?.updated_at === mark));
  try {
    const m = await getMeeting(env.DB, id);
    // (gone already: what a delete that stopped partway before Nov 26 2026 left beside it goes now, in the same one write)
    const owes = {};
    const last = await deleteMeeting(env, id, { was: m, owes });
    if (!last) return { meeting: null, cancelled: false };
    // Whether a cancel is owed is the delete's own write's to say (a meeting with no invite owes none), never a read
    // after it whose failure is taken as Google turning it away. Board QA round 16, Nov 29 2026: a meeting with no invite
    // was deleted and the page said Google didn't take its invite off. Only a write whose answer was lost looks, and
    // that look failing too says the cancel goes by itself, only when the meeting as read had an invite
    let owed = owes.cancel;
    let sent = { cancelled: false };
    if (owed === undefined) {
      try { owed = await env.DB.prepare('SELECT data FROM board_state WHERE key = ?').bind(INVITE_CANCEL(id)).first(); } catch (err) {
        console.error('[board-invite] a deleted meeting’s owed cancel', id, err?.message || err);
        owed = null;
        // (owed by the write when the meeting had an invite: the heartbeat sends it, and Google wasn't asked yet)
        if (m?.invite?.eventId) sent = { cancelled: false, later: CANCEL_SOON };
      }
    }
    if (owed) sent = await cancelOwed(env, id, { fetchImpl, now, row: owed });
    // (a change still waiting for its invite had nothing to go onto: it went in the write, and the staff told it couldn't
    // reach it hear the meeting was deleted, never asked to press Send the invite on a meeting that isn't there)
    await sayChangeReached(env, id, `${inviteTitle(last)} was deleted, so nothing is left to go onto its invite`);
    return { meeting: last, cancelled: sent.cancelled, ...(sent.later ? { later: sent.later } : {}) };
  } finally {
    await notWork(() => env.DB.prepare('DELETE FROM board_state WHERE key = ?').bind(deletingKey(id)).run()).catch((err) => console.error('[board-invite] delete mark', err.message));
  }
}

/** Said when a deleted meeting's invite couldn't come off the calendar just now: it's owed, and goes by itself */
export const CANCEL_LATER = 'Google didn’t take its calendar invite off just now, so Board tries again by itself in a few minutes, and Google emails everyone on it then.';
/** Said when the delete's write owes its invite's cancel and the site couldn't send it just now (Google not asked yet): it goes by itself */
export const CANCEL_SOON = 'Board takes its calendar invite off by itself in a few minutes, and Google emails everyone on it then.';
/**
 * A deleted meeting's invite off the calendar, once, from what its delete owed (`invite-cancel:<id>`, the meeting as it
 * went: _board.js deleteMeeting): gone once Google has it, or once there's nothing to take off (one that's a record, or
 * never sent). Google refusing keeps it owed, a while later each time (RETRY_MS); after a day of it the staff hear, once,
 * and again when it gets through. A second cancel of the same event is Google's "gone", never a second email. Never
 * throws → { cancelled, later }
 */
async function cancelOwed(env, id, { fetchImpl = fetch, now = Date.now(), row = null } = {}) {
  let r = row;
  try {
    r ||= await env.DB.prepare('SELECT data FROM board_state WHERE key = ?').bind(INVITE_CANCEL(id)).first();
    if (!r) return { cancelled: false };
    const owed = parseState(r.data);
    const m = { ...(owed.meeting || {}), id };
    let cancelled;
    try {
      cancelled = await cancelInvite(env, m, { fetchImpl, now });
    } catch (err) {
      console.error('[board-invite] cancelling a deleted meeting’s invite', id, err?.message || err);
      const tries = (owed.tries || 0) + 1;
      const since = owed.failedSince || new Date(now).toISOString();
      let told = !!owed.told;
      if (!told && now - Date.parse(since) >= TELL_AFTER_MS) {
        await sayInviteProblem(env, `cancel:${id}`, {
          title: 'A deleted board meeting’s invite is still on the calendar',
          detail: `The meeting on ${m.date || 'its day'} was deleted in Board, and Google has turned its invite’s cancel away for a day: ${String(err?.message || err).replace(/\S+@\S+/g, '…').slice(0, 200)}`,
          fix: `Delete “${inviteTitle(m)}” from the organizer’s Google Calendar, and say yes to emailing the guests. Board keeps trying until then.`,
        });
        told = true;
      }
      await env.DB.prepare('UPDATE board_state SET data = ?, updated_at = ? WHERE key = ? AND data = ?')
        .bind(JSON.stringify({ ...owed, tries, failedSince: since, told, retryAt: new Date(now + RETRY_MS[Math.min(tries, RETRY_MS.length) - 1]).toISOString() }), new Date(now).toISOString(), INVITE_CANCEL(id), r.data).run()
        .catch((e) => console.error('[board-invite] a cancel’s tries', id, e?.message || e));
      return { cancelled: false, later: CANCEL_LATER };
    }
    await env.DB.prepare('DELETE FROM board_state WHERE key = ? AND data = ?').bind(INVITE_CANCEL(id), r.data).run()
      .catch((e) => console.error('[board-invite] a cancel that went', id, e?.message || e));
    if (owed.told) await sayInviteFixed(env, `cancel:${id}`, `${inviteTitle(m)}: its invite is off the calendar now`).catch((e) => console.error('[board-invite] a cancel that went, told', id, e?.message || e));
    return { cancelled };
  } catch (err) {
    // (the owed row couldn't be read: whether one is owed can't be told from here, so nothing is said of Google, which
    // wasn't asked; the heartbeat finds what's owed. Board QA round 16: never Google's "tries again" over a read that failed)
    console.error('[board-invite] a deleted meeting’s invite', id, err?.message || err);
    return { cancelled: false };
  }
}
/** Heartbeat: each deleted meeting's invite still owed its cancel, once its wait is over (cancelOwed). Never throws */
async function settleCancels(env, { fetchImpl, now }) {
  try {
    const rows = (await env.DB.prepare('SELECT key, data FROM board_state WHERE key >= ? AND key < ?').bind(INVITE_CANCEL(''), `${INVITE_CANCEL('').slice(0, -1)};`).all()).results || [];
    for (const r of rows) {
      const id = r.key.slice(INVITE_CANCEL('').length);
      const owed = parseState(r.data);
      if (owed.retryAt && now < Date.parse(owed.retryAt)) continue;
      // (a delete under way sends its own, right after its write)
      if (await beingDeleted(env.DB, id, now)) continue;
      await cancelOwed(env, id, { fetchImpl, now, row: r });
    }
  } catch (err) { console.error('[board-invite] owed cancels', err?.message || err); }
}

/**
 * A meeting deleted in Board: its invite comes off the calendar, and Google tells everyone on it. Nothing for one never
 * invited, or one whose invite is a record (./board-shared.js inviteIsRecord: the meeting held, and the invite's own day
 * and time held too). A meeting moved to a day gone by whose invite is still ahead has it cancelled: it would stay on
 * the board's calendars for good. The Advisory Board's meetings (./_advisory-meetings.js) keep their invite the same way
 * (eventId, organizer, when), and go by the same rule. → whether an invite was cancelled
 */
export async function cancelInvite(env, m, { fetchImpl = fetch, now = Date.now() } = {}) {
  if (!m?.invite?.eventId || !m.invite.organizer || m.practice || !isDate(m.date) || inviteIsRecord(m, now)) return false;
  if (!env.GOOGLE_CALENDAR_KEY) throw Object.assign(new Error('Google Calendar isn’t set up (GOOGLE_CALENDAR_KEY), so its invite can’t come off the calendar'), { status: 503 });
  const token = await accessToken(env, m.invite.organizer, { fetchImpl, now });
  try {
    await gcal(token, 'DELETE', `/calendars/${encodeURIComponent(m.invite.organizer)}/events/${encodeURIComponent(m.invite.eventId)}?sendUpdates=all`, null, fetchImpl);
  } catch (err) {
    if (err.status !== 404 && err.status !== 410) throw err;
  }
  return true;
}

const SETTLE_MS = 2 * 60 * 1000;
// Each meeting's change waiting to go onto its invite, in a row of its own (`invite-pending:<id>`): two meetings saved
// at the same moment never write over each other's (Board QA round 5, Nov 21 2026). Before then they were all one row,
// `invite-pending`, which the heartbeat moves into rows of their own (movePendingOver)
const PENDING = 'invite-pending';
const pendingKey = (id) => `${PENDING}:${id}`;
const parseState = (x) => { try { return JSON.parse(x || '{}') || {}; } catch { return {}; } };
/** Every change waiting to go onto its invite: { meetingId: { key, at, tries?, failedSince?, retryAt? } } */
export async function pendingInvites(DB) {
  await readState(DB, PENDING); // (makes the table)
  const rows = (await DB.prepare("SELECT key, data FROM board_state WHERE key >= 'invite-pending:' AND key < 'invite-pending;'").all()).results || [];
  return Object.fromEntries(rows.map((r) => [r.key.slice(PENDING.length + 1), parseState(r.data)]));
}
/** A waiting change gone (sent, or nothing left to send), only if it's still the one read: one noted meanwhile stays */
const dropPending = (DB, id, was) => DB.prepare('DELETE FROM board_state WHERE key = ? AND data = ?').bind(pendingKey(id), JSON.stringify(was)).run();
/** A waiting change's tries written onto it, only if it's still the one read */
const retryPending = (DB, id, was, next) => DB.prepare('UPDATE board_state SET data = ?, updated_at = ? WHERE key = ? AND data = ?')
  .bind(JSON.stringify(next), new Date().toISOString(), pendingKey(id), JSON.stringify(was)).run();
/** One noted, unless one is waiting already */
const addPending = (DB, id, entry) => DB.prepare('INSERT OR IGNORE INTO board_state (key, data, updated_at) VALUES (?, ?, ?)').bind(pendingKey(id), JSON.stringify(entry), new Date().toISOString()).run();
/** The one row of before Nov 21 2026, into a row each (one written meanwhile by a page still on the old code: next beat) */
async function movePendingOver(DB) {
  const row = await DB.prepare('SELECT data FROM board_state WHERE key = ?').bind(PENDING).first();
  if (!row) return;
  for (const [id, p] of Object.entries(parseState(row.data))) if (p?.key) await addPending(DB, id, p);
  await DB.prepare('DELETE FROM board_state WHERE key = ? AND data = ?').bind(PENDING, row.data).run();
}

// The staff were told a meeting's change couldn't reach its invite (`invite-told:<id>`): whatever gets it there after
// (the heartbeat, a press of Send the invite, a later save that goes), or its having nothing left to send, says so in the
// same post (Board QA round 5)
const toldKey = (id) => `invite-told:${id}`;
async function sayChangeReached(env, id, what) {
  try {
    const told = await readState(env.DB, toldKey(id));
    if (!told.at) return;
    await sayInviteFixed(env, `refresh:${id}`, what);
    await env.DB.prepare('DELETE FROM board_state WHERE key = ?').bind(toldKey(id)).run();
  } catch (err) { console.error('[board-invite] told', err.message); }
}
/** What changed since the invite went out: its place, its day or time, or its name and notes; '' when nothing (or once it's a record: noInviteFor) */
const changeOf = (m, now = Date.now()) => {
  if (!m?.invite?.eventId || noInviteFor(m, now)) return '';
  const loud = loudChange(m);
  const notes = notesKey(m) !== m.invite.notes ? notesKey(m) : '';
  return loud || notes ? `${loud}|${notes}` : '';
};
/** A change the board is emailed about (the place, the day or time); the name and notes alone aren't one */
const loudChange = (m) => {
  const place = placeOf(m) && placeOf(m) !== m.invite.place ? placeOf(m) : '';
  const when = whenOf(m) !== m.invite.when ? whenOf(m) : '';
  return place || when ? `${place}|${when}` : '';
};

/**
 * What a meeting's save writes for its invite, in the save's OWN write (_board.js saveMeetingAs, as `also`): a new
 * place, day or time (or its name and notes) for an invite that's out is owed to the invite by that write, and goes to
 * Google once it has stood for two minutes (maybeRefreshInvites, on the heartbeat), so a place typed a word at a time
 * sends the board Google's update email once; undone, or now a record (noInviteFor), what was waiting goes in the same
 * write, and the staff told it couldn't go hear so (`after`: Board QA round 6). Read before the write, so its read
 * failing refuses the save with nothing changed. Board QA round 15, Nov 26 2026: it was a step after the save that
 * caught its own failure, so a new place saved while it failed never reached the invite, and nobody was told.
 * `m`: the meeting as the save writes it. → { also: [{ sql ending in a WHERE, bind }], after(env) } | null
 */
export async function inviteStep(DB, m, { now = Date.now() } = {}) {
  if (!m?.invite) return null;
  const key = changeOf(m, now);
  const was = await readState(DB, pendingKey(m.id));
  if (!key) {
    return was.key ? {
      also: [{ sql: 'DELETE FROM board_state WHERE key = ? AND data = ?', bind: [pendingKey(m.id), JSON.stringify(was)] }],
      after: (env) => sayChangeReached(env, m.id, `Nothing is left to go onto the invite of ${inviteTitle(m)}`),
    } : null;
  }
  if (was.key === key) return null;
  const at = new Date(now).toISOString();
  return { also: [{ sql: 'INSERT OR REPLACE INTO board_state (key, data, updated_at) SELECT ?, ?, ? WHERE 1', bind: [pendingKey(m.id), JSON.stringify({ key, at }), at] }] };
}
/**
 * A meeting's change noted for its invite on its own (inviteStep's statements, written alone), for a caller with no
 * write of its own to put them in. Never throws
 */
export async function noteInviteChange(env, m, { now = Date.now() } = {}) {
  try {
    const step = await inviteStep(env.DB, m, { now });
    if (!step) return;
    for (const x of step.also) await env.DB.prepare(x.sql).bind(...x.bind).run();
    await step.after?.(env);
  } catch (err) {
    console.error('[board-invite] note', err.message);
  }
}

/**
 * The heartbeat: each change that has settled, onto its invite. One whose invite is being sent right now (a press, from
 * another tab) is left for the next beat, by when it has gone or is still to go. One Google turned away stays to go
 * again, a while later each time (5 minutes, half an hour, 2 hours, then every 6), and after a day of it the staff hear,
 * once: a new place or day never stays off the board's calendars unsaid. → the meeting ids updated. Never throws.
 */
export async function maybeRefreshInvites(env, { fetchImpl = fetch, now = Date.now() } = {}) {
  try {
    if (!env.DB || !env.GOOGLE_CALENDAR_KEY) return [];
    const reworded = await rewordInvites(env, { fetchImpl, now });
    // (deleted meetings' invites still owed their cancel: Board QA round 15)
    await settleCancels(env, { fetchImpl, now });
    await movePendingOver(env.DB);
    await noteMovedBack(env, now);
    const due = Object.entries(await pendingInvites(env.DB)).filter(([, p]) => p.key && now - Date.parse(p.at) >= SETTLE_MS && !(p.retryAt && now < Date.parse(p.retryAt)));
    if (!due.length) return reworded;
    const sent = [...reworded];
    for (const [id, p] of due) {
      let m = null;
      try {
        m = await getMeeting(env.DB, id);
        if (changeOf(m, now)) { await sendInvite(env, id, { fetchImpl, now, quiet: !loudChange(m) }); sent.push(id); }
        else await sayChangeReached(env, id, `Nothing is left to go onto the invite of ${m ? inviteTitle(m) : 'a board meeting since deleted'}`);
        await dropPending(env.DB, id, p);
      } catch (err) {
        // (being sent right now, from a tab or by Board: left as it is for the next beat. People not answering: the
        // same, never counted as Google turning it away: the follow and the calendar look say so when it lasts)
        if (err.extra?.sending || err.unread) continue;
        console.error('[board-invite]', id, err.message);
        // Still something to send: it goes again later. A meeting deleted, kept off the board page, or now a record has nothing
        const cur = await getMeeting(env.DB, id).catch(() => m);
        if (!cur || !changeOf(cur, now)) {
          await dropPending(env.DB, id, p);
          await sayChangeReached(env, id, `Nothing is left to go onto the invite of ${cur ? inviteTitle(cur) : 'a board meeting since deleted'}`);
          continue;
        }
        const tries = (p.tries || 0) + 1;
        const since = p.failedSince || new Date(now).toISOString();
        if (now - Date.parse(since) >= TELL_AFTER_MS && !(await readState(env.DB, toldKey(id))).at) {
          await sayInviteProblem(env, `refresh:${id}`, {
            title: 'A board meeting’s change hasn’t reached its calendar invite',
            detail: `Google has turned it away for a day: ${String(err.message).replace(/\S+@\S+/g, '…').slice(0, 200)}`,
            fix: `Open “${inviteTitle(cur)}” in Board and press Send the invite. It keeps trying until then.`,
          });
          await writeState(env.DB, toldKey(id), { at: new Date(now).toISOString() });
        }
        await retryPending(env.DB, id, p, { ...p, tries, failedSince: since, retryAt: new Date(now + RETRY_MS[Math.min(tries, RETRY_MS.length) - 1]).toISOString() });
      }
    }
    return sent;
  } catch (err) {
    console.error('[board-invite] refresh', err.message);
    return [];
  }
}
const RETRY_MS = [5 * 60 * 1000, 30 * 60 * 1000, 2 * 3600 * 1000, 6 * 3600 * 1000];

const MOVED_LOOK = 'invite-moved-look';
/**
 * A meeting held whose invite is still on its way to the day it was held, with nothing waiting to take it there: one
 * moved to a day gone by before Nov 21 2026, when that went nowhere (Board QA round 4). Its move is noted as if it had
 * just been saved, so the next beat takes the invite there (rule 3). Looked for every 10 minutes at most
 */
async function noteMovedBack(env, now) {
  const look = await readState(env.DB, MOVED_LOOK);
  if (look.at && now - Date.parse(look.at) < 10 * 60 * 1000) return;
  await writeState(env.DB, MOVED_LOOK, { at: new Date(now).toISOString() });
  for (const m of await listMeetings(env.DB)) {
    if (!m.invite?.eventId || m.practice || !meetingHeld(m, now) || !loudChange(m)) continue;
    const key = changeOf(m, now);
    if (key) await addPending(env.DB, m.id, { key, at: new Date(now - SETTLE_MS).toISOString() });
  }
}

const FOLLOW = 'invite-follow';
const FOLLOW_MS = 5 * 60 * 1000;
const TELL_AFTER_MS = 24 * 60 * 60 * 1000;
const BOARD_ADMIN = 'https://sunshineonaranneyday.com/admin/#board';

/** A board invite job that can't do its work, once, in Needs attention and by email: nobody watches a page for years */
export async function sayInviteProblem(env, key, { title, detail, fix }) {
  try {
    await alertAdmins(env, await readConfig(env.DB).catch(() => ({})), { level: 'warn', icon: '📅', title, detail, fix, url: BOARD_ADMIN, urlLabel: 'Open Board', issue: `board-invites:${key}` });
  } catch (err) { console.error('[board-invite] telling the staff', err.message); }
}
/** It cleared: the same post says so */
export async function sayInviteFixed(env, key, what) {
  try {
    await slackResolved(env, `board-invites:${key}`, slackCard({ icon: '✅', title: what, lead: 'Nothing left to do.' }), { summary: 'It went through.' });
  } catch (err) { console.error('[board-invite] telling the staff', err.message); }
}

/**
 * Who an invite needs now, for the board with an address on file ([{ slug, email }], lower case): `add`, and `drop`.
 * invite.who is who Board put on it, so only they ever come off: a guest added by hand in Google stays. And someone
 * Board put on who was taken off by hand isn't put back.
 */
export function followOf(invite, board) {
  const had = invite?.who || {};
  const on = new Set((invite?.emails || []).map(normEmail));
  const wanted = new Set(board.map((p) => p.email));
  return {
    add: board.filter((p) => !on.has(p.email) && had[p.slug] !== p.email && p.email !== normEmail(invite?.organizer)).map((p) => p.email),
    drop: [...new Set(Object.values(had))].filter((e) => !wanted.has(e) && on.has(e)),
  };
}
/**
 * Who an invite has on it as running Board (invite.admins, as Board put them on) who doesn't run it now and isn't on the
 * board: they come off it. An invite sent before Board kept that (no `admins`) is left as it is: a guest added by hand
 * is never taken for one Board put on
 */
export function adminsOff(invite, runs, board) {
  const onBoard = new Set(board.map((p) => p.email));
  const on = new Set((invite?.emails || []).map(normEmail));
  return (invite?.admins || []).map(normEmail).filter((e) => on.has(e) && !runs.has(e) && !onBoard.has(e) && e !== normEmail(invite?.organizer));
}
/** Who of the board an invite has now (slug → email), keeping anyone taken off it by hand so they aren't put back */
export const whoOf = (invite, board, emails) => {
  const on = new Set(emails);
  return Object.fromEntries(board.filter((p) => on.has(p.email) || invite?.who?.[p.slug] === p.email).map((p) => [p.slug, p.email]));
};
/** A meeting's attendance list for the board as it is now, or null when it already is: anyone marked or from an old agenda stays */
export function followRoll(attendance, board) {
  const here = new Set(board.map((p) => p.slug));
  const had = new Set((attendance || []).map((a) => a.slug).filter(Boolean));
  const stays = (a) => a.kind !== 'board' || !a.slug || here.has(a.slug) || !!a.status;
  const fresh = board.filter((p) => !had.has(p.slug)).map((p) => ({ slug: p.slug, name: p.name, org: p.organization || '', kind: 'board' }));
  if (!fresh.length && (attendance || []).every(stays)) return null;
  const list = (attendance || []).filter(stays);
  return [...list.filter((a) => a.kind === 'board'), ...fresh, ...list.filter((a) => a.kind !== 'board')];
}

/**
 * The guest list alone, on an invite that's there: a change to the list is all Google sees, so only who came on or went
 * off hears about it (adding proven Oct 19 2026, see the guest-add note). Nothing else on the invite is touched, and an
 * invite deleted in Google isn't brought back. → the guest list as Google has it, or null when the invite is gone
 */
export async function changeGuests(env, m, { add, drop }, { fetchImpl, now }) {
  const { organizer, eventId } = m.invite;
  const token = await accessToken(env, organizer, { fetchImpl, now });
  const path = `/calendars/${encodeURIComponent(organizer)}/events/${encodeURIComponent(eventId)}`;
  let ev;
  try { ev = await gcal(token, 'GET', path, null, fetchImpl); } catch (err) { if (err.status === 404 || err.status === 410) return null; throw err; }
  if (!ev || ev.status === 'cancelled') return null;
  const gone = new Set(drop);
  const kept = (ev.attendees || []).filter((a) => !gone.has(normEmail(a.email)));
  const have = new Set(kept.map((a) => normEmail(a.email)));
  const attendees = [...kept, ...add.filter((e) => !have.has(e)).map((email) => ({ email }))];
  const out = await gcal(token, 'PATCH', `${path}?sendUpdates=all`, { attendees }, fetchImpl);
  return (out.attendees || attendees).map((a) => normEmail(a.email));
}

/**
 * The invites ahead follow People → Board (Peter, Nov 5 2026), now that they go out a year early: someone new goes on
 * every one and Google sends it to them, someone who left comes off them, and a new address replaces the old one. The
 * attendance lists follow too, or a new member would be missing from the roll call and the quorum. Every invite that's
 * still to be held follows (./board-shared.js meetingHeld), the same as its roll call (./_board.js maybeKeepRolls): one
 * held, or moved to a day gone by (it was held then, with the board of that day), keeps who it had, even while its
 * invite is still on its way to that day. A meeting under way is left as it is. A list that reads empty, or that would take over half of an invite's board off
 * at once, is taken for a bad read: nothing comes off, and Site → Automations says so. Every 5 minutes at most. Never throws.
 */
export async function maybeFollowBoard(env, { fetchImpl = fetch, now = Date.now() } = {}) {
  try {
    if (!env.DB) return null;
    const state = await readState(env.DB, FOLLOW);
    if (state.at && now - Date.parse(state.at) < FOLLOW_MS) return null;
    const at = new Date(now).toISOString();
    await writeState(env.DB, FOLLOW, { ...state, at });
    // People, read for certain: one that didn't answer is never "nobody on the board" (Board QA round 10: staff alerted at
    // once that People reads empty). Nothing changes, the status says so (`unread`, since when), and the next look (in 5
    // minutes) reads it again; only half an hour of it tells the staff, as a failing Google call does after a day
    let everyone, runs;
    try {
      [everyone, runs] = await Promise.all([activeBoard(env.DB), boardAdmins(env.DB).then((l) => new Set(l.map(normEmail)))]);
    } catch (err) {
      if (!err?.unread) throw err;
      const since = state.unreadSince || at;
      const tell = now - Date.parse(since) >= UNREAD_WARN_MS && state.told !== 'unread';
      if (tell) await sayInviteProblem(env, 'follow', { title: 'Board invites can’t check People → Board', detail: 'People hasn’t answered for half an hour, so the board’s invites were left exactly as they are.', fix: 'It keeps trying every 5 minutes. If it doesn’t clear, check People → Board.' });
      await writeState(env.DB, FOLLOW, { ...state, at, error: PEOPLE_DOWN, unread: true, unreadSince: since, told: tell ? 'unread' : state.told || '' });
      return null;
    }
    // (People read, and nobody on it is an active board member: that's said, once, and nothing changes)
    if (!everyone.length) {
      if (state.told !== 'empty') await sayInviteProblem(env, 'follow', { title: 'People → Board reads empty', detail: 'Nobody came back as an active board member, so the board’s invites were left exactly as they are.', fix: 'Check People → Board.' });
      await writeState(env.DB, FOLLOW, { ...state, at, unread: false, unreadSince: '', told: 'empty' });
      return null;
    }
    const board = everyone.filter((p) => isEmail(normEmail(p.email))).map((p) => ({ slug: p.slug, email: normEmail(p.email) }));
    const live = (await listMeetings(env.DB)).filter((m) => !noInviteFor(m, now) && !meetingHeld(m, now) && !m.practice && !m.live?.startedAt && !m.live?.endedAt);
    const did = { added: 0, removed: 0, held: 0, failed: 0 };
    let error = '';
    for (const m of live) {
      // (its list of who's on the board follows People → Board as it's read, and the heartbeat's maybeKeepRolls writes it
      // down: here only the calendar invite)
      if (!m.invite?.eventId || !env.GOOGLE_CALENDAR_KEY) continue;
      const plan = followOf(m.invite, board);
      if (plan.drop.length > Object.keys(m.invite.who || {}).length / 2) { did.held += 1; continue; }
      // (and who no longer runs Board, as a send takes them off)
      const runsOff = adminsOff(m.invite, runs, board);
      plan.drop = [...new Set([...plan.drop, ...runsOff])];
      if (!plan.add.length && !plan.drop.length) {
        const who = whoOf(m.invite, board, m.invite.emails || []);
        if (JSON.stringify(who) !== JSON.stringify(m.invite.who || {})) await patchMeeting(env.DB, m.id, (cur) => (cur.invite?.eventId === m.invite.eventId ? { ...cur, invite: { ...cur.invite, who } } : cur), { by: 'Board', orNull: true });
        continue;
      }
      try {
        const emails = await changeGuests(env, m, plan, { fetchImpl, now });
        if (!emails) continue;
        const bySlug = new Map(board.map((p) => [p.slug, p.email]));
        await patchMeeting(env.DB, m.id, (cur) => {
          if (cur.invite?.eventId !== m.invite.eventId) return cur;
          const replies = Object.fromEntries(Object.entries(cur.invite.replies || {}).filter(([slug]) => bySlug.has(slug)));
          for (const p of board) if (emails.includes(p.email) && !replies[p.slug]) replies[p.slug] = 'invited';
          return { ...cur, invite: { ...cur.invite, emails, guests: emails.length, replies, who: whoOf(cur.invite, board, emails), admins: (cur.invite.admins || []).filter((e) => emails.includes(e)), updatedAt: at } };
        }, { by: 'Board', orNull: true });
        did.added += plan.add.length;
        did.removed += plan.drop.length;
      } catch (err) {
        did.failed += 1;
        error = String(err.message).slice(0, 200);
        console.error('[board-invite] follow', m.id, err.message);
      }
    }
    const moved = did.added || did.removed;
    // A list held back needs a person now; Google refusing can pass, so only a day of it does
    const latest = await readState(env.DB, FOLLOW);
    const since = did.failed ? latest.since || at : '';
    const needsTelling = did.held > 0 || (since && now - Date.parse(since) >= TELL_AFTER_MS);
    const trouble = did.held || did.failed ? `${did.held ? 'held' : 'failed'}` : '';
    if (needsTelling && latest.told !== trouble) {
      await sayInviteProblem(env, 'follow', did.held
        ? { title: 'Board invites didn’t follow the board list', detail: `Over half of the board on ${did.held === 1 ? 'an invite' : `${did.held} invites`} would have come off at once, so nothing changed.`, fix: 'Check People → Board. If the list is right, press Send the invite on each meeting in Board.' }
        : { title: 'Board invites can’t follow the board list', detail: `Google has refused for a day: ${error.replace(/\S+@\S+/g, '…')}`, fix: 'It keeps trying. If it doesn’t clear, use Add on the meeting in Board to see what’s wrong.' });
    } else if (!trouble && latest.told) await sayInviteFixed(env, 'follow', 'Board invites match the board list again');
    await writeState(env.DB, FOLLOW, { ...latest, at, held: did.held, error, since, unread: false, unreadSince: '', told: !trouble ? '' : needsTelling ? trouble : latest.told || '', ...(moved ? { lastChangeAt: at, lastAdded: did.added, lastRemoved: did.removed } : {}) });
    return did;
  } catch (err) {
    console.error('[board-invite] follow', err.message);
    return null;
  }
}

// Board's own words on the invite (inviteNotes in ./_board.js). Raised when they change, so every invite still ahead
// gets them once, quietly, on the next heartbeat, without anyone saving a meeting.
// 2: the short link, no "Your reply to this invite shows on the board page", and a name that says which meeting and
// how to come, on the organizer's own event too (Peter, Nov 2 2026). 3: the name without "(in person or Google Meet)"
const NOTES_VERSION = 3;
const REWORDED = 'invite-notes';
/**
 * Each invite that's live (not a record: changeOf) whose only change is Board's words: updated without Google emailing
 * anyone. One being sent right now is tried again on the next beat. → the meeting ids
 */
async function rewordInvites(env, { fetchImpl, now }) {
  if ((await readState(env.DB, REWORDED)).version === NOTES_VERSION) return [];
  const sent = [];
  let failed = 0;
  for (const m of (await listMeetings(env.DB)).filter((x) => changeOf(x, now) && !loudChange(x))) {
    try { await sendInvite(env, m.id, { fetchImpl, now, quiet: true }); sent.push(m.id); } catch (err) { failed += 1; if (!err.extra?.sending) console.error('[board-invite] reword', m.id, err.message); }
  }
  // One that Google turned away is tried again on the next heartbeat
  if (!failed) await writeState(env.DB, REWORDED, { version: NOTES_VERSION, at: new Date(now).toISOString() });
  return sent;
}

const CHECK = 'invite-check';
// 2: who joined by Meet (the attendance) is checked too; 3: transcripts aren't (SOARD's Google plan has none)
const CHECK_VERSION = 3;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/**
 * The invite's Google parts, proved without inviting anyone: a private event
 * on the organizer's calendar with Google Meet (no guests, no emails, no
 * reminders), its attendance readable (./_board-attendance.js), then the
 * event deleted.
 * → { ok (all of it), calendar, meet, attendance ('ok' | 'needs-setup' | 'error'), error, attendanceError, leftover }
 */
export async function checkInvites(env, { fetchImpl = fetch, now = Date.now() } = {}) {
  const organizer = await organizerFor(env.DB);
  const out = { ok: false, organizer, calendar: '', meet: '', attendance: '', error: '', attendanceError: '', leftover: '' };
  if (!organizer) return { ...out, error: 'No one to send invites from: add one of Board’s admins on Board → Members' };
  let token;
  try { token = await accessToken(env, organizer, { fetchImpl, now }); } catch (err) { return { ...out, calendar: 'error', error: String(err.message).slice(0, 300) }; }
  const cal = `/calendars/${encodeURIComponent(organizer)}/events`;
  const id = eventIdFor('boardcheck', now);
  const day = todayEastern(now + 86400000);
  let made = false;
  try {
    const ev = await meetReady(token, `${cal}/${id}`, await gcal(token, 'POST', `${cal}?conferenceDataVersion=1&sendUpdates=none`, {
      id, summary: 'Board invite check (Board deletes this in a moment)',
      description: 'Board checks it can send board meeting invites with Google Meet. Nobody was invited, and Board deletes this event by itself.',
      start: { dateTime: `${day}T03:00:00`, timeZone: TZ }, end: { dateTime: `${day}T03:15:00`, timeZone: TZ },
      transparency: 'transparent', visibility: 'private', reminders: { useDefault: false, overrides: [] },
      conferenceData: { createRequest: { requestId: `board-check-${now}`, conferenceSolutionKey: { type: 'hangoutsMeet' } } },
    }, fetchImpl), fetchImpl);
    made = true;
    out.calendar = 'ok';
    const code = meetCodeOf(ev);
    if (!code) return { ...out, meet: 'error', error: 'Google Calendar made the event without a Google Meet' };
    out.meet = 'ok';
    const { whoJoined } = await import('./_board-attendance.js');
    const a = await whoJoined(env, { organizer, code }, { fetchImpl, now });
    const attendance = a.status === 'needs-setup' ? 'needs-setup' : a.status === 'error' ? 'error' : 'ok';
    Object.assign(out, { ok: attendance === 'ok', attendance, attendanceError: a.error });
  } catch (err) {
    out.calendar ||= 'error';
    out.error = String(err.message).slice(0, 300);
  } finally {
    if (made) {
      try { await gcal(token, 'DELETE', `${cal}/${id}?sendUpdates=none`, null, fetchImpl); } catch (err) {
        if (err.status !== 404 && err.status !== 410) out.leftover = id;
      }
    }
  }
  return out;
}

/**
 * The heartbeat: the check above until it passes (hourly while a Google
 * setting is missing; daily when Google says no for another reason; and when
 * Board is opened, at most every ten minutes, while it hasn't passed), then
 * hourly, a check event Google wouldn't delete. → the check's state. Never throws.
 */
export async function maybeCheckInvites(env, { fetchImpl = fetch, now = Date.now(), retryMs = 0 } = {}) {
  try {
    if (!env.DB || !env.GOOGLE_CALENDAR_KEY) return null;
    const st = await readState(env.DB, CHECK);
    const fresh = st.version === CHECK_VERSION;
    const fixable = st.ok || st.attendance === 'needs-setup' || st.calendar === 'error' || st.leftover;
    // Board opened (retryMs): a check that didn't pass is tried again sooner, so a change in Google shows on the next open
    const wait = fixable ? HOUR : DAY;
    if (fresh && now - Date.parse(st.at || 0) < (retryMs && !st.ok ? Math.min(retryMs, wait) : wait)) return st;
    const at = new Date(now).toISOString();
    let next = { ...st, version: CHECK_VERSION, at };
    // A check event Google wouldn't delete last time goes first
    if (st.leftover && st.organizer) {
      try {
        const token = await accessToken(env, st.organizer, { fetchImpl, now });
        await gcal(token, 'DELETE', `/calendars/${encodeURIComponent(st.organizer)}/events/${st.leftover}?sendUpdates=none`, null, fetchImpl);
        next.leftover = '';
      } catch (err) { if (err.status === 404 || err.status === 410) next.leftover = ''; }
    }
    if (!fresh || !st.ok) {
      const c = await checkInvites(env, { fetchImpl, now });
      // The new check takes the old one's place whole (nothing of an older version's stays); a leftover from before stays
      // with its organizer until it's gone
      next = next.leftover ? { version: CHECK_VERSION, at, ...c, organizer: next.organizer, leftover: next.leftover, checkedAt: at } : { version: CHECK_VERSION, at, ...c, checkedAt: at };
    }
    await writeState(env.DB, CHECK, next);
    return next;
  } catch (err) {
    console.error('[board-invite] check', err.message);
    return null;
  }
}

/** The check, for Board's setup card and Site → Automations (no email addresses) */
export async function inviteCheck(DB) {
  const { organizer, leftover, ...st } = await readState(DB, CHECK);
  return st.version ? { ...st, leftover: !!leftover } : null;
}

/** Who's on the invite but not the board any more, and who's on the board but not the invite */
export async function inviteGaps(DB, m) {
  if (!m?.invite) return { missing: [], count: 0 };
  const guests = await guestsFor(DB);
  const on = new Set(m.invite.emails || []);
  return { missing: guests.filter((e) => !on.has(e) && e !== m.invite.organizer), count: on.size };
}

