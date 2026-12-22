/**
 * soard-live-hub — real-time hub for the live broadcast system
 * ==============================================================
 * One Durable Object ("main") does three jobs:
 *
 *  1. Fan-out. Site visitors and the admin open a WebSocket (proxied through
 *     the Pages Function /api/live-ws). Every state change is pushed to all of
 *     them within milliseconds, so the LIVE pill and the live page react the
 *     moment the phone connects, without polling.
 *
 *  2. Heartbeat. An alarm fires every few seconds (fast while a broadcast is
 *     armed or live, slow when idle) and calls the site's
 *     POST /api/broadcast-hooks. There is no shared secret: each call carries a
 *     one-time nonce, and the site verifies it by asking this object over the
 *     private binding (POST /verify), which only the Pages project can reach.
 *     The Pages Function owns
 *     the state machine, D1 and every side effect (Stream, Facebook, email,
 *     SMS, push, alerts); it returns the public state, and the hub broadcasts
 *     it if anything changed. This is also the backstop if a Cloudflare
 *     Notification webhook is lost: the tick polls Stream's lifecycle endpoint.
 *
 *  3. Snapshot. The last public state is stored, so a new socket gets the
 *     current state instantly on connect.
 *
 *  4. Watch party. Live pages send {"t":"watch"} to join it (every page on
 *     the site holds a socket for the LIVE pill, so plain connections are not
 *     in it). Those in it get the number watching, each other's reactions
 *     ({"t":"react","k":"heart"}, batched every 400 ms and rate limited per
 *     socket) and messages for the family, which the Pages Function screens
 *     and then hands over with POST /relay.
 *
 *     The number watching counts only pages showing the live video (Peter,
 *     Dec 4 2026, at Colin's reveal: "its going over 100", when about 30 were
 *     watching). A page joins with {"t":"watch","v":2} and then says
 *     {"t":"play","on":1|0} as its video plays or stops showing (paused, the
 *     tab hidden, a locked phone), so email security software opening the
 *     "We're live" email's link, which never plays a second of video, is
 *     never counted (at Colin's: about 140 such visits in the two minutes
 *     after the email, at least 52 at once). A page whose socket has been
 *     silent past STALE_MS (it pings every 25 s) isn't counted either: a
 *     phone that lost its signal mid-reveal leaves no close behind. Pages
 *     from before "v":2 count as they always did (joined is watching), and
 *     the alarm counts again on each beat, so the stale drop out by
 *     themselves.
 *
 * The Pages project binds this class as LIVE_HUB (wrangler.toml,
 * durable_objects.bindings with script_name = "soard-live-hub") and pushes
 * state changes with POST /publish over the binding. Sockets come only
 * through the site's /api/live-ws, which checks the page's origin, decides
 * the role (admin needs a Cloudflare Access login) and passes the caller's
 * address in X-Soard-Client-Ip. The Worker has no public URL (workers_dev
 * and preview_urls are off in wrangler.toml); its own fetch answers only
 * /health.
 *
 * Limits: 5000 sockets in all, the last 50 kept for the admin so viewers can
 * never lock out the control room; 40 site sockets per address (a reveal
 * party shares one wifi); and a token bucket per socket that closes one
 * sending more than a person could.
 *
 * Env: PAGES_ORIGIN (plain text, e.g. https://sunshineonaranneyday.com)
 */

import { DurableObject } from 'cloudflare:workers';

const FAST_MS = 8 * 1000;    // armed / live / ending
const NEAR_MS = 20 * 1000;   // within 30 min of a scheduled start
const IDLE_MS = 60 * 1000;   // nothing scheduled soon
const NEAR_WINDOW_MS = 30 * 60 * 1000;
const MAX_CLIENTS = 5000;
const ADMIN_RESERVED = 50;   // of MAX_CLIENTS, only admin sockets may use these
const MAX_PER_IP = 40;       // site sockets from one address
const IP_HEADER = 'x-soard-client-ip';
// Per socket: a burst of 60 messages, then 10 a second (pings never count: the runtime answers them)
const MSG_BURST = 60;
const MSG_PER_SEC = 10;
// The only reasons a state frame gives, and the only events passed on
const REASONS = new Set(['connect', 'refresh', 'tick', 'admin', 'webhook', 'publish']);
const EVENTS = new Set(['live_input.connected', 'live_input.disconnected', 'live_input.errored']);
const NONCE_TTL_MS = 90 * 1000;
const REACTIONS = new Set(['heart', 'sun', 'clap', 'wow']);
const REACT_FLUSH_MS = 400;
const REACT_WINDOW_MS = 3000;
const REACT_MAX_PER_WINDOW = 15;
const VIEWERS_DEBOUNCE_MS = 2000;
const PRESENCE_DEBOUNCE_MS = 1500;
const STALE_MS = 75 * 1000;  // a page pings every 25 s: three missed and it isn't watching
const LOBBY_STILL_MS = 90 * 1000; // untouched visible tab promotes after 90 s (safely past link scanners)
const LOBBY_POINTS_MAX = 60; // last 60 minutes of pre-reveal waiting crowd
const VID_RE = /^[A-Za-z0-9]{8,40}$/;
const RELAY_TYPES = new Set(['msg', 'msg-hide']);

function pickInterval(state) {
  const phase = state?.phase || 'idle';
  if (phase === 'armed' || phase === 'live' || phase === 'ending') return FAST_MS;
  if (phase === 'scheduled' && state?.scheduledAt) {
    const dt = Date.parse(state.scheduledAt) - Date.now();
    if (dt > -NEAR_WINDOW_MS && dt < NEAR_WINDOW_MS) return NEAR_MS;
  }
  return IDLE_MS;
}

function same(a, b) {
  try { return JSON.stringify(a) === JSON.stringify(b); } catch { return false; }
}

/** 'admin:cancel' → 'admin'; anything not on the list → 'tick' */
function reasonKind(reason) {
  const kind = String(reason || '').split(':')[0];
  return REASONS.has(kind) ? kind : 'tick';
}

export class LiveHub extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env;
    // Sockets answer "ping" without waking the object (hibernation-friendly)
    try { this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong')); } catch {}
    // Watch-party bookkeeping. In memory only: pending timers keep the object
    // awake while there is anything to flush, and losing it costs nothing.
    this.pendingReactions = {};
    this.reactTimer = null;
    this.viewersTimer = null;
    this.presenceTimer = null;
    this.lastViewers = -1;
    this.lastPresenceKey = '';
    this.reactRate = new WeakMap();
    this.msgBuckets = new WeakMap();
  }

  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === '/ws') {
      // Binding only: /api/live-ws has already checked the origin and the admin login
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
        return new Response('Expected WebSocket', { status: 426 });
      }
      const role = url.searchParams.get('role') === 'admin' ? 'admin' : 'site';
      const ip = (request.headers.get(IP_HEADER) || '').slice(0, 64);
      const total = this.ctx.getWebSockets().length;
      // The last ADMIN_RESERVED places are the control room's, so a flood of viewers can't lock staff out
      if (total >= MAX_CLIENTS || (role === 'site' && total >= MAX_CLIENTS - ADMIN_RESERVED)) {
        return new Response('Too many clients', { status: 503 });
      }
      // Sockets from one address (no address: an older site deploy, so no per-address count)
      if (role === 'site' && ip && this.ctx.getWebSockets(`ip:${ip}`).length >= MAX_PER_IP) {
        return new Response('Too many connections from one address', { status: 429 });
      }
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      // Site sockets carry their address as a tag, so counting them per address is one lookup
      this.ctx.acceptWebSocket(server, role === 'site' && ip ? [role, `ip:${ip}`] : [role]);
      // (when it was last heard from, until its first ping: watchingCount)
      server.serializeAttachment({ at: Date.now() });
      const state = (await this.ctx.storage.get('state')) || null;
      const now = Date.now();
      server.send(JSON.stringify({ type: 'state', state, reason: 'connect', ts: now }));
      if (role === 'admin') {
        const snap = await this.presenceSnapshot(state, now);
        server.send(JSON.stringify({ type: 'presence', ...snap, ts: now }));
      }
      await this.ensureAlarm(state);
      return new Response(null, { status: 101, webSocket: client });
    }

    if (path === '/publish' && request.method === 'POST') {
      // Called by Pages Functions over the binding (not reachable publicly)
      let body;
      try { body = await request.json(); } catch { return Response.json({ ok: false, error: 'bad json' }, { status: 400 }); }
      const changed = await this.setSnapshot(body.state ?? null, body.reason || 'publish');
      // Only Stream's three event names go out, never whatever object came with them
      if (EVENTS.has(body.event?.type)) this.broadcast({ type: 'event', event: { type: body.event.type }, ts: Date.now() });
      return Response.json({ ok: true, changed, clients: this.ctx.getWebSockets().length });
    }

    if (path === '/relay' && request.method === 'POST') {
      // Binding-only. Screened messages for the family, from the Pages Function.
      let body;
      try { body = await request.json(); } catch { return Response.json({ ok: false, error: 'bad json' }, { status: 400 }); }
      if (!RELAY_TYPES.has(body?.type)) return Response.json({ ok: false, error: 'unknown type' }, { status: 400 });
      const msg = body.type === 'msg'
        ? { type: 'msg', message: body.message }
        : { type: 'msg-hide', id: body.id };
      const sent = this.broadcastWatchers({ ...msg, ts: Date.now() });
      return Response.json({ ok: true, sent });
    }

    if (path === '/verify' && request.method === 'POST') {
      // Binding-only. The site calls this to confirm a tick really came from us.
      let body;
      try { body = await request.json(); } catch { return Response.json({ ok: false }, { status: 400 }); }
      const ok = await this.consumeNonce(body.nonce);
      return Response.json({ ok });
    }

    if (path === '/tick' && request.method === 'POST') {
      const r = await this.tick('manual');
      return Response.json(r);
    }

    if (path === '/status') {
      // Binding only (the admin's health card and Automations); the Worker's own fetch never forwards it
      const [state, lastTick, alarm, reactions, lobbyRaw] = await Promise.all([
        this.ctx.storage.get('state'), this.ctx.storage.get('lastTick'), this.ctx.storage.getAlarm(),
        this.ctx.storage.get('reactions'), this.ctx.storage.get('lobby'),
      ]);
      const now = Date.now();
      const lobbyCounts = this.lobbyStats(now);
      const lobby = lobbyRaw && lobbyRaw.broadcastId && lobbyRaw.broadcastId === (state?.id || null) ? lobbyRaw : null;
      return Response.json({
        ok: true,
        clients: this.ctx.getWebSockets().length,
        adminClients: this.ctx.getWebSockets('admin').length,
        // The number watching (pages showing the live video), and every page in the watch party
        watchers: this.watchingCount(now),
        joined: this.watchers().length,
        // People sitting on /live before the reveal starts (deduped per browser; scanners & staff excluded from waiting)
        waiting: lobbyCounts.waiting,
        waitingAway: lobbyCounts.waitingAway,
        waitingStaff: lobbyCounts.waitingStaff,
        lobby,
        reactions: reactions && reactions.broadcastId === (state?.id || null) ? reactions : null,
        phase: state?.phase || 'idle',
        lastTick: lastTick || null,
        nextAlarm: alarm ? new Date(alarm).toISOString() : null,
        interval: pickInterval(state),
      });
    }

    return new Response('Not found', { status: 404 });
  }

  async setSnapshot(state, reason) {
    const prev = await this.ctx.storage.get('state');
    const changed = !same(prev, state);
    if (changed) {
      await this.ctx.storage.put('state', state);
      this.broadcast({ type: 'state', state, reason: reasonKind(reason), ts: Date.now() });
    }
    await this.ensureAlarm(state);
    return changed;
  }

  broadcast(msg) {
    const s = JSON.stringify(msg);
    for (const ws of this.ctx.getWebSockets()) {
      try { ws.send(s); } catch { /* closing socket */ }
    }
  }

  /** Token bucket per socket: true while it sends like a person (bursts of taps included) */
  allowMessage(ws) {
    const now = Date.now();
    const b = this.msgBuckets.get(ws) || { tokens: MSG_BURST, at: now };
    b.tokens = Math.min(MSG_BURST, b.tokens + ((now - b.at) / 1000) * MSG_PER_SEC);
    b.at = now;
    this.msgBuckets.set(ws, b);
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  }

  async webSocketMessage(ws, message) {
    // Every message wakes the object, so a socket that floods is closed (the page reconnects later, politely)
    if (!this.allowMessage(ws)) {
      try { ws.close(1008, 'too many messages'); } catch {}
      return;
    }
    if (typeof message !== 'string') return;
    if (message === 'state') {
      const state = (await this.ctx.storage.get('state')) || null;
      ws.send(JSON.stringify({ type: 'state', state, reason: 'refresh', ts: Date.now() }));
      return;
    }
    if (message.length > 200 || message[0] !== '{') return;
    let m;
    try { m = JSON.parse(message); } catch { return; }
    if (m.t === 'watch') {
      // ("v":2: counted only while it says its video is showing, "p" as it joins; a reconnect joins again with it)
      const att = ws.deserializeAttachment() || {};
      ws.serializeAttachment({ ...att, w: 1, l: 0, lv: 0, lvis: 0, at: Date.now(), ...(m.v === 2 ? { v: 2, p: m.p ? 1 : 0 } : {}) });
      try { ws.send(JSON.stringify({ type: 'viewers', n: this.watchingCount(), ts: Date.now() })); } catch {}
      this.scheduleViewers();
      this.schedulePresence();
    } else if (m.t === 'play') {
      // The page's live video showing ({"on":1}) or not ({"on":0}: paused, the tab hidden, the phone locked)
      const att = ws.deserializeAttachment() || {};
      if (!att.w) return;
      const p = m.on ? 1 : 0;
      ws.serializeAttachment({ ...att, v: 2, p, at: Date.now() });
      if (att.p !== p || att.v !== 2) { this.scheduleViewers(); this.schedulePresence(); }
    } else if (m.t === 'unwatch') {
      // Left the live page but kept the tab (client-side navigation): stop counting it
      const att = ws.deserializeAttachment() || {};
      if (att.w) { ws.serializeAttachment({ ...att, w: 0 }); this.scheduleViewers(); this.schedulePresence(); }
    } else if (m.t === 'lobby') {
      // Waiting on /live before the reveal starts: tracked for admin only, never mixed into public watchingCount
      const att = ws.deserializeAttachment() || {};
      const now = Date.now();
      if (!m.on) {
        if (att.l) {
          ws.serializeAttachment({ ...att, at: now, l: 0, lh: 0, lv: 0, ls: 0, lvis: 0, lj: 0 });
          this.schedulePresence();
        }
      } else {
        const vis = m.vis ? 1 : 0;
        const h = m.h ? 1 : (att.lh ? 1 : 0);
        const s = m.s ? 1 : 0;
        const lid = typeof m.id === 'string' && VID_RE.test(m.id) ? m.id : (att.lid || '');
        const lj = att.l && att.lj ? att.lj : now;
        const lvis = vis ? (att.l && att.lv && att.lvis ? att.lvis : now) : 0;
        const changed = !att.l || att.lh !== h || att.lv !== vis || att.ls !== s || att.lid !== lid;
        ws.serializeAttachment({ ...att, at: now, l: 1, lh: h, lv: vis, ls: s, lid, lj, lvis });
        if (changed) this.schedulePresence();
      }
    } else if (m.t === 'react' && REACTIONS.has(m.k)) {
      const att = ws.deserializeAttachment() || {};
      if (!att.w && !att.l) return;
      const now = Date.now();
      const r = this.reactRate.get(ws);
      if (!r || now - r.start > REACT_WINDOW_MS) this.reactRate.set(ws, { start: now, n: 1 });
      else if (r.n >= REACT_MAX_PER_WINDOW) return;
      else r.n++;
      this.pendingReactions[m.k] = (this.pendingReactions[m.k] || 0) + 1;
      if (!this.reactTimer) this.reactTimer = setTimeout(() => this.flushReactions(), REACT_FLUSH_MS);
    }
  }

  async webSocketClose(ws, code, reason) {
    const att = ws.deserializeAttachment() || {};
    const watching = !!att.w;
    const inLobby = !!att.l;
    try { ws.close(code, reason); } catch {}
    if (watching) this.scheduleViewers();
    if (watching || inLobby) this.schedulePresence();
  }

  /** Whether a socket has been heard from within STALE_MS (last message or runtime pong) */
  isFresh(ws, att, now = Date.now()) {
    let heard = Number(att?.at) || 0;
    try { const t = this.ctx.getWebSocketAutoResponseTimestamp?.(ws); if (t) heard = Math.max(heard, t.getTime()); } catch { /* not this runtime */ }
    return !(heard && now - heard > STALE_MS);
  }

  /** Sockets on a live page (they sent {"t":"watch"}): the watch party, who get its hearts, messages and number. */
  watchers() {
    return this.ctx.getWebSockets('site').filter((ws) => {
      try { return !!(ws.deserializeAttachment() || {}).w; } catch { return false; }
    });
  }

  /**
   * The number watching: the watch party's pages showing the live video ({"t":"play","on":1}; a page from before
   * "v":2 by joining), each heard from within STALE_MS (its last ping, or its last word to the hub).
   */
  watchingCount(now = Date.now()) {
    let n = 0;
    for (const ws of this.watchers()) {
      let a;
      try { a = ws.deserializeAttachment() || {}; } catch { continue; }
      if (a.v === 2 && !a.p) continue;
      if (!this.isFresh(ws, a, now)) continue;
      n++;
    }
    return n;
  }

  /**
   * People waiting on /live before the reveal starts (deduplicated per browser via lid):
   *   waiting       visible, non-staff, confirmed human (or visibly open & pinging past LOBBY_STILL_MS)
   *   waitingAway   confirmed human, non-staff, tab open in background (not already counted in waiting)
   *   waitingStaff  visible staff tabs on /live (kept apart so staff testing never inflates the audience count)
   */
  lobbyStats(now = Date.now()) {
    const waitingSet = new Set();
    const awaySet = new Set();
    const staffSet = new Set();
    for (const ws of this.ctx.getWebSockets('site')) {
      let a;
      try { a = ws.deserializeAttachment() || {}; } catch { continue; }
      if (!a.l || !this.isFresh(ws, a, now)) continue;
      const key = a.lid ? `v:${a.lid}` : ws;
      if (a.ls) {
        if (a.lv) staffSet.add(key);
        continue;
      }
      const vis = !!a.lv;
      const confirmed = !!a.lh || (vis && !!a.lvis && now - Number(a.lvis) >= LOBBY_STILL_MS);
      if (vis && confirmed) waitingSet.add(key);
      else if (!vis && a.lh) awaySet.add(key);
    }
    for (const k of waitingSet) awaySet.delete(k);
    return { waiting: waitingSet.size, waitingAway: awaySet.size, waitingStaff: staffSet.size };
  }

  /** Record minute-by-minute waiting crowd and peak for the current upcoming reveal (last 60 minutes). */
  async recordLobby(state, waiting, now = Date.now()) {
    const bid = state?.id || null;
    const upcoming = !!bid && (state.phase === 'scheduled' || state.phase === 'armed');
    const prev = (await this.ctx.storage.get('lobby')) || null;
    if (!upcoming) return prev && prev.broadcastId === bid ? prev : null;
    let rec = prev && prev.broadcastId === bid
      ? { broadcastId: bid, peak: prev.peak || 0, peakAt: prev.peakAt || null, points: Array.isArray(prev.points) ? prev.points.map((p) => [...p]) : [] }
      : { broadcastId: bid, peak: 0, peakAt: null, points: [] };
    let dirty = !prev || prev.broadcastId !== bid;
    if (waiting > rec.peak) {
      rec.peak = waiting;
      rec.peakAt = new Date(now).toISOString();
      dirty = true;
    }
    const min = Math.floor(now / 60_000);
    if (waiting > 0 || rec.points.length > 0) {
      const last = rec.points[rec.points.length - 1];
      if (last && last[0] === min) {
        if (last[1] !== waiting) { last[1] = waiting; dirty = true; }
      } else {
        rec.points.push([min, waiting]);
        if (rec.points.length > LOBBY_POINTS_MAX) rec.points = rec.points.slice(-LOBBY_POINTS_MAX);
        dirty = true;
      }
    }
    if (dirty) {
      try { await this.ctx.storage.put('lobby', rec); } catch { /* storage blip */ }
    }
    return rec;
  }

  async presenceSnapshot(state, now = Date.now(), record = false) {
    const counts = this.lobbyStats(now);
    const watchers = this.watchingCount(now);
    const joined = this.watchers().length;
    let lobby = null;
    if (record) {
      lobby = await this.recordLobby(state, counts.waiting, now);
    } else {
      const raw = (await this.ctx.storage.get('lobby')) || null;
      lobby = raw && raw.broadcastId && raw.broadcastId === (state?.id || null) ? raw : null;
    }
    return { watchers, joined, ...counts, lobby };
  }

  /** Send to admin sockets only (presence details stay private to staff). */
  broadcastAdmin(msg) {
    const admins = this.ctx.getWebSockets('admin');
    if (!admins.length) return 0;
    const s = JSON.stringify(msg);
    let sent = 0;
    for (const ws of admins) {
      try { ws.send(s); sent++; } catch { /* closing socket */ }
    }
    return sent;
  }

  schedulePresence() {
    if (this.presenceTimer) return;
    this.presenceTimer = setTimeout(() => {
      this.presenceTimer = null;
      this.pushPresence(false);
    }, PRESENCE_DEBOUNCE_MS);
  }

  /** Push live waiting & watching counts to admin sockets when changed (and record the waiting timeline). */
  async pushPresence() {
    const state = (await this.ctx.storage.get('state')) || null;
    const now = Date.now();
    const snap = await this.presenceSnapshot(state, now, true);
    const lastPt = snap.lobby?.points?.length ? snap.lobby.points[snap.lobby.points.length - 1] : null;
    const key = `${snap.watchers}:${snap.joined}:${snap.waiting}:${snap.waitingAway}:${snap.waitingStaff}:${snap.lobby?.peak || 0}:${lastPt ? `${lastPt[0]}:${lastPt[1]}` : ''}`;
    if (key === this.lastPresenceKey) return;
    this.lastPresenceKey = key;
    this.broadcastAdmin({ type: 'presence', ...snap, ts: now });
  }

  /** Send to viewers and the admin; the rest of the site only needs state. */
  broadcastWatchers(msg) {
    const s = JSON.stringify(msg);
    let sent = 0;
    for (const ws of [...this.watchers(), ...this.ctx.getWebSockets('admin')]) {
      try { ws.send(s); sent++; } catch { /* closing socket */ }
    }
    return sent;
  }

  /** Send reactions to both the live watch party and pre-reveal lobby visitors (plus admin). */
  broadcastReactions(msg) {
    const s = JSON.stringify(msg);
    let sent = 0;
    const site = this.ctx.getWebSockets('site').filter((ws) => {
      try { const a = ws.deserializeAttachment() || {}; return !!(a.w || a.l); } catch { return false; }
    });
    for (const ws of [...site, ...this.ctx.getWebSockets('admin')]) {
      try { ws.send(s); sent++; } catch { /* closing socket */ }
    }
    return sent;
  }

  scheduleViewers() {
    if (this.viewersTimer) return;
    this.viewersTimer = setTimeout(() => {
      this.viewersTimer = null;
      this.pushViewers();
    }, VIEWERS_DEBOUNCE_MS);
  }

  /** The number watching to the watch party and the admin, when it has changed */
  pushViewers() {
    const n = this.watchingCount();
    if (n === this.lastViewers) return;
    this.lastViewers = n;
    this.broadcastWatchers({ type: 'viewers', n, ts: Date.now() });
  }

  async flushReactions() {
    this.reactTimer = null;
    if (this.flushingReactions) return;
    this.flushingReactions = true;
    try {
      while (Object.keys(this.pendingReactions).length) {
        const c = this.pendingReactions;
        this.pendingReactions = {};
        this.broadcastReactions({ type: 'react', c, ts: Date.now() });
        // Running totals per reveal, for the admin
        const state = (await this.ctx.storage.get('state')) || null;
        const broadcastId = state?.id || null;
        const prev = (await this.ctx.storage.get('reactions')) || null;
        const totals = prev && prev.broadcastId === broadcastId ? { ...prev.totals } : {};
        for (const [k, n] of Object.entries(c)) totals[k] = (totals[k] || 0) + n;
        await this.ctx.storage.put('reactions', { broadcastId, totals, updatedAt: new Date().toISOString() });
      }
    } catch { /* storage blip; next reaction retries */ } finally {
      this.flushingReactions = false;
      if (Object.keys(this.pendingReactions).length && !this.reactTimer) {
        this.reactTimer = setTimeout(() => this.flushReactions(), REACT_FLUSH_MS);
      }
    }
  }

  async webSocketError(ws) {
    try { ws.close(1011, 'error'); } catch {}
    this.scheduleViewers();
    this.schedulePresence();
  }

  async alarm() {
    await this.tick('alarm');
    // (counted again each beat: a page gone silent drops out of the number with nothing else happening)
    if (this.watchers().length || this.lastViewers > 0) this.pushViewers();
    await this.pushPresence(true);
    await this.ensureAlarm();
  }

  async issueNonce() {
    const now = Date.now();
    const nonces = (await this.ctx.storage.get('nonces')) || {};
    for (const [k, ts] of Object.entries(nonces)) if (now - ts > NONCE_TTL_MS) delete nonces[k];
    const nonce = crypto.randomUUID();
    nonces[nonce] = now;
    await this.ctx.storage.put('nonces', nonces);
    return nonce;
  }

  async consumeNonce(nonce) {
    if (typeof nonce !== 'string' || nonce.length < 16) return false;
    const nonces = (await this.ctx.storage.get('nonces')) || {};
    const ts = nonces[nonce];
    if (!ts) return false;
    delete nonces[nonce];
    await this.ctx.storage.put('nonces', nonces);
    return Date.now() - ts <= NONCE_TTL_MS;
  }

  /** Ask the site to run due work and return the current public state. */
  async tick(source) {
    const origin = this.env.PAGES_ORIGIN;
    const started = Date.now();
    const result = { ok: false, source, at: new Date(started).toISOString() };
    if (!origin) {
      result.error = 'hub not configured (PAGES_ORIGIN)';
      await this.ctx.storage.put('lastTick', result);
      return result;
    }
    try {
      const nonce = await this.issueNonce();
      const res = await fetch(`${origin}/api/broadcast-hooks`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-hub-nonce': nonce },
        body: JSON.stringify({ type: 'tick', source, clients: this.ctx.getWebSockets().length }),
        signal: AbortSignal.timeout(15000),
      });
      result.status = res.status;
      if (res.ok) {
        const data = await res.json();
        result.ok = true;
        // Kinds of work only ('email', 'kid'), never kid slugs or send counts
        result.work = Array.isArray(data.work) ? [...new Set(data.work.map((w) => String(w).split(':')[0]))].slice(0, 20) : null;
        if (data.state !== undefined) result.changed = await this.setSnapshot(data.state, data.reason || 'tick');
      } else {
        result.error = `hooks returned ${res.status}`;
      }
    } catch (e) {
      result.error = e.message || String(e);
    }
    result.ms = Date.now() - started;
    await this.ctx.storage.put('lastTick', result);
    return result;
  }

  async ensureAlarm(state) {
    const st = state === undefined ? await this.ctx.storage.get('state') : state;
    const interval = pickInterval(st);
    const next = Date.now() + interval;
    const current = await this.ctx.storage.getAlarm();
    // Pull the alarm in if the cadence got faster; never push it out
    if (current == null || current > next) await this.ctx.storage.setAlarm(next);
  }
}

// The Worker's own fetch. It has no public URL (wrangler.toml), and even if
// one is switched on it answers /health only: sockets come through the
// site's /api/live-ws over the binding, and /status is binding only.
export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/health') return Response.json({ ok: true, service: 'soard-live-hub' });
    return new Response('Not found', { status: 404 });
  },
};

// The Office label printer's socket (Zebra Cloud Connect), bound to the site as PRINT_HUB
export { PrintHub } from './print-hub.js';
