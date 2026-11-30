/**
 * board/unread.js: a read that failed is said so, never drawn as a fact
 * =====================================================================
 * When one of the board page's reads fails (the money, the makeovers, the kids served, the major gifts, their givers'
 * names, the tax returns, the events), the server marks that part in the page's data (functions/api/_board.js portalData `unread`,
 * a flag a part, as round 11's emailAll `unread` does), and the page says in that part's place that it couldn't load
 * just now: never a zero, an empty list, "none yet" or "Anonymous". Nothing worked out from a part that failed (a
 * total, a share, a search entry) is drawn or found (./figures.js, ./portal.js searchIndex). Board QA round 12, from
 * the privacy tester's sweep: every statement of the page's read failing once in turn drew "0 kids served", no
 * makeovers, no gifts and no money as if that were so.
 */

import { h, htm } from '../vendor.js';
import { COST_PARTS } from '../makeover-costs-shared.js';

const html = htm.bind(h);

/** The parts a read can fail in, each with the words its place says then */
export const UNREAD_WORDS = {
  money: 'The money couldn’t load just now. Reload in a moment.',
  projects: 'The makeovers couldn’t load just now. Reload in a moment.',
  kids: 'The kids served couldn’t load just now. Reload in a moment.',
  gifts: 'The major gifts couldn’t load just now. Reload in a moment.',
  // (Keep anonymous not read: every gift's amount and day, no giver's name, and never "Anonymous", which would say each
  // giver chose it)
  givers: 'The givers’ names couldn’t load just now. Reload in a moment.',
  sources: 'The tax returns and audits couldn’t load just now. Reload in a moment.',
  events: 'The events couldn’t load just now. Reload in a moment.',
  // Board QA round 13: every part of the page's read its own part (functions/api/_board.js portalData, board-portal.js,
  // _board-asks.js portalExtras), each said in its place, the rest of the page open
  history: 'The month-end balances couldn’t load just now. Reload in a moment.',
  meetings: 'The meetings couldn’t load just now. Reload in a moment.',
  docs: 'The documents couldn’t load just now. Reload in a moment.',
  settings: 'The board’s settings couldn’t load just now, so the quorum isn’t said here. Reload in a moment.',
  ownFiles: 'Which of these files are yours couldn’t load just now, so they can’t be taken off here. Reload in a moment.',
  paperWords: 'The words inside SOARD’s papers couldn’t load just now, so those were found by their names only. Reload in a moment.',
  mark: 'Your adopted signature couldn’t load just now. Reload in a moment.',
  copies: 'Your signed copies couldn’t load just now. Reload in a moment.',
  signedBodies: 'What you signed before couldn’t load just now, so what changed isn’t shown. Reload in a moment.',
  practice: 'Today’s practice meeting couldn’t load just now. Reload in a moment.',
  notesWaiting: 'The notes typed for the minutes couldn’t load just now. Reload in a moment.',
  corrections: 'The corrections suggested to the minutes couldn’t load just now. Reload in a moment.',
  minutesSigned: 'Who has signed the minutes couldn’t load just now. Reload in a moment.',
  lineNotes: 'The notes on these lines couldn’t load just now. Reload in a moment.',
  myAsks: 'When your reports are due couldn’t load just now. Reload in a moment.',
  presenting: 'The meetings you present in before they’re shared couldn’t load just now. Reload in a moment.',
  review: 'The chair’s review couldn’t load just now. Reload in a moment.',
  facts: 'Some of SOARD’s facts couldn’t load just now. Reload in a moment.',
  // Board QA round 15: a read named for what it feeds, marking only that (functions/api/_board.js liveNumbers,
  // portalData): what makeovers cost (its figures from JobTread, or the operating balance it rests on), never all the
  // money; the meetings on the calendar (an agenda item's list of the meetings ahead, the screen's year of them), never
  // the page's meetings, read apart; the year at a glance from the latest tax return, never the tax returns and audits
  costs: 'What makeovers cost couldn’t load just now. Reload in a moment.',
  meetingDates: 'The board meetings on the calendar couldn’t load just now. Reload in a moment.',
  glance: 'The year at a glance, from the latest tax return, couldn’t load just now. Reload in a moment.',
  // Board QA round 16: the reveal days (the reveals' read) their own part, never all the makeovers: Home, Makeovers, the
  // meeting's items, Print and the screen draw the makeovers that loaded and say only that the days couldn't load
  // (functions/api/_board.js liveNumbers); the scores, a part of the families' own read (Makeovers' list and a family's
  // page: functions/api/_board-families.js), never "Not scored yet" from a read that failed
  reveals: 'The reveal days couldn’t load just now. Reload in a moment.',
  scores: 'The scores couldn’t load just now. Reload in a moment.',
  // …and the parts of the meeting as it's held (?live, functions/api/_board.js liveReads), each said where the screen
  // and the meeting's page draw it, the rest of the meeting drawn: who's here and the votes; the last meeting, for the
  // item that approves its minutes and "Since we last met"
  here: 'Who’s here and the votes couldn’t load just now. Reload in a moment.',
  prior: 'The last meeting couldn’t load just now. Reload in a moment.',
  // …and What makeovers cost's reads beside JobTread's copy, each its own part (functions/api/_makeover-costs.js): the
  // waiting families' scores are `scores` too
  applicants: 'The families’ applications couldn’t load just now, so some names and rooms aren’t shown. Reload in a moment.',
  pledges: 'The sponsors’ pledges couldn’t load just now, so none is taken off here. Reload in a moment.',
  sponsors: 'The sponsors’ names couldn’t load just now. Reload in a moment.',
  seasonPlan: 'The makeovers planned for next season couldn’t load just now, so the recommended pipeline isn’t said here. Reload in a moment.',
};
/**
 * The parts of today's numbers (functions/api/_board.js liveNumbers `unread`, and the month-end balances portalData adds
 * to them): named apart from every part of the page's own read, so one never stands for the other (Board QA round 15:
 * the numbers' list of the meetings failing was marked as the page's meetings)
 */
export const NUMBERS_PARTS = ['money', 'costs', ...COST_PARTS, 'projects', 'reveals', 'kids', 'events', 'meetingDates', 'history'];
/**
 * Which parts of a meeting's numbers each live item draws from (an item's `live` kind): its place says the first of
 * them that failed, and draws nothing of it. The meeting's page, Print it all and the screen all go by this one list
 * (./portal.js LiveBlock, ./print.js liveBox, ./screen.js liveSlide)
 */
export const LIVE_PARTS = { cash: ['money'], costs: ['money', 'costs'], projects: ['projects'], reveals: ['reveals'], events: ['events'], meetings: ['meetingDates'] };
/** The part a live item of `kind` can't draw from in `n` (a meeting's numbers: today's have their flags), or '' */
export const liveLost = (kind, n) => (LIVE_PARTS[kind] || []).find((p) => n?.unread?.[p]) || '';
/**
 * The parts a live item draws beside its own, said in its place when they failed while the item is drawn: the makeovers
 * (JobTread's projects) with each one's reveal day on its card, the reveal days not read leaving every card there with no
 * day said on it, never "Reveal date to come" (Board QA round 16). The meeting's page, Print it all and the screen go by
 * this one list too
 */
export const LIVE_BESIDE = { projects: ['reveals'], costs: COST_PARTS };
/** The parts beside a live item of `kind` that failed in `n` → [part] */
export const liveBeside = (kind, n) => (LIVE_BESIDE[kind] || []).filter((p) => n?.unread?.[p]);
/**
 * Which parts failed in the page's data, or in a meeting's numbers (`n`: a meeting today or ahead has today's, and its
 * flags; a past meeting's locked numbers have none) → { money?: true, projects?: true, ... }
 */
export const unreadOf = (data, n = null) => ({ ...(data?.numbers?.unread || {}), ...(data?.unread || {}), ...(n?.unread || {}) });
/** Whether `part` failed */
export const failed = (data, part, n = null) => !!unreadOf(data, n)[part];
/**
 * A part's words where its own would read oddly in that place (`of`): the meetings' files on Documents, the packets'
 * statements on Financials, a paper's own page, Suggest a correction, the cash's change on a year, the order of a
 * report's slides (Board QA round 14)
 */
export const UNREAD_PLACE = {
  'meetings:files': 'The meetings’ files couldn’t load just now. Reload in a moment.',
  'meetings:statements': 'The statements in the meetings’ packets couldn’t load just now. Reload in a moment.',
  'docs:budgets': 'The budgets and audits among SOARD’s papers couldn’t load just now. Reload in a moment.',
  'docs:paper': 'The documents couldn’t load just now, so this one didn’t open. Reload in a moment.',
  'corrections:suggest': 'The corrections couldn’t load, so you can’t suggest one just now.',
  'history:change': 'The change from a year ago couldn’t load just now.',
  'money:order': 'The money couldn’t load just now, so the order of these slides can’t be changed here.',
  'settings:invite': 'The board’s settings couldn’t load just now, so who sends the invite isn’t said here.',
  'settings:contact': 'The board’s settings couldn’t load just now, so who to tell isn’t said here.',
  // (Home's For you: the to-dos from the meetings and the reports to write for them, Board QA round 15)
  'meetings:todo': 'Your to-dos and reports couldn’t load just now. Reload in a moment.',
  // (Home's Makeovers underway tile, where it says the next reveal: Board QA round 16)
  'reveals:next': 'The reveal days couldn’t load just now.',
  // (a family's score in a row of the list, on the map, under their name: the list and their page say it whole)
  'scores:one': 'Score couldn’t load',
  // (the meeting as it's held, round 16: the roll call's count, a vote's, the quorum beside the roll call, the item that
  // approves the last minutes, "Since we last met")
  'here:roll': 'Who’s here couldn’t load just now.',
  'here:vote': 'The votes couldn’t load just now, so they aren’t counted here.',
  'settings:quorum': 'The board’s settings couldn’t load just now, so the quorum isn’t said here.',
  'prior:minutes': 'The last meeting’s minutes couldn’t load just now. Reload in a moment.',
  'prior:since': 'The last meeting couldn’t load just now, so what’s happened since isn’t shown here. Reload in a moment.',
  // (the makeovers' track, the steps only JobTread says, awaiting funding to build: Board QA round 16)
  'projects:steps': 'JobTread’s steps couldn’t load just now.',
  // (where the families are drawn, the page's own read of JobTread's projects failing while theirs read it: their cards
  // their own, as ./lifecycle.js JobsNote says; Board QA round 16 polish)
  'projects:cards': 'JobTread’s list of the makeovers couldn’t load just now, so each card shows the family’s own name and photo, and no reveal day.',
  // (What makeovers cost's sentence, who the money starts: it rests on the order the families would be funded in)
  'scores:order': 'The scores couldn’t load just now, so who the money starts, and in what order, isn’t said here. Reload in a moment.',
  'applicants:order': 'The families’ applications couldn’t load just now, so who the money starts isn’t said here. Reload in a moment.',
  'pledges:order': 'The sponsors’ pledges couldn’t load just now, so who the money starts isn’t said here. Reload in a moment.',
};
/** The words a place says for a part that failed (`of`: the place, ./UNREAD_PLACE) */
export const unreadWords = (part, of = '') => UNREAD_PLACE[`${part}:${of}`] || UNREAD_WORDS[part] || '';
/**
 * Home's For you is built from parts of the page's read: what couldn't load of it just now, each part said in its place
 * (`of`: the place's words, ./UNREAD_PLACE), and how many it holds only while every part was read, never a count of what's
 * left (Board QA round 15: with the meetings not read, "For you 2" dropped the member's to-dos and reports without a word).
 * Their to-dos and the reports they write come from the meetings (and a meeting not shared yet they present in); the
 * papers to sign, from SOARD's papers; the corrections to decide (the secretary's or a founder's, `canFix`); the minutes
 * to sign and the notes not sent (the secretary's); the chair's review. `listed`: how many it lists
 * → { lost: [{ part, of }], count }
 */
export function forYou(data, { seat = '', canFix = false, member = false } = {}, listed = 0) {
  const lost = [
    failed(data, 'meetings') ? { part: 'meetings', of: 'todo' } : null,
    member && failed(data, 'docs') ? { part: 'docs' } : null,
    member && failed(data, 'presenting') ? { part: 'presenting' } : null,
    canFix && failed(data, 'corrections') ? { part: 'corrections' } : null,
    seat === 'secretary' && failed(data, 'minutesSigned') ? { part: 'minutesSigned' } : null,
    seat === 'secretary' && failed(data, 'notesWaiting') ? { part: 'notesWaiting' } : null,
    seat === 'chair' && failed(data, 'review') ? { part: 'review' } : null,
  ].filter(Boolean).map((x) => ({ of: '', ...x }));
  return { lost, count: lost.length ? 0 : listed };
}
/**
 * Words said beside a Try again button: the sentence that asks to reload or try again in a moment is the button's to say,
 * so the words end at what happened ("…couldn't load just now.", "…so nothing was changed."). Where there's no button,
 * the words stay whole (Board QA round 16 polish: "Reload in a moment." beside Try again)
 */
export const beforeTryAgain = (text) => String(text ?? '').replace(/\s*(?:Please try again in a moment|Try again in a moment|Reload in a moment|Please try again)\.\s*$/i, '').trim();
/** The words for a part that failed, in its place: plain, said once to a screen reader as it appears */
export const CouldntLoad = ({ part, of = '', cls = '' }) => html`<p class=${`bp-unloaded ${cls}`} role="status" data-unread=${part}>${unreadWords(part, of)}</p>`;
const sizeOf = (x) => (Array.isArray(x) || typeof x === 'string' ? x.length : x instanceof Map || x instanceof Set ? x.size : typeof x === 'number' ? x : x && typeof x === 'object' ? Object.keys(x).length : x ? 1 : 0);
/**
 * Whether an empty state may be said ("No notes on these numbers yet.", "Past meetings show here once they’re added.",
 * any "none yet"): only when its part was read and is really empty. A part that failed isn't empty, it isn't known, and
 * its place says it couldn't load; every empty state on the board page asks this one question, so none shows beside
 * "couldn't load" (Board QA round 14: the treasurer's report page said both, the notes' "couldn't load" at its top and
 * "No notes on these numbers yet." under the statement). `list`: what was read (an array, a Map or Set, a count, an
 * object); `n`: a meeting's numbers when the part is theirs
 */
export const emptyRead = (data, part, list = null, n = null) => !failed(data, part, n) && !sizeOf(list);
/**
 * Each route of the board page and the parts of the page's read it draws from. With one of them failed, the route says
 * so where that part is drawn (`data-unread`), never draws as though it were empty, and its lede still names it (Board
 * QA round 14: Documents and Financials dropped every meeting's files and statements without a word, and their ledes
 * rewrote themselves to leave them out; a paper's own page said it may have been taken off the board page). The page
 * marks the route's failed parts on <main data-lost> (./portal.js App), and scripts/test-board-round14-member.mjs walks
 * every route with every part failing in turn against this list
 */
export const ROUTE_PARTS = {
  home: ['money', 'projects', 'reveals', 'kids', 'gifts', 'givers', 'history', 'meetings', 'docs', 'settings', 'presenting', 'corrections', 'minutesSigned', 'notesWaiting', 'review'],
  meetings: ['meetings', 'presenting', 'settings'],
  meeting: ['meetings', 'presenting', 'money', 'costs', ...COST_PARTS, 'projects', 'reveals', 'events', 'meetingDates', 'settings', 'lineNotes', 'corrections', 'minutesSigned', 'notesWaiting'],
  report: ['meetings', 'presenting', 'money', 'lineNotes', 'myAsks', 'ownFiles'],
  review: ['meetings', 'review'],
  financials: ['money', 'costs', ...COST_PARTS, 'history', 'gifts', 'givers', 'sources', 'glance', 'meetings', 'docs'],
  people: [],
  documents: ['docs', 'meetings', 'facts', 'kids', 'settings', 'paperWords'],
  paper: ['docs', 'mark', 'copies', 'signedBodies'],
  families: ['projects', 'reveals'],
  family: ['projects', 'reveals'],
};
/** A route's name in ./ROUTE_PARTS, from the page's route ({ page, id, sub }) */
export const routeName = (r) => (r.sub === 'report' ? 'report' : r.sub === 'review' ? 'review' : r.page === 'meetings' ? (r.id ? 'meeting' : 'meetings')
  : r.page === 'documents' ? (r.id ? 'paper' : 'documents') : r.page === 'families' ? (r.id ? 'family' : 'families') : r.page || 'home');
/** The parts `route` draws from that failed just now */
export const lostOn = (data, route, n = null) => (ROUTE_PARTS[route] || []).filter((p) => failed(data, p, n));
