/**
 * PrintHub: SOARD's label printer at the Office, held open over Zebra's Cloud Connect (Weblink)
 * ==============================================================================================
 * The Zebra ZD421 opens a WebSocket to the site (/api/printer-ws/, which checks its
 * password and hands the socket here over the PRINT_HUB binding) and keeps it open.
 * Zebra's protocol (application note "Creating a Weblink endpoint"):
 *   - every frame is binary (a text frame makes the printer hang up);
 *   - the first socket is the main channel ("v1.weblink.zebra.com"): the printer
 *     says {"discovery_b64": …}; the hub answers {"open":"v1.raw.zebra.com"} and
 *     asks for every alert {"configure_alert":"ALL MESSAGES,SDK,Y,Y,,,N"};
 *   - the printer then opens a second socket, the raw channel, and says
 *     {"unique_id", "channel_name":"v1.raw.zebra.com", "channel_id"} on it; ZPL sent on it prints.
 *     That first message is what names it: the ZD421 asks for "v1.weblink.zebra.com" in the
 *     handshake of every socket it opens, the raw one too (seen on the Office's, firmware
 *     V93.21.49Z, Dec 7 2026), so a socket's channel is kept in its attachment, never its tag;
 *   - alerts on the main channel: {"alert":{"condition_id":"HEAD OPEN","condition_state":"SET"|"CLEAR"}}.
 * While the main channel is up and no raw channel is, the hub asks again for one, at most once a minute (alarm).
 * The site asks POST /print { labels: [zpl] } → { sent, online, problems } and GET /status.
 * Sockets hibernate between labels; the printer's pings are answered without waking the object.
 */

import { DurableObject } from 'cloudflare:workers';

const PROTOCOLS = ['v1.weblink.zebra.com', 'v1.raw.zebra.com', 'v1.config.zebra.com'];
const [MAIN, RAW] = PROTOCOLS;
const enc = new TextEncoder();
const dec = new TextDecoder();
const bin = (obj) => enc.encode(JSON.stringify(obj));
// The conditions that stop a label, in plain words
const PROBLEMS = {
  'PAPER OUT': 'Out of labels', 'MEDIA OUT': 'Out of labels', 'RIBBON OUT': 'Out of ribbon', 'HEAD OPEN': 'The lid is open',
  'PRINTER PAUSED': 'Paused', 'HEAD TOO HOT': 'Too hot', 'HEAD COLD': 'Warming up', 'MEDIA LOW': 'Labels running low', 'RIBBON LOW': 'Ribbon running low',
};
const QUEUE_MAX = 60;
// Labels wait this long for the printer to come back (the page says they print when it's back on)
const QUEUE_MS = 2 * 60 * 60 * 1000;
const fresh = (queue) => (queue || []).filter((q) => Date.now() - q.at < QUEUE_MS);
// The main channel up and no raw channel: the hub asks the printer for one this often
const REOPEN_MS = 60 * 1000;
const OPEN = 1;
const channelOf = (ws) => ws.deserializeAttachment()?.channel || MAIN;

export class PrintHub extends DurableObject {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/printer') return this.connect(request);
    if (url.pathname === '/print' && request.method === 'POST') return Response.json(await this.print(await request.json().catch(() => ({}))));
    if (url.pathname === '/status') return Response.json(await this.status());
    return new Response('Not found', { status: 404 });
  }

  /** The printer's socket: the channel it asks for, echoed back (Zebra requires it). Its first message may name it otherwise */
  connect(request) {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return new Response('Expected a WebSocket', { status: 426 });
    const asked = String(request.headers.get('Sec-WebSocket-Protocol') || '').split(',').map((s) => s.trim());
    const channel = PROTOCOLS.find((p) => asked.includes(p)) || MAIN;
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server, [channel]);
    server.serializeAttachment({ channel, at: Date.now() });
    this.ctx.storage.put('seenAt', Date.now());
    return new Response(null, { status: 101, webSocket: client, headers: { 'Sec-WebSocket-Protocol': channel, 'Content-Length': '0' } });
  }

  async webSocketMessage(ws, message) {
    const att = ws.deserializeAttachment() || { channel: MAIN, at: Date.now() };
    let msg = null;
    try { msg = JSON.parse(typeof message === 'string' ? message : dec.decode(message)); } catch { /* status replies on the raw channel aren't JSON */ }
    await this.ctx.storage.put('seenAt', Date.now());
    // A new channel says what it is in its first message
    if (msg?.channel_name === RAW) {
      ws.serializeAttachment({ ...att, channel: RAW, at: Date.now(), id: msg.unique_id || null });
      await this.ctx.storage.put('rawAt', Date.now());
      // The printer's new raw channel replaces any old one (after a power cut the old socket can linger, dead)
      for (const old of this.sockets(RAW)) {
        if (old !== ws) { try { old.close(1000, 'replaced'); } catch { /* already gone */ } }
      }
      // Labels that waited for the printer go now, oldest first
      const queue = fresh(await this.ctx.storage.get('queue'));
      for (const q of queue) ws.send(enc.encode(q.zpl));
      await this.ctx.storage.put('queue', []);
      return;
    }
    if (PROTOCOLS.includes(msg?.channel_name) && msg.channel_name !== att.channel) {
      ws.serializeAttachment({ ...att, channel: msg.channel_name });
      return;
    }
    if (att.channel !== MAIN) return;
    if (msg?.discovery_b64 !== undefined) {
      ws.serializeAttachment({ ...att, discoveredAt: Date.now() });
      ws.send(bin({ open: RAW }));
      ws.send(bin({ configure_alert: 'ALL MESSAGES,SDK,Y,Y,,,N' }));
      await this.ctx.storage.put('printer', { discoveredAt: Date.now() });
      await this.ctx.storage.put('openAt', Date.now());
      await this.ctx.storage.setAlarm(Date.now() + REOPEN_MS);
    }
    const a = msg?.alert;
    if (a?.condition_id) {
      const problems = (await this.ctx.storage.get('problems')) || {};
      const words = PROBLEMS[String(a.condition_id).toUpperCase()];
      if (words) {
        if (String(a.condition_state).toUpperCase() === 'CLEAR') delete problems[a.condition_id];
        else problems[a.condition_id] = { words, at: Date.now() };
        await this.ctx.storage.put('problems', problems);
      }
      if (String(a.condition_id).toUpperCase() === 'PQ JOB COMPLETED') await this.ctx.storage.put('printedAt', Date.now());
    }
  }

  async webSocketClose(ws, code, reason) {
    const { channel } = ws.deserializeAttachment() || {};
    const closes = (await this.ctx.storage.get('closes')) || {};
    closes[channel === RAW ? 'raw' : channel === MAIN ? 'main' : 'other'] = { code, reason: String(reason || '').slice(0, 120), at: Date.now() };
    await this.ctx.storage.put('closes', closes);
    try { ws.close(code === 1005 ? 1000 : code, 'bye'); } catch { /* already closed */ }
    // The raw channel dropped and the main one is still up: ask for it again
    if (channel === RAW) await this.reopen();
  }

  async webSocketError(ws, error) {
    const { channel } = ws.deserializeAttachment() || {};
    await this.ctx.storage.put('lastError', { channel: channel || null, message: String(error?.message || error || '').slice(0, 120), at: Date.now() });
    /* the printer reconnects on its own after its retry interval */
  }

  async alarm() {
    await this.reopen();
  }

  /** The open sockets on a channel (by what each socket said it is), newest first */
  sockets(channel) {
    return this.ctx.getWebSockets()
      .filter((ws) => ws.readyState === OPEN && channelOf(ws) === channel)
      .sort((a, b) => (b.deserializeAttachment()?.at || 0) - (a.deserializeAttachment()?.at || 0));
  }

  /** The newest open raw channel (the one the printer opened last) */
  raw() {
    return this.sockets(RAW)[0] || null;
  }

  /** The main channel: the newest socket that sent discovery (a socket not named yet may be a raw channel opening) */
  main() {
    const mains = this.sockets(MAIN);
    return mains.find((ws) => ws.deserializeAttachment()?.discoveredAt) || mains[0] || null;
  }

  /** The main channel up and no raw channel: ask the printer to open one (at most once a minute), and look again in a minute */
  async reopen() {
    const main = this.main();
    if (!main || this.raw()) return false;
    const last = (await this.ctx.storage.get('openAt')) || 0;
    let asked = false;
    if (Date.now() - last >= REOPEN_MS - 1000) {
      try {
        main.send(bin({ open: RAW }));
        await this.ctx.storage.put('openAt', Date.now());
        asked = true;
      } catch { /* the main channel is going; the printer reconnects on its own */ }
    }
    await this.ctx.storage.setAlarm(Math.max(Date.now(), last) + REOPEN_MS);
    return asked;
  }

  /** Print labels now, or keep them for the moment the printer is back (up to two hours) */
  async print({ labels = [] } = {}) {
    const zpls = labels.map(String).filter((z) => z.startsWith('^XA')).slice(0, 40);
    const problems = Object.values((await this.ctx.storage.get('problems')) || {}).map((p) => p.words);
    const ws = this.raw();
    if (ws) {
      for (const z of zpls) ws.send(enc.encode(z));
      return { sent: zpls.length, online: true, problems };
    }
    const queue = fresh(await this.ctx.storage.get('queue'));
    queue.push(...zpls.map((zpl) => ({ zpl, at: Date.now() })));
    await this.ctx.storage.put('queue', queue.slice(-QUEUE_MAX));
    await this.reopen();
    return { sent: 0, queued: zpls.length, online: false, problems };
  }

  async status() {
    const keys = ['seenAt', 'printedAt', 'problems', 'queue', 'rawAt', 'openAt', 'closes', 'lastError'];
    const [seenAt, printedAt, problems, queue, rawAt, openAt, closes, lastError] = await Promise.all(keys.map((k) => this.ctx.storage.get(k)));
    return {
      online: Boolean(this.raw()), main: Boolean(this.main()), seenAt: seenAt || null, printedAt: printedAt || null,
      problems: Object.values(problems || {}).map((p) => p.words), waiting: fresh(queue).length,
      // What's connected, for the admin's printer card: sockets on each channel, and how each channel last closed
      sockets: { main: this.sockets(MAIN).length, raw: this.sockets(RAW).length, open: this.ctx.getWebSockets().filter((ws) => ws.readyState === OPEN).length },
      rawAt: rawAt || null, openAt: openAt || null, closes: closes || {}, lastError: lastError || null,
    };
  }
}
