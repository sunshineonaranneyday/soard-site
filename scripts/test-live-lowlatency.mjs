/**
 * test-live-lowlatency.mjs — staff's real-time view on a low-latency feed shaped like Stream's, played in Chrome
 * ==============================================================================================================
 * Start a static preview first:   npm run build && npx astro preview --port 4322
 * Then:                            node scripts/test-live-lowlatency.mjs
 *
 * Peter, Dec 4 2026, during Colin's reveal: "the realtime stream seems to be more delayed than i expected", then "i want
 * it to be as real time as possible for /realtime". The real-time view (/live/?realtime) plays Stream's low-latency
 * playlist (live-player.ts LOW_LATENCY). scripts/test-live-player.mjs's fake feed has no parts, so this one fakes
 * Stream's low-latency feed as measured on Colin's that afternoon:
 *   - the input's ?protocol=llhls playlist: 2 s pieces in half-second parts (EXT-X-PART, INDEPENDENT on a piece's
 *     first), PART-HOLD-BACK=1.5, CAN-BLOCK-RELOAD (a reload asking for a part not there yet waits for it), a preload
 *     hint, EXT-X-PROGRAM-DATE-TIME, the last 10 pieces; each part there LL_LAG_S (0.7 s) after the phone filmed its end
 *   - the recording's DVR playlist (?dvrEnabled=true): whole pieces from its first, each DVR_LAG_S (5.3 s) after
 *   - the phone stopping freezes both; Stream closing the recording: the input answers 204, the DVR playlist ends
 * The picture is tests/fixtures/live-ll/ll.mp4 (16 s, 144x256, 30 fps, a key frame every 2 s, AAC; fragmented every
 * 0.5 s), its fragments served as the parts and looped with their times moved on, as one unbroken recording:
 *   ffmpeg -f lavfi -i testsrc2=size=144x256:rate=30 -f lavfi -i sine=frequency=440:sample_rate=48000 -t 16 \
 *     -c:v libx264 -profile:v baseline -pix_fmt yuv420p -g 60 -keyint_min 60 -sc_threshold 0 -b:v 70k -maxrate 90k \
 *     -bufsize 90k -c:a aac -b:a 32k -ac 1 -movflags +frag_keyframe+empty_moov+default_base_moof -frag_duration 500000 ll.mp4
 * Measured: how long after the phone filmed a moment the page shows it (the sim's own clock), how far behind the newest
 * part, stalls and speed; a drop of the phone's signal (Reconnecting, then on from the held frame, nothing twice); a
 * viewer's slow connection; From the start (the recording's DVR playlist) and Back to live (low latency again); the
 * end ("That's the reveal!"). Exits non-zero on any failure or console error.
 */
import puppeteer from 'puppeteer';
import { mkdirSync, readFileSync } from 'node:fs';

const BASE = process.env.BASE || 'http://localhost:4322';
const OUT = new URL('../test-results/live-lowlatency/', import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const CODE = 'test';
const INPUT = 'llin';
const REC = 'ab12'.repeat(8); // 32 hex characters, like Stream's
const LL_LAG_S = 0.7;
const DVR_LAG_S = 5.3;
const PARTS_PER_PIECE = 4;
const WINDOW = 10;
const failures = [];
const ok = (cond, msg) => { if (!cond) failures.push(msg); console.log(`${cond ? '  ✓' : '  ✗'} ${msg}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : null; };

// ── The fixture: init (ftyp + moov) and its 0.5 s fragments, by track ──
const MP4 = readFileSync(new URL('../tests/fixtures/live-ll/ll.mp4', import.meta.url));
const boxes = (b, start, end) => { const r = []; for (let o = start; o < end;) { const size = b.readUInt32BE(o); r.push({ type: b.toString('latin1', o + 4, o + 8), start: o, size }); o += size; } return r; };
const top = boxes(MP4, 0, MP4.length);
const moov = top.find((x) => x.type === 'moov');
const INIT = MP4.subarray(0, moov.start + moov.size);
const tracks = {}; // id → { scale, video, defaultDur }
for (const trak of boxes(MP4, moov.start + 8, moov.start + moov.size).filter((x) => x.type === 'trak')) {
  const inner = boxes(MP4, trak.start + 8, trak.start + trak.size);
  const tkhd = inner.find((x) => x.type === 'tkhd');
  const id = MP4.readUInt32BE(tkhd.start + 12 + (MP4[tkhd.start + 8] ? 16 : 8));
  const mdia = boxes(MP4, inner.find((x) => x.type === 'mdia').start + 8, inner.find((x) => x.type === 'mdia').start + inner.find((x) => x.type === 'mdia').size);
  const mdhd = mdia.find((x) => x.type === 'mdhd');
  const hdlr = mdia.find((x) => x.type === 'hdlr');
  tracks[id] = { scale: MP4.readUInt32BE(mdhd.start + 12 + (MP4[mdhd.start + 8] ? 16 : 8)), video: MP4.toString('latin1', hdlr.start + 16, hdlr.start + 20) === 'vide', defaultDur: 0 };
}
const mvex = boxes(MP4, moov.start + 8, moov.start + moov.size).find((x) => x.type === 'mvex');
for (const trex of boxes(MP4, mvex.start + 8, mvex.start + mvex.size).filter((x) => x.type === 'trex')) tracks[MP4.readUInt32BE(trex.start + 12)].defaultDur = MP4.readUInt32BE(trex.start + 20);
const frags = []; // { start, end, key, t: { id: { tfdtAt, dt, dur } } }
for (let i = 0; i < top.length; i++) {
  if (top[i].type !== 'moof') continue;
  const moof = top[i]; const mdat = top[i + 1];
  const f = { start: moof.start, end: mdat.start + mdat.size, key: false, t: {} };
  for (const traf of boxes(MP4, moof.start + 8, moof.start + moof.size).filter((x) => x.type === 'traf')) {
    const ib = boxes(MP4, traf.start + 8, traf.start + traf.size);
    const tfhd = ib.find((x) => x.type === 'tfhd'); const tfdt = ib.find((x) => x.type === 'tfdt'); const trun = ib.find((x) => x.type === 'trun');
    const id = MP4.readUInt32BE(tfhd.start + 12);
    const hf = MP4.readUIntBE(tfhd.start + 9, 3);
    let o = tfhd.start + 16; if (hf & 1) o += 8; if (hf & 2) o += 4;
    const defDur = hf & 8 ? MP4.readUInt32BE(o) : tracks[id].defaultDur;
    const v1 = MP4[tfdt.start + 8] === 1;
    const dt = v1 ? Number(MP4.readBigUInt64BE(tfdt.start + 12)) : MP4.readUInt32BE(tfdt.start + 12);
    const rf = MP4.readUIntBE(trun.start + 9, 3); const n = MP4.readUInt32BE(trun.start + 12);
    let p = trun.start + 16; if (rf & 1) p += 4;
    let firstFlags = null; if (rf & 4) { firstFlags = MP4.readUInt32BE(p); p += 4; }
    let dur = 0;
    for (let s = 0; s < n; s++) {
      if (rf & 0x100) { dur += MP4.readUInt32BE(p); p += 4; } else dur += defDur;
      if (rf & 0x200) p += 4; if (rf & 0x400) p += 4; if (rf & 0x800) p += 4;
    }
    if (tracks[id].video && firstFlags != null && !((firstFlags >> 16) & 1)) f.key = true; // (sample_is_non_sync_sample clear)
    f.t[id] = { tfdtAt: tfdt.start - moof.start, v1, dt, dur };
  }
  frags.push(f);
}
const VID = Object.keys(tracks).find((id) => tracks[id].video);
const LOOP = {}; // ticks per pass of the fixture, by track
for (const id of Object.keys(tracks)) { const last = frags.at(-1).t[id]; LOOP[id] = last.dt + last.dur; }
const LOOP_S = LOOP[VID] / tracks[VID].scale;
const F = frags.length;
if (F % PARTS_PER_PIECE || frags.some((f, i) => f.key !== (i % PARTS_PER_PIECE === 0))) throw new Error('fixture: a key frame every 4 fragments expected');
/** Part g of the recording: the fixture's fragment g % F, its times moved on by its passes */
function partBytes(g) {
  const f = frags[g % F]; const pass = Math.floor(g / F);
  const b = Buffer.from(MP4.subarray(f.start, f.end));
  for (const [id, t] of Object.entries(f.t)) {
    const dt = BigInt(t.dt) + BigInt(pass) * BigInt(LOOP[id]);
    if (t.v1) b.writeBigUInt64BE(dt, t.tfdtAt + 12); else b.writeUInt32BE(Number(dt), t.tfdtAt + 12);
  }
  b.writeUInt32BE(g + 1, 8 + 8 + 4); // (mfhd's sequence number)
  return b;
}
const partStart = (g) => Math.floor(g / F) * LOOP_S + frags[g % F].t[VID].dt / tracks[VID].scale;
const partDur = (g) => frags[g % F].t[VID].dur / tracks[VID].scale;
const partEnd = (g) => partStart(g) + partDur(g);

// ── The phone and Stream ──
// media seconds the phone has filmed; stops (the phone's signal gone) freeze it, and its wall clock moves on without it
const phone = { t0: 0, on: false, pausedMs: 0, stoppedAt: 0, closed: false, stops: [] };
const filmed = () => (phone.on ? (Date.now() - phone.t0 - phone.pausedMs) / 1000 : (phone.stoppedAt - phone.t0 - phone.pausedMs) / 1000);
/** When the phone filmed media second m (wall clock, ms) */
const filmedAt = (m) => phone.t0 + m * 1000 + phone.stops.filter((s) => s.at <= m).reduce((a, s) => a + s.ms, 0);
const startPhone = () => { phone.t0 = Date.now(); phone.on = true; phone.pausedMs = 0; phone.closed = false; phone.stops = []; };
const phoneOff = () => { if (!phone.on) return; phone.on = false; phone.stoppedAt = Date.now(); };
const phoneOn = () => { if (phone.on) return; const ms = Date.now() - phone.stoppedAt; phone.stops.push({ at: filmed(), ms }); phone.pausedMs += ms; phone.on = true; };
const closeRecording = () => { phoneOff(); phone.closed = true; };
/** Parts in the low-latency playlist now: each LL_LAG_S after the phone filmed its end */
function partsThere(lag = LL_LAG_S) {
  if (!phone.t0) return 0;
  // (a stopped phone's last parts come once their lag has passed, as the phone's own)
  const reach = phone.on ? filmed() - lag : Math.min(filmed(), (phone.stoppedAt - phone.t0 - phone.pausedMs) / 1000 + (Date.now() - phone.stoppedAt) / 1000 - lag);
  let g = 0; while (partEnd(g) <= reach + 1e-6) g++;
  return g;
}
const piecesThere = (lag) => Math.floor(partsThere(lag) / PARTS_PER_PIECE);
const net = { partDelayMs: 0 }; // the viewer's slow connection: every part answered this much later
// (firstWindow: page → the media second its player's first low-latency window started at, since its last start)
const reads = { ll: 0, llPages: new Set(), firstWindow: new Map(), fresh: new Set() };

const pdt = (m) => new Date(filmedAt(m)).toISOString();
const uri = (n, k) => `../../${REC}/video/1280/seg_${n}_${k == null ? 'part_all' : `part_${k}`}.mp4`;
function llPlaylist() {
  const parts = partsThere();
  const full = Math.floor(parts / PARTS_PER_PIECE);
  const first = Math.max(0, full - WINDOW);
  let s = `#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-MEDIA-SEQUENCE:${first}\n#EXT-X-TARGETDURATION:3\n#EXT-X-MAP:URI="../../${REC}/video/1280/ll-init.mp4"\n#EXT-X-INDEPENDENT-SEGMENTS\n#EXT-X-PART-INF:PART-TARGET=0.5\n#EXT-X-SERVER-CONTROL:PART-HOLD-BACK=1.5,CAN-BLOCK-RELOAD=YES\n`;
  for (let n = first; n < full; n++) {
    s += `#EXT-X-PROGRAM-DATE-TIME:${pdt(partStart(n * PARTS_PER_PIECE))}\n`;
    if (n >= full - 3) for (let k = 0; k < PARTS_PER_PIECE; k++) s += `#EXT-X-PART:DURATION=${partDur(n * PARTS_PER_PIECE + k).toFixed(3)},URI="${uri(n, k)}"${k === 0 ? ',INDEPENDENT=YES' : ''}\n`;
    let d = 0; for (let k = 0; k < PARTS_PER_PIECE; k++) d += partDur(n * PARTS_PER_PIECE + k);
    s += `#EXTINF:${d.toFixed(3)},\n${uri(n)}\n`;
  }
  const open = parts - full * PARTS_PER_PIECE;
  if (open) s += `#EXT-X-PROGRAM-DATE-TIME:${pdt(partStart(full * PARTS_PER_PIECE))}\n`;
  for (let k = 0; k < open; k++) s += `#EXT-X-PART:DURATION=${partDur(full * PARTS_PER_PIECE + k).toFixed(3)},URI="${uri(full, k)}"${k === 0 ? ',INDEPENDENT=YES' : ''}\n`;
  s += `#EXT-X-PRELOAD-HINT:TYPE=PART,URI="${uri(full, open)}"\n`;
  return { text: s, first };
}
function wholePlaylist({ dvr }) {
  const full = piecesThere(DVR_LAG_S);
  const first = dvr ? 0 : Math.max(0, full - WINDOW);
  let s = `#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-MEDIA-SEQUENCE:${first}\n#EXT-X-TARGETDURATION:3\n#EXT-X-MAP:URI="../../${REC}/video/1280/init.mp4"\n#EXT-X-INDEPENDENT-SEGMENTS\n`;
  for (let n = first; n < full; n++) {
    let d = 0; for (let k = 0; k < PARTS_PER_PIECE; k++) d += partDur(n * PARTS_PER_PIECE + k);
    s += `#EXTINF:${d.toFixed(3)},\n../../${REC}/video/1280/seg_${n}.mp4\n`;
  }
  if (dvr && phone.closed && piecesThere(0) === full) s += '#EXT-X-ENDLIST\n';
  return s;
}
const master = (variant) => `#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-INDEPENDENT-SEGMENTS\n#EXT-X-STREAM-INF:RESOLUTION=144x256,CODECS="avc1.42c00c,mp4a.40.2",BANDWIDTH=200000,FRAME-RATE=30.000\n${variant}\n`;
/** Waits (polling) until `ready()`, at most `ms` */
async function until(ready, ms) { const end = Date.now() + ms; while (!ready() && Date.now() < end) await sleep(40); return ready(); }

const base = {
  id: 'live-ll', kidSlug: null, kidName: 'Axel', title: 'Live room reveal', message: null, image: null,
  url: `${BASE}/live/`, liveUrl: `${BASE}/live/`, facebookUrl: null, youtubeUrl: null, instagramUrl: null,
  source: 'stream', updatedAt: new Date().toISOString(), scheduledAt: null, liveAt: new Date().toISOString(), endedAt: null, replayUntil: null, orientation: 'portrait',
  live: false, upcoming: false, replay: false,
};
const STATES = {
  live: { ...base, phase: 'live', live: true, player: { kind: 'live', uid: INPUT, customerCode: CODE } },
  replay: { ...base, phase: 'replay', replay: true, endedAt: new Date().toISOString(), player: null },
};
let state = STATES.live;

async function mock(page) {
  await page.setRequestInterception(true);
  page.on('request', async (req) => {
    const url = new URL(req.url());
    const cors = { 'access-control-allow-origin': '*', 'cache-control': 'no-cache, no-store' };
    const send = (status, body = '', type = 'application/vnd.apple.mpegurl') => req.respond({ status, contentType: type, headers: cors, body }).catch(() => {});
    if (url.hostname === `customer-${CODE}.cloudflarestream.com`) {
      const path = url.pathname;
      const name = path.split('/').pop();
      if (path.includes('/thumbnails/')) return send(404);
      if (path.startsWith(`/${INPUT}/manifest/`)) {
        if (!phone.t0 || phone.closed) return send(204);
        const ll = url.searchParams.get('protocol') === 'llhls';
        if (name === 'video.m3u8') {
          // (hls.js's own reads, XHR: the player's looks at the feed are fetches)
          if (ll) { reads.ll++; reads.llPages.add(page); if (req.resourceType() === 'xhr') reads.fresh.add(page); }
          return send(200, master(ll ? 'stream_ll.m3u8?protocol=llhls&blockReload=true' : 'stream_plain.m3u8'));
        }
        if (name === 'stream_plain.m3u8') return send(200, wholePlaylist({ dvr: false }));
        // Blocking reload: a reload asking for a part (or piece) not there yet waits for it, up to 3 target durations
        const msn = url.searchParams.get('_HLS_msn'); const part = url.searchParams.get('_HLS_part');
        if (msn != null) {
          const want = Number(msn) * PARTS_PER_PIECE + (part != null ? Number(part) + 1 : PARTS_PER_PIECE);
          await until(() => partsThere() >= want || phone.closed, 9000);
          if (phone.closed) return send(204);
        }
        const pl = llPlaylist();
        if (reads.fresh.has(page) && req.resourceType() === 'xhr') { reads.fresh.delete(page); reads.firstWindow.set(page, partStart(pl.first * PARTS_PER_PIECE)); }
        return send(200, pl.text);
      }
      if (path.startsWith(`/${REC}/manifest/`)) {
        if (name === 'video.m3u8') return send(200, master('stream_dvr.m3u8?dvrEnabled=true'));
        return send(200, wholePlaylist({ dvr: true }));
      }
      if (path.startsWith(`/${REC}/video/`)) {
        if (name === 'init.mp4' || name === 'll-init.mp4') return send(200, INIT, 'video/mp4');
        const m = /^seg_(\d+)(?:_part_(\d+|all))?\.mp4$/.exec(name);
        if (!m) return send(404);
        const n = Number(m[1]);
        const all = m[2] == null || m[2] === 'all';
        const last = all ? (n + 1) * PARTS_PER_PIECE : n * PARTS_PER_PIECE + Number(m[2]) + 1;
        // (a part asked for before it's there, the preload hint: answered once it is, as Stream does)
        if (!(await until(() => partsThere() >= last, 8000))) return send(404);
        if (net.partDelayMs) await sleep(net.partDelayMs);
        const from = all ? n * PARTS_PER_PIECE : last - 1;
        return send(200, Buffer.concat(Array.from({ length: last - from }, (_, i) => partBytes(from + i))), 'video/mp4');
      }
      return send(404);
    }
    const json = (obj, status = 200) => req.respond({ status, contentType: 'application/json', headers: cors, body: JSON.stringify(obj) }).catch(() => {});
    if (url.pathname === '/api/broadcast') return json({ state, reminders: { enabled: false, email: false, sms: false, push: false, pushKey: null }, messages: { enabled: true }, timezone: 'America/New_York', hub: true });
    if (url.pathname === '/api/live-messages' && req.method() === 'GET') return json({ ok: true, open: true, enabled: true, broadcastId: state.id, messages: [] });
    if (url.pathname === '/api/live-replay') return json({ ok: false });
    if (url.pathname === '/api/reveal-design') return json({ open: false });
    if (url.pathname === '/api/live-ws' || url.hostname.endsWith('cloudflareinsights.com') || url.hostname === 'imagedelivery.net' || url.pathname.startsWith('/cdn-cgi/imagedelivery/')) return req.abort().catch(() => {});
    if (url.pathname === '/api/broadcast-event') return req.respond({ status: 204, body: '' }).catch(() => {});
    req.continue().catch(() => {});
  });
}

const browser = await puppeteer.launch({ headless: 'new', args: ['--autoplay-policy=no-user-gesture-required', '--disable-audio-output'] });
const errors = [];
try {
  const page = await browser.newPage();
  page.on('console', (m) => { if (m.type() === 'error' && !/WebSocket|Failed to load resource|cloudflareinsights\.com/.test(m.text())) errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await mock(page);
  await page.setViewport({ width: 1424, height: 830 });
  const pstatus = () => page.evaluate(() => document.querySelector('[data-stage]')?.dataset.pstatus);
  const waitFor = (want, ms = 20000) => page.waitForFunction((w) => w.includes(document.querySelector('[data-stage]')?.dataset.pstatus), { timeout: ms }, want).then(() => true).catch(() => false);
  const shown = (k) => page.evaluate((x) => { const e = document.querySelector(`[data-s="${x}"]`); return !!e && !e.closest('[hidden]') && e.getBoundingClientRect().width > 0; }, k);
  // What's on screen: the video's place, and the newest second the player knows (hls.js's live seekable end)
  const look = () => page.evaluate(() => {
    const v = document.querySelector('.stage__player video'); const s = v?.seekable;
    return v ? { t: v.currentTime, end: s && s.length ? s.end(s.length - 1) : null, rate: v.playbackRate, paused: v.paused, waits: window.__waits || 0, gen: window.__gen || 0 } : null;
  });
  const watchFrames = () => page.evaluate(() => {
    const v = document.querySelector('.stage__player video'); const w = window;
    w.__frames = []; w.__gen = 0; w.__waits = 0;
    v.addEventListener('emptied', () => { w.__gen++; });
    v.addEventListener('waiting', () => { w.__waits++; });
    const each = (_now, md) => { w.__frames.push([w.__gen, md.mediaTime]); v.requestVideoFrameCallback(each); };
    v.requestVideoFrameCallback(each);
  });
  const framesAgain = () => page.evaluate(() => {
    const best = new Map(); let n = 0;
    for (const [gen, t] of window.__frames) { const top = best.get(gen) ?? -1; if (t < top - 0.5) n++; if (t > top) best.set(gen, t); }
    return n;
  });
  /** Samples for `ms`: how long after the phone filmed it the page shows each moment (the sim's clock), and behind the newest part known */
  async function sample(ms, label) {
    const lag = []; const known = []; let rates = new Set(); let paused = 0;
    const m0 = reads.firstWindow.get(page) ?? 0;
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const l = await look();
      if (l && l.end != null && !l.paused) {
        known.push(l.end - l.t);
        // (hls.js puts the first window's first piece at 0 on its timeline: m0 is that piece's media second)
        lag.push(filmed() - (l.t + m0));
        rates.add(l.rate);
      } else paused++;
      await sleep(250);
    }
    const r = { lag: median(lag), lagMax: lag.length ? Math.max(...lag) : null, known: median(known), rates: [...rates].sort(), paused };
    console.log(`    ${label}: shows the phone's moment ${r.lag?.toFixed(2)} s later (most ${r.lagMax?.toFixed(2)}), ${r.known?.toFixed(2)} s behind the newest part, speeds ${r.rates.join('/')}${paused ? `, ${paused} looks not playing` : ''}`);
    return r;
  }

  console.log('\n▶ staff\'s real-time view on a low-latency feed like Stream\'s');
  startPhone();
  await sleep(3000); // (the crew filming a moment before anyone opens it)
  const opened = Date.now();
  await page.goto(`${BASE}/live/?realtime`, { waitUntil: 'domcontentloaded' });
  const playing = await waitFor(['playing'], 30000);
  ok(playing && reads.ll > 0, `plays the input's low-latency playlist, its first picture ${((Date.now() - opened) / 1000).toFixed(1)} s after the page opened`);
  await watchFrames();
  await sleep(4000);
  // (the mapping onto the sim's clock holds: the newest second the player knows is the newest part there, give or take a part)
  {
    const l = await look(); const m0 = reads.firstWindow.get(page) ?? 0;
    const there = partEnd(partsThere() - 1);
    ok(l?.end != null && Math.abs(l.end + m0 - there) < 1.1, `the player's newest second is the playlist's newest part (${(l.end + m0).toFixed(2)} of ${there.toFixed(2)} s)`);
  }
  const steady = await sample(30000, 'steady, 30 s');
  let l = await look();
  ok(steady.lag != null && steady.lag >= 0.5 && steady.lag <= 3.2 && steady.lagMax <= 4.5 && l.waits <= 1, `a few seconds after the phone: ${steady.lag?.toFixed(2)} s (at most ${steady.lagMax?.toFixed(2)}), ${steady.known?.toFixed(2)} s behind the newest part, ${l.waits} stall(s) since the start`);
  await page.screenshot({ path: `${OUT}realtime.png` });

  // The phone's signal drops for 6 s: Reconnecting soon, then on from the held frame, nothing twice, caught up again
  const waitsBefore = (await look()).waits;
  phoneOff();
  const dropped = Date.now();
  const reconnecting = await waitFor(['reconnecting'], 10000);
  ok(reconnecting, `the phone's signal gone: Reconnecting ${((Date.now() - dropped) / 1000).toFixed(1)} s later`);
  await sleep(Math.max(0, 6000 - (Date.now() - dropped)));
  phoneOn();
  const back = Date.now();
  const again = await waitFor(['playing'], 10000);
  ok(again, `the phone back: playing again ${((Date.now() - back) / 1000).toFixed(1)} s later`);
  await sleep(2000);
  const after = await sample(15000, 'after the drop, 15 s');
  ok(after.lag != null && after.lag >= 0.5 && after.lag <= 3.5 && (await framesAgain()) === 0, `on from the held frame, nothing shown twice, back to ${after.lag?.toFixed(2)} s behind the phone (frames again: ${await framesAgain()})`);

  // A viewer's slow connection: every part 1.2 s late for 15 s. It stalls (hls.js then keeps a second more behind each
  // time), and once the connection has been good LOW_LATENCY.settleMs (20 s), back to Stream's PART-HOLD-BACK
  net.partDelayMs = 1200;
  const slow = await sample(15000, 'slow connection, 15 s');
  net.partDelayMs = 0;
  const good = await sample(15000, 'connection good again, first 15 s');
  await sleep(30000);
  const recovered = await sample(15000, 'connection good again 45 s, 15 s');
  l = await look();
  ok(recovered.lag != null && recovered.lag >= 0.5 && recovered.lag <= 3.5 && (await framesAgain()) === 0, `a slow connection (${slow.lag?.toFixed(2)} s), ${good.lag?.toFixed(2)} s right after, then back to ${recovered.lag?.toFixed(2)} s behind the phone, nothing twice, ${l.waits - waitsBefore} stall(s) since the drop`);

  // From the start: the recording's DVR playlist from its first second; Back to live: the low-latency playlist again
  let offered = false;
  for (let i = 0; i < 40 && !(offered = await shown('from-start')); i++) await sleep(1000);
  ok(offered, 'From the start is offered, as on everyone\'s page');
  if (offered) {
    const llBefore = reads.ll;
    await page.click('[data-s="from-start"]');
    const went = await waitFor(['playing'], 15000);
    await sleep(2500);
    const s = await page.evaluate(() => ({ t: document.querySelector('.stage__player video').currentTime, behind: document.querySelector('[data-s="behind"]')?.textContent || '' }));
    const note = await page.evaluate(() => { const n = document.querySelector('[data-s="note"]'); return n && !n.hidden ? document.querySelector('[data-s="note-title"]')?.textContent : ''; });
    ok(went && s.t < 8 && (await shown('to-live')) && /\d:\d\d behind/.test(s.behind), `From the start: the recording from its first second (${s.t.toFixed(1)} s), Back to live with "${s.behind}"${note ? `, note "${note}"` : ''}`);
    await page.click('[data-s="to-live"]');
    const live = await waitFor(['playing'], 15000);
    await sleep(5000);
    const r = await sample(10000, 'Back to live, 10 s');
    ok(live && reads.ll > llBefore && r.lag != null && r.lag <= 3.5 && !(await shown('to-live')), `Back to live: the low-latency playlist again, ${r.lag?.toFixed(2)} s behind the phone`);
  }

  // The reveal over: the phone stops, Stream closes the recording: "That's the reveal!" a few seconds later
  state = STATES.replay;
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await sleep(1500);
  closeRecording();
  const closedAt = Date.now();
  let ended = false;
  for (let i = 0; i < 60 && !(ended = await page.evaluate(() => !document.querySelector('[data-s="end"]').hidden)); i++) await sleep(500);
  ok(ended && (Date.now() - closedAt) / 1000 < 20, `Stream closed the recording: "That's the reveal!" ${((Date.now() - closedAt) / 1000).toFixed(1)} s later`);
  await page.screenshot({ path: `${OUT}end.png` });
  ok(errors.length === 0, `no console errors${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`);
} finally {
  await browser.close();
}
console.log(failures.length ? `\n${failures.length} failed` : '\nall checks passed');
process.exit(failures.length ? 1 : 0);
