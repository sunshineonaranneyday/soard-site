#!/usr/bin/env node
/**
 * Pre-build script: fetches all content from D1 via the Cloudflare REST API
 * and writes JSON files into src/content/ so Astro Content Collections work unchanged.
 *
 * This runs before `astro build` in the build pipeline.
 *
 * Required environment variables:
 *   CLOUDFLARE_ACCOUNT_ID  — your CF account ID
 *   CLOUDFLARE_API_TOKEN   — API token with D1:Read permission
 *   CLOUDFLARE_D1_ID       — the D1 database ID
 *
 * These are auto-available in Cloudflare Pages builds. On a Mac, local builds read them from the
 * Keychain (service "soard-site", see loadEnv in ./d1-helpers.js), never from a file in the repo.
 */

import { existsSync, readdirSync } from 'fs';
import { join } from 'path';
import {
  CONTENT, loadEnv, getD1Credentials, getD1ApiUrl,
  queryD1, collections, ensureDir, countExistingFiles,
  writeCollection, writeSiteConfig, writeTheaterKids, writeRevealDays,
} from './d1-helpers.js';
import { PAST_REVEALS_SQL } from '../functions/live/_past-reveal-rule.js';
import { REVEAL_DAYS_KEY } from '../functions/api/_reveal-days.js';

loadEnv();

const creds = getD1Credentials();

if (!creds.accountId || !creds.apiToken || !creds.dbId) {
  console.error('Missing required environment variables:');
  if (!creds.accountId) console.error('  - CLOUDFLARE_ACCOUNT_ID');
  if (!creds.apiToken) console.error('  - CLOUDFLARE_API_TOKEN');
  if (!creds.dbId) console.error('  - CLOUDFLARE_D1_ID');
  console.error('\nFor local builds, add each to the Mac Keychain (it asks for the value):');
  console.error('  security add-generic-password -U -s soard-site -a CLOUDFLARE_API_TOKEN -w');
  console.error('For production they are set in Cloudflare Pages → Settings → Variables and Secrets.');
  process.exit(1);
}

const apiUrl = getD1ApiUrl(creds);
const query = (sql) => queryD1(apiUrl, creds.apiToken, sql);

console.log('Prebuild: fetching content from D1 via REST API...\n');

let totalFiles = 0;
let usedFallback = false;

try {
  // Fetch all collections + site config in parallel
  const [collectionResults, siteRows] = await Promise.all([
    Promise.all(
      collections.map(async ({ table, dir }) => {
        try {
          const rows = await query(`SELECT slug, data FROM ${table}`);
          return { table, dir, rows };
        } catch (err) {
          console.warn(`  ⚠ ${dir}: skipped (${err.message})`);
          return { table, dir, rows: [], skipped: true };
        }
      })
    ),
    query('SELECT key, data FROM site_config'),
  ]);

  // A collection that couldn't be read stops here, before anything is written:
  // a deploy without it would take those pages off the site
  const missed = collectionResults.filter(r => r.skipped).map(r => r.dir);
  if (missed.length) throw new Error(`couldn't read ${missed.join(', ')}`);

  for (const { dir, rows } of collectionResults) {
    ensureDir(join(CONTENT, dir));

    if (rows.length === 0) {
      console.warn(`  ⚠ ${dir}: 0 items (table may be empty or query failed silently)`);
    } else {
      console.log(`  ${dir}: ${rows.length} items`);
    }

    writeCollection(dir, rows);
    totalFiles += rows.length;
  }

  // ─── Site config ───────────────────────────────────────────────────
  writeSiteConfig(siteRows);
  console.log(`  site: ${siteRows.length} config files`);
  totalFiles += siteRows.length;

  // ─── Children with a Theater (their reveal cards open it) ───────────
  // Unreadable: the file is left as it was (none yet = every card keeps the pop-up)
  let pastReveals = null;
  try {
    pastReveals = await query(PAST_REVEALS_SQL);
    writeTheaterKids(pastReveals);
    console.log(`  theater kids: ${new Set(pastReveals.map((r) => r.kid_slug)).size} with a recording`);
  } catch (err) {
    console.warn(`  ⚠ theater kids: skipped (${err.message})`);
  }

  // ─── The day each finished room was revealed (Meet the Kids' order) ──
  // Unreadable: the file is left as it was (none yet = each year's kids by name)
  try {
    if (!pastReveals) throw new Error('the broadcasts weren’t read');
    const [pastJobs, taskRows] = await Promise.all([
      query("SELECT slug, draft_date FROM past_jobs WHERE kind = 'kid' AND draft_date IS NOT NULL"),
      // The Reveal task days the kid status sweep keeps (functions/api/_reveal-days.js REVEAL_DAYS_KEY)
      query(`SELECT value FROM kid_status_state WHERE key = '${REVEAL_DAYS_KEY}'`),
    ]);
    const taskDays = JSON.parse(taskRows[0]?.value || '{}');
    console.log(`  reveal days: ${writeRevealDays({ pastJobs, taskDays, siteRows, broadcasts: pastReveals })} kids`);
  } catch (err) {
    console.warn(`  ⚠ reveal days: skipped (${err.message})`);
  }

  // ─── Validation ────────────────────────────────────────────────────
  const kidsResult = collectionResults.find(r => r.dir === 'kids');
  if (kidsResult && kidsResult.rows.length === 0) {
    console.error('\nFATAL: kids table returned 0 rows — aborting build to prevent empty site.');
    process.exit(1);
  }

} catch (err) {
  // ─── Fallback: a local copy from an earlier run ────────────────────
  // Content isn't in git, so a Cloudflare build has none and stops here; the
  // live site keeps its last good deploy. Local dev keeps working offline.
  const staleKids = countExistingFiles('kids');

  if (staleKids > 0) {
    usedFallback = true;
    console.warn(`\n⚠ D1 UNREACHABLE: ${err.message}`);
    console.warn(`  Falling back to ${staleKids} kid files from an earlier run.`);
    console.warn('  Content may be stale — deploy again once D1 recovers.\n');

    for (const { dir } of collections) {
      totalFiles += countExistingFiles(dir);
    }
    const siteDir = join(CONTENT, 'site');
    if (existsSync(siteDir)) {
      totalFiles += readdirSync(siteDir).filter(f => f.endsWith('.json')).length;
    }
  } else {
    console.error(`\nFATAL: D1 unreachable and no existing content files to fall back to.`);
    console.error(`  Error: ${err.message}`);
    process.exit(1);
  }
}

const suffix = usedFallback ? ' (stale fallback — D1 was unreachable)' : '';
console.log(`\nPrebuild complete: ${totalFiles} files in src/content/${suffix}\n`);
