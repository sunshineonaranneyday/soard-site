/**
 * Mobile scroll stability + resuming playback after leaving full screen (Peter, Dec 16 2026):
 *   1. On mobile browsers whose bottom toolbar hides on scroll (Chrome iOS, Safari iOS),
 *      env(safe-area-inset-bottom) jumps from 0px to 34px. The docked composer bar grows to clear
 *      the home bar (--live-dock), while the video frame's height (--live-dock-fh) holds the
 *      initial inset (--live-dock-inset) so the video and design strip never resize on scroll.
 *   2. Leaving native iOS full screen (webkitendfullscreen / webkitpresentationmodechanged) or
 *      document full screen pauses the <video> on iOS WebKit; mountPlayer resumes playback
 *      instead of stopping on "Tap to watch".
 *
 * Run: node --test tests/live-mobile-scroll-fullscreen.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildSync } from 'esbuild';

const load = (entry) => import(`data:text/javascript,${encodeURIComponent(buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent' }).outputFiles[0].text)}#${Math.random()}`);

/** Minimal browser/video harness for mountPlayer fullscreen-exit behaviour */
function makeEnv({ playError = null } = {}) {
  const docListeners = new Map();
  const videos = [];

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
      this.readyState = 4;
      this.duration = 600;
      this._ct = 0;
      this.buffered = { length: 1, start: () => 0, end: () => 600 };
      this.seekable = { length: 1, start: () => 0, end: () => 600 };
      this.playCalls = 0;
      this.webkitPresentationMode = 'inline';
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
      const list = [...(this._listeners.get(type) || [])];
      for (const entry of list) {
        if (entry.once) this.removeEventListener(type, entry.fn);
        entry.fn({ type, target: this });
      }
    }
    play() {
      this.playCalls++;
      if (playError) return Promise.reject(playError);
      this.paused = false;
      this.emit('play');
      this.emit('playing');
      return Promise.resolve();
    }
    pause() {
      if (this.paused) return;
      this.paused = true;
      this.emit('pause');
    }
    /** Simulate iOS pausing the video directly on the element */
    iosPause() {
      this.paused = true;
      this.emit('pause');
    }
  }

  const fakeDoc = {
    visibilityState: 'visible',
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
  };
  globalThis.window = {};
  globalThis.document = fakeDoc;
  globalThis.HTMLMediaElement = FakeVideo;

  const container = {
    children: [],
    appendChild(el) { this.children.push(el); return el; },
    set innerHTML(_v) { this.children = []; },
  };

  return {
    container,
    doc: fakeDoc,
    video: () => videos[videos.length - 1],
    restore() {
      if (prev.window === undefined) delete globalThis.window; else globalThis.window = prev.window;
      if (prev.document === undefined) delete globalThis.document; else globalThis.document = prev.document;
      if (prev.HTMLMediaElement === undefined) delete globalThis.HTMLMediaElement; else globalThis.HTMLMediaElement = prev.HTMLMediaElement;
    },
  };
}

test('mobile frame height locks the bottom safe-area inset and short-screen flag instead of shifting on scroll', () => {
  const msgs = readFileSync('src/components/live/LiveMessages.astro', 'utf8');
  const page = readFileSync('src/components/live/LivePage.astro', 'utf8');
  assert.match(msgs, /--live-dock:\s*calc\(69px \+ env\(safe-area-inset-bottom, 0px\)\)/);
  assert.match(msgs, /--live-dock-fh:\s*calc\(69px \+ var\(--live-dock-inset, env\(safe-area-inset-bottom, 0px\)\)\)/);
  assert.match(msgs, /html\[data-live-short\]/);
  assert.match(page, /--fh:[^;]*var\(--live-dock-fh, 0px\)/);
  assert.match(page, /--live-dock-inset/);
  assert.match(page, /data-live-short/);
  assert.match(page, /if \(typingNow\(\) \|\| inFs\(\)\) return;/);
});

test('live: leaving iOS native full screen resumes when iOS pauses just before webkitendfullscreen', async () => {
  const env = makeEnv();
  try {
    const { mountPlayer } = await load('src/utils/live-player.ts');
    const statuses = [];
    const handle = mountPlayer(env.container, {
      player: { kind: 'live', uid: 'u1', customerCode: 'c1', src: 'https://example.com/live.m3u8' },
      onStatus: (s) => statuses.push(s),
    });
    await new Promise((r) => setTimeout(r, 20));
    const v = env.video();
    assert.equal(handle.status, 'playing');
    const playsBefore = v.playCalls;

    // Enter native iOS full screen, then iOS pauses during dismiss just before webkitendfullscreen
    statuses.length = 0;
    v.emit('webkitbeginfullscreen');
    v.iosPause();
    assert.equal(v.paused, true);
    v.emit('webkitendfullscreen');

    assert.equal(v.paused, false, 'video immediately resumes on webkitendfullscreen');
    assert.equal(handle.status, 'playing');
    assert.ok(!statuses.includes('paused'), 'never flashes Tap to watch during native fullscreen close');
    assert.equal(v.playCalls, playsBefore + 1);
    handle.destroy();
  } finally {
    env.restore();
  }
});

test('live: leaving iOS native full screen resumes when iOS fires a delayed pause after webkitendfullscreen', async () => {
  const env = makeEnv();
  try {
    const { mountPlayer } = await load('src/utils/live-player.ts');
    const statuses = [];
    const handle = mountPlayer(env.container, {
      player: { kind: 'live', uid: 'u1', customerCode: 'c1', src: 'https://example.com/live.m3u8' },
      onStatus: (s) => statuses.push(s),
    });
    await new Promise((r) => setTimeout(r, 20));
    const v = env.video();
    statuses.length = 0;

    v.emit('webkitbeginfullscreen');
    v.emit('webkitendfullscreen');
    // iOS fires pause 40ms later as AVPlayer tears down
    await new Promise((r) => setTimeout(r, 40));
    v.iosPause();

    assert.equal(v.paused, false, 'delayed post-fullscreen pause is resumed immediately');
    assert.equal(handle.status, 'playing');
    assert.ok(!statuses.includes('paused'), 'never flashes Tap to watch (paused) on delayed teardown pause');
    handle.destroy();
  } finally {
    env.restore();
  }
});

test('live: webkitendfullscreen resumes even if webkitbeginfullscreen never fired', async () => {
  const env = makeEnv();
  try {
    const { mountPlayer } = await load('src/utils/live-player.ts');
    const handle = mountPlayer(env.container, {
      player: { kind: 'live', uid: 'u1', customerCode: 'c1', src: 'https://example.com/live.m3u8' },
    });
    await new Promise((r) => setTimeout(r, 20));
    const v = env.video();
    v.iosPause();
    assert.equal(handle.status, 'paused');

    v.emit('webkitendfullscreen');
    assert.equal(v.paused, false);
    assert.equal(handle.status, 'playing');
    handle.destroy();
  } finally {
    env.restore();
  }
});

test('replay: leaving iOS full screen resumes when it was playing, but respects an explicit pause', async () => {
  const env = makeEnv();
  try {
    const { mountPlayer } = await load('src/utils/live-player.ts');
    const handle = mountPlayer(env.container, {
      player: { kind: 'replay', uid: 'r1', customerCode: 'c1', src: 'https://example.com/replay.m3u8' },
    });
    await new Promise((r) => setTimeout(r, 20));
    const v = env.video();
    handle.play();
    assert.equal(handle.status, 'playing');

    // Playing in fullscreen -> iOS pauses on exit -> resumes
    v.emit('webkitbeginfullscreen');
    v.iosPause();
    v.emit('webkitendfullscreen');
    assert.equal(v.paused, false, 'replay resumes after iOS fullscreen exit pause');
    assert.equal(handle.status, 'playing');

    // User explicitly clicks pause right after exiting -> stays paused
    handle.pause();
    assert.equal(v.paused, true);
    assert.equal(handle.status, 'paused');

    // Entering fullscreen while paused and exiting -> stays paused
    v.emit('webkitbeginfullscreen');
    v.emit('webkitendfullscreen');
    assert.equal(v.paused, true, 'replay that was paused in fullscreen stays paused on exit');
    handle.destroy();
  } finally {
    env.restore();
  }
});

test('document fullscreenchange exit resumes if the browser paused the video', async () => {
  const env = makeEnv();
  try {
    const { mountPlayer } = await load('src/utils/live-player.ts');
    const handle = mountPlayer(env.container, {
      player: { kind: 'live', uid: 'u1', customerCode: 'c1', src: 'https://example.com/live.m3u8' },
    });
    await new Promise((r) => setTimeout(r, 20));
    const v = env.video();
    assert.equal(handle.status, 'playing');

    env.doc.fullscreenElement = v;
    env.doc.emit('fullscreenchange');
    v.iosPause();
    env.doc.fullscreenElement = null;
    env.doc.emit('fullscreenchange');

    assert.equal(v.paused, false);
    assert.equal(handle.status, 'playing');
    handle.destroy();
  } finally {
    env.restore();
  }
});

test('live: unmuted NotAllowedError on fullscreen exit falls back to muted playback instead of stopping', async () => {
  const notAllowed = Object.assign(new Error('not allowed'), { name: 'NotAllowedError' });
  const env = makeEnv();
  try {
    const { mountPlayer } = await load('src/utils/live-player.ts');
    const handle = mountPlayer(env.container, {
      player: { kind: 'live', uid: 'u1', customerCode: 'c1', src: 'https://example.com/live.m3u8' },
    });
    await new Promise((r) => setTimeout(r, 20));
    const v = env.video();
    handle.setMuted(false);
    assert.equal(v.muted, false);

    v.emit('webkitbeginfullscreen');
    v.iosPause();
    const origPlay = v.play.bind(v);
    v.play = () => {
      v.playCalls++;
      if (!v.muted) return Promise.reject(notAllowed);
      return origPlay();
    };
    v.emit('webkitendfullscreen');
    await new Promise((r) => setTimeout(r, 40));

    assert.equal(v.muted, true, 'falls back to muted so live playback keeps going');
    assert.equal(v.paused, false, 'live video stays playing instead of stopping');
    assert.equal(handle.status, 'playing');
    handle.destroy();
  } finally {
    env.restore();
  }
});

test('live: AbortError during AVPlayer teardown is recovered by follow-up retry', async () => {
  const abortErr = Object.assign(new Error('aborted'), { name: 'AbortError' });
  const env = makeEnv();
  try {
    const { mountPlayer } = await load('src/utils/live-player.ts');
    const handle = mountPlayer(env.container, {
      player: { kind: 'live', uid: 'u1', customerCode: 'c1', src: 'https://example.com/live.m3u8' },
    });
    await new Promise((r) => setTimeout(r, 20));
    const v = env.video();

    v.emit('webkitbeginfullscreen');
    v.iosPause();
    const origPlay = v.play.bind(v);
    let failFirst = true;
    v.play = () => {
      if (failFirst) { failFirst = false; v.playCalls++; return Promise.reject(abortErr); }
      return origPlay();
    };
    v.emit('webkitendfullscreen');
    await new Promise((r) => setTimeout(r, 220));

    assert.equal(v.paused, false, '150ms follow-up retry recovers after AbortError');
    assert.equal(handle.status, 'playing');
    handle.destroy();
  } finally {
    env.restore();
  }
});

test('browser refusing even muted play (Low Power Mode) on fullscreen exit falls back cleanly to blocked without looping', async () => {
  const notAllowed = Object.assign(new Error('not allowed'), { name: 'NotAllowedError' });
  const env = makeEnv();
  try {
    const { mountPlayer } = await load('src/utils/live-player.ts');
    const handle = mountPlayer(env.container, {
      player: { kind: 'live', uid: 'u1', customerCode: 'c1', src: 'https://example.com/live.m3u8' },
    });
    await new Promise((r) => setTimeout(r, 20));
    const v = env.video();
    assert.equal(handle.status, 'playing');
    assert.equal(v.muted, true);

    v.emit('webkitbeginfullscreen');
    v.iosPause();
    const origPlay = v.play.bind(v);
    v.play = () => { v.playCalls++; return Promise.reject(notAllowed); };
    const before = v.playCalls;
    v.emit('webkitendfullscreen');
    await new Promise((r) => setTimeout(r, 500));

    assert.equal(handle.status, 'blocked');
    assert.equal(v.playCalls, before + 1, 'stops retrying once NotAllowedError sets blocked');
    v.play = origPlay;
    handle.destroy();
  } finally {
    env.restore();
  }
});
