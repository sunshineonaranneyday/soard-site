/**
 * The reveal on YouTube after it airs: its Short, and the reveal video's own picture and words
 * ============================================================================================
 * Peter, Dec 4 2026: "when posting the reveals and shorts, reels, etc on YT, FB, insta, are you putting best in
 * class thumbs". Until then nothing went to YouTube Shorts, and the reveal's video kept the website's "Live
 * reveal" card and "live on Friday at 2:00 PM" after it had aired.
 *
 *   uploadVideo(env, { bytes, snippet, status })  a video through YouTube's resumable upload → its id
 *     (the same Reel cut, so YouTube files it under Shorts: upright and under 3 minutes). Tried on the
 *     channel Dec 4 2026: an upload from this Google project goes up and can be made public, not locked private
 *   videoState(env, id)                         uploadStatus, privacy, a rejection's reason
 *   setThumbnail(env, id, bytes)                the custom picture (thumbnails.set, 50 units)
 *   updateSnippet(env, id, snippet)             title, description, tags, category (videos.update, 50 units)
 *   roomPlaylists(env, rooms) / addToPlaylist   the channel's room playlists (docs/youtube-api.md)
 *
 * Quota: an upload is 1,600 of the project's 10,000 a day (shared with the reveal's live and scripts/youtube.mjs).
 */

import { accessToken, ytCall, UPLOAD_API } from './_youtube-auth.js';

/** The channel's playlist for each kind of room (docs/youtube-api.md → Playlists) */
export const ROOM_PLAYLISTS = [
  [/bath/i, 'Accessible Bathroom Makeovers'],
  [/bed/i, 'Dream Bedroom Makeovers'],
  [/therapy|sensory/i, 'Therapy & Sensory Room Makeovers'],
];

/** Upload a video (bytes in hand) → { id, status } ; a refusal throws with .status and .reason */
export async function uploadVideo(env, { bytes, snippet, status }, { fetchImpl = fetch } = {}) {
  const token = await accessToken(env, { fetchImpl });
  const start = await fetchImpl(`${UPLOAD_API}/videos?uploadType=resumable&part=snippet,status`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-type': 'video/mp4', 'x-upload-content-length': String(bytes.byteLength) },
    body: JSON.stringify({ snippet, status }),
    signal: AbortSignal.timeout(20000),
  });
  const where = start.headers.get('location');
  if (!start.ok || !where) {
    const data = await start.json().catch(() => ({}));
    const err = new Error(`YouTube refused the upload: ${String(data.error?.message || start.status).replace(/<[^>]*>/g, '')}`);
    err.status = start.status;
    err.reason = data.error?.errors?.[0]?.reason || null;
    throw err;
  }
  const put = await fetchImpl(where, { method: 'PUT', headers: { 'content-type': 'video/mp4' }, body: bytes, signal: AbortSignal.timeout(120000) });
  const data = await put.json().catch(() => ({}));
  if (!put.ok || !data.id) {
    const err = new Error(`YouTube didn't take the video: ${String(data.error?.message || put.status).replace(/<[^>]*>/g, '')}`);
    err.status = put.status;
    err.reason = data.error?.errors?.[0]?.reason || null;
    throw err;
  }
  return { id: data.id, status: data.status || null };
}

/** → { uploadStatus, privacyStatus, rejectionReason, failureReason } or null when YouTube has no such video */
export async function videoState(env, id, { fetchImpl = fetch } = {}) {
  const d = await ytCall(env, 'GET', 'videos', { part: 'status', id }, null, { fetchImpl });
  const s = d.items?.[0]?.status;
  return s ? { uploadStatus: s.uploadStatus, privacyStatus: s.privacyStatus, rejectionReason: s.rejectionReason || null, failureReason: s.failureReason || null } : null;
}

export function setThumbnail(env, id, bytes, { fetchImpl = fetch, type = 'image/jpeg' } = {}) {
  return ytCall(env, 'POST', 'thumbnails/set', { videoId: id }, null, { fetchImpl, upload: { bytes, type } });
}

/** Change a video's words (title, description, tags, category, language); YouTube wants the category with them */
export function updateSnippet(env, id, snippet, { fetchImpl = fetch } = {}) {
  return ytCall(env, 'PUT', 'videos', { part: 'snippet' }, { id, snippet }, { fetchImpl });
}

/** A video's snippet as YouTube has it (its scheduled and actual times are on the live broadcast, not here) */
export async function videoSnippet(env, id, { fetchImpl = fetch } = {}) {
  const d = await ytCall(env, 'GET', 'videos', { part: 'snippet,liveStreamingDetails', id }, null, { fetchImpl });
  return d.items?.[0] || null;
}

/** The channel's playlists for these rooms (by their titles) → [{ id, title }] */
export async function roomPlaylists(env, rooms, { fetchImpl = fetch } = {}) {
  const want = [...new Set((rooms || []).flatMap((r) => ROOM_PLAYLISTS.filter(([re]) => re.test(r)).map(([, t]) => t)))];
  if (!want.length) return [];
  const d = await ytCall(env, 'GET', 'playlists', { part: 'snippet', mine: true, maxResults: 50 }, null, { fetchImpl });
  return (d.items || []).filter((p) => want.includes(p.snippet?.title)).map((p) => ({ id: p.id, title: p.snippet.title }));
}

/** Put a video in a playlist, unless it's there already → 'added' | 'there' */
export async function addToPlaylist(env, playlistId, videoId, { fetchImpl = fetch } = {}) {
  const have = await ytCall(env, 'GET', 'playlistItems', { part: 'id', playlistId, videoId, maxResults: 1 }, null, { fetchImpl }).catch(() => ({ items: [] }));
  if (have.items?.length) return 'there';
  await ytCall(env, 'POST', 'playlistItems', { part: 'snippet' }, { snippet: { playlistId, resourceId: { kind: 'youtube#video', videoId } } }, { fetchImpl });
  return 'added';
}
