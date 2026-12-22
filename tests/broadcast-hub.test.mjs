/**
 * soard-live-hub (workers/live-hub/src/index.js): the limits and what leaves it
 *   no public routes but /health; 50 places kept for the admin; 40 site sockets
 *   per address; a token bucket per socket; state frames give a fixed reason;
 *   only Stream's three event names go out; the stored tick keeps kinds of work only;
 *   the number watching counts only pages showing the live video, heard from lately
 * The Durable Object runs here against a fake ctx (sockets, storage, alarm).
 * Run: node --test tests/broadcast-hub.test.mjs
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
    if (init?.status === 101) { this.upgraded = true; this.webSocket = init.webSocket; }
  }
};

class FakeSocket {
  constructor() { this.sent = []; this.closed = null; this.att = null; }
  send(s) { if (this.closed) throw new Error('closed'); this.sent.push(s); }
  close(code, reason) { this.closed = { code, reason }; }
  serializeAttachment(a) { this.att = a; }
  deserializeAttachment() { return this.att; }
  frames() { return this.sent.map((s) => JSON.parse(s)); }
}
globalThis.WebSocketPair = class { constructor() { this[0] = new FakeSocket(); this[1] = new FakeSocket(); } };
globalThis.WebSocketRequestResponsePair = class { constructor(req, res) { this.req = req; this.res = res; } };

function fakeCtx() {
  const sockets = [];
  const store = new Map();
  const pings = new Map(); // the runtime's last answer to each socket's 'ping'
  let alarm = null;
  return {
    sockets, store, pings,
    setWebSocketAutoResponse() {},
    getWebSocketAutoResponseTimestamp(ws) { return pings.has(ws) ? new Date(pings.get(ws)) : null; },
    acceptWebSocket(ws, tags = []) { sockets.push({ ws, tags }); },
    getWebSockets(tag) { return sockets.filter((s) => !s.ws.closed && (!tag || s.tags.includes(tag))).map((s) => s.ws); },
    storage: {
      async get(k) { return store.get(k); },
      async put(k, v) { store.set(k, v); },
      async getAlarm() { return alarm; },
      async setAlarm(t) { alarm = t; },
    },
  };
}

const realFetch = globalThis.fetch;
let mod, LiveHub;
const newHub = (env = { PAGES_ORIGIN: 'https://sunshineonaranneyday.com' }) => { const ctx = fakeCtx(); return { ctx, hub: new LiveHub(ctx, env) }; };
const connect = (hub, { role = 'site', ip = null } = {}) => hub.fetch(new Request(`https://hub/ws?role=${role}`, { headers: { Upgrade: 'websocket', ...(ip ? { 'x-soard-client-ip': ip } : {}) } }));
/** Pretend `n` sockets are already open */
const fill = (ctx, n, tags = ['site']) => { for (let i = 0; i < n; i++) ctx.sockets.push({ ws: new FakeSocket(), tags }); };

before(async () => {
  mod = await import('../workers/live-hub/src/index.js');
  LiveHub = mod.LiveHub;
});
after(() => { globalThis.Response = RealResponse; globalThis.fetch = realFetch; });

test('the Worker itself answers /health only: no public /ws, no public /status', async () => {
  const health = await mod.default.fetch(new Request('https://soard-live-hub.example.workers.dev/health'));
  assert.deepEqual(await health.json(), { ok: true, service: 'soard-live-hub' });
  for (const path of ['/status', '/ws', '/ws?role=admin', '/publish', '/tick']) {
    const res = await mod.default.fetch(new Request(`https://soard-live-hub.example.workers.dev${path}`, { headers: { Upgrade: 'websocket' } }));
    assert.equal(res.status, 404, path);
  }
});

test('the last 50 places are kept for the admin', async () => {
  const { ctx, hub } = newHub();
  fill(ctx, 5000 - 50);
  assert.equal((await connect(hub)).status, 503, 'a viewer is turned away');
  const admin = await connect(hub, { role: 'admin' });
  assert.equal(admin.upgraded, true, 'the control room still gets in');
  fill(ctx, 49, ['admin']);
  assert.equal((await connect(hub, { role: 'admin' })).status, 503, 'until every place is taken');
});

test('40 site sockets per address; admin sockets and other addresses are not counted against it', async () => {
  const { ctx, hub } = newHub();
  for (let i = 0; i < 40; i++) assert.equal((await connect(hub, { ip: '203.0.113.9' })).upgraded, true);
  assert.equal((await connect(hub, { ip: '203.0.113.9' })).status, 429);
  assert.equal((await connect(hub, { ip: '203.0.113.10' })).upgraded, true);
  assert.equal((await connect(hub, { ip: '203.0.113.9', role: 'admin' })).upgraded, true);
  assert.equal((await connect(hub)).upgraded, true, 'no address (an older site deploy): not capped');
  // A closed socket frees its place
  ctx.getWebSockets('ip:203.0.113.9')[0].close(1000, 'bye');
  assert.equal((await connect(hub, { ip: '203.0.113.9' })).upgraded, true);
});

test('a socket that floods is closed; a person tapping fast is not', async () => {
  const { hub } = newHub();
  const realNow = Date.now;
  let t = realNow();
  Date.now = () => t;
  try {
    const server = new FakeSocket(); // the server end, as the runtime hands it to webSocketMessage
    for (let i = 0; i < 60; i++) await hub.webSocketMessage(server, 'state');
    assert.equal(server.closed, null, 'a burst of 60 is fine');
    await hub.webSocketMessage(server, 'state');
    assert.deepEqual(server.closed, { code: 1008, reason: 'too many messages' });

    const person = new FakeSocket();
    person.serializeAttachment({ w: 1 });
    for (let i = 0; i < 300; i++) { t += 125; await hub.webSocketMessage(person, '{"t":"react","k":"heart"}'); } // 8 taps a second for ~40 s
    assert.equal(person.closed, null);
  } finally {
    Date.now = realNow;
  }
});

test('state frames give a fixed reason; only Stream event names go out, as { type }', async () => {
  const { ctx, hub } = newHub();
  await connect(hub);
  const ws = ctx.getWebSockets()[0];
  const publish = (body) => hub.fetch(new Request('https://hub/publish', { method: 'POST', body: JSON.stringify(body) }));
  await publish({ state: { phase: 'armed', n: 1 }, reason: 'admin:cancel' });
  await publish({ state: { phase: 'armed', n: 2 }, reason: 'email:day:3/3,kid:remi:facebook-live' });
  await publish({ state: { phase: 'live', n: 3 }, reason: 'webhook', event: { type: 'live_input.connected', blob: 'x'.repeat(5000) } });
  await publish({ state: { phase: 'live', n: 3 }, reason: 'webhook', event: { type: 'Your account is suspended' } });
  const frames = ws.frames();
  assert.deepEqual(frames.filter((f) => f.type === 'state').map((f) => f.reason), ['connect', 'admin', 'tick', 'webhook']);
  const events = frames.filter((f) => f.type === 'event');
  assert.deepEqual(events.map((f) => f.event), [{ type: 'live_input.connected' }]);
});

test("the stored tick keeps kinds of work only, never kid slugs or send counts", async () => {
  const { ctx, hub } = newHub();
  globalThis.fetch = async (url, init) => {
    assert.equal(url, 'https://sunshineonaranneyday.com/api/broadcast-hooks');
    assert.match(init.headers['x-hub-nonce'], /^[0-9a-f-]{36}$/);
    return RealResponse.json({ ok: true, state: { phase: 'live' }, reason: 'email:day:1/1', work: ['email:day:1/1', 'kid:remi:facebook-live', 'email:hour:2/2'] });
  };
  const r = await hub.tick('alarm');
  assert.equal(r.ok, true);
  assert.deepEqual(ctx.store.get('lastTick').work, ['email', 'kid']);
  const status = await (await hub.fetch(new Request('https://hub/status'))).json();
  assert.ok('watchers' in status, 'the binding-only status still has what Automations checks');
});

test('the number watching: pages showing the live video, not every page that joins (Peter, Dec 4 2026: "its going over 100")', async () => {
  const realNow = Date.now;
  let t = realNow();
  Date.now = () => t;
  globalThis.fetch = async () => RealResponse.json({ ok: true });
  try {
    const { ctx, hub } = newHub();
    for (let i = 0; i < 4; i++) await connect(hub);
    const [a, b, scanner, old] = ctx.getWebSockets();
    const say = (ws, m) => hub.webSocketMessage(ws, JSON.stringify(m));
    const lastViewers = (ws) => ws.frames().filter((f) => f.type === 'viewers').at(-1)?.n;
    // Joining: the party (hearts, messages, the number), but not counted until its video shows
    await say(a, { t: 'watch', v: 2, p: 0 });
    assert.equal(lastViewers(a), 0, 'told the number as it joins, without itself');
    await say(a, { t: 'play', on: 1 });
    await say(b, { t: 'watch', v: 2, p: 1 }); // a reconnect while playing joins counted
    await say(scanner, { t: 'watch', v: 2, p: 0 }); // the email's link opened by security software: never plays
    await say(old, { t: 'watch' }); // a page from before "v":2: joined is watching, as before
    assert.equal(hub.watchingCount(), 3);
    assert.equal(hub.watchers().length, 4, 'all four in the party');
    // A page from the party hears hearts whether or not it is counted
    await say(scanner, { t: 'react', k: 'heart' });
    assert.deepEqual(hub.pendingReactions, { heart: 1 });
    clearTimeout(hub.reactTimer); hub.reactTimer = null; hub.pendingReactions = {};
    // Paused, the tab hidden, a locked phone: out; playing again: back
    await say(b, { t: 'play', on: 0 });
    assert.equal(hub.watchingCount(), 2);
    await say(b, { t: 'play', on: 1 });
    assert.equal(hub.watchingCount(), 3);
    // Not in the party: a play says nothing
    const pill = (await connect(hub), ctx.getWebSockets().at(-1));
    await say(pill, { t: 'play', on: 1 });
    assert.equal(hub.watchingCount(), 3);
    // Silent past 75 s (a phone that lost its signal leaves no close): out; its next ping brings it back
    t += 60_000;
    for (const ws of [a, old]) ctx.pings.set(ws, t);
    t += 30_000;
    assert.equal(hub.watchingCount(), 2, 'b, playing but unheard for 90 s, is out');
    ctx.pings.set(b, t);
    assert.equal(hub.watchingCount(), 3);
    // The binding-only status: the number, and the whole party
    const status = await (await hub.fetch(new Request('https://hub/status'))).json();
    assert.equal(status.watchers, 3);
    assert.equal(status.joined, 4);
    // The alarm counts again with nothing else happening, and tells the party only when the number changed
    hub.pushViewers();
    const before = a.frames().length;
    await hub.alarm();
    assert.equal(a.frames().length, before, 'unchanged: nothing sent');
    t += 80_000;
    ctx.pings.set(a, t);
    await hub.alarm();
    assert.equal(lastViewers(a), 1, 'b and the old page went silent: only a');
    assert.equal(lastViewers(scanner), 1, 'the uncounted in the party hear it too');
    assert.equal(pill.frames().some((f) => f.type === 'viewers'), false, 'not the rest of the site');
    // Leaving the live page, or closing it: out
    await say(a, { t: 'unwatch' });
    assert.equal(hub.watchingCount(), 0);
  } finally {
    Date.now = realNow;
  }
});

test('pre-reveal lobby presence: counts real people, deduplicates tabs, filters link scanners and staff, pushes to admin only, and records timeline', async () => {
  const realNow = Date.now;
  let t = Date.UTC(2026, 11, 20, 20, 30, 0);
  Date.now = () => t;
  globalThis.fetch = async () => RealResponse.json({ ok: true });
  try {
    const { ctx, hub } = newHub();
    // Seed an upcoming reveal in storage
    await ctx.storage.put('state', { id: 'live-777', phase: 'armed', kidSlug: 'mia' });

    // Connect admin socket: gets state + initial presence snapshot immediately
    await connect(hub, { role: 'admin' });
    const admin = ctx.getWebSockets('admin')[0];
    const adminPresence = () => admin.frames().filter((f) => f.type === 'presence').at(-1);
    assert.equal(adminPresence()?.waiting, 0);

    // Connect 5 site sockets: person1 (2 tabs), person2 (quiet/untouched), scanner (short visit), staff, and regular site pill
    for (let i = 0; i < 6; i++) await connect(hub, { role: 'site' });
    const [p1TabA, p1TabB, p2Still, scanner, staffWs, pill] = ctx.getWebSockets('site');
    const say = (ws, m) => hub.webSocketMessage(ws, JSON.stringify(m));

    // Person 1 opens two visible tabs and interacts (human = 1): counts ONCE
    await say(p1TabA, { t: 'lobby', on: 1, h: 1, vis: 1, id: 'viewer11111111' });
    await say(p1TabB, { t: 'lobby', on: 1, h: 1, vis: 1, id: 'viewer11111111' });
    // Scanner opens /live without touching anything: NOT counted immediately
    await say(scanner, { t: 'lobby', on: 1, h: 0, vis: 1, id: 'scanner1111111' });
    // Person 2 opens /live and puts phone down without touching screen: NOT counted immediately
    await say(p2Still, { t: 'lobby', on: 1, h: 0, vis: 1, id: 'viewer22222222' });
    // Staff opens /live: tracked separately in waitingStaff, never inflates waiting
    await say(staffWs, { t: 'lobby', on: 1, h: 1, vis: 1, s: 1, id: 'staff111111111' });

    assert.deepEqual(hub.lobbyStats(), { waiting: 1, waitingAway: 0, waitingStaff: 1 });
    assert.equal(hub.watchingCount(), 0, 'lobby never pollutes public live watching count');

    // Push presence and check admin receives it, while site sockets never get admin presence frames
    await hub.pushPresence();
    assert.equal(adminPresence()?.waiting, 1);
    assert.equal(adminPresence()?.waitingStaff, 1);
    assert.equal(adminPresence()?.lobby?.peak, 1);
    assert.equal(pill.frames().some((f) => f.type === 'presence'), false, 'site sockets never receive admin presence');

    // 45s later: scanner leaves (typical email link scanner dwell); person 2 pings and stays
    t += 45_000;
    ctx.pings.set(p1TabA, t);
    ctx.pings.set(p2Still, t);
    ctx.pings.set(staffWs, t);
    await hub.webSocketClose(scanner, 1000, 'bye');
    assert.deepEqual(hub.lobbyStats(), { waiting: 1, waitingAway: 0, waitingStaff: 1 });

    // 50s later (95s total): person 2 is still visibly open and pinging -> promoted into waiting!
    t += 50_000;
    ctx.pings.set(p1TabA, t);
    ctx.pings.set(p2Still, t);
    ctx.pings.set(staffWs, t);
    assert.deepEqual(hub.lobbyStats(), { waiting: 2, waitingAway: 0, waitingStaff: 1 });

    // Alarm runs: records minute 2 of sparkline with peak 2 and pushes update to admin
    await hub.alarm();
    assert.equal(adminPresence()?.waiting, 2);
    assert.equal(adminPresence()?.lobby?.peak, 2);
    assert.equal(adminPresence()?.lobby?.points?.length, 2);

    // Person 1 hides both tabs -> moves from waiting to waitingAway
    await say(p1TabA, { t: 'lobby', on: 1, h: 1, vis: 0, id: 'viewer11111111' });
    await say(p1TabB, { t: 'lobby', on: 1, h: 1, vis: 0, id: 'viewer11111111' });
    assert.deepEqual(hub.lobbyStats(), { waiting: 1, waitingAway: 1, waitingStaff: 1 });

    // Status endpoint includes waiting, waitingAway, waitingStaff, and lobby timeline
    const status = await (await hub.fetch(new Request('https://hub/status'))).json();
    assert.equal(status.waiting, 1);
    assert.equal(status.waitingAway, 1);
    assert.equal(status.waitingStaff, 1);
    assert.equal(status.lobby.peak, 2);

    // Transition to live: joining watch party clears lobby automatically so nobody is double-counted
    await say(p2Still, { t: 'watch', v: 2, p: 1 });
    assert.equal(hub.watchingCount(), 1);
    assert.deepEqual(hub.lobbyStats(), { waiting: 0, waitingAway: 1, waitingStaff: 1 });

    // Leaving lobby explicitly clears count
    await say(p1TabA, { t: 'lobby', on: 0 });
    await say(p1TabB, { t: 'lobby', on: 0 });
    await say(staffWs, { t: 'lobby', on: 0 });
    assert.deepEqual(hub.lobbyStats(), { waiting: 0, waitingAway: 0, waitingStaff: 0 });

    // Clean up any pending debounce timers so Node exits cleanly
    clearTimeout(hub.presenceTimer); hub.presenceTimer = null;
    clearTimeout(hub.viewersTimer); hub.viewersTimer = null;
  } finally {
    Date.now = realNow;
  }
});

test('pre-reveal lobby visitors share sun reactions without leaving the lobby or changing viewer counts', async () => {
  const { ctx, hub } = newHub();
  await ctx.storage.put('state', { id: 'b-sun', phase: 'armed', scheduledAt: '2026-12-22T20:00:00.000Z' });
  await connect(hub, { role: 'site' });
  await connect(hub, { role: 'site' });
  await connect(hub, { role: 'site' });
  const [waiterA, waiterB, bystander] = ctx.getWebSockets('site');
  const say = (ws, m) => hub.webSocketMessage(ws, JSON.stringify(m));

  await say(waiterA, { t: 'lobby', on: 1, h: 1, vis: 1, id: 'waiterA1111111' });
  await say(waiterB, { t: 'lobby', on: 1, h: 1, vis: 1, id: 'waiterB2222222' });

  await say(waiterA, { t: 'react', k: 'sun' });
  await hub.flushReactions();

  assert.deepEqual(waiterB.frames().filter((f) => f.type === 'react').at(-1)?.c, { sun: 1 });
  assert.equal(bystander.frames().some((f) => f.type === 'react'), false, 'non-lobby site tabs never get waiting-room reactions');
  assert.equal(hub.lobbyStats().waiting, 2);
  assert.equal(hub.watchingCount(), 0);
  clearTimeout(hub.presenceTimer); hub.presenceTimer = null;
  clearTimeout(hub.reactTimer); hub.reactTimer = null;
});
