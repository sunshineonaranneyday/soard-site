/**
 * A reveal's clips, dressed: the pictures and the words on the video
 * ==================================================================
 * The look is functions/api/_reel-look.js (Peter, Dec 4 2026: "best in class thumbs ... so that a user has
 * context to what they are watching"); this draws it and puts it where the platforms take it from.
 *
 *   drawPictures(env, jobs)     pages of the look drawn by Cloudflare's Browser Rendering → JPEG/PNG bytes,
 *                               with what the page decided (which frame, where the words went)
 *   keepPicture(env, bytes, id) on Cloudflare Images → its public address (Instagram fetches a cover from one)
 *   coverFrames(code, uid, s)   the recording's frames a second either side of the cover's moment
 *   wordsOnVideo(env, …)        the clip with its words on it, two ways:
 *     'said':  the title and what's said, made by ffmpeg on GitHub's runner (.github/workflows/reel-render.yml,
 *              scripts/reel-render.mjs). The site hands it the clip's public address and a one-time Stream
 *              upload address, never a key, and watches Stream for the video
 *     'title': the title alone, as a Stream watermark over the whole clip: no runner, all inside Cloudflare.
 *              Also what 'said' falls back to when the runner can't be reached or doesn't deliver
 *   kidForReel(DB, slug)        the kid's page and the names of its sponsors
 */

import { coverHtml, thumbHtml, overlayHtml } from './_reel-look.js';
import { uploadImage, publicUrl } from './_cf-images.js';
import { openBrowser, release, hasBrowser } from './_press-browser.js';
import * as stream from './_stream-live.js';

export const RENDER_WORKFLOW = 'reel-render';

/** The kid's page record and its sponsors' names (the partners on its sponsor list), or null */
export async function kidForReel(DB, slug) {
  if (!slug) return null;
  const row = await DB.prepare('SELECT data FROM kids WHERE slug = ?').bind(slug).first().catch(() => null);
  let kid = null;
  try { kid = row ? JSON.parse(row.data) : null; } catch { /* unreadable */ }
  if (!kid) return null;
  const slugs = (Array.isArray(kid.sponsors) ? kid.sponsors : []).filter((s) => typeof s === 'string' && s);
  let sponsors = [];
  if (slugs.length) {
    const got = await DB.prepare(`SELECT slug, name FROM partners WHERE slug IN (${slugs.map(() => '?').join(', ')})`).bind(...slugs).all().catch(() => ({ results: [] }));
    const by = Object.fromEntries((got.results || []).map((p) => [p.slug, p.name]));
    sponsors = slugs.map((s) => by[s]).filter(Boolean);
  }
  return { kid: { ...kid, slug }, sponsors };
}

/** The recording's frames, 1080×1920, a second apart around `seconds` (inside [start, end) when given) */
export function coverFrames(customerCode, uid, seconds, { start = -Infinity, end = Infinity, before = 1, after = 1 } = {}) {
  const host = stream.playbackHost(customerCode);
  const out = [];
  for (let t = Math.round(seconds) - before; t <= Math.round(seconds) + after; t++) {
    if (t < Math.max(0, start) || t >= end) continue;
    out.push(`${host}/${encodeURIComponent(uid)}/thumbnails/thumbnail.jpg?time=${t}s&width=1080&height=1920&fit=crop`);
  }
  return out.length ? out : [`${host}/${encodeURIComponent(uid)}/thumbnails/thumbnail.jpg?time=${Math.max(0, Math.round(seconds))}s&width=1080&height=1920&fit=crop`];
}

/** "…thumbnail.jpg?time=443s…" → 443 */
export const frameSeconds = (url) => { const m = String(url || '').match(/[?&]time=(\d+(?:\.\d+)?)s/); return m ? Number(m[1]) : null; };

const LOOKS = { cover: { fn: coverHtml, width: 1080, height: 1920 }, thumb: { fn: thumbHtml, width: 1280, height: 720 }, overlay: { fn: overlayHtml, width: 1080, height: 1920, png: true } };

/**
 * Draw pages of the look in one browser → [{ ok, bytes, type, placed, error }] in the jobs' order.
 * jobs: [{ look: 'cover' | 'thumb' | 'overlay', args }]. `launch` is for tests and previews (a local Puppeteer).
 */
export async function drawPictures(env, jobs, { launch = null, timeoutMs = 90000 } = {}) {
  if (!hasBrowser(env) && !launch) return jobs.map(() => ({ ok: false, error: 'No browser here (the BROWSER binding)' }));
  let b = null;
  const out = [];
  try {
    b = await openBrowser(env, launch);
    for (const job of jobs) {
      const look = LOOKS[job.look];
      const page = await b.browser.newPage();
      try {
        await page.setViewport({ width: look.width, height: look.height, deviceScaleFactor: 1 });
        await page.setContent(look.fn(job.args || {}), { waitUntil: 'load', timeout: timeoutMs });
        await page.waitForFunction('window.__ready === true', { timeout: timeoutMs });
        const placed = await page.evaluate(() => ({ placed: window.__placed || null, error: window.__placeError || null }));
        const bytes = await page.screenshot({ type: look.png ? 'png' : 'jpeg', ...(look.png ? { omitBackground: true } : { quality: 90 }), clip: { x: 0, y: 0, width: look.width, height: look.height } });
        out.push({ ok: true, bytes, type: look.png ? 'image/png' : 'image/jpeg', placed: placed.placed, note: placed.error });
      } catch (e) {
        out.push({ ok: false, error: e.message || String(e) });
      } finally {
        await page.close().catch(() => {});
      }
    }
  } catch (e) {
    while (out.length < jobs.length) out.push({ ok: false, error: e.message || String(e) });
  } finally {
    if (b) await release(b);
  }
  return out;
}

/** A drawn picture on Cloudflare Images under `id` (replacing one there) → its public address, or throws */
export async function keepPicture(env, { bytes, type = 'image/jpeg' }, id, fetchImpl = fetch) {
  let up = await uploadImage(env, { bytes, type, filename: `${id.split('/').pop()}.${type === 'image/png' ? 'png' : 'jpg'}`, id }, fetchImpl);
  if (!up.success && (up.errors || []).some((e) => e.code === 5409 || /already exists/i.test(e.message || ''))) {
    // The same id from an earlier try: a new one beside it
    up = await uploadImage(env, { bytes, type, filename: `${id.split('/').pop()}.jpg`, id: `${id}-${Date.now().toString(36)}` }, fetchImpl);
  }
  if (!up.success) throw new Error(`Cloudflare Images refused the picture: ${(up.errors || []).map((e) => e.message).join('; ') || 'unknown'}`);
  return publicUrl(up.result);
}

/**
 * A kept picture as a JPEG whatever the asker accepts: Cloudflare Images answers /public with AVIF or WebP to
 * clients that take them, and Instagram's cover_url, Facebook and YouTube want a JPEG
 */
export const jpegOf = (url) => String(url || '').replace(/\/public$/, '/format=jpeg,quality=92');

/** The site's own repository (GITHUB_REPO when set; production has only the token, Dec 2026) */
const repoOf = (env) => env?.GITHUB_REPO || 'sunshineonaranneyday/soard-site';

/** Can the site start GitHub's runner? (its token; the workflow lives on main) */
export const runnerConfigured = (env) => !!env?.GITHUB_TOKEN;

/** Start GitHub's runner on a Reel → { ok, error } (204 from GitHub is ok) */
export async function dispatchRender(env, payload, fetchImpl = fetch) {
  try {
    const res = await fetchImpl(`https://api.github.com/repos/${repoOf(env)}/dispatches`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json', 'User-Agent': 'soard-reel', 'Content-Type': 'application/json' },
      body: JSON.stringify({ event_type: RENDER_WORKFLOW, client_payload: payload }),
      signal: AbortSignal.timeout(15000),
    });
    if (res.status === 204 || res.ok) return { ok: true };
    const t = await res.text().catch(() => '');
    return { ok: false, error: `GitHub answered ${res.status}${t ? `: ${t.slice(0, 200)}` : ''}` };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

/**
 * Start the clip with its words on it → { ok, uid, via, watermarkUid, error }.
 *   mode 'said'  GitHub's runner (title and what's said), when it can be started; else 'title'
 *   mode 'title' a Stream watermark of the title over a copy of the clip
 * spec: { clipUrl, title, label, said, name }
 */
export async function wordsOnVideo(env, mode, spec, { launch = null, fetchImpl = fetch } = {}) {
  const name = spec.name || 'Reveal Reel';
  if (mode === 'said' && runnerConfigured(env)) {
    const up = await stream.createDirectUpload(env, { name: `${name} (words)`, maxDurationSeconds: 300 });
    if (up.ok && up.result?.uploadURL && up.result?.uid) {
      const d = await dispatchRender(env, { clipUrl: spec.clipUrl, title: spec.title, label: spec.label ?? 'Reveal day', said: spec.said || [], upload: up.result.uploadURL, uid: up.result.uid }, fetchImpl);
      if (d.ok) return { ok: true, uid: up.result.uid, via: 'github' };
      await stream.deleteVideo(env, up.result.uid).catch(() => {});
      mode = 'title';
      spec = { ...spec, why: `GitHub's runner couldn't be started (${d.error}), so the title alone` };
    } else {
      return { ok: false, error: stream.errorMessage(up, 'Stream gave no upload address') };
    }
  }
  if (mode === 'said') spec = { ...spec, why: spec.why || 'No GitHub token here, so the title alone (what’s said needs GitHub’s runner)' };
  if (mode === 'said' || mode === 'title') {
    const [pic] = await drawPictures(env, [{ look: 'overlay', args: { title: spec.title, label: spec.label ?? 'Reveal day' } }], { launch });
    if (!pic?.ok) return { ok: false, error: `The title couldn't be drawn: ${pic?.error || 'unknown'}` };
    const wm = await stream.createWatermark(env, { bytes: pic.bytes, name: `${name} title` });
    if (!wm.ok || !wm.result?.uid) return { ok: false, error: stream.errorMessage(wm, 'Stream refused the title picture') };
    const c = await stream.copyFromUrl(env, { url: spec.clipUrl, name: `${name} (title)`, watermarkUid: wm.result.uid });
    if (!c.ok || !c.result?.uid) { await stream.deleteWatermark(env, wm.result.uid).catch(() => {}); return { ok: false, error: stream.errorMessage(c, 'Stream refused the copy') }; }
    return { ok: true, uid: c.result.uid, via: 'stream', watermarkUid: wm.result.uid, note: spec.why || null };
  }
  return { ok: false, error: `No such words mode: ${mode}` };
}

/**
 * Is the clip with its words ready? → { state: 'waiting' | 'ready' | 'failed', mp4Url, error }. Asks Stream for
 * its MP4 once the video is ready, and has its watermark profile removed then (it's only needed while encoding).
 */
export async function wordsVideoReady(env, video) {
  const v = await stream.getVideo(env, video.uid);
  if (!v.ok) {
    // A one-time upload address nobody has sent to yet: Stream knows the video but it waits
    return { state: 'waiting', error: stream.errorMessage(v, 'Stream answered with an error') };
  }
  const st = v.result?.status?.state;
  if (st === 'error') return { state: 'failed', error: `Stream couldn't make it: ${v.result?.status?.errorReasonText || 'unknown'}` };
  // A one-time upload address nothing has been sent to yet (GitHub's runner not started, or still starting)
  if (st === 'pendingupload') return { state: 'waiting', notSent: true };
  if (st !== 'ready') return { state: 'waiting' };
  let d = await stream.getDownloads(env, video.uid);
  let def = d.result?.default;
  if (!def) { d = await stream.createDownload(env, video.uid); def = d.result?.default; }
  if (!def) return { state: 'waiting', error: stream.errorMessage(d, 'MP4 not available yet') };
  if (def.status === 'error') return { state: 'failed', error: 'Stream could not make the MP4' };
  if (def.status !== 'ready' || !def.url) return { state: 'waiting' };
  if (video.watermarkUid) await stream.deleteWatermark(env, video.watermarkUid).catch(() => {});
  return { state: 'ready', mp4Url: def.url, duration: Number(v.result?.duration) || null };
}
