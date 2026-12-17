/**
 * Instagram Reel from every reveal, fully automatic
 * ==================================================
 * Instagram has no API for going live, but it does let a Page's linked
 * professional account publish Reels. So after each reveal:
 *
 *   replay ready ──▶ a start and end chosen in the admin? ──yes─────┐
 *                        │ no                                         │
 *                        ▼                                            │
 *        find the reveal moment (captions → keyword scoring,          │
 *        Workers AI as a second opinion, admin minute narrows it)     │
 *                        ▼                                            │
 *        length 'short' (default, Peter Nov 21 2026): the lead-in     │
 *        ("are you ready… here we go") through the first reactions,   │
 *        20 to 45 s. Length 'whole': the recording if it fits, else   │
 *        [moment − lead, … up to 15 min]                              │
 *                        ▼                                            │
 *        Stream clips that window into a new video (the full          │
 *        recording is untouched)                                      │
 *                        ▼                                            ▼
 *        Stream makes an MP4 ──▶ Instagram container (REELS, caption) ──▶
 *        poll until FINISHED ──▶ media_publish ──▶ permalink in the admin
 *
 * Why short: Instagram shows Reels of 3 minutes or less to people who don't
 * follow the account; longer ones reach mostly existing followers.
 *
 * Dressed (Peter, Dec 4 2026: "are you putting best in class thumbs ... so that a user has context to what
 * they are watching???"): between the cut and Instagram, the 'look' stage writes the words from the kid's page
 * (_reel-words.js), draws the cover from the sharpest frame of the moment with the words off the faces, and puts
 * the title and what's said on the video (_reel-render.js, _reel-look.js). Instagram takes the cover as
 * cover_url, Facebook as the Reel's thumbnail; the same cut goes to YouTube as a Short; the reveal's own
 * YouTube video gets the channel's thumbnail from the moment, its title, the story, where the moment is and
 * the Short, and its room playlist. Each of those is its own record on the reel (look, facebook.cover, short,
 * revealVideo) and none of them stops the Reel: whatever can't be done is said in the admin and the Reel goes on.
 *
 * The pipeline lives on state.reel and advances one step per tick (the hub
 * ticks every minute during replay), so nothing here runs long. Every step
 * is idempotent: a crashed tick just repeats the check next time.
 *
 * Needs: CF_ACCOUNT_ID, CF_STREAM_TOKEN, FB_PAGE_ID, and FB_PAGE_TOKEN
 * carrying instagram_basic + instagram_content_publish (see
 * docs/facebook-app-review.md → "Instagram Reels").
 */

import * as stream from './_stream-live.js';
import { viaGateway } from './_ai.js';
import { reelWords, reelCaption, saidLines, shortSnippet, revealSnippet, DEFAULT_CAPTION } from './_reel-words.js';
import { kidForReel, coverFrames, frameSeconds, drawPictures, keepPicture, wordsOnVideo, wordsVideoReady, runnerConfigured, jpegOf } from './_reel-render.js';
import { oauthConfigured, ytCall } from './_youtube-auth.js';
import { uploadVideo, videoState, setThumbnail, updateSnippet, roomPlaylists, addToPlaylist } from './_youtube-short.js';
import { readRecord as readYouTubeRecord } from './_youtube-live.js';

const FB_GRAPH = 'https://graph.facebook.com/v25.0';
export const REEL_MAX_SECONDS = 895;        // Instagram's API ceiling is 15:00; keep a margin
const STEP_INTERVAL_MS = 20 * 1000;
const CAPTION_WAIT_MS = 25 * 60 * 1000;     // Stream's AI captions usually land within minutes
const PIPELINE_TIMEOUT_MS = 4 * 60 * 60 * 1000;
const AI_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';

export const SHORT_MIN_SECONDS = 20;
export const SHORT_MAX_SECONDS = 45;
const SHORT_DEFAULT_SECONDS = 30;   // a moment with no reactions found after it
const REEL_MIN_SECONDS = 3;         // Instagram refuses shorter Reels
// Stream won't cut a live recording with POST /stream/clip (400, code 10005: "to clip recordings of live
// streams, please refer to our live instant clipping documentation"), and every reveal replay is one. Its
// instant clip is an MP4 made on request, up to 60 s: /<video>/clip.mp4?time=444s&duration=19s
export const INSTANT_CLIP_MAX_SECONDS = 60;

/** Stream's instant-clip MP4 of a live recording (public, made on request; Instagram fetches it) */
export function instantClipUrl(customerCode, uid, start, seconds, name = 'reveal-reel') {
  const file = `${String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'reveal-reel'}.mp4`;
  return `${stream.playbackHost(customerCode)}/${encodeURIComponent(uid)}/clip.mp4?time=${Math.floor(start)}s&duration=${Math.ceil(seconds)}s&filename=${file}`;
}

export function defaultReelConfig() {
  return {
    enabled: true,
    length: 'short',           // 'short': the reveal moment, 20-45 s · 'whole': up to 15 min (leadSeconds applies)
    leadSeconds: 240,          // 'whole' only: keep this much lead-up before the reveal moment
    maxSeconds: REEL_MAX_SECONDS,
    caption: DEFAULT_CAPTION,  // the kid's own words (_reel-words.js); a config still holding the old one gets this
    shareToFeed: true,
    facebook: true,            // also post the same cut on the Facebook Page as a Reel (Peter, Nov 21 2026)
    look: true,                // the designed cover, and the reveal video's YouTube picture (Dec 4 2026)
    words: 'said',             // on the video: 'said' (the title and what's said) · 'title' · 'none'
    youtube: true,             // also post the cut as a YouTube Short
  };
}

// ─── Reveal-moment detection ────────────────────────────────────────

export function parseVtt(vtt) {
  const cues = [];
  const toSec = (t) => {
    const p = t.trim().split(':').map(Number);
    return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p[0] * 60 + p[1];
  };
  const blocks = String(vtt || '').replace(/\r/g, '').split(/\n\n+/);
  for (const b of blocks) {
    const lines = b.split('\n');
    const i = lines.findIndex(l => l.includes('-->'));
    if (i < 0) continue;
    const [a, z] = lines[i].split('-->');
    const text = lines.slice(i + 1).join(' ').replace(/<[^>]+>/g, '').trim();
    if (!text) continue;
    const start = toSec(a), end = toSec(z.trim().split(/\s+/)[0]);
    if (Number.isFinite(start) && Number.isFinite(end)) cues.push({ start, end, text });
  }
  return cues;
}

// Phrases that cluster around the moment a child sees the room
const SIGNALS = [
  [/open (your|ur) eyes|open them|take (it|them) off|take off the blindfold|you can look|go ahead and look/i, 8],
  [/welcome (home|to your)|your new (room|bedroom|bathroom|space|playroom)|this is (all )?yours|this is your room/i, 7],
  [/\b(three|3)[,.\s]+(two|2)[,.\s]+(one|1)\b|\b(one|1)[,.\s]+(two|2)[,.\s]+(three|3)\b/i, 6],
  [/are you ready|ready to see|big reveal|here it is|surprise/i, 5],
  [/oh my (god|gosh)|oh wow|i can'?t believe|no way|it'?s (so )?(beautiful|amazing|perfect)|do you like it|do you love it/i, 4],
  [/\bwow\b|\byay\b|\bwoo+\b|look at (this|that|it)|\[(applause|cheering|laughter|crying)\]/i, 2],
];

export function scoreCues(cues) {
  return cues.map(c => ({ ...c, score: SIGNALS.reduce((n, [re, w]) => n + (re.test(c.text) ? w : 0), 0) }));
}

/**
 * Densest 45 s window of reveal language. Returns { seconds, score, confidence }
 * where seconds is the first strong cue inside the peak window (the instant
 * the eyes open, not the average of the reactions after).
 */
export function detectByKeywords(cues, windowSec = 45) {
  const scored = scoreCues(cues).filter(c => c.score > 0);
  if (!scored.length) return null;
  let best = null;
  for (let i = 0; i < scored.length; i++) {
    let sum = 0;
    const inWin = [];
    for (let j = i; j < scored.length && scored[j].start < scored[i].start + windowSec; j++) { sum += scored[j].score; inWin.push(scored[j]); }
    if (!best || sum > best.score) best = { score: sum, cues: inWin };
  }
  const anchor = best.cues.find(c => c.score >= 5) || best.cues[0];
  const confidence = Math.min(1, best.score / 20);
  return { seconds: Math.round(anchor.start), score: best.score, confidence };
}

function mmss(sec) {
  const m = Math.floor(sec / 60), s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

/** Ask Workers AI for the moment. Returns { seconds, confidence } or null. Never throws. */
export async function detectByAi(env, cues, duration) {
  if (!env.AI || !cues.length) return null;
  try {
    let transcript = cues.map(c => `[${mmss(c.start)}] ${c.text}`).join('\n');
    if (transcript.length > 24000) {
      // keep every cue with a signal plus an even sample of the rest
      const scored = scoreCues(cues);
      const keep = scored.filter((c, i) => c.score > 0 || i % Math.ceil(cues.length / 300) === 0);
      transcript = keep.map(c => `[${mmss(c.start)}] ${c.text}`).join('\n').slice(0, 24000);
    }
    const out = await env.AI.run(AI_MODEL, {
      messages: [
        { role: 'system', content: 'You find the reveal moment in transcripts of live home-makeover reveals: the instant a child first sees their finished room (eyes opened, blindfold off, door opened). Reply with JSON only: {"revealSeconds": <number>, "confidence": <0 to 1>}.' },
        { role: 'user', content: `Video length ${mmss(duration)}. Transcript with [minutes:seconds] timestamps:\n${transcript}` },
      ],
      max_tokens: 60,
      temperature: 0,
    }, viaGateway('broadcast-reel'));
    const r = out?.response ?? out?.choices?.[0]?.message?.content ?? out;
    let j = null;
    if (Array.isArray(r) && r[0] && typeof r[0] === 'object') {
      j = r[0];
    } else if (r && typeof r === 'object' && !Array.isArray(r)) {
      j = r;
    } else {
      const m = String(r ?? '').match(/\{[^}]*\}/);
      if (!m) return null;
      j = JSON.parse(m[0]);
    }
    if (j.revealSeconds == null || j.revealSeconds === '' || typeof j.revealSeconds === 'boolean') return null;
    const seconds = Number(j.revealSeconds);
    const confidence = Math.max(0, Math.min(1, Number(j.confidence) || 0));
    if (!Number.isFinite(seconds) || seconds < 0 || seconds > duration) return null;
    return { seconds: Math.round(seconds), confidence };
  } catch {
    return null;
  }
}

/** Combine the two opinions. Keyword timing is precise; AI is a sanity check. */
export function chooseMoment(kw, ai) {
  if (kw && ai && Math.abs(kw.seconds - ai.seconds) <= 120) return { seconds: kw.seconds, method: 'captions+ai', confidence: Math.max(kw.confidence, ai.confidence) };
  if (kw && kw.confidence >= 0.5) return { seconds: kw.seconds, method: 'captions', confidence: kw.confidence };
  if (ai && ai.confidence >= 0.6) return { seconds: ai.seconds, method: 'ai', confidence: ai.confidence };
  if (kw) return { seconds: kw.seconds, method: 'captions', confidence: kw.confidence };
  if (ai) return { seconds: ai.seconds, method: 'ai', confidence: ai.confidence };
  return null;
}

/** Window of at most maxLen seconds with `lead` seconds before the moment, clamped to the video. */
export function clipWindow(duration, momentSec, { leadSeconds = 240, maxSeconds = REEL_MAX_SECONDS } = {}) {
  if (duration <= maxSeconds) return { start: 0, end: duration };
  if (momentSec == null) return { start: Math.max(0, duration - maxSeconds), end: duration }; // fallback: the ending
  let start = Math.max(0, momentSec - leadSeconds);
  let end = start + maxSeconds;
  if (end > duration) { end = duration; start = Math.max(0, end - maxSeconds); }
  return { start: Math.floor(start), end: Math.floor(end) };
}

// What's said just before the child sees the room, and the reactions after. Phrases like
// "your new room" are left out of both: they come before the door opens ("are you ready to
// see your new bathroom?") as often as after
const LEAD_IN = /open (your|ur) eyes|open them|take (it|them) off|take off the blindfold|you can look|go ahead and look|are you ready|ready to see|here we go|big reveal|\b(three|3)[,.\s]+(two|2)[,.\s]+(one|1)\b/i;
const REACTION = /oh my (god|gosh)|oh wow|i can'?t believe|no way|it'?s (so )?(beautiful|amazing|perfect|gorgeous)|do you like it|do you love it|\bwow\b|\byay\b|\bwoo+\b|look at (this|that|it)|\[(applause|cheering|laughter|crying)\]/i;

/**
 * The short Reel around a reveal moment: from the run of lead-in lines just before the first
 * reaction ("Alright Max, are you ready to see it?" "Here we go!") through the reactions that
 * follow one another, 20 to 45 seconds. Returns { start, end, coverSeconds } in whole seconds,
 * or null without a moment. The cover is a few seconds into the first reaction (the child's face).
 */
export function shortWindow(cues, momentSec, duration, { minSeconds = SHORT_MIN_SECONDS, maxSeconds = SHORT_MAX_SECONDS } = {}) {
  if (momentSec == null || !Number.isFinite(momentSec)) return null;
  const near = (cues || []).filter(c => c.start >= momentSec - 60 && c.start <= momentSec + 90).sort((a, b) => a.start - b.start);
  const reaction = near.find(c => c.start >= momentSec - 5 && REACTION.test(c.text));
  let start, end, coverSeconds;
  if (reaction) {
    // Step back over lead-in lines that follow on from one another, at most 15 s before the reaction
    const i = near.indexOf(reaction);
    let first = null;
    for (let j = i - 1; j >= 0; j--) {
      const c = near[j], next = first || reaction;
      if (!LEAD_IN.test(c.text) || REACTION.test(c.text) || next.start - c.start > 8 || reaction.start - c.start > 15) break;
      first = c;
    }
    start = (first ? first.start : reaction.start - 6) - 1;
    // Forward over reactions and other reveal language, while each follows within 8 s
    let last = reaction;
    for (const c of near.slice(i + 1)) {
      if (c.start - last.end > 8) break;
      if (REACTION.test(c.text) || scoreCues([c])[0].score > 0) last = c;
    }
    // ...and stop as the next line that isn't one begins ("all right, I'm going to hand this to…")
    const next = near.find(c => c.start > last.start);
    end = Math.min(last.end + 1.5, next ? next.start + 1 : Infinity);
    coverSeconds = reaction.start + 3;
  } else {
    start = momentSec - 2;
    end = start + SHORT_DEFAULT_SECONDS;
    coverSeconds = momentSec + 3;
  }
  start = Math.max(0, Math.floor(start));
  end = Math.ceil(end);
  // Too short: reach back into the lead-up (the closed door) before running into whatever is said next
  if (end - start < minSeconds) start = Math.max(0, end - minSeconds);
  if (end - start < minSeconds) end = start + minSeconds;
  if (end - start > maxSeconds) end = start + maxSeconds;
  const lastSecond = Math.floor(duration || end);
  if (end > lastSecond) { end = lastSecond; start = Math.max(0, Math.min(start, end - minSeconds)); }
  coverSeconds = Math.min(Math.max(coverSeconds, start), end - 1);
  return { start, end, coverSeconds: Math.round(coverSeconds) };
}

/** "7:24", "1:02:05", 444 or "444" → seconds; anything else → null */
export function parseClock(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? v : null;
  const s = String(v).trim();
  if (/^\d+(\.\d+)?$/.test(s)) return Number(s);
  const m = s.match(/^(?:(\d+):)?(\d{1,3}):(\d{1,2}(?:\.\d+)?)$/);
  if (!m || Number(m[3]) >= 60) return null;
  return (Number(m[1] || 0) * 3600) + Number(m[2]) * 60 + Number(m[3]);
}

/**
 * A start and end chosen in the admin, checked against the recording's length.
 * → { start, end, coverSeconds } in whole seconds, or { error }.
 */
export function fitCut(cut, duration, { live = true } = {}) {
  const start = Math.max(0, Math.floor(Number(cut?.start)));
  const end = Math.min(Math.floor(duration), Math.ceil(Number(cut?.end)));
  if (!Number.isFinite(start) || !Number.isFinite(end)) return { error: 'The start and end must be times in the recording' };
  if (start >= Math.floor(duration)) return { error: `The start is past the end of the recording (${Math.floor(duration / 60)}:${String(Math.floor(duration % 60)).padStart(2, '0')})` };
  if (end - start < REEL_MIN_SECONDS) return { error: 'Instagram needs at least 3 seconds' };
  if (live && end - start > INSTANT_CLIP_MAX_SECONDS) return { error: 'Stream can cut at most 60 seconds from a live recording' };
  if (end - start > REEL_MAX_SECONDS) return { error: 'Instagram takes at most 14:55 from the site' };
  const cover = Number(cut?.coverSeconds);
  const coverSeconds = Number.isFinite(cover) && cover >= start && cover < end ? Math.round(cover) : null;
  return { start, end, coverSeconds };
}

/** A caption from a Settings template with only the kid's name at hand (the pipeline uses captionFor, with the page) */
export function renderCaption(template, state) {
  return reelCaption(template, reelWords({ name: state.kidName || '', slug: state.kidSlug || null }), state);
}

// ─── Instagram Graph ────────────────────────────────────────────────

async function graph(env, method, path, params = {}) {
  const url = new URL(`${FB_GRAPH}/${path}`);
  const body = new URLSearchParams({ ...params, access_token: env.FB_PAGE_TOKEN });
  const init = { method, signal: AbortSignal.timeout(20000) };
  if (method === 'GET') url.search = body.toString();
  else { init.body = body; init.headers = { 'Content-Type': 'application/x-www-form-urlencoded' }; }
  const res = await fetch(url, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) return { ok: false, error: data.error?.message || `Graph API returned ${res.status}`, code: data.error?.code || null };
  return { ok: true, data };
}

/** The professional Instagram account linked to the Page: { id, username } or an error. */
export async function instagramAccount(env) {
  if (!env.FB_PAGE_ID || !env.FB_PAGE_TOKEN) return { ok: false, error: 'FB_PAGE_ID / FB_PAGE_TOKEN not set' };
  const r = await graph(env, 'GET', env.FB_PAGE_ID, { fields: 'instagram_business_account{id,username}' });
  if (!r.ok) return { ok: false, error: r.error, code: r.code };
  const ig = r.data.instagram_business_account;
  if (!ig?.id) return { ok: false, error: 'No professional Instagram account is linked to the Facebook Page. Instagram app → Settings → Account type → switch to Business, then link it to the Page.' };
  return { ok: true, id: ig.id, username: ig.username || null };
}

export async function createReelContainer(env, igUserId, { videoUrl, caption, thumbOffsetMs, coverUrl = null, shareToFeed = true }) {
  const params = { media_type: 'REELS', video_url: videoUrl, caption, share_to_feed: shareToFeed ? 'true' : 'false' };
  if (coverUrl) params.cover_url = coverUrl;
  else if (Number.isFinite(thumbOffsetMs) && thumbOffsetMs > 0) params.thumb_offset = String(Math.round(thumbOffsetMs));
  return graph(env, 'POST', `${igUserId}/media`, params);
}

export function containerStatus(env, containerId) {
  return graph(env, 'GET', containerId, { fields: 'status_code,status' });
}

export function publishContainer(env, igUserId, containerId) {
  return graph(env, 'POST', `${igUserId}/media_publish`, { creation_id: containerId });
}

export async function mediaPermalink(env, mediaId) {
  const r = await graph(env, 'GET', mediaId, { fields: 'permalink' });
  return r.ok ? r.data.permalink || null : null;
}

function isPermissionError(r) {
  return r && (r.code === 10 || r.code === 200 || r.code === 190 || /permission|not authorized|scope/i.test(r.error || ''));
}

// ─── The pipeline (one step per call) ───────────────────────────────

const nowIso = () => new Date(Date.now()).toISOString();

export function reelEnabled(config) {
  return config?.reels?.enabled !== false;
}

/**
 * Create the pipeline record when the replay becomes ready, or on Retry. `cut` is a start and
 * end chosen in the admin ({ start, end, coverSeconds?, caption? }, seconds of the recording);
 * it skips finding the moment. Its caption, when given, replaces the Settings caption for this Reel.
 */
export function startReel(state, sourceUid, overrideSeconds, cut = null) {
  const chosen = cut && Number.isFinite(Number(cut.start)) && Number.isFinite(Number(cut.end))
    ? { start: Number(cut.start), end: Number(cut.end), coverSeconds: Number.isFinite(Number(cut.coverSeconds)) && cut.coverSeconds !== null ? Number(cut.coverSeconds) : null }
    : null;
  const caption = typeof cut?.caption === 'string' && cut.caption.trim() ? cut.caption.trim().slice(0, 2200) : null;
  return {
    stage: 'pending', sourceUid, startedAt: nowIso(), updatedAt: nowIso(), checkedAt: null,
    duration: null, method: null, momentSeconds: null, confidence: null, overrideSeconds: overrideSeconds ?? null,
    cut: chosen, caption, coverSeconds: null,
    start: null, end: null, clipUid: null, mp4Url: null, igUserId: null, containerId: null, mediaId: null, permalink: null,
    error: null, attempts: 0,
  };
}

const fallbackNote = (duration, cfg) => (duration <= cfg.maxSeconds ? 'used the whole recording' : 'used the ending');

/**
 * Advance state.reel one step. Returns { state, events } where events is a
 * list of short strings for the tick's work log. Never throws.
 */
export async function advanceReel(env, config, state, opts = {}) {
  const { force = false } = opts;
  const r = state.reel;
  if (!r) return { state, events: [] };
  const cfg = { ...defaultReelConfig(), ...(config.reels || {}) };
  const igOpen = !REEL_DONE.includes(r.stage);
  // A Reel posted before it could be dressed, dressed now (the admin's "Finish on YouTube and Facebook")
  const redress = !igOpen && r.look?.redress && r.look.step !== 'done';
  if (!igOpen && !redress && !facebookOpen(env, cfg, r) && !shortOpen(env, cfg, r) && !revealVideoOpen(env, cfg, r) && !facebookCoverOpen(env, r) && !facebookLiveOpen(env, cfg, state, r)) return { state, events: [] };
  if (!force && r.checkedAt && Date.now() - Date.parse(r.checkedAt) < STEP_INTERVAL_MS) return { state, events: [] };
  const reel = { ...r, checkedAt: nowIso(), attempts: (r.attempts || 0) + (igOpen ? 1 : 0) };
  const events = [];
  const set = (patch) => Object.assign(reel, patch, { updatedAt: nowIso() });
  const fail = (error, stage = 'failed') => { set({ stage, error }); events.push(`reel:${stage}`); };

  if (igOpen) try {
    if (Date.now() - Date.parse(reel.startedAt) > PIPELINE_TIMEOUT_MS) {
      if (reel.look && reel.look.step !== 'done') {
        if (reel.look.video?.watermarkUid) await stream.deleteWatermark(env, reel.look.video.watermarkUid).catch(() => {});
        reel.look = { ...reel.look, step: 'done', redress: false };
      }
      fail('Timed out after 4 hours');
      return { state: { ...state, reel }, events };
    }

    switch (reel.stage) {
      case 'pending': {
        const v = await stream.getVideo(env, reel.sourceUid);
        if (!v.ok) { set({ error: stream.errorMessage(v) }); break; }
        const duration = Number(v.result?.duration) || 0;
        if (v.result?.status?.state !== 'ready' || !duration) break;
        set({ duration, live: !!v.result?.liveInput });
        if (reel.cut) {
          const w = fitCut(reel.cut, duration, { live: !!v.result?.liveInput });
          if (w.error) { fail(w.error); break; }
          set({ stage: 'window', start: w.start, end: w.end, coverSeconds: w.coverSeconds, method: 'chosen', confidence: null, clipUid: null });
          events.push(`reel:chosen@${w.start}-${w.end}`);
          break;
        }
        if (cfg.length === 'whole') {
          if (duration <= cfg.maxSeconds) { set({ stage: 'download', start: 0, end: duration, method: 'fits', clipUid: null }); events.push('reel:fits'); break; }
          if (reel.overrideSeconds != null) { set({ stage: 'window', momentSeconds: reel.overrideSeconds, method: 'override', confidence: 1 }); break; }
        }
        // Short Reels always read the captions, even with a minute from the admin: it narrows the search
        set({ stage: 'captions' });
        break;
      }
      case 'captions': {
        const waited = Date.now() - Date.parse(reel.startedAt);
        const list = await stream.listCaptions(env, reel.sourceUid);
        const tracks = Array.isArray(list.result) ? list.result : [];
        const en = tracks.find(t => (t.language || '').startsWith('en'));
        if (!en) {
          if (waited > 5 * 60 * 1000 && !reel.captionRequested) { await stream.requestCaptions(env, reel.sourceUid); set({ captionRequested: true }); }
          if (waited > CAPTION_WAIT_MS) {
            // A minute from the admin still makes a short Reel without captions
            if (reel.overrideSeconds != null && cfg.length !== 'whole') { const sw = shortWindow([], reel.overrideSeconds, reel.duration); set({ stage: 'window', momentSeconds: reel.overrideSeconds, method: 'override', confidence: 1, start: sw.start, end: sw.end, coverSeconds: sw.coverSeconds, error: 'No captions arrived; cut at your minute' }); break; }
            set({ stage: 'window', method: 'fallback', momentSeconds: null, error: `No captions arrived; ${fallbackNote(reel.duration, cfg)}` }); events.push('reel:fallback');
          }
          break;
        }
        if (en.status && en.status !== 'ready') {
          if (en.status === 'error' || waited > CAPTION_WAIT_MS) { set({ stage: 'window', method: 'fallback', momentSeconds: null, error: `Captions failed; ${fallbackNote(reel.duration, cfg)}` }); events.push('reel:fallback'); }
          break;
        }
        const vtt = await stream.getCaptionsVtt(env, reel.sourceUid, en.language || 'en');
        const cues = parseVtt(vtt);
        let kw = null, ai = null, pick = null;
        if (reel.overrideSeconds != null) {
          // The admin's minute: the reveal language near it pins the second, else the minute itself
          const o = reel.overrideSeconds;
          const near = detectByKeywords(cues.filter(c => c.start >= o - 30 && c.start <= o + 120));
          pick = { seconds: near ? near.seconds : o, method: 'override', confidence: 1 };
        } else {
          kw = detectByKeywords(cues);
          ai = await detectByAi(env, cues, reel.duration);
          pick = chooseMoment(kw, ai);
        }
        if (pick) {
          const sw = cfg.length === 'whole' ? null : shortWindow(cues, pick.seconds, reel.duration);
          set({ stage: 'window', momentSeconds: pick.seconds, method: pick.method, confidence: Math.round(pick.confidence * 100) / 100, kw: kw ? kw.seconds : null, ai: ai ? ai.seconds : null,
            ...(sw ? { start: sw.start, end: sw.end, coverSeconds: sw.coverSeconds, said: saidLines(cues, sw.start, sw.end) } : {}) });
          events.push(`reel:moment@${pick.seconds}`);
        }
        else { set({ stage: 'window', method: 'fallback', momentSeconds: null, error: `No reveal language found; ${fallbackNote(reel.duration, cfg)}` }); events.push('reel:fallback'); }
        break;
      }
      case 'window': {
        // A short cut or a chosen one arrives with its start and end; the long Reel works them out here
        const w = reel.start != null && reel.end != null ? { start: reel.start, end: reel.end } : clipWindow(reel.duration, reel.momentSeconds, cfg);
        if (w.start <= 0 && w.end >= Math.floor(reel.duration)) { set({ stage: 'download', start: 0, end: reel.duration, clipUid: null, error: reel.method === 'fallback' ? reel.error : null }); events.push('reel:whole'); break; }
        const live = reel.live !== false; // a reveal replay is a live recording; older records didn't say
        if (live && w.end - w.start <= INSTANT_CLIP_MAX_SECONDS) {
          // Nothing to wait for: Instagram fetches the instant clip straight from Stream
          const url = instantClipUrl(config.customerCode, reel.sourceUid, w.start, w.end - w.start, `${state.kidName || 'live'} reveal reel`);
          set({ stage: lookStage(cfg), start: w.start, end: w.end, clipUid: null, mp4Url: url, rawMp4Url: url, error: null });
          events.push('reel:instant-clip');
          break;
        }
        const c = await stream.createClip(env, { uid: reel.sourceUid, startTimeSeconds: w.start, endTimeSeconds: w.end, name: `${state.kidName ? `${state.kidName}'s` : 'Live'} reveal (Instagram cut)` });
        if (!c.ok || !c.result?.uid) {
          if (live && c.status === 400) { fail(`Stream can only cut 60 seconds or less from a live recording, and this cut is ${Math.round((w.end - w.start) / 60)} minutes. Choose a cut of 60 seconds or less, or set Length to the reveal moment.`); break; }
          set({ error: stream.errorMessage(c, 'Clip failed') }); if (reel.attempts > 6) fail(reel.error); break;
        }
        set({ stage: 'clipping', start: w.start, end: w.end, clipUid: c.result.uid, error: null });
        events.push('reel:clip');
        break;
      }
      case 'clipping': {
        const v = await stream.getVideo(env, reel.clipUid);
        const st = v.result?.status?.state;
        if (st === 'error') { fail(`Stream could not make the clip: ${v.result?.status?.errorReasonText || 'unknown'}`); break; }
        if (st === 'ready') set({ stage: 'download' });
        break;
      }
      case 'download': {
        const uid = reel.clipUid || reel.sourceUid;
        let d = await stream.getDownloads(env, uid);
        let def = d.result?.default;
        if (!def) { d = await stream.createDownload(env, uid); def = d.result?.default; }
        if (!def) { set({ error: stream.errorMessage(d, 'MP4 not available') }); if (reel.attempts > 10) fail(reel.error); break; }
        if (def.status === 'error') { fail('Stream could not make the MP4'); break; }
        if (def.status === 'ready' && def.url) { set({ stage: lookStage(cfg), mp4Url: def.url, rawMp4Url: def.url, error: null }); events.push('reel:mp4'); }
        break;
      }
      case 'look': {
        await advanceLook(env, config, cfg, state, reel, set, events, opts);
        break;
      }
      case 'instagram': {
        const ig = await instagramAccount(env);
        if (!ig.ok) { isPermissionError(ig) || /No professional Instagram/.test(ig.error) ? fail(ig.error, 'blocked') : set({ error: ig.error }); break; }
        const thumb = reel.coverSeconds != null && reel.start != null ? (reel.coverSeconds - reel.start) * 1000
          : reel.momentSeconds != null && reel.start != null ? (reel.momentSeconds - reel.start + 3) * 1000 : undefined;
        // The designed cover when there is one (Instagram then ignores thumb_offset); else the frame. A cover
        // Instagram turns down is left off the next try
        const coverUrl = reel.look?.cover?.url && !reel.look.coverRefused ? jpegOf(reel.look.cover.url) : null;
        const c = await createReelContainer(env, ig.id, { videoUrl: reel.mp4Url, caption: captionFor(cfg, state, reel), thumbOffsetMs: thumb, coverUrl, shareToFeed: cfg.shareToFeed });
        if (!c.ok && coverUrl && !isPermissionError(c)) { reel.look = { ...reel.look, coverRefused: c.error }; set({ error: `Instagram turned down the cover (${c.error}); trying without it` }); break; }
        if (!c.ok) { isPermissionError(c) ? fail(`Instagram refused: ${c.error}. The page token needs instagram_basic and instagram_content_publish.`, 'blocked') : set({ error: c.error }); if (reel.attempts > 12 && reel.stage !== 'blocked') fail(c.error); break; }
        set({ stage: 'processing', igUserId: ig.id, igUsername: ig.username, containerId: c.data.id, error: null });
        events.push('reel:container');
        break;
      }
      case 'processing': {
        const s = await containerStatus(env, reel.containerId);
        if (!s.ok) { set({ error: s.error }); break; }
        const code = s.data.status_code;
        if (code === 'ERROR' || code === 'EXPIRED') { fail(`Instagram could not process the video: ${s.data.status || code}`); break; }
        if (code !== 'FINISHED') break;
        const p = await publishContainer(env, reel.igUserId, reel.containerId);
        if (!p.ok) { set({ error: p.error }); if (reel.attempts > 20) fail(p.error); break; }
        const permalink = await mediaPermalink(env, p.data.id);
        set({ stage: 'done', mediaId: p.data.id, permalink, publishedAt: nowIso(), error: null });
        events.push('reel:published');
        break;
      }
      default:
        break;
    }
  } catch (e) {
    set({ error: e.message || String(e) });
  }
  if (redress) {
    const set = (patch) => Object.assign(reel, patch, { updatedAt: nowIso() });
    await advanceLook(env, config, cfg, state, reel, set, events, opts);
  }
  // The same cut on the Facebook Page, once its MP4 is known (in step with Instagram, or after it)
  if (facebookOpen(env, cfg, reel)) await advanceFacebookReel(env, cfg, state, reel, events);
  else if (facebookCoverOpen(env, reel)) await setFacebookCover(env, reel, events);
  // ...as a YouTube Short, and the reveal's own YouTube video dressed
  if (shortOpen(env, cfg, reel)) await advanceShort(env, cfg, state, reel, events);
  if (facebookLiveOpen(env, cfg, state, reel)) await setFacebookLiveCover(env, state, reel, events);
  if (revealVideoOpen(env, cfg, reel)) await advanceRevealVideo(env, config, cfg, state, reel, events, opts);
  return { state: { ...state, reel }, events };
}

/**
 * Dress a Reel already posted (one from before the look, or after a failed look): its words, cover and words on
 * the video made now, then the Facebook Reel's cover, the YouTube Short and the reveal video's own picture and
 * words. Instagram's cover can't be changed once posted (only in the app: the Reel → Edit → Edit cover).
 */
export function redressReel(reel) {
  if (!reel) return reel;
  const f = reel.facebook ? { ...reel.facebook, cover: undefined, coverTries: 0, coverError: null } : reel.facebook;
  return {
    ...reel,
    look: { step: 'words', redress: true, startedAt: nowIso(), attempts: 0, notes: [] },
    short: reel.short?.stage === 'done' ? reel.short : null,
    revealVideo: null,
    facebookLive: null,
    shortAsked: true,
    facebook: f,
    checkedAt: null,
  };
}

// ─── Facebook Reel: the same cut on the Page ───────────────────────
//
// Facebook's Reels Publishing API (developers.facebook.com/docs/video-api/guides/reels-publishing):
//   POST /{page}/video_reels upload_phase=start → video_id
//   POST rupload.facebook.com/video-upload/{v}/{video_id}, headers Authorization: OAuth <page token>, file_url: <mp4>
//   POST /{page}/video_reels upload_phase=finish, video_state=PUBLISHED, description
//   GET /{video_id}?fields=status,permalink_url until publishing_phase says published
// Needs pages_manage_posts, pages_read_engagement, pages_show_list (the token has them). 3 to 90 s, 9:16.
// The website link goes in the Page's first comment, never the post (Peter, Nov 20 2026).

const REEL_DONE = ['done', 'failed', 'skipped', 'blocked'];
const FB_RUPLOAD = 'https://rupload.facebook.com/video-upload/v25.0';

/** Is a Facebook Reel wanted and not finished? (after the look, so Facebook gets the dressed clip; an admin "Post on Facebook" wins over the setting) */
function facebookOpen(env, cfg, reel) {
  if (!reel?.mp4Url || reel.stage === 'skipped' || !env.FB_PAGE_ID || !env.FB_PAGE_TOKEN) return false;
  if (cfg.facebook === false && !reel.facebookAsked) return false;
  if (BEFORE_POSTING.includes(reel.stage)) return false;
  if (reel.look?.redress && reel.look.step !== 'done') return false;
  return !REEL_DONE.includes(reel.facebook?.stage);
}

/** The Instagram caption for Facebook: a "link in bio" sentence means nothing there (the link is in the first comment) */
export function facebookDescription(text) {
  return String(text || '')
    .split('\n')
    .map(line => line.split(/(?<=[.!?])\s+/).filter(x => !/link in (our |the )?bio/i.test(x)).join(' '))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, 2200);
}

async function fbUploadFromUrl(env, videoId, fileUrl) {
  const res = await fetch(`${FB_RUPLOAD}/${encodeURIComponent(videoId)}`, {
    method: 'POST',
    headers: { Authorization: `OAuth ${env.FB_PAGE_TOKEN}`, file_url: fileUrl },
    signal: AbortSignal.timeout(30000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error || data.success === false) return { ok: false, error: data.error?.message || data.debug_info?.message || `Facebook upload returned ${res.status}`, code: data.error?.code || null };
  return { ok: true };
}

async function advanceFacebookReel(env, cfg, state, reel, events) {
  const f = { stage: 'start', startedAt: nowIso(), attempts: 0, ...(reel.facebook || {}) };
  f.attempts += 1;
  f.checkedAt = nowIso();
  const setF = (patch) => Object.assign(f, patch, { updatedAt: nowIso() });
  const failF = (error, stage = 'failed') => { setF({ stage, error }); events.push(`fb-reel:${stage}`); };
  try {
    if (Date.now() - Date.parse(f.startedAt) > PIPELINE_TIMEOUT_MS) failF('Timed out after 4 hours');
    else switch (f.stage) {
      case 'start': {
        const s = await graph(env, 'POST', `${env.FB_PAGE_ID}/video_reels`, { upload_phase: 'start' });
        if (!s.ok || !s.data?.video_id) {
          if (isPermissionError(s)) { failF(`Facebook refused: ${s.error}. The page token needs pages_manage_posts.`, 'blocked'); break; }
          setF({ error: s.error || 'Facebook gave no video id' }); if (f.attempts > 6) failF(f.error); break;
        }
        setF({ stage: 'upload', videoId: String(s.data.video_id), error: null });
        events.push('fb-reel:start');
        break;
      }
      case 'upload': {
        const u = await fbUploadFromUrl(env, f.videoId, reel.mp4Url);
        if (!u.ok) { setF({ error: u.error }); if (f.attempts > 8) failF(u.error); break; }
        setF({ stage: 'publish', error: null });
        events.push('fb-reel:uploaded');
        break;
      }
      case 'publish': {
        const description = facebookDescription(captionFor(cfg, state, reel));
        const p = await graph(env, 'POST', `${env.FB_PAGE_ID}/video_reels`, { video_id: f.videoId, upload_phase: 'finish', video_state: 'PUBLISHED', description });
        if (!p.ok) {
          if (isPermissionError(p)) { failF(`Facebook refused: ${p.error}`, 'blocked'); break; }
          setF({ error: p.error }); if (f.attempts > 12) failF(p.error); break;
        }
        setF({ stage: 'processing', error: null });
        events.push('fb-reel:finish');
        break;
      }
      case 'processing': {
        const s = await graph(env, 'GET', f.videoId, { fields: 'status,permalink_url' });
        if (!s.ok) { setF({ error: s.error }); break; }
        const st = s.data.status || {};
        const vs = st.video_status;
        const failed = ['error', 'upload_failed', 'expired'].includes(vs) || st.processing_phase?.status === 'error' || st.publishing_phase?.status === 'error' || st.publishing_phase?.publish_status === 'error';
        if (failed) { failF(`Facebook could not process the video: ${st.processing_phase?.error?.message || st.uploading_phase?.error?.message || vs || 'unknown'}`); break; }
        const published = st.publishing_phase?.publish_status === 'published' || (vs === 'ready' && ['complete', 'completed'].includes(st.publishing_phase?.status));
        if (!published) break;
        const link = s.data.permalink_url || '';
        const permalink = link ? (link.startsWith('http') ? link : `https://www.facebook.com${link}`) : `https://www.facebook.com/reel/${f.videoId}`;
        setF({ stage: 'done', permalink, publishedAt: nowIso(), error: null });
        events.push('fb-reel:published');
        // The website link as the Page's first comment; the Reel stands either way
        if (state.kidSlug && !f.commentId) {
          const message = `Watch ${state.kidName || 'the'}${state.kidName ? "'s" : ''} whole live reveal on our website: https://sunshineonaranneyday.com/live/${state.kidSlug}/?src=facebook`;
          const c = await graph(env, 'POST', `${f.videoId}/comments`, { message });
          setF(c.ok ? { commentId: c.data?.id || null, commentError: null } : { commentError: c.error || 'unknown' });
          events.push(c.ok ? 'fb-reel:comment' : 'fb-reel:comment-failed');
        }
        // The designed cover as the Reel's picture (its first frame otherwise: a closed door, Dec 2026)
        await setFacebookCover(env, reel, events, f);
        break;
      }
      default:
        break;
    }
  } catch (e) {
    setF({ error: e.message || String(e) });
  }
  reel.facebook = f;
}

// ─── Dressed: the words, the cover and the words on the video (the 'look' stage) ───

const LOOK_TIMEOUT_MS = 25 * 60 * 1000;   // the whole look; past this the Reel goes as it is
const RUNNER_WAIT_MS = 12 * 60 * 1000;    // GitHub's runner; past this, the title alone through Stream
const RUNNER_SEND_MS = 6 * 60 * 1000;     // ...and nothing sent to its upload address by now: it never started
const lookStage = (cfg) => (cfg.look !== false || (cfg.words && cfg.words !== 'none') ? 'look' : 'instagram');

/** The words for a reel, from what it kept (an older Reel without them: from the kid's name alone) */
const wordsOf = (state, reel) => reel.words || reelWords({ name: state.kidName || '', slug: state.kidSlug || null });

/** The post's caption: staff's own for this Reel, else the Settings template filled from the kid's page */
export function captionFor(cfg, state, reel) {
  if (reel.caption) return reel.caption;
  return reelCaption(cfg.caption, wordsOf(state, reel), state);
}

async function advanceLook(env, config, cfg, state, reel, set, events, opts = {}) {
  const look = { step: 'words', startedAt: nowIso(), attempts: 0, notes: [], ...(reel.look || {}) };
  look.attempts += 1;
  const note = (n) => { look.notes = [...(look.notes || []), n].slice(-6); };
  const next = (step) => { look.step = step; look.attempts = 0; look.error = null; };
  const draw = opts.launch ? { launch: opts.launch } : {};
  try {
    if (Date.now() - Date.parse(look.startedAt) > LOOK_TIMEOUT_MS && look.step !== 'done') {
      note('Took more than 25 minutes, so the Reel went as it was');
      if (look.video?.watermarkUid) await stream.deleteWatermark(env, look.video.watermarkUid).catch(() => {});
      next('done');
    }
    switch (look.step) {
      case 'words': {
        const k = env.DB ? await kidForReel(env.DB, state.kidSlug) : null;
        reel.words = reelWords(k?.kid || { name: state.kidName || '', slug: state.kidSlug || null }, { sponsors: k?.sponsors || [] });
        // What's said, for a cut chosen in the admin (the captions weren't read for it)
        if (cfg.words === 'said' && !reel.said && reel.start != null && reel.end != null) {
          const vtt = await stream.getCaptionsVtt(env, reel.sourceUid, 'en');
          if (vtt) reel.said = saidLines(parseVtt(vtt), reel.start, reel.end);
        }
        events.push('reel:words');
        next(cfg.look !== false ? 'cover' : 'video');
        break;
      }
      case 'cover': {
        if (!env.BROWSER && !opts.launch) { note('No browser here (the BROWSER binding), so no designed cover'); next('video'); break; }
        if (!env.CF_IMAGES_TOKEN && !opts.launch) { note('No Cloudflare Images token here, so no designed cover'); next('video'); break; }
        const w = wordsOf(state, reel);
        const anchor = reel.coverSeconds ?? (reel.momentSeconds != null ? reel.momentSeconds + 3 : (reel.start + reel.end) / 2);
        const frames = coverFrames(config.customerCode, reel.sourceUid, anchor, { start: reel.start ?? 0, end: reel.end ?? Infinity });
        const [pic] = await drawPictures(env, [{ look: 'cover', args: { frames, name: w.name, room: w.room, label: 'Reveal day' } }], draw);
        if (!pic?.ok) {
          look.error = pic?.error || 'unknown';
          if (look.attempts >= 3) { note(`No designed cover (${look.error}): Instagram takes the frame, Facebook its first`); next('video'); }
          break;
        }
        const frame = pic.placed?.frame || frames[0];
        const url = await keepPicture(env, pic, `reels/${state.broadcastId}-cover`);
        look.cover = { url, frame, at: frameSeconds(frame), faces: pic.placed?.faces ?? null };
        if (pic.note) note(`Faces not looked for (${pic.note}): the words sit low`);
        events.push('reel:cover');
        next('video');
        break;
      }
      case 'video': {
        const mode = look.forceTitle ? 'title' : cfg.words === 'none' ? 'none' : cfg.words === 'title' ? 'title' : 'said';
        if (mode === 'none') { next('done'); break; }
        if (!(mode === 'said' && runnerConfigured(env)) && !env.BROWSER && !opts.launch) { note('No browser here (the BROWSER binding), so no words on the video'); next('done'); break; }
        const w = wordsOf(state, reel);
        const r = await wordsOnVideo(env, mode, { clipUrl: reel.rawMp4Url || reel.mp4Url, title: w.hook, label: 'Reveal day', said: reel.said || [], name: `${state.kidName || 'Reveal'} Reel` }, draw);
        if (!r.ok) {
          look.error = r.error;
          if (look.attempts >= 3) { note(`No words on the video (${r.error})`); next('done'); }
          break;
        }
        look.video = { uid: r.uid, via: r.via, watermarkUid: r.watermarkUid || null, mode, startedAt: nowIso() };
        if (r.note) note(r.note);
        events.push(`reel:words-${r.via}`);
        next('wait');
        break;
      }
      case 'wait': {
        const v = look.video;
        const r = await wordsVideoReady(env, v);
        if (r.state === 'ready') {
          set({ mp4Url: r.mp4Url });
          look.video = { ...v, mp4Url: r.mp4Url, readyAt: nowIso() };
          events.push('reel:words-ready');
          next('done');
          break;
        }
        const waited = Date.now() - Date.parse(v.startedAt);
        const neverSent = v.via === 'github' && r.notSent && waited > RUNNER_SEND_MS;
        if (r.state === 'failed' || neverSent || (v.via === 'github' && waited > RUNNER_WAIT_MS) || waited > 2 * RUNNER_WAIT_MS) {
          const why = r.state === 'failed' ? r.error : neverSent ? `nothing came from it in ${Math.round(waited / 60000)} minutes (are GitHub Actions on for the repository?)` : `not ready after ${Math.round(waited / 60000)} minutes`;
          if (v.via === 'github') {
            note(`GitHub's runner: ${why}. The title alone instead`);
            await stream.deleteVideo(env, v.uid).catch(() => {});
            look.forceTitle = true;
            next('video');
          } else {
            note(`Stream: ${why}. Posted without words on the video`);
            if (v.watermarkUid) await stream.deleteWatermark(env, v.watermarkUid).catch(() => {});
            next('done');
          }
        }
        break;
      }
      default:
        next('done');
    }
  } catch (e) {
    look.error = e.message || String(e);
    if (look.attempts >= 4) { note(`${look.step}: ${look.error}`); next(look.step === 'words' ? 'cover' : look.step === 'cover' ? 'video' : 'done'); }
  }
  reel.look = look;
  if (look.step === 'done') {
    look.doneAt = look.doneAt || nowIso();
    if (!look.redress) set({ stage: 'instagram' });
    events.push('reel:dressed');
  }
}

// ─── Facebook: the Reel's picture ───────────────────────────────────

/** A posted Facebook Reel still without the designed cover (tried three times at most) */
function facebookCoverOpen(env, reel) {
  const f = reel?.facebook;
  return !!(env.FB_PAGE_TOKEN && f?.stage === 'done' && f.videoId && reel.look?.cover?.url && !f.cover && (f.coverTries || 0) < 3);
}

/** POST /{video}/thumbnails source=<the cover>, is_preferred=true (Graph's custom video thumbnail). Never throws */
async function setFacebookCover(env, reel, events, f = reel.facebook) {
  if (!f?.videoId || !reel.look?.cover?.url || f.cover) return;
  f.coverTries = (f.coverTries || 0) + 1;
  try {
    const img = await fetch(jpegOf(reel.look.cover.url), { signal: AbortSignal.timeout(20000) });
    if (!img.ok) throw new Error(`the cover answered ${img.status}`);
    const form = new FormData();
    form.append('source', new Blob([await img.arrayBuffer()], { type: 'image/jpeg' }), 'cover.jpg');
    form.append('is_preferred', 'true');
    form.append('access_token', env.FB_PAGE_TOKEN);
    const res = await fetch(`${FB_GRAPH}/${encodeURIComponent(f.videoId)}/thumbnails`, { method: 'POST', body: form, signal: AbortSignal.timeout(30000) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) throw new Error(data.error?.message || `Facebook answered ${res.status}`);
    f.cover = 'set';
    f.coverError = null;
    events.push('fb-reel:cover');
  } catch (e) {
    f.coverError = e.message || String(e);
    if (f.coverTries >= 3) { f.cover = 'failed'; events.push('fb-reel:cover-failed'); }
  }
  if (f === reel.facebook) reel.facebook = { ...f };
}

/** The reveal's own Facebook live (API mode) still without the cover as its video's picture */
function facebookLiveOpen(env, cfg, state, reel) {
  const fl = reel?.facebookLive;
  return !!(env.FB_PAGE_TOKEN && cfg.look !== false && state.fb?.liveVideoId && reel.look?.cover?.url && (!fl || (!['set', 'failed'].includes(fl.cover) && (fl.tries || 0) < 3)));
}

/** The live's recorded video (LiveVideo → video{id}) gets the cover, the same way as the Reel's. Never throws */
async function setFacebookLiveCover(env, state, reel, events) {
  const fl = { tries: 0, ...(reel.facebookLive || {}) };
  fl.tries += 1;
  try {
    if (!fl.videoId) {
      const lv = await graph(env, 'GET', state.fb.liveVideoId, { fields: 'video{id},status' });
      if (!lv.ok) throw new Error(lv.error);
      if (lv.data?.status === 'LIVE') { fl.tries -= 1; reel.facebookLive = fl; return; } // still on air
      fl.videoId = lv.data?.video?.id || null;
      if (!fl.videoId) throw new Error('Facebook gave no video for the live');
    }
    const f = { videoId: fl.videoId };
    await setFacebookCover(env, reel, events, f);
    if (f.cover === 'set') { fl.cover = 'set'; fl.error = null; events.push('fb-live:cover'); } else throw new Error(f.coverError || 'not set');
  } catch (e) {
    fl.error = e.message || String(e);
    if (fl.tries >= 3) fl.cover = 'failed';
  }
  reel.facebookLive = fl;
}

// ─── YouTube: the Short, and the reveal's own video ─────────────────

const SHORT_MAX_LENGTH = 180;            // YouTube files an upright video of 3 minutes or less under Shorts
const SHORT_DONE = ['done', 'failed', 'blocked', 'skipped'];
const BEFORE_POSTING = ['pending', 'captions', 'window', 'clipping', 'download', 'look'];

/** Is a YouTube Short wanted and not finished? (after the look, so it's the dressed clip) */
function shortOpen(env, cfg, reel) {
  if ((cfg.youtube === false && !reel.shortAsked) || !oauthConfigured(env) || reel.stage === 'skipped') return false;
  if (reel.short && SHORT_DONE.includes(reel.short.stage)) return false;
  if (!reel.mp4Url || BEFORE_POSTING.includes(reel.stage)) return false;
  // Only the dressed clip (a Reel from before Dec 2026 waits for "Finish on YouTube and Facebook")
  if (reel.look?.step !== 'done' && !(cfg.look === false && cfg.words === 'none')) return false;
  return reel.start != null && reel.end != null && reel.end - reel.start <= SHORT_MAX_LENGTH;
}

/** The reveal's own live on YouTube (the first that went on air, not a framing check) → { id, status } or null */
async function revealLive(DB, broadcastId) {
  const rec = await readYouTubeRecord(DB).catch(() => null);
  return (rec?.lives || []).filter((l) => l.for === broadcastId && l.aired && !l.framingCheck && l.status !== 'deleted')
    .sort((a, b) => Date.parse(a.made || 0) - Date.parse(b.made || 0))[0] || null;
}

const nextPacificMidnight = (now = Date.now()) => {
  // YouTube's quota resets at midnight Pacific: an hour after it, to be safe
  const d = new Date(now);
  const pacific = new Date(d.toLocaleString('en-US', { timeZone: 'America/Los_Angeles' }));
  const ms = (24 - pacific.getHours()) * 3600e3 - pacific.getMinutes() * 60e3 + 3600e3;
  return new Date(now + ms).toISOString();
};

async function advanceShort(env, cfg, state, reel, events) {
  const sh = { stage: 'upload', startedAt: nowIso(), attempts: 0, ...(reel.short || {}) };
  if (sh.retryAt && Date.now() < Date.parse(sh.retryAt)) return;
  sh.attempts += 1;
  sh.checkedAt = nowIso();
  try {
    switch (sh.stage) {
      case 'upload': {
        const res = await fetch(reel.mp4Url, { signal: AbortSignal.timeout(90000) });
        if (!res.ok) throw new Error(`the Reel's MP4 answered ${res.status}`);
        const bytes = await res.arrayBuffer();
        const live = await revealLive(env.DB, state.broadcastId);
        const snippet = shortSnippet(wordsOf(state, reel), { revealUrl: live ? `https://youtu.be/${live.id}` : '' });
        const up = await uploadVideo(env, { bytes, snippet, status: { privacyStatus: 'public', selfDeclaredMadeForKids: false, embeddable: true, publicStatsViewable: true } });
        Object.assign(sh, { stage: 'processing', videoId: up.id, url: `https://www.youtube.com/shorts/${up.id}`, attempts: 0, error: null, retryAt: null });
        events.push('short:uploaded');
        break;
      }
      case 'processing': {
        const st = await videoState(env, sh.videoId);
        if (!st) { Object.assign(sh, { stage: 'failed', error: 'YouTube has no such video any more' }); events.push('short:failed'); break; }
        if (st.uploadStatus === 'rejected' || st.uploadStatus === 'failed') { Object.assign(sh, { stage: 'failed', error: `YouTube ${st.uploadStatus} it: ${st.rejectionReason || st.failureReason || 'no reason given'}` }); events.push('short:failed'); break; }
        if (st.uploadStatus !== 'processed' && Date.now() - Date.parse(sh.startedAt) < 30 * 60e3) break;
        if (st.privacyStatus !== 'public') sh.note = `YouTube shows it as ${st.privacyStatus}`;
        Object.assign(sh, { stage: 'thumbnail', attempts: 0 });
        break;
      }
      case 'thumbnail': {
        if (reel.look?.cover?.url) {
          try {
            const img = await fetch(jpegOf(reel.look.cover.url), { signal: AbortSignal.timeout(20000) });
            if (!img.ok) throw new Error(`the cover answered ${img.status}`);
            await setThumbnail(env, sh.videoId, await img.arrayBuffer());
            sh.thumb = 'set';
          } catch (e) { sh.thumb = e.message || String(e); }
        }
        Object.assign(sh, { stage: 'done', publishedAt: nowIso(), error: null });
        events.push('short:published');
        break;
      }
      default:
        break;
    }
  } catch (e) {
    sh.error = e.message || String(e);
    if (e.reason === 'quotaExceeded' || e.reason === 'uploadLimitExceeded' || e.reason === 'dailyLimitExceeded') { sh.retryAt = nextPacificMidnight(); sh.attempts = 0; sh.error = `YouTube's daily quota is used up; trying again after midnight Pacific (${e.reason})`; }
    else if (e.reason === 'invalid_grant' || e.status === 401 || (e.status === 403 && /insufficient|forbidden|permission/i.test(e.message))) { sh.stage = 'blocked'; events.push('short:blocked'); }
    else if (sh.attempts >= 6) { sh.stage = 'failed'; events.push('short:failed'); }
  }
  reel.short = sh;
}

/** The reveal's own YouTube video is dressed once the cover's frame is known, whether or not a Short goes up */
function revealVideoOpen(env, cfg, reel) {
  if (cfg.look === false || !oauthConfigured(env) || reel.stage === 'skipped') return false;
  if (reel.revealVideo && ['done', 'failed', 'skipped'].includes(reel.revealVideo.stage)) return false;
  return reel.look?.step === 'done';
}

/** Where the moment is in the YouTube video: the recording's second, less the time YouTube went live after it began */
async function momentOnYouTube(env, reel, videoId) {
  const moment = reel.momentSeconds ?? reel.coverSeconds ?? null;
  if (moment == null) return { at: null, duration: null };
  let offset = 8, duration = null;
  try {
    const [b, v, s] = await Promise.all([
      ytCall(env, 'GET', 'liveBroadcasts', { part: 'snippet', id: videoId }).catch(() => null),
      ytCall(env, 'GET', 'videos', { part: 'contentDetails', id: videoId }).catch(() => null),
      stream.getVideo(env, reel.sourceUid).catch(() => null),
    ]);
    const ytStart = Date.parse(b?.items?.[0]?.snippet?.actualStartTime || '');
    const recStart = Date.parse(s?.result?.created || '');
    // YouTube's recording begins about 10 s before the live's actualStartTime (Colin's, Dec 4 2026: on air at
    // 26.4 s into Stream's recording, the door opening at 7:00 of the video and 7:16 of the recording)
    if (Number.isFinite(ytStart) && Number.isFinite(recStart) && ytStart > recStart && ytStart - recStart < 15 * 60e3) offset = Math.max(0, (ytStart - recStart) / 1000 - 10);
    const iso = v?.items?.[0]?.contentDetails?.duration || '';
    const m = iso.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
    if (m) duration = (Number(m[1] || 0) * 3600) + (Number(m[2] || 0) * 60) + Number(m[3] || 0);
  } catch { /* the guess stands */ }
  // A few seconds early, so the jump lands before the door opens
  return { at: Math.max(0, Math.round(moment - offset - 5)), duration };
}

async function advanceRevealVideo(env, config, cfg, state, reel, events, opts = {}) {
  const rv = { stage: 'find', startedAt: nowIso(), attempts: 0, ...(reel.revealVideo || {}) };
  rv.attempts += 1;
  rv.checkedAt = nowIso();
  const w = wordsOf(state, reel);
  try {
    switch (rv.stage) {
      case 'find': {
        const live = await revealLive(env.DB, state.broadcastId);
        if (!live) {
          if (Date.now() - Date.parse(rv.startedAt) > 30 * 60e3) { Object.assign(rv, { stage: 'skipped', note: 'This reveal had no YouTube live from the site' }); }
          break;
        }
        if (live.status !== 'complete') break; // still on air, or not yet ended by the site
        Object.assign(rv, { stage: 'thumbnail', videoId: live.id, attempts: 0 });
        break;
      }
      case 'thumbnail': {
        const frame = reel.look?.cover?.frame;
        if (frame) {
          const [pic] = await drawPictures(env, [{ look: 'thumb', args: { photoUrl: frame, name: w.name, room: w.room, label: 'Reveal day' } }], opts.launch ? { launch: opts.launch } : {});
          if (!pic?.ok) { rv.error = pic?.error; if (rv.attempts < 3) break; rv.thumb = pic?.error || 'not drawn'; }
          else { await setThumbnail(env, rv.videoId, pic.bytes); rv.thumb = 'set'; events.push('youtube-reveal:thumbnail'); }
        }
        Object.assign(rv, { stage: 'words', attempts: 0, error: null });
        break;
      }
      case 'words': {
        // The Short first, so its link goes in (half an hour at most)
        const sh = reel.short;
        const waiting = shortOpen(env, cfg, reel) || (sh && !SHORT_DONE.includes(sh.stage));
        if (waiting && Date.now() - Date.parse(rv.startedAt) < 30 * 60e3) break;
        const { at, duration } = await momentOnYouTube(env, reel, rv.videoId);
        const snippet = revealSnippet(w, { momentAt: at, duration, shortUrl: sh?.stage === 'done' ? sh.url : '' });
        await updateSnippet(env, rv.videoId, snippet);
        Object.assign(rv, { stage: 'playlist', title: snippet.title, momentAt: at, attempts: 0, error: null });
        events.push('youtube-reveal:words');
        break;
      }
      case 'playlist': {
        const lists = await roomPlaylists(env, w.rooms || []);
        for (const pl of lists) await addToPlaylist(env, pl.id, rv.videoId);
        Object.assign(rv, { stage: 'done', playlists: lists.map((pl) => pl.title), doneAt: nowIso(), error: null });
        events.push('youtube-reveal:done');
        break;
      }
      default:
        break;
    }
  } catch (e) {
    rv.error = e.message || String(e);
    if (e.reason === 'quotaExceeded') { /* tried again at the next look */ }
    else if (rv.attempts >= 5) { rv.stage = 'failed'; events.push('youtube-reveal:failed'); }
  }
  reel.revealVideo = rv;
}
