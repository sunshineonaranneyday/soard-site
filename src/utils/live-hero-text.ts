/**
 * live-hero-text.ts — what the live page's hero says before a reveal
 * ===================================================================
 * The eyebrow and status line while a reveal is planned ("Coming up" / "We go
 * live Wednesday, November 18 at 4:00 PM EST, in 8 days."), and between
 * reveals ("Max's reveal is Friday, November 20 at 4:00 PM EST."). The page
 * script (LivePage.astro) and the server (functions/live/[[path]].js, which
 * writes them into the page before it goes out) both use these, so the hero
 * says the same thing from the first paint and nothing moves when the script
 * takes over. tz left out: the browser's own zone.
 */
import { formatWhen, relativeUntil, revealLabel, daysUntil } from './live-when';
import { runningLate, replayOverdue, remindersUsable, remindPromise } from './live-banner';
import { revealWhen, revealDay, type UpcomingReveal } from './reveals-client';
import type { ReminderOptions } from './live-client';

/** The hero's lead when no reveal is set (LivePage.astro); /live/'s share card says the same */
/**
 * The story under the kid's name, in its sentences (LivePage .hero-lead: each a span of its own, so the narrow story
 * column beside a live video shows the first whole sentence, never a line cut off mid-word with "…"). A full stop,
 * question or exclamation mark followed by a space ends one; "Dr. Smith" or "3.5" aren't split worth worrying about:
 * the next sentence just starts later.
 */
export function leadSentences(text: string): string[] {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!t) return [];
  return t.split(/(?<=[.!?])\s+(?=[A-Z0-9"“'‘(])/).filter(Boolean);
}

export const LIVE_GENERIC_LEAD = 'Room reveals stream live right here. Watch the moment a child sees their new room for the first time.';

/** A planned reveal → { eyebrow, status } */
export function plannedText(scheduledAt: string | null, tz?: string, now = Date.now()) {
  const rel = relativeUntil(scheduledAt, now, tz);
  return {
    eyebrow: revealLabel(scheduledAt, tz, now),
    status: !scheduledAt ? 'A reveal is on the calendar.'
      : Date.parse(scheduledAt) > now ? `We go live ${formatWhen(scheduledAt, tz, now)}${rel ? `, ${rel}` : ''}.`
      : runningLate(scheduledAt, now) ? 'We’re running a little late. Stay right here.' : 'Any moment now. Stay right here.',
  };
}

export interface MomentFacts {
  /** The broadcast's own view of this page: upcoming, live, replay */
  view: 'upcoming' | 'live' | 'replay';
  scheduledAt: string | null;
  hasPlayer: boolean;
  /** 'stream' when the reveal went out through our own stream (a replay is on its way); 'manual': Facebook only */
  source?: string | null;
  endedAt?: string | null;
  /** The watch party's layout: the frame itself says what's happening ("That's the reveal!"), so the status line doesn't */
  party?: boolean;
  tz?: string;
  now?: number;
}

/**
 * The hero's eyebrow and status line and the frame's badge, from a planned reveal to its replay: drawPage in
 * LivePage.astro draws them, and functions/live/[[path]].js writes the same into the page before it goes out
 * (live and replay included), so the first paint is already what the script draws. Between reveals
 * the status line comes from the schedule instead (betweenText).
 */
export function momentWords(f: MomentFacts): { eyebrow: string; status: string; badge: string } {
  const now = f.now ?? Date.now();
  if (f.view === 'live') {
    // The video says it all. Only an emergency Facebook-only broadcast (no video here) points people there (Peter, Nov 18
    // 2026: "i dont want to send anyone to Faceboook! they should stay on my website")
    return { eyebrow: 'Live now', status: !f.hasPlayer && f.source === 'manual' ? 'We are live on Facebook right now.' : '', badge: 'Live' };
  }
  if (f.view === 'replay') {
    // A recording is only on its way from our own stream, and only for a few hours
    const waiting = f.source === 'stream' && !replayOverdue(f.endedAt, now);
    return {
      eyebrow: f.hasPlayer || waiting ? 'Replay' : 'Ended',
      // (in the watch party's layout the frame says it: "That's the reveal!", and the replay in a few minutes)
      status: f.hasPlayer || f.party ? '' : waiting ? 'The reveal just ended. The replay will appear here soon.' : 'This reveal has ended.',
      badge: f.hasPlayer || waiting ? 'Processing' : 'Ended',
    };
  }
  // (no badge on the photo before a reveal: the watch card says when, and the photo has its play button: watchWords)
  const planned = plannedText(f.scheduledAt, f.tz, now);
  // (in the Theater before the reveal, the line under the photo says when: no sentence as well, waitingFor)
  return { eyebrow: planned.eyebrow, status: f.party ? '' : planned.status, badge: '' };
}

/**
 * Before the reveal, the Theater already, all through the reveal's day (Peter, Nov 20 2026, of the photo with a play
 * button on Max's page that morning: "why not go ahead and show the theater mode", then "i want all reveals to have
 * theater the day of the reveal"): the broadcast set for a named child at a time, upright, on that child's page or
 * /live/, from midnight of that day in the viewer's zone. The photo is where the video will be, when it goes live under
 * it (live-stage.ts StageView.waiting), and at the start only the picture changes. The page script (LivePage decide)
 * and the server's first paint (functions/live/_watch-party.js) both decide by this
 */
export function waitingFor(f: { view: string; forThisKid: boolean; kidSlug?: string | null; scheduledAt?: string | null; orientation?: string | null; tz?: string; now?: number }): boolean {
  return f.view === 'upcoming' && f.forThisKid && !!f.kidSlug && !!f.scheduledAt && f.orientation !== 'landscape'
    && daysUntil(f.scheduledAt, f.tz, f.now ?? Date.now()) <= 0;
}

// ── The watch card ──────────────────────────────────────────────────

export interface WatchWords {
  /** "Today at 4:00 PM EST", "Friday, November 20 at 4:00 PM EST", "Early December", "Any moment now" */
  when: string;
  /** "in 8 minutes" on the day itself, "Stay right here" once it's time ('' for none) */
  sub: string;
  /** The reveal is today (the card's play mark gets its ring) */
  today: boolean;
  /** Time-update / delay notice when the reveal moved or staff posted a short note ('' for none) */
  update?: string;
}

const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

/** Short clock time ("3:00 PM") in the viewer's time zone */
function clockOnly(iso: string, tz?: string): string {
  return new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', ...(tz ? { timeZone: tz } : {}) }).format(new Date(iso));
}

/** Short date ("Fri, Dec 18") in the viewer's time zone */
function shortDayOnly(iso: string, tz?: string): string {
  return new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', ...(tz ? { timeZone: tz } : {}) }).format(new Date(iso));
}

/**
 * Calm one-line update shown on /live when a scheduled reveal's time moved (by 15+ minutes)
 * or staff posted a short viewer note. Returns '' when nothing needs saying.
 */
export function timeUpdateText(f: { scheduledAt?: string | null; movedFrom?: string | null; delayNote?: string | null; tz?: string; now?: number }): string {
  const note = String(f.delayNote || '').replace(/\s+/g, ' ').trim();
  const atMs = f.scheduledAt ? Date.parse(f.scheduledAt) : NaN;
  const fromMs = f.movedFrom ? Date.parse(f.movedFrom) : NaN;
  const parts: string[] = [];
  if (Number.isFinite(atMs) && Number.isFinite(fromMs) && Math.abs(atMs - fromMs) >= 15 * 60e3) {
    const sameDay = daysUntil(f.movedFrom!, f.tz, f.now ?? Date.now()) === daysUntil(f.scheduledAt!, f.tz, f.now ?? Date.now());
    if (sameDay) {
      parts.push(`Time update: moved from ${clockOnly(f.movedFrom!, f.tz)} to ${clockOnly(f.scheduledAt!, f.tz)}`);
    } else {
      parts.push(`New date: moved from ${shortDayOnly(f.movedFrom!, f.tz)}`);
    }
  }
  if (note) parts.push(note);
  return parts.join(' · ');
}

/**
 * Where and when to watch, before a reveal: "Watch it live, right here" over the day and time, with how long to go on
 * the day itself (Peter, Nov 19 2026: "we need to make the play or watch reveal more obvious than just text", then "Push
 * the card only": nothing on the photo). LivePage shows it in place of the status sentence; the server
 * (functions/live/[[path]].js) writes the same into the page before it goes out. For a reveal coming up (upcoming), and
 * on a child's own page between reveals once their reveal is on the schedule; null otherwise: the status sentence
 * as before (/live/ between reveals, which lists what's coming up in the frame; during and after a reveal)
 */
export function watchWords(f: { view: string; scheduledAt: string | null; movedFrom?: string | null; delayNote?: string | null; pageKid: string; upcoming?: UpcomingReveal[] | null; tz?: string; now?: number }): WatchWords | null {
  const now = f.now ?? Date.now();
  const update = f.view === 'upcoming' ? timeUpdateText({ scheduledAt: f.scheduledAt, movedFrom: f.movedFrom, delayNote: f.delayNote, tz: f.tz, now }) : '';
  const dated = (iso: string): WatchWords => {
    const today = daysUntil(iso, f.tz, now) === 0;
    return { when: cap(formatWhen(iso, f.tz, now)), sub: today ? relativeUntil(iso, now, f.tz) : '', today, ...(update ? { update } : {}) };
  };
  if (f.view === 'upcoming') {
    if (!f.scheduledAt) return null;
    if (Date.parse(f.scheduledAt) > now) return dated(f.scheduledAt);
    return { when: runningLate(f.scheduledAt, now) ? 'Running a little late' : 'Any moment now', sub: 'Stay right here', today: true, ...(update ? { update } : {}) };
  }
  if (f.view !== 'idle' || !f.pageKid) return null;
  const mine = (f.upcoming || []).find((r) => r.slug === f.pageKid);
  if (!mine) return null;
  if (!mine.confirmed) return { when: cap(mine.window.label), sub: 'Day and time to come', today: false };
  if (!mine.time) return { when: revealDay(mine, 'long', f.tz), sub: 'Time to come', today: false };
  // Its time gone by and the broadcast not this child's (the schedule keeps a reveal through its day; the broadcast moves
  // on to the next reveal within hours of the end): never "Watch it live" for a reveal that's over. The sentence says when
  if (Date.parse(mine.startsAt) <= now) return null;
  return dated(mine.startsAt);
}

/**
 * The reveal over and its replay not here yet: the page keeps the watch party's layout (Peter, Nov 18 2026: "why not
 * keep the theater view up for some period of time after"), for everyone, those arriving after the end included, with
 * "That's the reveal!" in the frame (live-stage.ts: StageView.ended), and Watch the replay on it once it's ready. Our
 * own stream's reveals only: an emergency Facebook-only one has no video here to come back to. The page script
 * (LivePage decide) and the server's first paint (functions/live/_watch-party.js) both decide by this.
 * replaySoon: the replay is still on its way (the note promises it in a few minutes; not once it's overdue)
 */
export function afterReveal(f: { view: string; hasPlayer: boolean; source?: string | null; endedAt?: string | null; now?: number }) {
  const ended = f.view === 'replay' && !f.hasPlayer && f.source === 'stream';
  return { ended, replaySoon: ended && !replayOverdue(f.endedAt, f.now ?? Date.now()) };
}

/** Between reveals: a child's page names their own reveal, /live/ the next one ('' when the schedule has nothing to say) */
export function betweenText(upcoming: UpcomingReveal[], pageKid: string, tz?: string): string {
  if (pageKid) {
    const mine = upcoming.find((r) => r.slug === pageKid);
    if (!mine) return '';
    return mine.confirmed
      ? `${mine.name}'s reveal is ${revealWhen(mine, 'long', tz)}.`
      : `${mine.name}'s reveal is planned for ${mine.window.label}. The exact day and time go up here as soon as they're set.`;
  }
  const next = upcoming[0];
  return next ? `Next up: ${next.name}'s reveal, ${next.confirmed ? revealWhen(next, 'long', tz) : next.window.label}.` : '';
}

// ── The hero's buttons ──────────────────────────────────────────────

/**
 * The hero offers two things at most (Peter, Nov 9 2026: five was too many). Each moment lists its buttons in order of
 * what matters most then; the first two that apply show, in that order, and the rest wait. During the watch party the
 * message box is already in the hero, so "Leave a message" only applies around it.
 */
export const HERO_CTAS: Record<string, string[]> = {
  idle: ['cta-remind', 'cta-calendar', 'cta-past', 'cta-share', 'cta-donate'],
  upcoming: ['cta-remind', 'cta-calendar', 'cta-share', 'cta-donate'],
  live: ['cta-facebook', 'cta-messages', 'cta-donate', 'cta-share'],
  replay: ['cta-share', 'cta-donate', 'cta-messages'],
};
export const HERO_CTA_MAX = 2;

export interface CtaFacts {
  /** What the hero shows: idle, upcoming, live, replay */
  display: string;
  /** The broadcast's own view of this page: idle, upcoming, live, replay */
  view: string;
  scheduledAt: string | null;
  /** Reveal emails (or this browser's alerts) can be signed up for */
  remindUsable: boolean;
  pageKid: string;
  /** This child's reveal is in the schedule (their own calendar invite) */
  inSchedule: boolean;
  /** The page has past reveals to jump to */
  pastOnPage: boolean;
  hasPlayer: boolean;
  /** The broadcast's source: 'manual' is an emergency Facebook-only broadcast (no video here) */
  source?: string | null;
  now?: number;
}

/** Which of the hero's buttons apply now (cta-messages is the message box's own; cta-donate always applies) */
export function ctasThatApply(f: CtaFacts): Record<string, boolean> {
  const now = f.now ?? Date.now();
  const begun = !!f.scheduledAt && Date.parse(f.scheduledAt) <= now;
  return {
    // Reminders stop making sense once the reveal's time has come
    'cta-remind': (f.display === 'upcoming' || f.display === 'idle') && !(f.view === 'upcoming' && begun) && f.remindUsable,
    // This child's own invite, or the broadcast's file when a scheduled reveal isn't in the list
    'cta-calendar': (f.display === 'upcoming' && !begun) || (f.display === 'idle' && !!f.pageKid && f.inSchedule),
    'cta-past': f.view === 'idle' && f.pastOnPage,
    'cta-share': f.view !== 'idle',
    // Nobody is sent off to Facebook (Peter, Nov 18 2026), except to watch an emergency Facebook-only broadcast: live,
    // with no video here
    'cta-facebook': f.view === 'live' && !f.hasPlayer && f.source === 'manual',
    'cta-donate': true,
  };
}

/** The buttons shown, in order: the first HERO_CTA_MAX for the moment of those that apply */
export function ctaPicks(display: string, applies: (key: string) => boolean): string[] {
  return (HERO_CTAS[display] || HERO_CTAS.idle).filter(applies).slice(0, HERO_CTA_MAX);
}

// ── The reminder block (#remind) ────────────────────────────────────

export interface RemindFacts {
  /** The reminder options as /api/broadcast gives them (null: not known) */
  reminders: ReminderOptions | null;
  /** Whether this browser can take alerts (the server takes it as possible, as for the hero's buttons) */
  canPush: boolean;
  /** What the page shows: 'upcoming' (a reveal planned), 'idle' (between reveals), 'live', 'replay' */
  view: string;
  /** The child whose page this is ('' on /live/) */
  pageKid: string;
  /** The broadcast: when, and whose */
  scheduledAt: string | null;
  kidName: string;
  kidSlug: string;
  /** This page's child in the schedule (a child's page between reveals), for their day */
  inviteFor?: Pick<UpcomingReveal, 'name' | 'startsAt'>;
  now?: number;
}

/**
 * Which parts of the reminder block show, by the facts alone: reminders that really go out (email, or alerts this
 * browser can take), the calendar link while there's a date to add, and the child the block names. LivePage draws
 * the block by this, and the server (functions/live/[[path]].js) writes it into the page the same way, so the block
 * is there from the first paint and a link to #remind lands on it.
 */
export function remindParts(f: RemindFacts) {
  const now = f.now ?? Date.now();
  const on = remindersUsable(f.reminders, f.canPush);
  const begun = !!f.scheduledAt && Date.parse(f.scheduledAt) <= now;
  const calendar = (f.view === 'upcoming' && !begun) || (f.view === 'idle' && !!f.pageKid && !!f.inviteFor);
  // A sign-up is for the reveal the block names, and otherwise for every reveal
  const name = (f.view === 'upcoming' ? f.kidName : f.view === 'idle' && f.pageKid ? f.inviteFor?.name : '') || '';
  return {
    on,
    email: on && !!f.reminders?.email,
    push: on && !!f.reminders?.push && !!f.reminders?.pushKey && f.canPush,
    calendar,
    // Reminders off: the block is just the calendar link, or nothing when there's no date to add
    block: on || calendar,
    label: on ? 'Reminders' : 'Calendar',
    /** The child the block names, and their slug ('' : every reveal) */
    name,
    slug: !name ? '' : f.view === 'upcoming' ? f.kidSlug || '' : f.pageKid,
    /** When the named reveal is: only what can still be sent is promised (ten minutes out there's no "day before") */
    planned: (f.view === 'upcoming' ? f.scheduledAt : f.view === 'idle' && f.pageKid ? f.inviteFor?.startsAt : null) || null,
  };
}

/**
 * The block's words for the child it names (shown: their name, '' for none) and the reveals picked ('one': just
 * theirs). On first paint the block names remindParts' child with every reveal picked; the page script keeps
 * whatever someone mid-sign-up chose.
 */
export function remindWords(parts: ReturnType<typeof remindParts>, { shown, scope, hours, view, now = Date.now() }: { shown: string; scope: 'all' | 'one'; hours?: number[]; view: string; now?: number }) {
  const one = !!shown && scope === 'one';
  return {
    heading: shown
      ? (parts.on ? `Don't miss ${shown}'s reveal` : `Save the date for ${shown}'s reveal`)
      : !parts.on ? 'Save the date' : view === 'replay' ? 'Hear about the next reveal' : 'Never miss a reveal',
    /** Which reveals: asked only when the block names a child and the form shows */
    scopeShown: !!shown && parts.email,
    scopeOne: shown ? `Just ${shown}'s` : '',
    emailLabel: one ? `Email address for ${shown}'s reveal` : 'Email address for every reveal',
    scope: (one ? 'one' : 'all') as 'one' | 'all',
    // Both promises are written, and the one for the choice shows: the block keeps the taller one's height
    leadAll: remindPromise(hours, { about: shown ? `every reveal, ${shown}'s included` : 'every reveal' }),
    leadOne: shown ? remindPromise(hours, { about: `${shown}'s reveal`, dated: !!parts.planned, left: parts.planned ? Date.parse(parts.planned) - now : Infinity }) : '',
    /** This form already signs up for every reveal: the Coming up band leaves its email card out */
    remindHere: parts.email && !one,
  };
}
