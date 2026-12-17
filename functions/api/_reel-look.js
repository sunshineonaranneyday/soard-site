/**
 * How a reveal's clips look on Instagram, Facebook and YouTube
 * ============================================================
 * Peter, Dec 4 2026, after Colin's reveal: "when posting the reveals and shorts, reels, etc on YT, FB, insta,
 * are you putting best in class thumbs ... so that a user has context to what they are watching???", then "is
 * this your absolute best work now??!?!!". Until then Facebook's Reel had no cover (its first frame: a closed
 * door), Instagram's a bare frame, YouTube the website's link card, and nothing on the video said who or what.
 *
 * Every picture here is a page of HTML drawn by a real browser at its exact size: Cloudflare's Browser Rendering
 * on the site (covers, YouTube thumbnails; functions/api/_reel-render.js), Chrome on GitHub's runner for the
 * words on the video (scripts/reel-render.mjs), and puppeteer on a Mac for previews. One look, the YouTube
 * channel's own (docs/youtube-api.md → Thumbnails: a yellow label, the kid's first name big in white, the room in
 * yellow capitals, the circle logo), so the Instagram grid, the Shorts shelf and the channel read as one series.
 *
 *   coverHtml    1080×1920, the Reel's and the Short's cover: the moment the room is seen
 *   thumbHtml    1280×720, the reveal's YouTube video: before (the kid's photo, "Live · Fri, Dec 4") and after
 *                (the moment itself, "Reveal day")
 *   overlayHtml  1080×1920, transparent: what's on the video, the title the whole way and what's said
 *   FACES_JS     finds faces in a picture (Google's MediaPipe face detector, in the page)
 *
 * Faces: words never go over a face. The page finds the faces in the picture (MediaPipe's BlazeFace on
 * overlapping tiles, since a face across a room is too small for it whole: on Colin's and Max's frames it found
 * every face, Dec 4 2026) and slides the words up or down the cover to where they cover none, the biggest face
 * (the child coming through the door is the nearest) counting most; the YouTube picture is cropped in on them.
 * Without a face found (or the detector not loading in 8 s), the words sit low and the crop is the middle.
 *
 * Where things sit (Dec 2026): Instagram's grid shows a Reel's middle 3:4 (y 240 to 1680 of 1920), so a cover's
 * words and logo stay inside it. On the video the apps cover the top ~200 px (Reels, the camera) and the bottom
 * ~430 (name, caption, sound; YouTube's Shorts ~480) and a 160 px column of buttons on the right: the title sits
 * at the top under that, and what's said where no face is, above 1460.
 *
 * No imports: scripts/reel-render.mjs loads this file on GitHub's runner as it is.
 */

export const YELLOW = '#FFDA24';
export const INK = '#17181B';
export const SITE = 'https://sunshineonaranneyday.com';
const CF_HASH = 'ROYFuPmfN2vPS6mt5sCkZQ';
export const LOGO_URL = `https://imagedelivery.net/${CF_HASH}/brand-logo-circle-display/w=400`;
const MEDIAPIPE = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';
const FACE_MODEL = 'https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite';
const TFJS_URL = 'https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@4.22.0/dist/tf.min.js';
const BLAZEFACE_URL = 'https://cdn.jsdelivr.net/npm/@tensorflow-models/blazeface@0.0.7/dist/blazeface.min.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const cssUrl = (u) => `url("${String(u || '').replace(/["\\\n]/g, '')}")`;

function fontFaces(base = SITE) {
  return `
  @font-face { font-family: 'Outfit'; font-weight: 100 900; font-style: normal; font-display: block;
    src: url('${base}/fonts/outfit-latin-variable.woff2') format('woff2'); }
  @font-face { font-family: 'Outfit'; font-weight: 100 900; font-style: normal; font-display: block;
    src: url('${base}/fonts/outfit-latin-ext-variable.woff2') format('woff2');
    unicode-range: U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF; }`;
}

/**
 * window.findFaces(img) → [{ x, y, w, h, score }] in the picture's own pixels, the strongest first. The
 * detector (BlazeFace, short range) only sees faces that fill a good part of its 128 px input, so it looks at
 * the whole picture and at half-size tiles overlapping by half, and keeps faces seen at 0.6 or more, merged.
 * MediaPipe's Web WASM binds textures via WebGL even on delegate: 'CPU' (crashing with activeTexture in
 * Cloudflare Browser Rendering when WebGL is disabled, Dec 16 2026); when WebGL is unavailable or MediaPipe
 * throws, this falls back to pure-CPU TensorFlow.js BlazeFace.
 */
export const FACES_JS = `
window.findFaces = async (img, { timeoutMs = 15000 } = {}) => {
  const hasWebGl = () => {
    if (window.__hasWebGl !== undefined) return window.__hasWebGl;
    try {
      const c = document.createElement('canvas');
      const gl = c.getContext('webgl2') || c.getContext('webgl');
      window.__hasWebGl = !!gl;
      gl?.getExtension?.('WEBGL_lose_context')?.loseContext?.();
      return window.__hasWebGl;
    } catch {
      return (window.__hasWebGl = false);
    }
  };
  const loadScript = (src) => {
    window.__scripts ||= {};
    if (!window.__scripts[src]) {
      window.__scripts[src] = new Promise((res, rej) => {
        const s = document.createElement('script'); s.src = src;
        s.onload = () => res();
        s.onerror = () => { s.remove(); delete window.__scripts[src]; rej(new Error('failed to load ' + src)); };
        document.head.appendChild(s);
      });
    }
    return window.__scripts[src];
  };
  const loadMediaPipe = async () => {
    if (!window.__fd) {
      const { FaceDetector, FilesetResolver } = await import('${MEDIAPIPE}/vision_bundle.mjs');
      const vision = await FilesetResolver.forVisionTasks('${MEDIAPIPE}/wasm');
      window.__fd = await FaceDetector.createFromOptions(vision, { baseOptions: { modelAssetPath: '${FACE_MODEL}', delegate: 'CPU' }, runningMode: 'IMAGE', minDetectionConfidence: 0.5 });
    }
    return window.__fd;
  };
  const loadCpuBlaze = async () => {
    if (!window.__cpuFd) {
      await loadScript('${TFJS_URL}');
      await loadScript('${BLAZEFACE_URL}');
      await window.tf.setBackend('cpu');
      await window.tf.ready();
      window.__cpuFd = await window.blazeface.load({ scoreThreshold: 0.92 });
    }
    return window.__cpuFd;
  };
  const withTimeout = (p, ms = timeoutMs) => new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('face detector timed out')), ms);
    Promise.resolve(p).then((v) => { clearTimeout(t); res(v); }, (e) => { clearTimeout(t); rej(e); });
  });
  const W = img.naturalWidth || img.width, H = img.naturalHeight || img.height;
  const tiles = [[0, 0, W, H]];
  const S = Math.round(Math.min(W, H) / 2);
  for (let y = 0; y + S <= H + 1; y += S / 2) for (let x = 0; x + S <= W + 1; x += S / 2) tiles.push([Math.min(x, W - S), Math.min(y, H - S), S, S]);
  const runMediaPipe = async () => {
    const fd = await withTimeout(loadMediaPipe());
    const found = [];
    for (const [sx, sy, sw, sh] of tiles) {
      const c = document.createElement('canvas');
      const k = 256 / Math.max(sw, sh);
      c.width = Math.round(sw * k); c.height = Math.round(sh * k);
      c.getContext('2d').drawImage(img, sx, sy, sw, sh, 0, 0, c.width, c.height);
      for (const d of fd.detect(c).detections) {
        const b = d.boundingBox, s = d.categories?.[0]?.score || 0;
        if (s >= 0.6) found.push({ x: sx + b.originX / k, y: sy + b.originY / k, w: b.width / k, h: b.height / k, score: s });
      }
    }
    return found;
  };
  const runCpuBlaze = async () => {
    const model = await withTimeout(loadCpuBlaze(), Math.max(timeoutMs, 25000));
    const deadline = Date.now() + timeoutMs;
    const found = [];
    for (const [sx, sy, sw, sh] of tiles) {
      if (Date.now() > deadline) break;
      const c = document.createElement('canvas');
      const k = 256 / Math.max(sw, sh);
      c.width = Math.round(sw * k); c.height = Math.round(sh * k);
      c.getContext('2d').drawImage(img, sx, sy, sw, sh, 0, 0, c.width, c.height);
      const preds = await model.estimateFaces(c, false);
      for (const d of preds) {
        const s = Number(Array.isArray(d.probability) || ArrayBuffer.isView(d.probability) ? d.probability[0] : d.probability);
        if (Number.isFinite(s) && s >= 0.92 && d.topLeft && d.bottomRight) {
          const [x1, y1] = d.topLeft, [x2, y2] = d.bottomRight;
          if (x2 > x1 && y2 > y1) found.push({ x: sx + x1 / k, y: sy + y1 / k, w: (x2 - x1) / k, h: (y2 - y1) / k, score: s });
        }
      }
    }
    return found;
  };
  let found;
  if (hasWebGl() && !window.__mpFailed) {
    try { found = await runMediaPipe(); }
    catch { window.__mpFailed = true; found = await runCpuBlaze(); }
  } else {
    found = await runCpuBlaze();
  }
  // The same face seen in several tiles: one, at its best
  const iou = (a, b) => { const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)), iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)); const i = ix * iy; return i / (a.w * a.h + b.w * b.h - i); };
  const faces = [];
  for (const f of found.sort((a, b) => b.score - a.score)) if (!faces.some((g) => iou(f, g) > 0.25)) faces.push(f);
  return faces.map((f) => ({ x: Math.round(f.x), y: Math.round(f.y), w: Math.round(f.w), h: Math.round(f.h), score: Math.round(f.score * 100) / 100 }));
};

/** How sharp a part of a picture is: the spread of its edges (variance of the Laplacian), on a 96 px grey copy */
window.sharpness = (img, x, y, w, h) => {
  const N = 96, c = document.createElement('canvas'); c.width = c.height = N;
  const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(img, x, y, w, h, 0, 0, N, N);
  const d = g.getImageData(0, 0, N, N).data, L = new Float32Array(N * N);
  for (let i = 0; i < N * N; i++) L[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
  let sum = 0, sq = 0, n = 0;
  for (let yy = 1; yy < N - 1; yy++) for (let xx = 1; xx < N - 1; xx++) {
    const i = yy * N + xx, v = 4 * L[i] - L[i - 1] - L[i + 1] - L[i - N] - L[i + N];
    sum += v; sq += v * v; n++;
  }
  return sq / n - (sum / n) ** 2;
};

/**
 * The best of a few frames a second apart around the cover's moment (3 s into the first reaction: the child
 * coming through the door, the family behind): the sharpest, with the most face. A frame's score is the size of
 * its faces that matter (at least 40 % of its biggest), each counted at most the usual biggest face across the
 * frames (someone passing right in front of the phone doesn't win), times how sharp its biggest face is; a face
 * cut by the picture's edge counts three quarters, a frame of one face 0.7. Kept to a second either side of the
 * moment on purpose: further out, the sharpest frame was Max's mom right in front of the phone and Max half out
 * of the picture (Dec 4 2026, his frames 451 to 462). → { url, img, faces, score, scores }
 */
window.pickFrame = async (urls) => {
  const looked = [];
  for (const url of urls) {
    const img = new Image(); img.crossOrigin = 'anonymous'; img.src = url;
    try { await img.decode(); } catch { continue; }
    const faces = await window.findFaces(img);
    looked.push({ url, img, faces });
  }
  const mains = looked.map((l) => Math.max(0, ...l.faces.map((f) => f.w))).filter(Boolean).sort((a, b) => a - b);
  const usual = mains.length ? mains[Math.floor(mains.length / 2)] : 0;
  let best = null;
  const scores = [];
  for (const l of looked) {
    const W = l.img.naturalWidth, H = l.img.naturalHeight;
    let score = 0;
    if (l.faces.length) {
      const main = l.faces.reduce((a, b) => (b.w > a.w ? b : a));
      const group = l.faces.filter((f) => f.w >= main.w * 0.4);
      const cut = (f) => f.x < W * 0.02 || f.x + f.w > W * 0.98 || f.y < H * 0.02 || f.y + f.h > H * 0.98;
      const size = group.reduce((n, f) => n + Math.min(f.w, usual) * (cut(f) ? 0.75 : 1), 0);
      const sharp = window.sharpness(l.img, main.x, main.y, main.w, main.h);
      score = size * (0.35 + 0.65 * Math.min(1, sharp / 150)) * (group.length === 1 ? 0.7 : 1);
      scores.push({ t: (l.url.match(/time=([\d.]+)/) || [])[1] || l.url, score: Math.round(score), faces: group.map((f) => f.w), sharp: Math.round(sharp) });
    } else scores.push({ t: (l.url.match(/time=([\d.]+)/) || [])[1] || l.url, score: 0 });
    if (!best || score > best.score) best = { ...l, score };
  }
  return { ...(best || {}), scores };
};`;

/**
 * The page's last step: once the fonts and pictures are in, every [data-fit] shrinks until it fits its lines
 * and its box (a long name, two rooms); then the page's own placing (window.__place: words off the faces, the
 * crop on them); then window.__ready. The renderer waits for that, and reads window.__faces.
 */
const FIT_SCRIPT = `
<script>
(async () => {
  if (document.readyState === 'loading') await new Promise((r) => document.addEventListener('DOMContentLoaded', r));
  const imgs = [...document.images].map((i) => i.complete ? null : new Promise((r) => { i.onload = i.onerror = r; }));
  const bgs = [...document.querySelectorAll('[data-bg]')].map((el) => new Promise((r) => { const i = new Image(); i.crossOrigin = 'anonymous'; i.onload = () => { el.__img = i; r(); }; i.onerror = r; i.src = el.dataset.bg; }));
  await Promise.all([document.fonts.ready, ...imgs, ...bgs]);
  await document.fonts.load('800 100px Outfit');
  for (const el of document.querySelectorAll('[data-fit]')) {
    const [lines, min] = el.dataset.fit.split(':').map(Number);
    let size = parseFloat(getComputedStyle(el).fontSize);
    const lh = () => parseFloat(getComputedStyle(el).lineHeight) || size * 1.1;
    const tooBig = () => el.scrollWidth > el.clientWidth + 1 || el.getBoundingClientRect().height > lh() * lines + 2;
    while (tooBig() && size > min) { size -= 2; el.style.fontSize = size + 'px'; }
  }
  try { if (window.__place) await window.__place(); } catch (e) { window.__placeError = String(e && e.message || e); }
  // (also on the page itself, for Browser Rendering's REST API: waitForSelector body[data-ready])
  document.body.dataset.placed = JSON.stringify({ placed: window.__placed || null, error: window.__placeError || null }).slice(0, 2000);
  document.body.dataset.ready = '1';
  window.__ready = true;
})();
</script>`;

const page = (w, h, css, body, { base = SITE, transparent = false, script = '' } = {}) => `<!doctype html>
<html><head><meta charset="utf-8"><style>
${fontFaces(base)}
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body { width: ${w}px; height: ${h}px; overflow: hidden; background: ${transparent ? 'transparent' : INK}; }
body { position: relative; font-family: 'Outfit', system-ui, sans-serif; -webkit-font-smoothing: antialiased; text-rendering: geometricPrecision; }
.pill { display: inline-block; background: ${YELLOW}; color: ${INK}; font-weight: 800; text-transform: uppercase; letter-spacing: 0.02em; line-height: 1; border-radius: 12px; white-space: nowrap; }
.name { color: #fff; font-weight: 800; line-height: 0.98; letter-spacing: -0.02em; white-space: nowrap; overflow: hidden; }
.room { color: ${YELLOW}; font-weight: 800; text-transform: uppercase; line-height: 1.02; letter-spacing: 0.01em; }
.logo { position: absolute; border-radius: 50%; box-shadow: 0 4px 24px rgba(0,0,0,.35); }
${css}
</style></head><body>
${body}
${script ? `<script type="module">${script}</script>` : ''}
${FIT_SCRIPT}
</body></html>`;

/** How much of the words' boxes lie over faces, the biggest face counting most (its area, squared in size) */
const OVERLAP_JS = `
const cost = (boxes, faces, pad = 24) => {
  let c = 0;
  const big = Math.max(0, ...faces.map((f) => f.w));
  for (const f of faces) {
    // The biggest face (the child, most often) gets more room: words right under a chin look like a mistake
    const p = f.w === big ? pad + f.h * 0.35 : pad;
    const fx = f.x - p, fy = f.y - p, fw = f.w + 2 * p, fh = f.h + 2 * p;
    for (const b of boxes) {
      const ix = Math.max(0, Math.min(b.right, fx + fw) - Math.max(b.left, fx)), iy = Math.max(0, Math.min(b.bottom, fy + fh) - Math.max(b.top, fy));
      c += ix * iy * (f.w / 100) * (f.w / 100);
    }
  }
  return c;
};
// The words' own boxes, line by line (a short name covers less than its block)
const inkBoxes = (els) => els.flatMap((el) => {
  const r = document.createRange(); r.selectNodeContents(el);
  const rects = [...r.getClientRects()].filter((x) => x.width > 2);
  return el.classList.contains('pill') || !rects.length ? [el.getBoundingClientRect()] : rects;
});`;

/**
 * The Reel's cover (and the Short's): the moment the room is seen, its words in the middle 3:4 that Instagram's
 * grid shows, slid to where they cover no face. { frameUrl, name, room, label = 'Reveal day' }
 */
export function coverHtml({ frameUrl, frames = null, name, room, label = 'Reveal day', base, faces = true, zoom = 1.35 } = {}) {
  const list = (Array.isArray(frames) && frames.length ? frames : [frameUrl]).filter(Boolean);
  frameUrl = list[0];
  const css = `
  .frame { position: absolute; inset: 0; background: ${INK} ${cssUrl(frameUrl)} center / cover no-repeat; }
  .drawn { position: absolute; inset: 0; width: 1080px; height: 1920px; display: none; }
  .shade { position: absolute; left: 0; right: 0; height: 1100px; top: 820px;
    background: linear-gradient(180deg, rgba(23,24,27,0) 0%, rgba(23,24,27,.62) 34%, rgba(23,24,27,.7) 66%, rgba(23,24,27,0) 100%); }
  .topshade { position: absolute; inset: 0 0 auto 0; height: 560px; background: linear-gradient(180deg, rgba(23,24,27,.5), rgba(23,24,27,0)); }
  .logo { left: 72px; top: 284px; width: 156px; height: 156px; }
  .words { position: absolute; left: 72px; right: 72px; top: 1090px; }
  .pill { font-size: 46px; padding: 16px 26px 14px; }
  .name { font-size: 236px; margin-top: 26px; }
  .room { font-size: 84px; margin-top: 14px; }`;
  const body = `
  <div class="frame" data-bg="${esc(frameUrl)}" data-frames="${esc(JSON.stringify(list))}"></div>
  <canvas class="drawn" width="1080" height="1920"></canvas>
  <div class="topshade"></div>
  <div class="shade"></div>
  <img class="logo" src="${esc(LOGO_URL)}" alt="">
  <div class="words">
    <div class="pill">${esc(label)}</div>
    <div class="name" data-fit="1:120">${esc(name)}</div>
    <div class="room" data-fit="2:52">${esc(room)}</div>
  </div>`;
  // The words slide between just under the logo and the grid's bottom edge (1680) to where they cover no face;
  // with none found they sit low, and the dark band behind them follows
  const script = !faces ? '' : `${FACES_JS}
${OVERLAP_JS}
window.__place = async () => {
  const frame = document.querySelector('.frame'), words = document.querySelector('.words'), shade = document.querySelector('.shade');
  let img = frame.__img, faces = [], picked = null;
  const urls = JSON.parse(frame.dataset.frames || '[]');
  try {
    if (urls.length > 1) {
      picked = await window.pickFrame(urls);
      if (picked && picked.img) { img = picked.img; faces = picked.faces; }
    } else if (img) faces = await window.findFaces(img);
  } catch (e) { window.__placeError = String(e.message || e); }
  if (!img) return;
  // The picture, the zoom and the words placed together. The zoom goes in on the faces (the biggest about a
  // fifth of the width) up to \`zoom\` times, less when that leaves no room for the words; the picture slides up
  // or down within what the zoom leaves; the words sit between just under the logo and the grid's bottom edge
  // (1680). Whatever covers the fewest faces wins (the biggest counting most), then: the biggest face near the
  // middle and inside what the grid shows, the zoom in, the words low.
  const iw = img.naturalWidth, ih = img.naturalHeight, cover = Math.max(1080 / iw, 1920 / ih);
  const main = faces.length ? faces.reduce((a, b) => (b.w > a.w ? b : a)) : null;
  const h = words.getBoundingClientRect().height, low = 1680 - 36 - h, high = 470;
  words.style.top = '0px';
  const boxes0 = inkBoxes([...words.children]).map((b) => ({ left: b.left, right: b.right, top: b.top, bottom: b.bottom }));
  const at = (top) => boxes0.map((b) => ({ left: b.left, right: b.right, top: b.top + top, bottom: b.bottom + top }));
  const zooms = [];
  if (main) {
    const keep = faces.filter((f) => f.w >= main.w * 0.5);
    const x0 = Math.min(...keep.map((f) => f.x)), x1 = Math.max(...keep.map((f) => f.x + f.w));
    const most = Math.max(cover, Math.min(cover * ${Number(zoom) || 1.35}, 230 / main.w, 900 / Math.max(1, x1 - x0)));
    for (const z of [1, 0.85, 0.7, 0.55, 0.4, 0.25, 0]) { const kk = cover + (most - cover) * z; if (!zooms.some((q) => Math.abs(q.k - kk) < 0.005)) zooms.push({ k: kk, z, ox: Math.min(0, Math.max(1080 - iw * kk, 540 - (x0 + x1) / 2 * kk)) }); }
  } else zooms.push({ k: cover, z: 1, ox: (1080 - iw * cover) / 2 });
  let best = { c: Infinity };
  for (const { k: kk, z, ox: xx } of zooms) {
    const ys = [];
    for (let y = 0; y >= 1920 - ih * kk - 0.5; y -= 20) ys.push(y);
    if (!ys.length) ys.push((1920 - ih * kk) / 2);
    for (const y of ys) {
      const fs = faces.map((f) => ({ ...f, x: f.x * kk + xx, y: f.y * kk + y, w: f.w * kk, h: f.h * kk }));
      let mid = 0;
      if (main) {
        const my = main.y * kk + y + main.h * kk / 2;
        if (my < 360 || my > 1400) continue;
        mid = Math.abs(my - 800) * 0.5;
      }
      for (let top = low; top >= high; top -= 10) {
        const c = cost(at(top), fs) * 4 + (low - top) * 0.6 + mid + (1 - z) * 300;
        if (c < best.c) best = { c, k: kk, ox: xx, oy: y, top, fs };
      }
    }
  }
  if (!Number.isFinite(best.c)) best = { c: 0, k: cover, ox: (1080 - iw * cover) / 2, oy: (1920 - ih * cover) / 2, top: low, fs: faces };
  const k = best.k, ox = best.ox, oy = best.oy;
  words.style.top = best.top + 'px';
  shade.style.top = (best.top - 330) + 'px';
  // The frame as chosen and placed, drawn (a CSS background changed this late might not be painted yet)
  const canvas = document.querySelector('.drawn');
  canvas.getContext('2d').drawImage(img, ox, oy, iw * k, ih * k);
  canvas.style.display = 'block';
  window.__faces = faces = best.fs;
  window.__placed = { top: best.top, cost: Math.round(best.c), faces: faces.length, k: Math.round(k / cover * 100) / 100, frame: picked ? picked.url : urls[0], scores: picked ? picked.scores : null };
};`;
  return page(1080, 1920, css, body, { base, script });
}

/**
 * The reveal's YouTube thumbnail, the channel's design: the picture on the right, cropped in on the faces, the
 * charcoal panel on the left with the label, the name and the room. { photoUrl, name, room, label, photoPosition }
 */
export function thumbHtml({ photoUrl, name, room, label = 'Reveal day', photoPosition = 'center 30%', base, faces = true, zoom = 1.5 } = {}) {
  const css = `
  body { background: ${INK}; }
  .photo { position: absolute; top: 0; right: 0; width: 820px; height: 720px; background: ${INK} ${cssUrl(photoUrl)} ${esc(photoPosition)} / cover no-repeat; }
  .panel { position: absolute; inset: 0; background: linear-gradient(90deg, ${INK} 0%, ${INK} 36%, rgba(23,24,27,.86) 46%, rgba(23,24,27,.35) 60%, rgba(23,24,27,0) 72%); }
  .logo { left: 54px; top: 44px; width: 118px; height: 118px; }
  .words { position: absolute; left: 60px; width: 600px; bottom: 64px; }
  .pill { font-size: 34px; padding: 12px 20px 10px; }
  .name { font-size: 152px; margin-top: 20px; }
  .room { font-size: 62px; margin-top: 10px; }`;
  const body = `
  <div class="photo" data-bg="${esc(photoUrl)}"></div>
  <div class="panel"></div>
  <img class="logo" src="${esc(LOGO_URL)}" alt="">
  <div class="words">
    <div class="pill">${esc(label)}</div>
    <div class="name" data-fit="1:80">${esc(name)}</div>
    <div class="room" data-fit="2:40">${esc(room)}</div>
  </div>`;
  // In on the faces. The picture shows clearly only right of the panel's fade (x 200 to 800 of its 820), so the
  // faces that matter (at least half the biggest one's size) go there, as big as they fit: the biggest face about
  // a quarter of the height, never enlarged past \`zoom\` times its own pixels (a 1080 px phone frame gets soft).
  // Faces too far apart to fit keep the biggest one there; the picture always covers its box.
  const script = !faces ? '' : `${FACES_JS}
window.__place = async () => {
  const box = document.querySelector('.photo'), img = box.__img; if (!img) return;
  let faces = [];
  try { faces = await window.findFaces(img); } catch (e) { window.__placeError = String(e.message || e); }
  window.__faces = faces;
  if (!faces.length) return;
  const W = 820, H = 720, iw = img.naturalWidth, ih = img.naturalHeight, X0 = 200, X1 = 800, Y0 = 40, Y1 = 660;
  const main = faces.reduce((a, b) => (b.w > a.w ? b : a));
  const keep = faces.filter((f) => f.w >= main.w * 0.5);
  const u = { x0: Math.min(...keep.map((f) => f.x)), x1: Math.max(...keep.map((f) => f.x + f.w)), y0: Math.min(...keep.map((f) => f.y)), y1: Math.max(...keep.map((f) => f.y + f.h)) };
  const cover = Math.max(W / iw, H / ih);
  const kMax = Math.min(${Number(zoom) || 1.5}, (H * 0.26) / main.h);
  const kFit = Math.min((X1 - X0) / Math.max(1, u.x1 - u.x0), (Y1 - Y0) * 0.7 / Math.max(1, u.y1 - u.y0));
  const k = Math.max(cover, Math.min(kMax, kFit));
  const fits = (u.x1 - u.x0) * k <= (X1 - X0);
  const cx = fits ? (u.x0 + u.x1) / 2 : main.x + main.w / 2;
  // (the faces' middle a little above the picture's: heads, then shoulders and what they're looking at)
  const cy = fits ? (u.y0 + u.y1) / 2 : main.y + main.h / 2;
  const left = Math.min(0, Math.max(W - iw * k, (X0 + X1) / 2 + 20 - cx * k)), top = Math.min(0, Math.max(H - ih * k, H * 0.42 - cy * k));
  box.style.backgroundSize = (iw * k) + 'px ' + (ih * k) + 'px';
  box.style.backgroundPosition = left + 'px ' + top + 'px';
  window.__placed = { k: Math.round(k * 100) / 100, faces: faces.length, fits };
};`;
  return page(1280, 720, css, body, { base, script });
}

/**
 * What's on the video, one picture per stretch of it (transparent, laid over the clip by ffmpeg): the title
 * the whole way (Instagram's own text style: white boxes hugging each line), and what's said at that moment,
 * its middle at `saidY` (scripts/reel-render.mjs picks it where the clip's faces aren't). { title, label, caption, saidY }
 */
export function overlayHtml({ title, label = 'Reveal day', caption = '', saidY = 1170, base } = {}) {
  const y = Math.max(620, Math.min(1380, Number(saidY) || 1170));
  const css = `
  .top { position: absolute; left: 70px; right: 70px; top: 232px; text-align: center; }
  .pill { font-size: 34px; padding: 12px 20px 10px; margin-bottom: 18px; box-shadow: 0 2px 12px rgba(0,0,0,.25); }
  .title { font-size: 62px; font-weight: 800; line-height: 1.36; color: ${INK}; letter-spacing: -0.005em; }
  .title span { background: #fff; padding: 4px 22px 6px; border-radius: 16px; -webkit-box-decoration-break: clone; box-decoration-break: clone; }
  .said { position: absolute; left: 90px; right: 90px; top: ${y}px; transform: translateY(-50%); text-align: center; font-size: 76px; font-weight: 800; line-height: 1.12; color: #fff;
    -webkit-text-stroke: 14px ${INK}; paint-order: stroke fill; text-shadow: 0 4px 18px rgba(0,0,0,.45); letter-spacing: 0.01em; word-spacing: 0.06em; }`;
  const body = `
  <div class="top">
    ${label ? `<div class="pill">${esc(label)}</div><br>` : ''}
    <div class="title" data-fit="3:44"><span>${esc(title)}</span></div>
  </div>
  ${caption ? `<div class="said" data-fit="2:52">${esc(caption)}</div>` : ''}`;
  return page(1080, 1920, css, body, { base, transparent: true });
}

/** A page that only finds faces: the render script hands it frames of the clip (data: addresses) */
export function facesHtml() {
  return `<!doctype html><html><head><meta charset="utf-8"></head><body><script type="module">${FACES_JS}
window.facesIn = async (srcs) => {
  const out = [];
  for (const src of srcs) { const i = new Image(); i.src = src; await i.decode(); out.push({ w: i.naturalWidth, h: i.naturalHeight, faces: await window.findFaces(i, { timeoutMs: 20000 }) }); }
  return out;
};
window.__ready = true;
</script></body></html>`;
}

/**
 * Where what's said goes on the video: the middle of the band (between the title and the apps' buttons at the
 * bottom) that covers the least of the clip's faces, the low one when it's a tie. frames: facesIn's answer.
 */
export function saidPlace(frames, { candidates = [1170, 1330, 980, 820, 680], height = 190 } = {}) {
  const faces = (frames || []).flatMap((fr) => {
    const k = Math.max(1080 / fr.w, 1920 / fr.h), oy = (1920 - fr.h * k) / 2;
    return (fr.faces || []).map((f) => ({ top: f.y * k + oy - 20, bottom: (f.y + f.h) * k + oy + 20, size: f.w * k }));
  });
  let best = null;
  for (const [i, y] of candidates.entries()) {
    const a = y - height / 2, b = y + height / 2;
    const c = faces.reduce((n, f) => n + Math.max(0, Math.min(b, f.bottom) - Math.max(a, f.top)) * f.size, 0) + i;
    if (!best || c < best.c) best = { y, c };
  }
  return best.y;
}
