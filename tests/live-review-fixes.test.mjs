/**
 * Regression tests for the Dec 16, 2026 live broadcast review (Lizzie's reveal) and
 * end-to-end architecture hardening ahead of Dec 18.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';
import { createD1 } from './lib/d1-shim.mjs';
import * as reels from '../functions/api/_broadcast-reel.js';
import { FACES_JS } from '../functions/api/_reel-look.js';
import * as monitor from '../functions/api/_broadcast-monitor.js';
import * as preflight from '../functions/api/_broadcast-preflight.js';
import * as revealsMod from '../functions/api/_reveals.js';
import * as scheduleMod from '../functions/api/_broadcast-schedule.js';
import * as ytLive from '../functions/api/_youtube-live.js';
import { forgetToken } from '../functions/api/_youtube-auth.js';
import { errorFacts } from '../functions/api/stream-webhook.js';

test('detectByAi handles Workers AI objects, arrays, fenced JSON, and rejects null/empty revealSeconds', async () => {
  const cues = [{ start: 405, end: 410, text: 'Ready? Open the door!' }, { start: 412, end: 415, text: 'Oh wow!' }];
  assert.deepEqual(
    await reels.detectByAi({ AI: { run: async () => ({ response: { revealSeconds: 412, confidence: 0.92 } }) } }, cues, 755),
    { seconds: 412, confidence: 0.92 },
  );
  assert.deepEqual(
    await reels.detectByAi({ AI: { run: async () => ({ response: [{ revealSeconds: 412, confidence: 0.88 }] }) } }, cues, 755),
    { seconds: 412, confidence: 0.88 },
  );
  assert.deepEqual(
    await reels.detectByAi({ AI: { run: async () => ({ response: '```json\n{"revealSeconds": 410, "confidence": 0.9}\n```' }) } }, cues, 755),
    { seconds: 410, confidence: 0.9 },
  );
  assert.equal(await reels.detectByAi({ AI: { run: async () => ({ response: { revealSeconds: null, confidence: 0 } }) } }, cues, 755), null);
  assert.equal(await reels.detectByAi({ AI: { run: async () => ({ response: { revealSeconds: '', confidence: 0 } }) } }, cues, 755), null);
});

test('destinations treats Facebook API mode as enabled even if output creation failed (never "off" or false All green)', () => {
  const d = monitor.destinations({
    config: { liveInput: { uid: 'in1' }, facebook: { mode: 'api', pageUrl: 'https://fb.com/soard' }, outputs: {} },
    state: { broadcastId: 'live-1', phase: 'live', kidSlug: 'lizzie', fb: { outputUid: null, lastError: 'Graph 500' } },
    phoneLive: true,
    liveForMs: 180e3,
    probe: { ok: true, video: { width: 1080, height: 1920 }, audio: { verdict: 'ok', lufs: -18 } },
    viewers: 20,
    outputs: [],
    facebook: { configured: true, ok: true, live: false },
    youtube: { configured: false },
  });
  assert.equal(d.facebook.status, 'warn');
  assert.match(d.facebook.detail, /Graph 500/);

  // Even when Facebook Graph also fails to read (expired token), missing API output must be 'warn', never 'unknown'
  const dExpired = monitor.destinations({
    config: { liveInput: { uid: 'in1' }, facebook: { mode: 'api', pageUrl: 'https://fb.com/soard' }, outputs: {} },
    state: { broadcastId: 'live-1', phase: 'live', kidSlug: 'lizzie', fb: { outputUid: null, lastError: 'OAuth 190' } },
    phoneLive: true,
    liveForMs: 180e3,
    probe: { ok: true, video: { width: 1080, height: 1920 }, audio: { verdict: 'ok', lufs: -18 } },
    viewers: 20,
    outputs: [],
    facebook: { configured: true, ok: false, error: 'OAuth 190' },
    youtube: { configured: false },
  });
  assert.equal(dExpired.facebook.status, 'warn');
  assert.match(dExpired.facebook.detail, /OAuth 190/);
});

test('preflight warns when a newer rehearsal mic check is silent after an older passing check', async () => {
  const now = Date.now();
  const res = await preflight.run(
    { DB: null },
    { liveInput: null, rehearsalInput: { uid: 'reh1' }, facebook: { mode: 'persistent' }, outputs: {} },
    { phase: 'scheduled', broadcastId: 'live-2', kidSlug: 'peter', kidName: 'Peter', scheduledAt: new Date(now + 3600e3).toISOString() },
    {
      rehearsal: {
        goodAt: new Date(now - 6 * 3600e3).toISOString(),
        goodLufs: -18,
        lastAt: new Date(now - 5 * 60e3).toISOString(),
        verdict: 'silent',
      },
    },
    { hub: { ok: true } },
  );
  const mic = res.items.find((i) => i.key === 'micCheck');
  assert.equal(mic.status, 'warn');
  assert.match(mic.label, /problem/i);
});

test('syncYouTubeLive refreshes stale status before dropping and ends an auto-started live instead of deleting it', async () => {
  forgetToken();
  const DB = await createD1({ schemaFiles: ['scripts/schema.sql'] });
  const stale = {
    lives: [{ id: 'yt-auto-1', for: 'live-old', kind: 'upcoming', status: 'ready', aired: false, made: new Date().toISOString() }],
    streamId: 'stream-1',
    streamMask: 'mask-1',
  };
  await DB.prepare("INSERT OR REPLACE INTO site_config (key, data, updated_at) VALUES ('youtube-live', ?, ?)")
    .bind(JSON.stringify(stale), new Date().toISOString()).run();

  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    const m = (init.method || 'GET').toUpperCase();
    calls.push(`${m} ${u.split('?')[0]}`);
    const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } });
    if (u.includes('oauth2.googleapis.com/token')) return json({ access_token: 'tok', expires_in: 3600 });
    if (u.includes('/liveBroadcasts/transition')) return json({ id: 'yt-auto-1', status: { lifeCycleStatus: 'complete' } });
    if (u.includes('/liveBroadcasts') && m === 'GET') return json({ items: [{ id: 'yt-auto-1', status: { lifeCycleStatus: 'live' }, snippet: { actualStartTime: new Date().toISOString() } }] });
    if (u.includes('/liveBroadcasts') && m === 'DELETE') throw new Error('MUST NOT DELETE an aired broadcast');
    return json({});
  };
  const env = { DB, YOUTUBE_CLIENT_ID: 'cid', YOUTUBE_CLIENT_SECRET: 'sec', YOUTUBE_REFRESH_TOKEN: 'ref' };
  const config = { youtube: { auto: true }, outputs: { youtube: { uid: 'yo1', enabled: true, keyMask: 'mask-1' } } };
  const rec = await ytLive.syncYouTubeLive(env, config, { phase: 'replay', broadcastId: 'live-old' }, [], { force: true, fetchImpl });
  assert.ok(calls.some((c) => c.includes('/liveBroadcasts/transition')), 'ended via transition instead of DELETE');
  assert.equal(rec.lives[0].status, 'complete');
});

test('cachedReveals moves a reveal that already ended today out of upcoming/reveals into past', async () => {
  const DB = await createD1({ schemaFiles: ['scripts/schema.sql'] });
  const b = await import('../functions/api/_broadcast.js');
  await b.ensureSchema(DB);
  const now = Date.parse('2026-12-17T02:30:00.000Z'); // Dec 16 9:30 PM ET
  const cached = {
    reveals: [
      { slug: 'lizzie', name: 'Lizzie', startsAt: '2026-12-16T21:00:00.000Z', date: '2026-12-16', time: '16:00' },
      { slug: 'peter', name: 'Peter', startsAt: '2026-12-18T21:00:00.000Z', date: '2026-12-18', time: '16:00' },
    ],
    upcoming: [
      { slug: 'lizzie', name: 'Lizzie', confirmed: true, startsAt: '2026-12-16T21:00:00.000Z', date: '2026-12-16', time: '16:00' },
      { slug: 'peter', name: 'Peter', confirmed: true, startsAt: '2026-12-18T21:00:00.000Z', date: '2026-12-18', time: '16:00' },
    ],
    past: [],
    updatedAt: '2026-12-16T22:00:00.000Z',
  };
  await DB.prepare("INSERT OR REPLACE INTO site_config (key, data, updated_at) VALUES ('reveals', ?, ?)")
    .bind(JSON.stringify(cached), cached.updatedAt).run();
  await DB.prepare("INSERT INTO broadcasts (id, kid_slug, kid_name, title, ended_at, phase, data) VALUES ('live-liz', 'lizzie', 'Lizzie', 'Lizzie', '2026-12-16T21:19:45.000Z', 'replay', '{\"test\":false}')").run();

  const out = await revealsMod.cachedReveals({ DB }, now);
  assert.deepEqual(out.reveals.map((r) => r.slug), ['peter']);
  assert.deepEqual(out.upcoming.map((r) => r.slug), ['peter']);
  assert.deepEqual(out.past.map((r) => r.slug), ['lizzie']);

  // Second read after getReveals writes split cache (lizzie already in past with date === today): must NOT vanish!
  await DB.prepare("INSERT OR REPLACE INTO site_config (key, data, updated_at) VALUES ('reveals', ?, ?)")
    .bind(JSON.stringify({ reveals: out.reveals, upcoming: out.upcoming, past: out.past, updatedAt: cached.updatedAt }), cached.updatedAt).run();
  const out2 = await revealsMod.cachedReveals({ DB }, now);
  assert.deepEqual(out2.past.map((r) => r.slug), ['lizzie'], 'ended-today reveal persists in past on subsequent reads');

  // Rescheduled future reveal for a kid with an ended stream today must stay in upcoming/reveals, never moved to past
  await DB.prepare("INSERT OR REPLACE INTO site_config (key, data, updated_at) VALUES ('reveals', ?, ?)")
    .bind(JSON.stringify({
      reveals: [{ slug: 'lizzie', name: 'Lizzie', startsAt: '2026-12-20T21:00:00.000Z', date: '2026-12-20', time: '16:00' }],
      upcoming: [{ slug: 'lizzie', name: 'Lizzie', confirmed: true, startsAt: '2026-12-20T21:00:00.000Z', date: '2026-12-20', time: '16:00' }],
      past: [],
      updatedAt: cached.updatedAt,
    }), cached.updatedAt).run();
  const out3 = await revealsMod.cachedReveals({ DB }, now);
  assert.deepEqual(out3.reveals.map((r) => r.slug), ['lizzie']);
  assert.deepEqual(out3.past, []);
});

test('syncBroadcastSchedule releases its lock token in D1 on completion', async () => {
  const DB = await createD1({ schemaFiles: ['scripts/schema.sql'] });
  await DB.prepare('CREATE TABLE IF NOT EXISTS broadcasts (id TEXT PRIMARY KEY, kid_slug TEXT, live_at TEXT)').run();
  const fetchImpl = async () => Response.json({ organization: { jobs: { nextPage: null, nodes: [] } } });
  const res = await scheduleMod.syncBroadcastSchedule({ DB, JOBTREAD_GRANT_KEY: 'jt-key' }, { fetchImpl, force: true });
  assert.equal(res.action, 'none', res.error || '');
  const lock = await DB.prepare("SELECT data FROM site_config WHERE key = 'broadcast-schedule-lock'").first();
  assert.equal(lock?.data, '0', 'lock must be released immediately after sync finishes');
});

test('FACES_JS CPU BlazeFace fallback handles Float32Array probabilities and caches WebGL probe', async () => {
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  let webglChecks = 0;
  let calls = 0;
  globalThis.window = {
    __cpuFd: {
      estimateFaces: async () => {
        if (calls++ % 10 !== 0) return [];
        return [
          { topLeft: [20, 30], bottomRight: [100, 110], probability: new Float32Array([0.96]) },
          { topLeft: [120, 130], bottomRight: [180, 190], probability: new Float32Array([0.70]) },
        ];
      },
    },
  };
  globalThis.document = {
    createElement: (tag) => {
      if (tag === 'canvas') {
        return {
          width: 0,
          height: 0,
          getContext: (kind) => {
            if (kind === '2d') return { drawImage: () => {} };
            webglChecks++;
            return null;
          },
        };
      }
      return {};
    },
  };
  try {
    new Function(FACES_JS)();
    const faces1 = await globalThis.window.findFaces({ naturalWidth: 512, naturalHeight: 512 }, { timeoutMs: 5000 });
    const faces2 = await globalThis.window.findFaces({ naturalWidth: 512, naturalHeight: 512 }, { timeoutMs: 5000 });
    assert.equal(faces1.length, 1, 'keeps >= 0.92 Float32Array detection and filters 0.70');
    assert.equal(faces1[0].score, 0.96);
    assert.equal(faces2.length, 1);
    assert.equal(webglChecks, 2, 'probes webgl2 + webgl once and caches window.__hasWebGl across calls');
  } finally {
    if (prevWin === undefined) delete globalThis.window; else globalThis.window = prevWin;
    if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc;
  }
});

test('stream-webhook errorFacts normalizes codec aliases and camelCase fields', () => {
  assert.deepEqual(errorFacts({ error: { code: 'ERR_GOP_OUT_OF_RANGE' }, videoCodec: 'avc1.640028', audioCodec: 'mp4a.40.2' }), {
    code: 'ERR_GOP_OUT_OF_RANGE', videoCodec: 'h264', audioCodec: 'aac',
  });
});

test('live-watch does not insert broadcast_player rows for non-human zero-play scanner hits', async () => {
  const DB = await createD1({ schemaFiles: ['scripts/schema.sql'] });
  const b = await import('../functions/api/_broadcast.js');
  const rs = await import('../functions/api/_reveal-stats.js');
  const liveWatch = await import('../functions/api/live-watch.js');
  await b.ensureSchema(DB);
  await rs.ensureStatsSchema(DB);
  await b.writeState(DB, { ...b.defaultState(), phase: 'live', broadcastId: 'live-777', liveAt: new Date().toISOString(), source: 'stream' });

  const req = new Request('https://sunshineonaranneyday.com/api/live-watch', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/155.0.0.0' },
    body: JSON.stringify({ broadcastId: 'live-777', vid: 'scanner999', kind: 'live', sec: 0, src: 'email', player: { m: 'scan0001', e: 'hls', d: 'computer', w: 22000, er: 1 } }),
  });
  await liveWatch.onRequestPost({ env: { DB }, request: req, data: {}, waitUntil: () => {} });
  const rows = (await DB.prepare("SELECT * FROM broadcast_player WHERE broadcast_id = 'live-777' AND vid = 'scanner999'").all()).results;
  assert.equal(rows.length, 0);
});

test('live-stats requires multi-event mouse motion (blocks single synthetic CDP jump) and deduplicates unchanged player reports', async () => {
  const code = transformSync(readFileSync('src/utils/live-stats.ts', 'utf8'), { loader: 'ts', format: 'esm' }).code;
  const listeners = new Map();
  globalThis.window = {
    addEventListener: (t, fn) => listeners.set(t, fn),
    removeEventListener: (t) => listeners.delete(t),
  };
  globalThis.document = { visibilityState: 'visible', addEventListener: () => {}, removeEventListener: () => {} };
  try {
    const mod = await import(`data:text/javascript;base64,${Buffer.from(code + `\n//${Math.random()}`).toString('base64')}`);
    // Single synthetic 100px jump does NOT mark human
    listeners.get('pointermove')?.({ isTrusted: true, pointerType: 'mouse', movementX: 100, movementY: 0 });
    assert.equal(mod.humanSign(), false);
    // Two more genuine moves DO mark human
    listeners.get('pointermove')?.({ isTrusted: true, pointerType: 'mouse', movementX: 5, movementY: 2 });
    listeners.get('pointermove')?.({ isTrusted: true, pointerType: 'mouse', movementX: 5, movementY: 2 });
    assert.equal(mod.humanSign(), true);

    // watchMeter deduplicates unchanged player health across 20s watch reports
    const realSetInterval = globalThis.setInterval;
    const ticks = [];
    globalThis.setInterval = (fn) => { ticks.push(fn); return 1; };
    let t = 0;
    const video = { paused: false, ended: false, currentTime: 0 };
    const health = { engine: 'hls', firstMs: 1200, startBehind: 20.1, holds: 0, heldMs: 0, refused: 0, restarts: 0, fallbacks: 0, errors: 0 };
    const reports = [];
    const meter = mod.watchMeter({ kind: 'live', video: () => video, player: () => ({ ...health }), report: (_k, sec, _f, pl) => reports.push({ sec, pl }), now: () => t });
    globalThis.setInterval = realSetInterval;
    for (let i = 0; i < 32; i++) { t += 1000; video.currentTime += 1; ticks[0](); }
    meter.stop();
    assert.equal(reports.length, 3); // 10s report, 20s report, final 2s report
    assert.ok(reports[0].pl, 'first report carries player health');
    assert.equal(reports[1].pl, null, 'unchanged 20s beat skips redundant player payload');
    assert.equal(reports[2].pl, null, 'unchanged final beat skips redundant player payload');
  } finally {
    delete globalThis.window;
    delete globalThis.document;
  }
});

test('live-stats marks unverified headless no-H.264 Chromium as test, but restores public status once real human interacts', async () => {
  const code = transformSync(readFileSync('src/utils/live-stats.ts', 'utf8'), { loader: 'ts', format: 'esm' }).code;
  const listeners = new Map();
  globalThis.window = {
    addEventListener: (t, fn) => listeners.set(t, fn),
    removeEventListener: (t) => listeners.delete(t),
  };
  globalThis.document = {
    visibilityState: 'visible',
    addEventListener: () => {},
    removeEventListener: () => {},
    createElement: () => ({ canPlayType: () => '' }),
  };
  const prevMs = globalThis.MediaSource;
  globalThis.MediaSource = { isTypeSupported: () => false };
  try {
    const mod = await import(`data:text/javascript;base64,${Buffer.from(code + `\n//${Math.random()}`).toString('base64')}`);
    assert.equal(mod.who(), 'test');
    listeners.get('keydown')?.({ isTrusted: true });
    assert.equal(mod.humanSign(), true);
    assert.equal(mod.who(), '', 'real human without H.264 is not dropped from analytics after interacting');
  } finally {
    if (prevMs === undefined) delete globalThis.MediaSource; else globalThis.MediaSource = prevMs;
    delete globalThis.window;
    delete globalThis.document;
  }
});
