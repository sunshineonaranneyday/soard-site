/**
 * Sunny & Ranney's hours on /sunny-and-ranney/ follow Google, as the store's own site does (Peter, Nov 29 2026: "on
 * the sunny and ranney site the hours track from google api, can you do the same for the hours on the soard site?").
 * Run: node --test tests/store-hours.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';

const tsModule = async (path) => {
  const src = transformSync(readFileSync(path, 'utf8'), { loader: 'ts', format: 'esm' }).code;
  return import(`data:text/javascript;base64,${Buffer.from(src).toString('base64')}#${Math.random()}`);
};

const day = (d, open, close) => ({ day: d, open, close, closed: false });
const closed = (d) => ({ day: d, open: '00:00', close: '00:00', closed: true });
// What hours-sync.soard.workers.dev answered on Nov 29 2026
const NOW = {
  days: [day('Monday', '11:00', '14:00'), day('Tuesday', '10:00', '17:00'), day('Wednesday', '10:00', '17:00'), day('Thursday', '10:00', '17:00'),
    day('Friday', '10:00', '17:00'), day('Saturday', '10:00', '17:00'), day('Sunday', '11:00', '14:00')],
  holidays: [],
  note: '',
};

test('the week as the page shows it: runs of days, Sunday into Monday as one, closed days left out', async () => {
  const m = await tsModule('src/utils/store-hours.ts');
  assert.deepEqual(m.weekLines(m.cleanHours({ rating: 5, hours: NOW })), ['Tue – Sat · 10am – 5pm', 'Sun – Mon · 11am – 2pm']);
  // The hours the page had typed in until Nov 29 2026
  const old = { days: [closed('Monday'), day('Tuesday', '10:00', '17:00'), day('Wednesday', '10:00', '17:00'), day('Thursday', '10:00', '17:00'),
    day('Friday', '10:00', '18:00'), day('Saturday', '10:00', '18:00'), closed('Sunday')], holidays: [] };
  assert.deepEqual(m.weekLines(m.cleanHours(old)), ['Tue – Thu · 10am – 5pm', 'Fri – Sat · 10am – 6pm']);
  const every = { days: NOW.days.map((d) => ({ ...d, open: '09:30', close: '12:00' })) };
  assert.deepEqual(m.weekLines(m.cleanHours(every)), ['Every day · 9:30am – 12pm']);
  const split = { days: [day('Monday', '11:00', '14:00'), ...NOW.days.slice(1, 6), closed('Sunday')] };
  assert.deepEqual(m.weekLines(m.cleanHours(split)), ['Mon · 11am – 2pm', 'Tue – Sat · 10am – 5pm'], 'Monday stays first when Sunday is closed');
  assert.equal(m.timeLabel('00:00'), '12am');
  assert.equal(m.timeLabel('13:05'), '1:05pm');
});

test('anything short of a full week is no hours, so the page never shows a wrong one', async () => {
  const m = await tsModule('src/utils/store-hours.ts');
  assert.equal(m.cleanHours({}), null, 'the Worker before its first sync');
  assert.equal(m.cleanHours({ hours: null }), null, 'Google with no hours');
  assert.equal(m.cleanHours({ days: NOW.days.slice(1) }), null, 'a day missing');
  assert.equal(m.cleanHours({ days: [{ ...NOW.days[0], open: '11' }, ...NOW.days.slice(1)] }), null, 'a time that isn\'t one');
  assert.equal(m.cleanHours({ days: NOW.days.map((d) => closed(d.day)) }), null, 'closed all week is no hours');
  assert.deepEqual(m.weekLines(null), []);
});

test('special hours: today and the next two weeks, soonest first, at most three', async () => {
  const m = await tsModule('src/utils/store-hours.ts');
  const hours = m.cleanHours({ ...NOW, holidays: [
    { date: '2026-12-25', label: 'Friday, December 25', closed: true, open: '00:00', close: '00:00' },
    { date: '2026-12-24', label: 'Thursday, December 24', closed: false, open: '10:00', close: '14:00' },
    { date: '2026-12-20', label: 'old', closed: true },
    { date: '2027-01-20', label: 'far', closed: true },
    { date: 'soon', closed: true },
  ] });
  assert.deepEqual(m.specialLines(hours, '2026-12-21'), ['Thu, Dec 24 · 10am – 2pm', 'Fri, Dec 25 · Closed']);
  assert.deepEqual(m.specialLines(hours, '2026-12-24'), ['Today · 10am – 2pm', 'Fri, Dec 25 · Closed']);
  assert.deepEqual(m.specialLines(hours, '2026-12-01'), [], 'more than two weeks out');
  assert.equal(m.storeToday(new Date('2026-11-30T03:00:00Z')), '2026-11-29', 'the date in Roswell, not UTC');
});

test('the build reads the Worker once; not read is no hours', async () => {
  const m = await tsModule('src/utils/store-hours.ts');
  let asked = 0;
  const ok = async (url) => { asked++; assert.equal(url, m.HOURS_URL); return Response.json({ rating: 5, hours: NOW }); };
  assert.deepEqual(m.weekLines(await m.storeHours(ok)), ['Tue – Sat · 10am – 5pm', 'Sun – Mon · 11am – 2pm']);
  await m.storeHours(ok);
  assert.equal(asked, 1);
  assert.equal(await (await tsModule('src/utils/store-hours.ts')).storeHours(async () => { throw new Error('offline'); }), null);
  assert.equal(await (await tsModule('src/utils/store-hours.ts')).storeHours(async () => new Response('down', { status: 503 })), null);
  const page = await tsModule('src/utils/store-hours.ts');
  assert.deepEqual(m.weekLines(await page.readStoreHours(async (url) => { assert.equal(url, '/api/store-hours'); return Response.json({ hours: NOW }); })), m.weekLines(m.cleanHours(NOW)));
  assert.equal(await page.readStoreHours(async () => Response.json({ hours: null }, { status: 502 })), null);
});

test('/api/store-hours: through the binding, cached, public', async () => {
  const { onRequestGet, HOURS_URL } = await import('../functions/api/store-hours.js');
  const mw = readFileSync('functions/api/_middleware.js', 'utf8');
  assert.match(mw, /PUBLIC_GET_ROUTES\.push\('\/api\/store-hours'\)/);
  assert.match(readFileSync('wrangler.toml', 'utf8'), /binding = "STORE_HOURS"\nservice = "hours-sync"/);
  const store = new Map();
  const realCaches = globalThis.caches;
  globalThis.caches = { default: { match: async (r) => store.get(r.url)?.clone(), put: async (r, res) => { store.set(r.url, res); } } };
  try {
    let asked = 0;
    const env = { STORE_HOURS: { fetch: async (req) => { asked++; assert.equal(req.url, HOURS_URL); return Response.json({ rating: 5, reviews: [{ name: 'A' }], hours: NOW }); } } };
    const waits = [];
    const ctx = { env, request: new Request('https://sunshineonaranneyday.com/api/store-hours'), waitUntil: (p) => waits.push(p) };
    const res = await onRequestGet(ctx);
    await Promise.all(waits);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { hours: NOW }, 'the hours only, not the reviews');
    assert.match(res.headers.get('cache-control'), /s-maxage=900/);
    await onRequestGet(ctx);
    assert.equal(asked, 1, 'the second visitor gets the cached answer');

    store.clear();
    const realFetch = globalThis.fetch;
    globalThis.fetch = async () => new Response('error code: 1042', { status: 404 });
    try {
      const down = await onRequestGet({ ...ctx, env: { STORE_HOURS: { fetch: async () => { throw new Error('no such service'); } } } });
      assert.equal(down.status, 502);
      assert.deepEqual(await down.json(), { hours: null });
      assert.equal(store.size, 0, 'not read isn\'t cached');
    } finally { globalThis.fetch = realFetch; }
  } finally { globalThis.caches = realCaches; }
});
