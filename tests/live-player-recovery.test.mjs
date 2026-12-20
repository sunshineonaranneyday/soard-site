/**
 * Live player recovery fixes (Peter's reveal, Dec 18 2026):
 *   1. After a hold near the live edge, checkHold() resumes once 6 s (3 pieces) are ahead instead of
 *      waiting 18 s, wakes up iOS ManagedMediaSource buffering (resumeBuffering), lets rebuild()
 *      grow the 20 s cushion back at 0.97x, and avoids tearing down a healthy hls.js instance when
 *      lookAtFeed() is only slightly ahead of hls.js's next playlist poll.
 *   2. On iPhone (ManagedMediaSource only), watchStart() pauses its 20 s fallback clock while the
 *      tab is hidden so backgrounded tabs don't falsely fall back to Safari native before a person
 *      switches to them, and arms a fresh 20 s clock once visible.
 *
 * Run: node --test tests/live-player-recovery.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const fakeHlsPlugin = {
  name: 'fake-hls',
  setup(b) {
    b.onResolve({ filter: /^hls\.js$/ }, () => ({ path: 'hls.js', namespace: 'fake-hls' }));
    b.onLoad({ filter: /.*/, namespace: 'fake-hls' }, () => ({
      contents: 'export default new Proxy(function(){}, { construct(_t, args) { return new globalThis.__FakeHls(...args); }, get(_t, prop) { return globalThis.__FakeHls[prop]; } });',
      loader: 'js',
    }));
  },
};

const bundled = (await build({
  entryPoints: ['src/utils/live-player.ts'],
  bundle: true,
  format: 'esm',
  platform: 'node',
  plugins: [fakeHlsPlugin],
  write: false,
  logLevel: 'silent',
})).outputFiles[0].text;

const loadPlayer = () => import(`data:text/javascript,${encodeURIComponent(bundled)}#${Math.random()}`);

function makeEnv({ managedOnly = false, visibilityState = 'visible', autoPlayReady = true, fetchImpl = null } = {}) {
  const docListeners = new Map();
  const videos = [];
  const hlsInstances = [];

  class FakeHls {
    static isSupported() { return true; }
    static Events = {
      MANIFEST_PARSED: 'hlsManifestParsed',
      LEVEL_UPDATED: 'hlsLevelUpdated',
      ERROR: 'hlsError',
    };
    static ErrorTypes = {
      NETWORK_ERROR: 'networkError',
      MEDIA_ERROR: 'mediaError',
    };
    constructor(cfg) {
      this.cfg = cfg;
      this._listeners = new Map();
      this.latestLevelDetails = { live: true, edge: 120, fragmentStart: 0 };
      this.resumeBufferingCalls = 0;
      this.startLoadCalls = [];
      this.destroyed = false;
      this.stopped = false;
      this.src = null;
      this.media = null;
      hlsInstances.push(this);
    }
    on(ev, fn) {
      const list = this._listeners.get(ev) || [];
      list.push(fn);
      this._listeners.set(ev, list);
    }
    emit(ev, ...args) {
      for (const fn of [...(this._listeners.get(ev) || [])]) fn(ev, ...args);
    }
    loadSource(src) { this.src = src; }
    attachMedia(v) { this.media = v; }
    resumeBuffering() { this.resumeBufferingCalls++; }
    startLoad(...args) { this.stopped = false; this.startLoadCalls.push(args); }
    stopLoad() { this.stopped = true; }
    destroy() { this.destroyed = true; }
  }

  class FakeVideo {
    constructor() {
      this._listeners = new Map();
      this._attrs = new Map();
      this.paused = true;
      this.ended = false;
      this.muted = false;
      this.defaultMuted = false;
      this.autoplay = false;
      this.playsInline = false;
      this.controls = false;
      this.preload = '';
      this.poster = '';
      this.volume = 1;
      this.playbackRate = 1;
      this.readyState = autoPlayReady ? 4 : 0;
      this.duration = Infinity;
      this._ct = 100;
      this.buffered = { length: 1, start: () => 90, end: () => 120 };
      this.seekable = { length: 1, start: () => 0, end: () => 120 };
      this.playCalls = 0;
      this.src = '';
      videos.push(this);
    }
    get currentTime() { return this._ct; }
    set currentTime(v) { this._ct = v; }
    setAttribute(k, v) { this._attrs.set(k, String(v)); }
    getAttribute(k) { return this._attrs.get(k) ?? null; }
    removeAttribute(k) { this._attrs.delete(k); }
    canPlayType(t) { return t === 'application/vnd.apple.mpegurl' ? 'maybe' : ''; }
    load() {}
    addEventListener(type, fn, opts) {
      const list = this._listeners.get(type) || [];
      list.push({ fn, once: !!opts?.once });
      this._listeners.set(type, list);
    }
    removeEventListener(type, fn) {
      const list = this._listeners.get(type);
      if (!list) return;
      this._listeners.set(type, list.filter((e) => e.fn !== fn));
    }
    emit(type) {
      for (const entry of [...(this._listeners.get(type) || [])]) {
        if (entry.once) this.removeEventListener(type, entry.fn);
        entry.fn({ type, target: this });
      }
    }
    play() {
      this.playCalls++;
      this.paused = false;
      if (autoPlayReady) {
        this.emit('play');
        this.emit('playing');
      }
      return Promise.resolve();
    }
    pause() {
      if (this.paused) return;
      this.paused = true;
      this.emit('pause');
    }
  }

  const fakeDoc = {
    visibilityState,
    fullscreenElement: null,
    createElement(tag) {
      if (tag === 'video') return new FakeVideo();
      return { setAttribute() {}, style: {} };
    },
    addEventListener(type, fn) {
      const list = docListeners.get(type) || [];
      list.push(fn);
      docListeners.set(type, list);
    },
    removeEventListener(type, fn) {
      const list = docListeners.get(type);
      if (!list) return;
      docListeners.set(type, list.filter((f) => f !== fn));
    },
    emit(type) {
      for (const fn of [...(docListeners.get(type) || [])]) fn({ type });
    },
  };

  const prev = {
    window: globalThis.window,
    document: globalThis.document,
    HTMLMediaElement: globalThis.HTMLMediaElement,
    fetch: globalThis.fetch,
    __FakeHls: globalThis.__FakeHls,
  };
  globalThis.window = managedOnly ? { ManagedMediaSource: function ManagedMediaSource() {} } : { MediaSource: function MediaSource() {} };
  globalThis.document = fakeDoc;
  globalThis.HTMLMediaElement = FakeVideo;
  globalThis.__FakeHls = FakeHls;
  if (fetchImpl) globalThis.fetch = fetchImpl;

  const container = {
    children: [],
    appendChild(el) { this.children.push(el); return el; },
    set innerHTML(_v) { this.children = []; },
  };

  return {
    container,
    doc: fakeDoc,
    video: () => videos[videos.length - 1],
    hls: () => hlsInstances[hlsInstances.length - 1],
    hlsCount: () => hlsInstances.length,
    restore() {
      if (prev.window === undefined) delete globalThis.window; else globalThis.window = prev.window;
      if (prev.document === undefined) delete globalThis.document; else globalThis.document = prev.document;
      if (prev.HTMLMediaElement === undefined) delete globalThis.HTMLMediaElement; else globalThis.HTMLMediaElement = prev.HTMLMediaElement;
      if (prev.fetch === undefined) delete globalThis.fetch; else globalThis.fetch = prev.fetch;
      if (prev.__FakeHls === undefined) delete globalThis.__FakeHls; else globalThis.__FakeHls = prev.__FakeHls;
    },
  };
}

function makeDvrFetch(recUid, getSpan, getEnded = () => false) {
  return async (url) => {
    const u = String(url);
    if (u.includes('/manifest/video.m3u8?dvrEnabled=true')) {
      const total = getSpan();
      const pieces = Math.max(1, Math.round(total / 2));
      const lines = ['#EXTM3U', '#EXT-X-VERSION:8', ...Array.from({ length: pieces }, (_, i) => `#EXTINF:2.0,\n/${recUid}/video/seg_${i}.mp4`)];
      if (getEnded()) lines.push('#EXT-X-ENDLIST');
      return { ok: true, status: 200, text: async () => lines.join('\n') };
    }
    return { ok: true, status: 200, text: async () => `#EXTM3U\n#EXTINF:2.0,\n/${recUid}/video/seg_1.mp4\n` };
  };
}

const REC = 'c740a75b12cc396b6c1ca788d11932d8';
const flush = async () => { for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r)); };

test('hold resumes in place once 6 s of new video arrive, wakes MMS buffering, and gently rebuilds to 20 s', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  let dvrSpan = 120;
  const env = makeEnv({ managedOnly: true, fetchImpl: makeDvrFetch(REC, () => dvrSpan) });
  try {
    const { mountPlayer } = await loadPlayer();
    const handle = mountPlayer(env.container, {
      player: { kind: 'live', uid: 'in1', customerCode: 'abc' },
    });
    await flush();
    const h = env.hls();
    const v = env.video();
    assert.ok(h, 'mounted hls.js on ManagedMediaSource');
    assert.equal(handle.health.engine, 'mms');

    h.latestLevelDetails = { live: true, edge: 120, fragmentStart: 0 };
    v._ct = 100;
    h.emit(h.constructor.Events.MANIFEST_PARSED);
    assert.equal(handle.status, 'playing');

    // Simulate playback catching up to edge (e.g. brief dip) and stalling within 1.5 s of edge
    v._ct = 119.2;
    h.latestLevelDetails = { live: true, edge: 120, fragmentStart: 0 };
    dvrSpan = 120;
    v.emit('waiting');
    assert.equal(handle.status, 'reconnecting');
    assert.equal(handle.health.holds, 1);
    assert.equal(v.paused, true);

    // Only 4 s arrived (< 6 s resume threshold): stays held
    h.latestLevelDetails = { live: true, edge: 123.2, fragmentStart: 0 };
    dvrSpan = 123.2;
    t.mock.timers.tick(2000);
    assert.equal(handle.status, 'reconnecting');
    assert.equal(v.paused, true);

    // 6 s arrived: immediately resumes in place (no restart!), calls resumeBuffering(), and rebuilds cushion at 0.97x
    h.latestLevelDetails = { live: true, edge: 125.5, fragmentStart: 0 };
    dvrSpan = 125.5;
    t.mock.timers.tick(1000);
    assert.equal(handle.status, 'playing');
    assert.equal(v.paused, false);
    assert.equal(handle.health.restarts, 0, 'resumed in place without tearing down hls.js');
    assert.equal(h.resumeBufferingCalls, 1, 'woke ManagedMediaSource buffering before play()');

    // Next timeupdate triggers rebuild() because cushion (6.3 s) < rebuildBelow (15 s)
    v._ct = 119.5;
    v.emit('timeupdate');
    assert.equal(v.playbackRate, 0.97, 'rebuilds 20 s cushion gently at 0.97x');
    handle.destroy();
  } finally {
    env.restore();
  }
});

test('checkHold does not tear down healthy hls.js when lookAtFeed is <= 4 s ahead, but restarts if hls.js is genuinely stuck', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  let dvrSpan = 120;
  const env = makeEnv({ managedOnly: true, fetchImpl: makeDvrFetch(REC, () => dvrSpan) });
  try {
    const { mountPlayer } = await loadPlayer();
    const handle = mountPlayer(env.container, {
      player: { kind: 'live', uid: 'in1', customerCode: 'abc' },
    });
    await flush();
    const h = env.hls();
    const v = env.video();
    h.latestLevelDetails = { live: true, edge: 120, fragmentStart: 0 };
    v._ct = 100;
    h.emit(h.constructor.Events.MANIFEST_PARSED);

    // Hold at 119.2
    v._ct = 119.2;
    v.emit('waiting');
    assert.equal(handle.status, 'reconnecting');

    // On the 4th checkHold tick, DVR playlist is at 126 (>= 119.2 + 6), while hls.js is at 123 (only 3 s behind):
    // should NOT tear down hls.js on the first look, letting hls.js's own poll resume in place
    h.latestLevelDetails = { live: true, edge: 123, fragmentStart: 0 };
    dvrSpan = 126;
    t.mock.timers.tick(4000);
    await flush();
    assert.equal(h.destroyed, false, 'keeps healthy hls.js alive when only <= 4 s behind feed');
    assert.equal(handle.health.restarts, 0);

    // Now suppose hls.js truly froze at 123 while the feed keeps growing to 130 (7 s ahead):
    // next lookAtFeed restarts it immediately
    dvrSpan = 130;
    t.mock.timers.tick(4000);
    await flush();
    assert.equal(h.destroyed, true, 'restarts when hls.js is genuinely stuck behind the feed');
    assert.equal(handle.health.restarts, 1);
    handle.destroy();
  } finally {
    env.restore();
  }
});

test('iPhone MMS fallback timer stays paused while the tab is hidden and starts a fresh 20 s window once visible', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const env = makeEnv({
    managedOnly: true,
    visibilityState: 'hidden',
    autoPlayReady: false,
    fetchImpl: makeDvrFetch(REC, () => 120),
  });
  try {
    const { mountPlayer } = await loadPlayer();
    const handle = mountPlayer(env.container, {
      player: { kind: 'live', uid: 'in1', customerCode: 'abc' },
    });
    await flush();
    const h = env.hls();
    assert.equal(handle.health.engine, 'mms');
    h.emit(h.constructor.Events.MANIFEST_PARSED);

    // Tab stays hidden for 60 s (3x MANAGED_START_MS): must NOT fall back to Safari native
    t.mock.timers.tick(60_000);
    assert.equal(handle.health.fallbacks, 0, 'no fallback while backgrounded');
    assert.equal(handle.health.engine, 'mms');
    assert.equal(h.destroyed, false);

    // User switches to the tab: fresh 20 s clock begins
    env.doc.visibilityState = 'visible';
    env.doc.emit('visibilitychange');
    t.mock.timers.tick(19_000);
    assert.equal(handle.health.fallbacks, 0, 'still within the fresh 20 s visible window');

    // User switches away again before 20 s elapses: clock pauses again
    env.doc.visibilityState = 'hidden';
    env.doc.emit('visibilitychange');
    t.mock.timers.tick(30_000);
    assert.equal(handle.health.fallbacks, 0, 'clock paused again when tab hid');

    // User returns and hls.js still cannot decode for 20 s while visible: now falls back to Safari native
    env.doc.visibilityState = 'visible';
    env.doc.emit('visibilitychange');
    t.mock.timers.tick(20_000);
    assert.equal(handle.health.fallbacks, 1, 'falls back after 20 s visible without frames');
    assert.equal(h.destroyed, true);
    handle.destroy();
    await flush();
  } finally {
    env.restore();
  }
});

test('watchdog ignores frozen time while tab is hidden and resets its clock on return to visible', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const env = makeEnv({ managedOnly: true, fetchImpl: makeDvrFetch(REC, () => 120) });
  try {
    const { mountPlayer } = await loadPlayer();
    const handle = mountPlayer(env.container, {
      player: { kind: 'live', uid: 'in1', customerCode: 'abc' },
    });
    await flush();
    const h = env.hls();
    const v = env.video();
    h.latestLevelDetails = { live: true, edge: 120, fragmentStart: 0 };
    v._ct = 100;
    h.emit(h.constructor.Events.MANIFEST_PARSED);
    assert.equal(handle.status, 'playing');

    // User switches away (tab hidden): iOS freezes decode without firing pause for 40 s
    env.doc.visibilityState = 'hidden';
    env.doc.emit('visibilitychange');
    t.mock.timers.tick(40_000);
    await flush();
    assert.equal(handle.health.restarts, 0, 'never restarts while tab is hidden');
    assert.equal(h.destroyed, false);

    // User returns to the tab: watchdog clock resets so first tick does not falsely restart
    env.doc.visibilityState = 'visible';
    env.doc.emit('visibilitychange');
    t.mock.timers.tick(4000);
    await flush();
    assert.equal(handle.health.restarts, 0, 'no false restart right after returning from background');

    // If genuinely frozen while visible for > 12 s, watchdog still rescues it
    for (let i = 0; i < 8; i++) { t.mock.timers.tick(2000); await flush(); }
    assert.equal(handle.health.restarts, 1, 'still restarts when truly frozen while visible');
    handle.destroy();
  } finally {
    env.restore();
  }
});

test('fatal network error with buffer in hand silently resumes hls.js loading if recording is still live, and stays stopped if closed', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  let ended = false;
  const env = makeEnv({ managedOnly: true, fetchImpl: makeDvrFetch(REC, () => 120, () => ended) });
  try {
    const { mountPlayer } = await loadPlayer();
    const handle = mountPlayer(env.container, {
      player: { kind: 'live', uid: 'in1', customerCode: 'abc' },
    });
    await flush();
    const h = env.hls();
    const v = env.video();
    h.latestLevelDetails = { live: true, edge: 120, fragmentStart: 0 };
    v._ct = 100;
    v.buffered = { length: 1, start: () => 90, end: () => 118 };
    h.emit(h.constructor.Events.MANIFEST_PARSED);
    assert.equal(handle.status, 'playing');

    // Brief network blip: fatal NETWORK_ERROR with 18 s buffered -> stopLoad(), then 3 s later probes DVR
    h.emit(h.constructor.Events.ERROR, { fatal: true, type: h.constructor.ErrorTypes.NETWORK_ERROR });
    assert.equal(h.stopped, true);
    assert.equal(handle.status, 'playing', 'keeps playing buffered video');

    t.mock.timers.tick(3000);
    await flush();
    assert.equal(h.startLoadCalls.length, 1, 'silently resumes hls.js loading in place');
    assert.deepEqual(h.startLoadCalls[0], [-1, true]);
    assert.equal(handle.health.restarts, 0, 'zero restarts or Reconnecting flashes');

    // Now if the recording actually closed, stay stopped so remaining buffer plays to its end
    ended = true;
    h.emit(h.constructor.Events.ERROR, { fatal: true, type: h.constructor.ErrorTypes.NETWORK_ERROR });
    assert.equal(h.stopped, true);
    t.mock.timers.tick(3000);
    await flush();
    assert.equal(h.startLoadCalls.length, 1, 'does not call startLoad() on a closed recording');
    assert.equal(h.stopped, true);
    handle.destroy();
  } finally {
    env.restore();
  }
});

test('backgrounded live tab kicks play() immediately when switched to visible', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const env = makeEnv({
    managedOnly: true,
    visibilityState: 'hidden',
    autoPlayReady: false,
    fetchImpl: makeDvrFetch(REC, () => 120),
  });
  try {
    const { mountPlayer } = await loadPlayer();
    const handle = mountPlayer(env.container, {
      player: { kind: 'live', uid: 'in1', customerCode: 'abc' },
    });
    await flush();
    const h = env.hls();
    const v = env.video();
    h.emit(h.constructor.Events.MANIFEST_PARSED);
    // Simulate iOS suspending initial play() silently while backgrounded
    v.paused = true;
    const playsBefore = v.playCalls;

    env.doc.visibilityState = 'visible';
    env.doc.emit('visibilitychange');
    assert.equal(v.playCalls, playsBefore + 1, 'kicks play() as soon as the user switches to the tab');
    handle.destroy();
  } finally {
    env.restore();
  }
});

test('when hls.js already stopped loading, checkHold probes the feed on tick 1 instead of waiting 4 s', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  let dvrSpan = 120;
  let networkUp = false;
  const env = makeEnv({
    managedOnly: true,
    fetchImpl: async (url) => {
      if (!networkUp) throw new Error('offline');
      return makeDvrFetch(REC, () => dvrSpan)(url);
    },
  });
  try {
    networkUp = true;
    const { mountPlayer } = await loadPlayer();
    const handle = mountPlayer(env.container, {
      player: { kind: 'live', uid: 'in1', customerCode: 'abc' },
    });
    await flush();
    const h = env.hls();
    const v = env.video();
    h.latestLevelDetails = { live: true, edge: 120, fragmentStart: 0 };
    v._ct = 100;
    v.buffered = { length: 1, start: () => 90, end: () => 120 };
    h.emit(h.constructor.Events.MANIFEST_PARSED);

    // Network drops -> fatal NETWORK_ERROR stops hls.js while buffer plays out
    networkUp = false;
    h.emit(h.constructor.Events.ERROR, { fatal: true, type: h.constructor.ErrorTypes.NETWORK_ERROR });
    assert.equal(h.stopped, true);
    t.mock.timers.tick(3000);
    await flush();
    assert.equal(h.stopped, true, 'stays stopped while still offline');

    // Buffer runs out -> hold(), and network comes back right away (stream grew to 130)
    v._ct = 119.2;
    v.emit('waiting');
    assert.equal(handle.status, 'reconnecting');
    networkUp = true;
    dvrSpan = 130;

    // Tick 1 (1 s, not 4 s): immediately detects engineStopped, probes lookAtFeed, and restarts
    t.mock.timers.tick(1000);
    await flush();
    assert.equal(h.destroyed, true, 'restarts on the very first checkHold tick when engineStopped');
    assert.equal(handle.health.restarts, 1);
    handle.destroy();
  } finally {
    env.restore();
  }
});
