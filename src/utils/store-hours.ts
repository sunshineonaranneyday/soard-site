/**
 * Sunny & Ranney's opening hours, as Google has them (Peter, Nov 29 2026: "on the sunny and ranney site the hours
 * track from google api, can you do the same for the hours on the soard site?").
 *
 * The store's own site keeps them: its hours-sync Worker (sunnyandranney repo, workers/hours-sync) reads the store's
 * Google Business listing from the Places API once a day and serves what it read at HOURS_URL. This site never asks
 * Google itself, so it costs no Places calls and never waits on Google.
 *
 * - The build writes the week's hours into /sunny-and-ranney/ from HOURS_URL (storeHours below).
 * - In the browser the page asks /api/store-hours (functions/api/store-hours.js, the same answer through a service
 *   binding) and puts in what Google says now, so hours changed on Google show here the next day without a deploy,
 *   with any special hours (a holiday closing) for today and the next two weeks.
 * When neither can be read the page leaves the hours out rather than show ones typed in once (the page said
 * "Tue – Thu · 10am – 5pm, Fri – Sat · 10am – 6pm" until Nov 29 2026, when Google had Tue – Sat 10am – 5pm and
 * Sun – Mon 11am – 2pm).
 */

export const HOURS_URL = 'https://hours-sync.soard.workers.dev/';

export interface HoursDay { day: string; open: string; close: string; closed: boolean }
export interface HoursSpecial { date: string; open: string; close: string; closed: boolean }
export interface StoreHours { days: HoursDay[]; holidays: HoursSpecial[] }

const WEEK = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The hours from the Worker's answer ({ hours } or the hours themselves), or null when they aren't a full week */
export function cleanHours(raw: unknown): StoreHours | null {
  const h = (raw && typeof raw === 'object' && 'hours' in (raw as object) ? (raw as { hours: unknown }).hours : raw) as Record<string, unknown> | null;
  if (!h || typeof h !== 'object' || !Array.isArray(h.days)) return null;
  const days: HoursDay[] = [];
  for (const name of WEEK) {
    const d = (h.days as Array<Record<string, unknown>>).find((x) => x && x.day === name);
    if (!d) return null;
    const closed = d.closed === true;
    if (!closed && !(TIME.test(String(d.open)) && TIME.test(String(d.close)))) return null;
    days.push({ day: name, open: closed ? '' : String(d.open), close: closed ? '' : String(d.close), closed });
  }
  if (days.every((d) => d.closed)) return null; // Google with no hours at all isn't "closed all week"
  const holidays: HoursSpecial[] = (Array.isArray(h.holidays) ? h.holidays as Array<Record<string, unknown>> : [])
    .filter((x) => x && DATE.test(String(x.date)) && (x.closed === true || (TIME.test(String(x.open)) && TIME.test(String(x.close)))))
    .map((x) => ({ date: String(x.date), open: x.closed === true ? '' : String(x.open), close: x.closed === true ? '' : String(x.close), closed: x.closed === true }));
  return { days, holidays };
}

/** "10am", "5pm", "11:30am", "12pm" for 12:00 */
export function timeLabel(t: string): string {
  const [h, m] = t.split(':').map(Number);
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${hour}${m ? `:${String(m).padStart(2, '0')}` : ''}${h < 12 ? 'am' : 'pm'}`;
}

const span = (open: string, close: string) => `${timeLabel(open)} – ${timeLabel(close)}`;

/**
 * The week as the page shows it, one line per run of days with the same hours, Monday first:
 * ["Tue – Sat · 10am – 5pm", "Sun – Mon · 11am – 2pm"]. Sunday and Monday with the same hours are one run, at the end.
 * Closed days are left out.
 */
export function weekLines(hours: StoreHours | null): string[] {
  if (!hours) return [];
  const runs: Array<{ days: string[]; open: string; close: string }> = [];
  let last: (typeof runs)[number] | null = null;
  for (const d of hours.days) {
    if (d.closed) { last = null; continue; }
    if (last && last.open === d.open && last.close === d.close) last.days.push(d.day);
    else runs.push(last = { days: [d.day], open: d.open, close: d.close });
  }
  if (runs.length > 1) {
    const first = runs[0], end = runs[runs.length - 1];
    if (first.days[0] === 'Monday' && end.days[end.days.length - 1] === 'Sunday' && first.open === end.open && first.close === end.close) {
      end.days.push(...first.days);
      runs.shift();
    }
  }
  return runs.map((r) => {
    const days = r.days.length === 7 ? 'Every day'
      : r.days.length === 1 ? r.days[0].slice(0, 3)
      : `${r.days[0].slice(0, 3)} – ${r.days[r.days.length - 1].slice(0, 3)}`;
    return `${days} · ${span(r.open, r.close)}`;
  });
}

/** Today's date in Roswell, "2026-11-29" */
export function storeToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/**
 * Special hours Google has (a holiday closing), for today and the next two weeks, at most three:
 * ["Today · Closed", "Thu, Dec 24 · 10am – 2pm"]
 */
export function specialLines(hours: StoreHours | null, today: string): string[] {
  if (!hours) return [];
  const until = new Date(`${today}T12:00:00Z`);
  until.setUTCDate(until.getUTCDate() + 14);
  const last = until.toISOString().slice(0, 10);
  return hours.holidays
    .filter((h) => h.date >= today && h.date <= last)
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(0, 3)
    .map((h) => {
      const day = h.date === today ? 'Today'
        : new Date(`${h.date}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
      return `${day} · ${h.closed ? 'Closed' : span(h.open, h.close)}`;
    });
}

let _cached: Promise<StoreHours | null> | null = null;

/** At build: the hours the store's Worker has, or null when it couldn't be read (the page then leaves them out) */
export function storeHours(fetchImpl: typeof fetch = fetch): Promise<StoreHours | null> {
  if (_cached) return _cached;
  _cached = (async () => {
    try {
      const res = await fetchImpl(HOURS_URL, { signal: AbortSignal.timeout(8000), headers: { 'user-agent': 'SOARD site build' } });
      if (!res.ok) return null;
      return cleanHours(await res.json());
    } catch {
      return null;
    }
  })();
  return _cached;
}

/** In the browser: what Google says now, through this site's /api/store-hours. null when it couldn't be read. */
export async function readStoreHours(fetchImpl: typeof fetch = fetch): Promise<StoreHours | null> {
  try {
    const signal = typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal ? AbortSignal.timeout(10_000) : undefined;
    const res = await fetchImpl('/api/store-hours', { headers: { Accept: 'application/json' }, signal });
    if (!res.ok) return null;
    return cleanHours(await res.json());
  } catch {
    return null;
  }
}
