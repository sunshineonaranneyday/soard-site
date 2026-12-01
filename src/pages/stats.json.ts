/**
 * /stats.json: SOARD's numbers for the family's other sites (the About page on theranneysunfiltered.com, the About
 * and home pages on sunnyandranney.com), so they say what this site says and never keep their own copy (Peter, Dec 1
 * 2026: "the stats on the page should match from the sunshine on a ranney day repo/website", then "no patches, no
 * guessing"). It's built from getSiteStats(), the same counts the home page and Our Story show in their numbers
 * row, in the same build, so it changes when they do and can't disagree with them. Any site may read it
 * (public/_headers: /stats.json).
 *
 *   roomMakeovers  rooms built: the rooms of finished makeovers ("303+ Room Makeovers")
 *   childrenServed children on finished makeovers ("213+ Children Served")
 *   yearsOfImpact  years since 2012 ("14 Years of Impact")
 *   builtAt        when this build counted them
 */
import { getSiteStats } from '../utils/stats';

export async function GET() {
  const s = await getSiteStats();
  const body = {
    roomMakeovers: s.totalRooms,
    childrenServed: s.totalKids,
    yearsOfImpact: s.years,
    builtAt: new Date().toISOString(),
  };
  return new Response(`${JSON.stringify(body, null, 2)}\n`, { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
}
