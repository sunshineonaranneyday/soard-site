/**
 * Board QA round 16 (Nov 30 2026), found in the full check: the members' QA suite started at 11:57 PM in Atlanta, made
 * "today's meeting" for Nov 29, and by its last part it was Nov 30: Home said "Next meeting In 8 days", the ended room
 * wasn't today's, and 14 checks failed with nothing wrong on the site. Every suite that dates what it makes by Atlanta's
 * day had the same flaw. Now each says how long its run takes and, when midnight in Atlanta would come first, waits for
 * the new day (scripts/lib/atlanta-day.mjs).
 *   D1  how long until midnight in Atlanta, in winter and in summer
 *   D2  a run that would cross midnight waits for the new day, and then starts and ends on it; one that fits never waits
 *   D3  every suite that dates by Atlanta's day waits so before it makes anything
 * Run: node --test tests/board-round16-one-day.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { msToAtlantaMidnight, waitForOneDay, inOneAtlantaDay } from '../scripts/lib/atlanta-day.mjs';

const ROOT = new URL('..', import.meta.url).pathname;
const MIN = 60_000;
const atlantaDay = (t) => new Date(t).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });

test('r16 D1: how long until midnight in Atlanta, in winter (EST) and in summer (EDT)', () => {
  assert.equal(msToAtlantaMidnight(new Date('2026-11-30T04:57:00Z')), 3 * MIN, '11:57 PM EST, Nov 29');
  assert.equal(msToAtlantaMidnight(new Date('2026-07-02T03:50:00Z')), 10 * MIN, '11:50 PM EDT, Jul 1');
  assert.equal(msToAtlantaMidnight(new Date('2026-11-30T05:00:00Z')), 24 * 60 * MIN, 'midnight itself: a whole day ahead');
  assert.equal(msToAtlantaMidnight(new Date('2026-11-30T17:00:00.250Z')), 12 * 60 * MIN - 250, 'noon, to the ms');
});

test('r16 D2: the full check’s run at 11:57 PM waits for the new day, then starts and ends on it', () => {
  const start = Date.parse('2026-11-30T04:57:16Z');   // 11:57:16 PM in Atlanta, Nov 29
  const need = 15;                                      // the members' QA suite: about 10 minutes
  assert.notEqual(atlantaDay(start), atlantaDay(start + 10 * MIN), 'without waiting, its 10 minutes cross midnight');
  const wait = waitForOneDay(need, new Date(start));
  assert.ok(wait > 0 && wait <= 3 * MIN + 30_000, `it waits until just after midnight (${wait} ms)`);
  const begins = start + wait;
  assert.equal(atlantaDay(begins), '2026-11-30', 'and begins on the new day');
  assert.equal(atlantaDay(begins), atlantaDay(begins + need * MIN), 'and ends on the day it began');
});

test('r16 D2: a run that ends before midnight never waits, to the second', () => {
  assert.equal(waitForOneDay(15, new Date('2026-11-30T17:00:00Z')), 0, 'noon');
  assert.equal(waitForOneDay(15, new Date('2026-11-30T04:44:59Z')), 0, '11:44:59 PM: 15 minutes and 1 second left');
  assert.ok(waitForOneDay(15, new Date('2026-11-30T04:45:01Z')) > 0, '11:45:01 PM: 14 minutes and 59 seconds left');
  assert.equal(waitForOneDay(15, new Date('2026-11-30T05:00:30Z')), 0, 'just after midnight: the whole day is ahead');
});

test('r16 D2: inOneAtlantaDay says why it waits, waits that long, and doesn’t when it needn’t', async () => {
  const slept = []; const said = [];
  const ms = await inOneAtlantaDay(15, { now: new Date('2026-11-30T04:57:00Z'), sleep: async (t) => { slept.push(t); }, log: (s) => said.push(s) });
  assert.equal(ms, 3 * MIN + 30_000);
  assert.deepEqual(slept, [ms]);
  assert.match(said[0], /^\(waiting 4 min for midnight in Atlanta: this run takes up to 15 min/);
  const none = await inOneAtlantaDay(15, { now: new Date('2026-11-30T17:00:00Z'), sleep: async (t) => { slept.push(t); }, log: (s) => said.push(s) });
  assert.equal(none, 0);
  assert.equal(slept.length, 1, 'no sleep at noon');
  assert.equal(said.length, 1, 'and nothing said');
});

test('r16 D3: every suite that dates by Atlanta’s day waits for one whole day before it makes anything', () => {
  const suites = readdirSync(join(ROOT, 'scripts')).filter((f) => /^test-.*\.mjs$/.test(f))
    .filter((f) => /^const \w+ = .*America\/New_York/m.test(readFileSync(join(ROOT, 'scripts', f), 'utf8')));
  assert.ok(suites.length >= 36, `the suites found (${suites.length})`);
  const wrong = [];
  for (const f of suites) {
    const lines = readFileSync(join(ROOT, 'scripts', f), 'utf8').split('\n');
    const imp = lines.findIndex((l) => l === "import { inOneAtlantaDay } from './lib/atlanta-day.mjs';");
    const wait = lines.findIndex((l) => /^await inOneAtlantaDay\(\d+\);/.test(l));
    const clock = lines.findIndex((l) => /Date\.now\(\)|new Date\(/.test(l) && !/^\s*(\/\/|\*)/.test(l));
    const body = lines.findIndex((l, i) => i < wait && l.trim() && !/^(import |\} from '|\s*\/\/|\s*\*|\/\*\*|#!)/.test(l) && !/^[\w\s{},*]+$/.test(l));
    if (imp < 0 || wait < 0) wrong.push(`${f}: never waits`);
    else if (clock >= 0 && clock < wait) wrong.push(`${f}: reads the clock (line ${clock + 1}) before it waits (line ${wait + 1})`);
    else if (body >= 0) wrong.push(`${f}: runs code (line ${body + 1}) before it waits (line ${wait + 1})`);
  }
  assert.deepEqual(wrong, [], 'each waits first, right after its imports');
});

test('r16 D4: no list of months steps back by 30 days (on Nov 30, 30 and 60 days back are both October)', () => {
  const files = [
    ...readdirSync(join(ROOT, 'tests')).filter((f) => f.endsWith('.test.mjs')).map((f) => `tests/${f}`),
    ...readdirSync(join(ROOT, 'scripts')).filter((f) => /^test-.*\.mjs$/.test(f)).map((f) => `scripts/${f}`),
  ];
  const found = [];
  for (const f of files) {
    readFileSync(join(ROOT, f), 'utf8').split('\n').forEach((l, i) => {
      const steps = new Set([...l.matchAll(/\bday\((-?\d+)\)\.slice\(0, ?7\)/g)].map((m) => m[1]));
      if (steps.size > 1) found.push(`${f}:${i + 1}: months from days ${[...steps].join(', ')}`);
    });
  }
  assert.deepEqual(found, [], 'months are counted by the calendar (as monthBack does), never by days');
  // (what the two did: three month-end balances, and on Nov 30 the first two were the same month)
  const at = Date.parse('2026-11-30T12:00:00Z');
  const byDays = [-60, -30, 0].map((n) => new Date(at + n * 864e5).toISOString().slice(0, 7));
  assert.deepEqual(byDays, ['2026-10', '2026-10', '2026-11'], 'by days, two are October');
  const monthBack = (k) => { const d = new Date('2026-11-15T12:00:00Z'); d.setUTCMonth(d.getUTCMonth() - k); return d.toISOString().slice(0, 7); };
  assert.deepEqual([2, 1, 0].map(monthBack), ['2026-09', '2026-10', '2026-11'], 'by the calendar, three months');
});
