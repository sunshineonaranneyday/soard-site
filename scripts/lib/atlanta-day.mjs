/**
 * A suite's run stays on one day in Atlanta, the board's clock.
 *
 * The suites date what they make by Atlanta's day ("today's meeting", "in 9 days", "held 60 days ago") once, as they
 * start, and the site and the browser read the real clock as they go. A run that crosses midnight finds its "today"
 * become yesterday partway through: the full check of Nov 29 2026 started the members' QA suite at 11:57 PM and 14 of
 * its checks failed so ("Next meeting In 8 days" on Home, the ended room not today's). So a suite says how long its run
 * takes, and when midnight in Atlanta would come before it's done, it waits for the new day first and then runs whole.
 *
 *   await inOneAtlantaDay(15);   // a run of up to 15 minutes
 */
const CLOCK = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hourCycle: 'h23', hour: 'numeric', minute: 'numeric', second: 'numeric' });

/** How long until midnight in Atlanta, in ms. */
export function msToAtlantaMidnight(now = new Date()) {
  const at = Object.fromEntries(CLOCK.formatToParts(now).filter((x) => x.type !== 'literal').map((x) => [x.type, Number(x.value)]));
  return (((24 - at.hour) * 60 - at.minute) * 60 - at.second) * 1000 - now.getUTCMilliseconds();
}

/** How long a run of `minutes` waits before it starts (0 when it ends before midnight in Atlanta). */
export function waitForOneDay(minutes, now = new Date()) {
  const left = msToAtlantaMidnight(now);
  return left < minutes * 60_000 ? left + 30_000 : 0;
}

/** Wait, when it must, so a run of up to `minutes` starts and ends on the same day in Atlanta. */
export async function inOneAtlantaDay(minutes, { now = new Date(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = console.log } = {}) {
  const ms = waitForOneDay(minutes, now);
  if (ms) {
    log(`(waiting ${Math.ceil(ms / 60_000)} min for midnight in Atlanta: this run takes up to ${minutes} min and dates what it makes by Atlanta's day, so it starts on the new day rather than cross into it)`);
    await sleep(ms);
  }
  return ms;
}
