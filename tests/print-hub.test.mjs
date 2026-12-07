/**
 * PrintHub (workers/live-hub/src/print-hub.js): the Office's Zebra over Cloud Connect (Weblink)
 *   the raw channel is known by its first message ({"channel_name":"v1.raw.zebra.com"}), not its
 *   handshake: the ZD421 asks for "v1.weblink.zebra.com" on every socket it opens (seen Dec 7 2026,
 *   firmware V93.21.49Z); labels wait for it and go once it's open; while the main channel is up and
 *   no raw channel is, the hub asks again at most once a minute; /status says what's connected.
 * The Durable Object runs here against a fake ctx (sockets, storage, alarm).
 * Run: node --test tests/print-hub.test.mjs
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

// 'cloudflare:workers' only exists in the Workers runtime: give the hub a stand-in base class
register(`data:text/javascript,${encodeURIComponent(`
export async function resolve(specifier, context, next) {
  if (specifier === 'cloudflare:workers') {
    return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent('export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }') };
  }
  return next(specifier, context);
}`)}`);

// Node's Response refuses status 101; the runtime's carries the socket
const RealResponse = globalThis.Response;
globalThis.Response = class extends RealResponse {
  constructor(body, init = {}) {
    super(body, init?.status === 101 ? { ...init, status: 200 } : init);
    if (init?.status === 101) { this.upgraded = true; this.webSocket = init.webSocket; this.protocol = new Headers(init.headers).get('Sec-WebSocket-Protocol'); }
  }
};

const dec = new TextDecoder();
class FakeSocket {
  constructor() { this.sent = []; this.closed = null; this.att = null; this.readyState = 1; }
  send(s) { if (this.closed) throw new Error('closed'); this.sent.push(s); }
  close(code, reason) { this.closed = { code, reason }; this.readyState = 3; }
  serializeAttachment(a) { this.att = structuredClone(a); }
  deserializeAttachment() { return structuredClone(this.att); }
  /** What the hub sent, decoded: JSON frames as objects, ZPL as text. Every frame must be binary */
  frames() {
    return this.sent.map((s) => {
      assert.ok(s instanceof Uint8Array, 'every frame is binary (a text frame makes the printer hang up)');
      const t = dec.decode(s);
      try { return JSON.parse(t); } catch { return t; }
    });
  }
}
globalThis.WebSocketPair = class { constructor() { this[0] = new FakeSocket(); this[1] = new FakeSocket(); } };

function fakeCtx() {
  const sockets = [];
  const store = new Map();
  let alarm = null;
  return {
    sockets, store,
    get alarm() { return alarm; },
    acceptWebSocket(ws, tags = []) { sockets.push({ ws, tags }); },
    getWebSockets(tag) { return sockets.filter((s) => !s.ws.closed && (!tag || s.tags.includes(tag))).map((s) => s.ws); },
    storage: {
      async get(k) { return store.get(k); },
      async put(k, v) { store.set(k, structuredClone(v)); },
      async getAlarm() { return alarm; },
      async setAlarm(t) { alarm = t; },
    },
  };
}

let PrintHub;
const realNow = Date.now;
let now = realNow();
before(async () => {
  ({ PrintHub } = await import('../workers/live-hub/src/print-hub.js'));
  Date.now = () => now;
});
after(() => { globalThis.Response = RealResponse; Date.now = realNow; });

const enc = new TextEncoder();
const newHub = () => { const ctx = fakeCtx(); return { ctx, hub: new PrintHub(ctx, {}) }; };
/** The printer opens a socket asking for `protocol`; → the hub's end of it */
async function open(hub, protocol = 'v1.weblink.zebra.com') {
  const res = await hub.fetch(new Request('https://hub/printer', { headers: { Upgrade: 'websocket', 'Sec-WebSocket-Protocol': protocol } }));
  assert.equal(res.upgraded, true);
  assert.equal(res.protocol, protocol, 'the channel it asked for is echoed back');
  return hub.ctx.sockets[hub.ctx.sockets.length - 1].ws;
}
const say = (hub, ws, obj) => hub.webSocketMessage(ws, enc.encode(JSON.stringify(obj)));
const status = async (hub) => (await hub.fetch(new Request('https://hub/status'))).json();
const print = async (hub, labels) => (await hub.fetch(new Request('https://hub/print', { method: 'POST', body: JSON.stringify({ labels }) }))).json();
/** The ZD421 as seen on Dec 7 2026: main channel, discovery, then the raw channel asking for the same protocol */
async function printerComesOn(hub, { rawProtocol = 'v1.weblink.zebra.com' } = {}) {
  const main = await open(hub);
  await say(hub, main, { discovery_b64: 'AAAA' });
  const raw = await open(hub, rawProtocol);
  await say(hub, raw, { unique_id: 'D6N000000000', channel_name: 'v1.raw.zebra.com', channel_id: 2 });
  return { main, raw };
}

test('discovery on the main channel: the hub asks for the raw channel and every alert, in binary frames', async () => {
  const { hub } = newHub();
  const main = await open(hub);
  await say(hub, main, { discovery_b64: 'AAAA' });
  assert.deepEqual(main.frames(), [{ open: 'v1.raw.zebra.com' }, { configure_alert: 'ALL MESSAGES,SDK,Y,Y,,,N' }]);
  const s = await status(hub);
  assert.equal(s.online, false, 'no raw channel yet');
  assert.equal(s.main, true);
  assert.deepEqual(s.sockets, { main: 1, raw: 0, open: 1 });
});

test('the raw channel is known by its first message, though its handshake asks for v1.weblink.zebra.com (the ZD421 does)', async () => {
  const { hub } = newHub();
  const { raw } = await printerComesOn(hub);
  const s = await status(hub);
  assert.equal(s.online, true);
  assert.deepEqual(s.sockets, { main: 1, raw: 1, open: 2 });
  assert.ok(s.rawAt);
  const r = await print(hub, ['^XA^FDone^FS^XZ', 'not zpl', '^XA^FDtwo^FS^XZ']);
  assert.deepEqual(r, { sent: 2, online: true, problems: [] });
  assert.deepEqual(raw.frames(), ['^XA^FDone^FS^XZ', '^XA^FDtwo^FS^XZ'], 'the ZPL goes on the raw channel');
});

test('a raw channel whose handshake does ask for v1.raw.zebra.com works too', async () => {
  const { hub } = newHub();
  await printerComesOn(hub, { rawProtocol: 'v1.raw.zebra.com' });
  assert.equal((await status(hub)).online, true);
});

test('labels sent while the raw channel is down wait, and go on it the moment it opens, oldest first', async () => {
  const { hub } = newHub();
  const main = await open(hub);
  await say(hub, main, { discovery_b64: 'AAAA' });
  const r = await print(hub, ['^XA^FD1^FS^XZ', '^XA^FD2^FS^XZ']);
  assert.deepEqual(r, { sent: 0, queued: 2, online: false, problems: [] });
  assert.equal((await status(hub)).waiting, 2);
  const raw = await open(hub);
  assert.deepEqual(raw.frames(), [], 'nothing before it says it is the raw channel');
  await say(hub, raw, { unique_id: 'D6N000000000', channel_name: 'v1.raw.zebra.com', channel_id: 2 });
  assert.deepEqual(raw.frames(), ['^XA^FD1^FS^XZ', '^XA^FD2^FS^XZ']);
  assert.equal((await status(hub)).waiting, 0);
  assert.equal(main.frames().filter((f) => typeof f === 'string').length, 0, 'no ZPL on the main channel');
});

test('main channel up and no raw channel: the hub asks again, at most once a minute, until it opens', async () => {
  const { ctx, hub } = newHub();
  const main = await open(hub);
  await say(hub, main, { discovery_b64: 'AAAA' });
  const asks = () => main.frames().filter((f) => f?.open === 'v1.raw.zebra.com').length;
  assert.equal(asks(), 1);
  assert.equal(ctx.alarm, now + 60_000, 'it looks again in a minute');
  // A label 10 s later: too soon to ask again
  now += 10_000;
  await print(hub, ['^XA^FD1^FS^XZ']);
  assert.equal(asks(), 1);
  // The alarm a minute after the first ask: asks again, and looks again in another minute
  now += 50_000;
  await hub.alarm();
  assert.equal(asks(), 2);
  assert.equal(ctx.alarm, now + 60_000);
  // A label more than a minute later asks at once (not waiting for the alarm)
  now += 61_000;
  await print(hub, ['^XA^FD2^FS^XZ']);
  assert.equal(asks(), 3);
  // The raw channel opens: the alarm asks no more
  const raw = await open(hub);
  await say(hub, raw, { unique_id: 'D6N000000000', channel_name: 'v1.raw.zebra.com', channel_id: 2 });
  now += 120_000;
  const alarmBefore = ctx.alarm;
  await hub.alarm();
  assert.equal(asks(), 3);
  assert.equal(ctx.alarm, alarmBefore, 'and sets no new alarm');
  assert.deepEqual(raw.frames(), ['^XA^FD1^FS^XZ', '^XA^FD2^FS^XZ']);
});

test('the raw channel closing while the main one stays: recorded, and asked for again', async () => {
  const { hub } = newHub();
  const { main, raw } = await printerComesOn(hub);
  now += 120_000;
  raw.close(1006, 'gone');
  await hub.webSocketClose(raw, 1006, 'gone', false);
  const s = await status(hub);
  assert.equal(s.online, false);
  assert.deepEqual(s.sockets, { main: 1, raw: 0, open: 1 });
  assert.equal(s.closes.raw.code, 1006);
  assert.equal(s.closes.raw.reason, 'gone');
  assert.equal(main.frames().filter((f) => f?.open).length, 2, 'asked for a new raw channel');
});

test('no main channel: nothing is asked and no alarm is set', async () => {
  const { ctx, hub } = newHub();
  const { main, raw } = await printerComesOn(hub);
  main.close(1000, 'bye');
  await hub.webSocketClose(main, 1000, 'bye', true);
  raw.close(1000, 'bye');
  await hub.webSocketClose(raw, 1000, 'bye', true);
  const alarmBefore = ctx.alarm;
  now += 120_000;
  await hub.alarm();
  assert.equal(ctx.alarm, alarmBefore);
  const s = await status(hub);
  assert.deepEqual({ online: s.online, main: s.main, sockets: s.sockets }, { online: false, main: false, sockets: { main: 0, raw: 0, open: 0 } });
  assert.equal(s.closes.main.code, 1000);
  assert.equal(s.closes.raw.code, 1000);
});

test('a new raw channel replaces an old one; the ask goes on the main channel, not on a socket that has not named itself', async () => {
  const { hub } = newHub();
  const { main, raw } = await printerComesOn(hub);
  now += 1000;
  const raw2 = await open(hub);
  await say(hub, raw2, { unique_id: 'D6N000000000', channel_name: 'v1.raw.zebra.com', channel_id: 3 });
  assert.deepEqual(raw.closed, { code: 1000, reason: 'replaced' });
  await print(hub, ['^XA^FDx^FS^XZ']);
  assert.deepEqual(raw2.frames(), ['^XA^FDx^FS^XZ']);
  // raw2 drops; a socket opens but hasn't said what it is yet; the ask goes on the main channel
  now += 120_000;
  raw2.close(1006, '');
  const pending = await open(hub);
  await hub.webSocketClose(raw2, 1006, '', false);
  assert.deepEqual(pending.frames(), []);
  assert.equal(main.frames().filter((f) => f?.open).length, 2);
});

test('alerts on the main channel: problems in plain words, cleared, and the last label printed', async () => {
  const { hub } = newHub();
  const { main } = await printerComesOn(hub);
  await say(hub, main, { alert: { condition_id: 'HEAD OPEN', condition_state: 'SET' } });
  assert.deepEqual((await status(hub)).problems, ['The lid is open']);
  await say(hub, main, { alert: { condition_id: 'HEAD OPEN', condition_state: 'CLEAR' } });
  await say(hub, main, { alert: { condition_id: 'PQ JOB COMPLETED', condition_state: 'SET' } });
  const s = await status(hub);
  assert.deepEqual(s.problems, []);
  assert.equal(s.printedAt, now);
});
