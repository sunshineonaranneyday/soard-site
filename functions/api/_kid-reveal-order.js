/**
 * Kids in the order of their reveal, as Meet the Kids lists them (src/utils/kid-order.ts compareKids): kids still to
 * be revealed first, the next reveal first (the reveals copy's schedule), one with no reveal on the schedule yet in
 * the order set in the admin, then finished rooms, the newest reveal first within each year (./_reveal-days.js).
 * For Admin → Photos & Videos' Reveals (Peter, Nov 27 2026: "the order of reveals should be in order of reveal!").
 */

import { compareKids } from '../../src/utils/kid-order.ts';

/** A kid's key for compareKids from its record ({ slug, status, year, name, sortOrder }) */
export function kidOrderKey(rec, { upcoming = [], days = {} } = {}) {
  const status = String(rec?.status || 'completed');
  const at = (upcoming || []).findIndex((r) => r?.slug === rec?.slug);
  return {
    status,
    year: Number(rec?.year) || 0,
    name: String(rec?.name || '').toLowerCase(),
    next: status === 'completed' || at < 0 ? null : at,
    revealed: status === 'completed' ? days?.[rec?.slug] || null : null,
    sortOrder: typeof rec?.sortOrder === 'number' ? rec.sortOrder : null,
  };
}

/**
 * The list in reveal order. upcoming: the reveals still ahead in schedule order (cachedReveals' upcoming, which Meet
 * the Kids follows too); days: { slug: 'YYYY-MM-DD' } from ./_reveal-days.js loadRevealDays
 */
export function inRevealOrder(list, { upcoming = [], days = {} } = {}) {
  return (list || []).map((x) => [kidOrderKey(x, { upcoming, days }), x]).sort(([a], [b]) => compareKids(a, b)).map(([, x]) => x);
}
