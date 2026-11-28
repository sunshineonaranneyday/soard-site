/**
 * The day each finished room was revealed, and the order of the kids by their reveal: one rule for Meet the Kids
 * (/kids/, drawn at build: scripts/prebuild.js writes src/data/kid-reveal-days.json) and for Admin → Photos & Videos,
 * which reads the same records at the time it's opened (Peter, Nov 27 2026: "the order of reveals should be in
 * order of reveal!").
 *
 * Kid pages carry only a year, so the days are gathered, the surest word winning: the day our own stream showed the
 * reveal live (a past reveal by the live page's rule), else JobTread's confirmed Reveal Date (the reveals copy, the
 * last few months), else the reviewed date on the past-jobs list (functions/api/_past-jobs.js: the day most of the
 * reveal photos were taken), else the day on the job's Reveal task (the kid status sweep keeps those,
 * functions/api/_kid-status.js: a plan, not always moved when the day did; Amari's says Feb 16 2026, the photos
 * Dec 22 2025).
 *
 * Plain JavaScript on purpose: the build runs it in Node (scripts/d1-helpers.js). The order the days feed is
 * ./_kid-reveal-order.js, on src/utils/kid-order.ts.
 */

import { carryPast, todayEastern, easternParts } from './_reveals.js';
import { isPastReveal, PAST_REVEALS_SQL } from '../live/_past-reveal-rule.js';

/** The kids' Reveal task days the kid status sweep keeps in kid_status_state, { slug: 'YYYY-MM-DD' } */
export const REVEAL_DAYS_KEY = 'reveal_days';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * { slug: 'YYYY-MM-DD' } from the Reveal task days ({ slug: day }), the past-jobs rows ({ slug, draft_date }), the
 * reveals copy (site_config 'reveals', parsed) and broadcasts rows
 */
export function revealDaysOf({ pastJobs = [], taskDays = {}, copy = null, broadcasts = [], now = Date.now() } = {}) {
  const days = new Map();
  const put = (slug, day) => { if (typeof slug === 'string' && slug && DAY.test(String(day || ''))) days.set(slug, day); };
  for (const [slug, day] of Object.entries(taskDays && typeof taskDays === 'object' ? taskDays : {})) put(slug, day);
  for (const r of pastJobs || []) put(r?.slug, r?.draft_date);
  // Newest first in the copy: oldest put first, so a kid's latest reveal is the one kept
  if (copy && typeof copy === 'object') for (const r of [...carryPast(copy, todayEastern(now))].reverse()) put(r.slug, r.date);
  const shown = (broadcasts || []).filter(isPastReveal).sort((a, b) => String(a.ended_at).localeCompare(String(b.ended_at)));
  for (const r of shown) put(r.kid_slug, easternParts(r.live_at || r.scheduled_at || r.ended_at)?.date);
  return Object.fromEntries([...days].sort(([a], [b]) => a.localeCompare(b)));
}

/** The same days from the database, as the site runs (a table not there yet adds nothing) */
export async function loadRevealDays(DB, now = Date.now()) {
  if (!DB) return {};
  const all = async (stmt) => { try { return (await stmt.all()).results || []; } catch { return []; } };
  const [pastJobs, taskRows, copyRows, broadcasts] = await Promise.all([
    all(DB.prepare("SELECT slug, draft_date FROM past_jobs WHERE kind = 'kid' AND draft_date IS NOT NULL")),
    all(DB.prepare('SELECT value FROM kid_status_state WHERE key = ?').bind(REVEAL_DAYS_KEY)),
    all(DB.prepare("SELECT data FROM site_config WHERE key = 'reveals'")),
    all(DB.prepare(PAST_REVEALS_SQL)),
  ]);
  const parse = (raw) => { try { return JSON.parse(raw || 'null'); } catch { return null; } };
  return revealDaysOf({ pastJobs, taskDays: parse(taskRows[0]?.value) || {}, copy: parse(copyRows[0]?.data), broadcasts, now });
}
