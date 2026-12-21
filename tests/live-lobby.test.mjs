/**
 * Pre-reveal lobby presence on the live page (src/utils/live-client.ts) and
 * Control Room destination detail (functions/api/_broadcast-monitor.js).
 * Run: node --test tests/live-lobby.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { destinations } from '../functions/api/_broadcast-monitor.js';

const realSetTimeout = globalThis.setTimeout;
const wait = (ms) => new Promise((r) => realSetTimeout(r, ms));
for (const name of ['setTimeout', 'setInterval']) {
  const real = globalThis[name];
  globalThis[name] = (...args) => { const t = real(...args); t?.unref?.(); return t; };
}

const code = buildSync({ entryPoints: ['src/utils/live-client.ts'], bundle: true, format: 'esm', platform: 'browser', write: false, logLevel: 'silent' }).outputFiles[0].text;
const UPCOMING = { phase: 'armed', live: false, upcoming: true, replay: false, id: 'live-88', kidSlug: 'mia', kidName: 'Mia', scheduledAt: new Date(Date.now() + 600e3).toISOString(), source: 'stream', player: null };

async function bootClient({ staff = false, webdriver = false } = {}) {
  const winListeners = {};
  const docListeners = {};
  const frames = [];
  let sock = null;
  class FakeSocket {
    constructor() { sock = this; this.readyState = 1; }
    send(s) { frames.push(s === 'ping' ? s : JSON.parse(s)); }
    close() { this.readyState = 3; }
  }
  FakeSocket.OPEN = 1;
  FakeSocket.CONNECTING = 0;

  globalThis.window = {
    addEventListener: (t, f) => { (winListeners[t] ||= []).push(f); },
    removeEventListener: (t, f) => { winListeners[t] = (winListeners[t] || []).filter((x) => x !== f); },
  };
  window.parent = window; window.top = window;
  globalThis.WebSocket = FakeSocket;
  window.WebSocket = FakeSocket;
  globalThis.document = {
    hidden: false,
    visibilityState: 'visible',
    referrer: '',
    activeElement: null,
    addEventListener: (t, f) => { (docListeners[t] ||= []).push(f); },
  };
  globalThis.location = { protocol: 'https:', host: 'sunshineonaranneyday.com', hostname: 'sunshineonaranneyday.com', pathname: '/live/mia/', search: '' };
  const store = staff ? { 'soard-staff': '1' } : {};
  globalThis.localStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); } };
  globalThis.sessionStorage = { getItem: () => null, setItem: () => {} };
  Object.defineProperty(globalThis, 'navigator', { value: { webdriver, sendBeacon: () => true }, configurable: true, writable: true });
  globalThis.fetch = async (url) => (String(url).startsWith('/api/broadcast') ? Response.json({ state: UPCOMING, reminders: null, timezone: 'America/New_York' }) : new Response('{}'));

  const { getLiveClient } = await import(`data:text/javascript,${encodeURIComponent(code)}#${Math.random()}`);
  const client = getLiveClient();
  sock.onopen();
  await wait(20);
  const fireWin = (t, e = {}) => { for (const f of [...(winListeners[t] || [])]) f({ isTrusted: true, ...e }); };
  const fireDoc = (t) => { for (const f of [...(docListeners[t] || [])]) f(); };
  return { client, frames, sock, fireWin, fireDoc };
}

test('live-client sends lobby presence, promotes on human touch, tracks visibility, and clears on watch or leave', async () => {
  const { client, frames, fireWin, fireDoc } = await bootClient();
  const lobbyFrames = () => frames.filter((f) => f && f.t === 'lobby');

  client.lobby(true);
  assert.equal(lobbyFrames().length, 1);
  assert.equal(lobbyFrames()[0].on, 1);
  assert.equal(lobbyFrames()[0].h, 0);
  assert.equal(lobbyFrames()[0].vis, 1);
  assert.equal(lobbyFrames()[0].s, undefined);
  assert.match(lobbyFrames()[0].id, /^[A-Za-z0-9]{8,40}$/);

  // Human touch immediately updates lobby with h: 1
  fireWin('touchstart');
  assert.equal(lobbyFrames().at(-1).h, 1);

  // Tab hidden -> vis: 0; visible -> vis: 1
  document.visibilityState = 'hidden';
  document.hidden = true;
  fireDoc('visibilitychange');
  assert.equal(lobbyFrames().at(-1).vis, 0);

  document.visibilityState = 'visible';
  document.hidden = false;
  fireDoc('visibilitychange');
  assert.equal(lobbyFrames().at(-1).vis, 1);

  // Leaving lobby sends on: 0
  client.lobby(false);
  assert.deepEqual(lobbyFrames().at(-1), { t: 'lobby', on: 0 });
});

test('live-client tags staff browsers with s: 1 and skips automated webdriver browsers', async () => {
  const staffRun = await bootClient({ staff: true });
  staffRun.client.lobby(true);
  const staffFrame = staffRun.frames.find((f) => f && f.t === 'lobby');
  assert.equal(staffFrame?.on, 1);
  assert.equal(staffFrame?.s, 1);

  const botRun = await bootClient({ webdriver: true });
  botRun.client.lobby(true);
  assert.equal(botRun.frames.some((f) => f && f.t === 'lobby'), false, 'webdriver never sends lobby');
});

test('Control Room Website destination card mentions waiting viewers before the phone connects', () => {
  const cfg = { liveInput: { uid: 'in1' }, outputs: {} };
  const st = { phase: 'armed', kidSlug: 'mia' };
  const withPeople = destinations({ config: cfg, state: st, phoneLive: false, waiting: 14 });
  assert.match(withPeople.site.detail, /14 waiting on the live page/);
  assert.equal(withPeople.site.waiting, 14);

  const nobody = destinations({ config: cfg, state: st, phoneLive: false, waiting: 0 });
  assert.equal(nobody.site.detail, 'Starts by itself when Larix connects.');
  assert.equal(nobody.site.waiting, 0);
});
