/**
 * A reveal's Reel dressed end to end (functions/api/_broadcast-reel.js → the look, Instagram's cover_url, the
 * Facebook Reel's cover, the YouTube Short, the reveal's own YouTube video), on Colin's reveal as it was on
 * Dec 4 2026: his page, his sponsors, his cut (7:10 to 7:30), what Stream's captions heard in it. Cloudflare's
 * browser, Stream, Images, GitHub, Instagram, Facebook and YouTube are stand-ins that answer as the real ones do.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as reels from '../functions/api/_broadcast-reel.js';
import { forgetToken } from '../functions/api/_youtube-auth.js';

const COLIN = {
  name: 'Colin', roomTypes: ['Accessible Bathroom'], bathroomCount: 1, sponsors: ['beazer', 'cpwc'],
  heroImage: 'https://imagedelivery.net/ROYFuPmfN2vPS6mt5sCkZQ/kids/colin/hero.jpeg/public',
  heroSummary: "Colin lives with STXBP1, a rare neurological disorder affecting his movement and independence. Thanks to Beazer Homes & the Chattahoochee Plantation Women's Club, SOARD is providing him with an accessible bathroom.",
  bio: '<p>Colin’s diagnosis took years. His mother searched for answers until he learned he had STXBP1.</p>',
};
const VTT = `WEBVTT

00:07:11.346 --> 00:07:12.986
Oh, hold it.

00:07:13.080 --> 00:07:16.380
Ready Colin? Here we go. Slide the door.

00:07:16.840 --> 00:07:17.920
Oh my goodness.

00:07:18.380 --> 00:07:19.900
Hold on. No way.`;

const SRC = '2167f7310e6493624b3dba7f806c6d93';
const COVER = 'https://imagedelivery.net/ROYFuPmfN2vPS6mt5sCkZQ/reels/b1-cover/public';
const COVER_JPEG = 'https://imagedelivery.net/ROYFuPmfN2vPS6mt5sCkZQ/reels/b1-cover/format=jpeg,quality=92';

/** D1 as the reel reads it: the kid's page, the partners, the site's YouTube lives */
function fakeDB({ youtubeLive = true } = {}) {
  const rows = {
    kids: { colin: { data: JSON.stringify(COLIN) } },
    partners: [{ slug: 'beazer', name: 'Beazer Homes' }, { slug: 'cpwc', name: 'CPWC' }],
    youtube: { data: JSON.stringify({ lives: youtubeLive ? [{ id: 'ytlive1', for: 'b1', aired: true, status: 'complete', made: '2026-12-01T10:00:00Z' }] : [] }) },
  };
  return {
    prepare(sql) {
      return {
        bind: (...args) => ({
          first: async () => (/FROM kids/.test(sql) ? rows.kids[args[0]] || null : /site_config/.test(sql) && args[0] === 'youtube-live' ? rows.youtube : null),
          all: async () => ({ results: /FROM partners/.test(sql) ? rows.partners.filter((p) => args.includes(p.slug)) : [] }),
          run: async () => ({}),
        }),
      };
    },
  };
}

/** Cloudflare's browser: every page "drawn", the cover having picked the frame at 7:22 */
function fakeLaunch(seen) {
  return async () => ({
    newPage: async () => {
      let html = '';
      return {
        setViewport: async () => {},
        setContent: async (h) => { html = h; seen.pages.push(h.includes('class="drawn"') ? 'cover' : h.includes('class="photo"') ? 'thumb' : 'overlay'); },
        waitForFunction: async () => {},
        evaluate: async () => ({ placed: html.includes('class="drawn"') ? { frame: `https://customer-cuav5h47lgfe96ql.cloudflarestream.com/${SRC}/thumbnails/thumbnail.jpg?time=442s&width=1080&height=1920&fit=crop`, faces: 2 } : null, error: null }),
        screenshot: async () => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]),
        close: async () => {},
      };
    },
    close: async () => {},
  });
}

/** Stream, Images, GitHub, Instagram, Facebook and YouTube */
function mockWorld({ dispatch = 204, wordsPolls = 2, igRefusesCover = false } = {}) {
  const seen = { pages: [], calls: [], dispatch: null, images: 0, container: null, fbThumb: null, ytUpload: null, ytSnippet: null, ytThumbs: [], playlistAdds: [], watermark: null, copy: null, deleted: [] };
  let wordsGets = 0, wordsDownloads = false;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (init.method || 'GET').toUpperCase();
    const bare = url.split('?')[0];
    seen.calls.push(`${method} ${bare}`);
    const json = (o, status = 200, headers = {}) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json', ...headers } });
    const cf = 'https://api.cloudflare.com/client/v4/accounts/acct';
    // Stream
    if (bare === `${cf}/stream/${SRC}` && method === 'GET') return json({ success: true, result: { uid: SRC, duration: 757, created: '2026-12-04T19:00:00Z', liveInput: 'in1', status: { state: 'ready' } } });
    if (bare === `${cf}/stream/${SRC}/captions/en/vtt`) return new Response(VTT, { status: 200 });
    if (bare === `${cf}/stream/direct_upload` && method === 'POST') return json({ success: true, result: { uid: 'words1', uploadURL: 'https://upload.cloudflarestream.com/one-time-abc' } });
    if (bare === `${cf}/stream/watermarks` && method === 'POST') { seen.watermark = [...init.body.keys()]; return json({ success: true, result: { uid: 'wm1' } }); }
    if (bare === `${cf}/stream/watermarks/wm1` && method === 'DELETE') { seen.deleted.push('wm1'); return json({ success: true }); }
    if (bare === `${cf}/stream/copy` && method === 'POST') { seen.copy = JSON.parse(init.body); return json({ success: true, result: { uid: 'words1' } }); }
    if (bare === `${cf}/stream/words1` && method === 'GET') { wordsGets++; return json({ success: true, result: { uid: 'words1', duration: 20, status: { state: wordsGets >= wordsPolls ? 'ready' : 'inprogress' } } }); }
    if (bare === `${cf}/stream/words1` && method === 'DELETE') { seen.deleted.push('words1'); return json({ success: true }); }
    if (bare === `${cf}/stream/words1/downloads` && method === 'GET') return json({ success: true, result: wordsDownloads ? { default: { status: 'ready', url: 'https://customer-cuav5h47lgfe96ql.cloudflarestream.com/words1/downloads/default.mp4' } } : {} });
    if (bare === `${cf}/stream/words1/downloads` && method === 'POST') { wordsDownloads = true; return json({ success: true, result: { default: { status: 'inprogress' } } }); }
    if (bare === 'https://customer-cuav5h47lgfe96ql.cloudflarestream.com/words1/downloads/default.mp4') return new Response(new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]), { status: 200 });
    // Cloudflare Images
    if (bare === `${cf}/images/v1` && method === 'POST') { seen.images++; return json({ success: true, result: { id: 'reels/b1-cover', variants: [COVER] } }); }
    if (bare === COVER_JPEG) return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9]), { status: 200, headers: { 'content-type': 'image/jpeg' } });
    // GitHub
    if (bare === 'https://api.github.com/repos/sunshineonaranneyday/soard-site/dispatches') { seen.dispatch = { auth: init.headers.Authorization, ...JSON.parse(init.body) }; return new Response(dispatch === 204 ? null : 'Not Found', { status: dispatch }); }
    // Instagram
    const G = 'https://graph.facebook.com/v25.0';
    if (bare === `${G}/page1` && method === 'GET') return json({ instagram_business_account: { id: 'ig1', username: 'sunshineonaranneyday' } });
    if (bare === `${G}/ig1/media` && method === 'POST') {
      const b = Object.fromEntries(new URLSearchParams(init.body));
      if (igRefusesCover && b.cover_url) return json({ error: { message: 'The cover image could not be fetched', code: 9004 } }, 400);
      seen.container = b;
      return json({ id: 'cont1' });
    }
    if (bare === `${G}/cont1`) return json({ status_code: 'FINISHED' });
    if (bare === `${G}/ig1/media_publish`) return json({ id: 'media1' });
    if (bare === `${G}/media1`) return json({ permalink: 'https://www.instagram.com/reel/COLIN/' });
    // Facebook
    if (bare === `${G}/page1/video_reels` && method === 'POST') { const b = Object.fromEntries(new URLSearchParams(init.body)); return json(b.upload_phase === 'start' ? { video_id: '9001' } : { success: true }); }
    if (bare === 'https://rupload.facebook.com/video-upload/v25.0/9001') { seen.fbUpload = init.headers?.file_url || null; return json({ success: true }); }
    if (bare === `${G}/9001` && method === 'GET') return json({ id: '9001', permalink_url: '/reel/9001/', status: { video_status: 'ready', publishing_phase: { status: 'complete', publish_status: 'published' } } });
    if (bare === `${G}/9001/comments`) return json({ id: '9001_1' });
    if (bare === `${G}/9001/thumbnails` && method === 'POST') { seen.fbThumb = { preferred: init.body.get('is_preferred'), hasSource: !!init.body.get('source') }; return json({ success: true }); }
    if (bare === `${G}/lv1` && method === 'GET') return json({ status: 'VOD', video: { id: '7001' } });
    if (bare === `${G}/7001/thumbnails` && method === 'POST') { seen.fbLiveThumb = init.body.get('is_preferred'); return json({ success: true }); }
    // YouTube
    if (bare === 'https://oauth2.googleapis.com/token') return json({ access_token: 'yt-token', expires_in: 3600 });
    if (bare === 'https://www.googleapis.com/upload/youtube/v3/videos' && method === 'POST') { seen.ytUpload = JSON.parse(init.body); return json({}, 200, { location: 'https://www.googleapis.com/upload/youtube/v3/videos?upload_id=session1' }); }
    if (url === 'https://www.googleapis.com/upload/youtube/v3/videos?upload_id=session1' && method === 'PUT') return json({ id: 'short1', status: { uploadStatus: 'uploaded', privacyStatus: 'public' } });
    if (bare === 'https://www.googleapis.com/upload/youtube/v3/thumbnails/set') { seen.ytThumbs.push(new URL(url).searchParams.get('videoId')); return json({ items: [{}] }); }
    if (bare === 'https://www.googleapis.com/youtube/v3/videos' && method === 'GET') {
      const part = new URL(url).searchParams.get('part');
      if (part === 'status') return json({ items: [{ status: { uploadStatus: 'processed', privacyStatus: 'public' } }] });
      if (part === 'contentDetails') return json({ items: [{ contentDetails: { duration: 'PT12M37S' } }] });
    }
    if (bare === 'https://www.googleapis.com/youtube/v3/videos' && method === 'PUT') { seen.ytSnippet = JSON.parse(init.body); return json(seen.ytSnippet); }
    if (bare === 'https://www.googleapis.com/youtube/v3/liveBroadcasts' && method === 'GET') return json({ items: [{ snippet: { actualStartTime: '2026-12-04T19:00:09Z' } }] });
    if (bare === 'https://www.googleapis.com/youtube/v3/playlists') return json({ items: [{ id: 'plBath', snippet: { title: 'Accessible Bathroom Makeovers' } }, { id: 'plBed', snippet: { title: 'Dream Bedroom Makeovers' } }] });
    if (bare === 'https://www.googleapis.com/youtube/v3/playlistItems' && method === 'GET') return json({ items: [] });
    if (bare === 'https://www.googleapis.com/youtube/v3/playlistItems' && method === 'POST') { seen.playlistAdds.push(JSON.parse(init.body).snippet.playlistId); return json({ id: 'pi1' }); }
    return new Response('not mocked ' + method + ' ' + url, { status: 599 });
  };
  return { seen, restore: () => { globalThis.fetch = realFetch; } };
}

const ENV = (db = fakeDB()) => ({
  CF_ACCOUNT_ID: 'acct', CF_STREAM_TOKEN: 'stream-secret', CF_IMAGES_TOKEN: 'images-secret', FB_PAGE_ID: 'page1', FB_PAGE_TOKEN: 'page-secret',
  GITHUB_TOKEN: 'gh-secret', GITHUB_REPO: 'sunshineonaranneyday/soard-site',
  YOUTUBE_CLIENT_ID: 'cid', YOUTUBE_CLIENT_SECRET: 'csecret', YOUTUBE_REFRESH_TOKEN: 'refresh-secret', DB: db,
});
const CONFIG = (reelsCfg = {}) => ({ customerCode: 'cuav5h47lgfe96ql', reels: { ...reels.defaultReelConfig(), ...reelsCfg } });
const colinState = (reel) => ({ broadcastId: 'b1', kidSlug: 'colin', kidName: 'Colin', title: "Colin's Room Reveal", reel });
const finished = (r) => ['done', 'failed', 'blocked'].includes(r.stage) && ['done', 'failed', 'blocked'].includes(r.facebook?.stage) && (!r.look?.cover || r.facebookLive === undefined || r.facebookLive?.cover)
  && (!r.short || ['done', 'failed', 'blocked', 'skipped'].includes(r.short.stage)) && ['done', 'failed', 'skipped'].includes(r.revealVideo?.stage) && r.facebook?.cover;

async function runAll(env, config, state, seen, max = 60) {
  const stages = [];
  for (let i = 0; i < max && !finished(state.reel); i++) {
    state = (await reels.advanceReel(env, config, state, { force: true, launch: fakeLaunch(seen) })).state;
    stages.push(`${state.reel.stage}${state.reel.look ? `/${state.reel.look.step}` : ''}`);
  }
  return { state, stages };
}

test("Colin's Reel dressed: the cover from the moment, his words on the video by GitHub's runner, then Instagram, Facebook, a Short and the reveal video", async () => {
  forgetToken();
  const w = mockWorld();
  try {
    const reel = reels.startReel({}, SRC, null, { start: 430, end: 450, coverSeconds: 441 });
    const { state, stages } = await runAll(ENV(), CONFIG(), { ...colinState(reel), fb: { liveVideoId: 'lv1' } }, w.seen);
    const r = state.reel;
    assert.equal(r.stage, 'done', `${stages.join(' → ')} | ${r.error} | ${JSON.stringify(r.look)}`);
    // The reveal's own Facebook live gets the cover as its picture too
    assert.equal(r.facebookLive.cover, 'set', JSON.stringify(r.facebookLive));
    assert.equal(w.seen.fbLiveThumb, 'true');
    // The look: his page's words, what's said in the cut, the cover drawn from the sharpest frame and kept on Images
    assert.equal(r.words.hook, 'Colin sees his new accessible bathroom for the first time');
    assert.deepEqual(r.said.map((l) => l.text), ['Oh, hold it.', 'Ready Colin? Here we go. Slide the door.', 'Oh my goodness.', 'Hold on. No way.']);
    assert.equal(r.look.step, 'done');
    assert.equal(r.look.cover.url, COVER);
    assert.equal(r.look.cover.at, 442);
    assert.equal(r.look.video.via, 'github');
    // GitHub's runner got the clip, the words and a one-time upload address: never a key
    const d = w.seen.dispatch;
    assert.equal(d.event_type, 'reel-render');
    assert.equal(d.client_payload.clipUrl, `https://customer-cuav5h47lgfe96ql.cloudflarestream.com/${SRC}/clip.mp4?time=430s&duration=20s&filename=colin-reveal-reel.mp4`);
    assert.equal(d.client_payload.title, 'Colin sees his new accessible bathroom for the first time');
    assert.equal(d.client_payload.said.length, 4);
    assert.equal(d.client_payload.upload, 'https://upload.cloudflarestream.com/one-time-abc');
    assert.doesNotMatch(JSON.stringify(d.client_payload), /secret/);
    // Instagram: the dressed video, the designed cover (not a frame), his words
    assert.equal(w.seen.container.video_url, 'https://customer-cuav5h47lgfe96ql.cloudflarestream.com/words1/downloads/default.mp4');
    // (as a JPEG: Images answers /public with AVIF to whoever takes it)
    assert.equal(w.seen.container.cover_url, COVER_JPEG);
    assert.equal(w.seen.container.thumb_offset, undefined);
    assert.match(w.seen.container.caption, /^Colin sees his new accessible bathroom for the first time\.\n\nColin lives with STXBP1/);
    assert.match(w.seen.container.caption, /Thank you to Beazer Homes & the Chattahoochee Plantation Women’s Club for making it possible\./);
    // Facebook: the same dressed video (waited for look), and its Reel's picture is the cover
    assert.equal(r.facebook.stage, 'done');
    assert.equal(w.seen.fbUpload, 'https://customer-cuav5h47lgfe96ql.cloudflarestream.com/words1/downloads/default.mp4');
    assert.equal(r.facebook.cover, 'set');
    assert.deepEqual(w.seen.fbThumb, { preferred: 'true', hasSource: true });
    // The Short: public, not for kids, the hook as its title, the whole reveal linked
    assert.equal(r.short.stage, 'done', JSON.stringify(r.short));
    assert.equal(r.short.url, 'https://www.youtube.com/shorts/short1');
    assert.equal(w.seen.ytUpload.snippet.title, 'Colin sees his new accessible bathroom for the first time');
    assert.match(w.seen.ytUpload.snippet.description, /Watch Colin’s whole live reveal: https:\/\/youtu\.be\/ytlive1/);
    assert.deepEqual(w.seen.ytUpload.status, { privacyStatus: 'public', selfDeclaredMadeForKids: false, embeddable: true, publicStatsViewable: true });
    // The reveal's own video: the picture from the moment, the channel's title, the moment and the Short, its playlist
    assert.equal(r.revealVideo.stage, 'done', JSON.stringify(r.revealVideo));
    assert.deepEqual(w.seen.ytThumbs.sort(), ['short1', 'ytlive1']);
    assert.equal(w.seen.ytSnippet.id, 'ytlive1');
    assert.equal(w.seen.ytSnippet.snippet.title, 'Colin’s Accessible Bathroom Reveal');
    // 7:21 in the recording; YouTube on air 9 s in, its own recording from about 10 s before that; 5 s early: 7:16
    assert.match(w.seen.ytSnippet.snippet.description, /^0:00 Getting ready\n7:16 The reveal: Colin sees it\n8:01 Inside the new accessible bathroom$/m);
    assert.match(w.seen.ytSnippet.snippet.description, /The moment in under a minute: https:\/\/www\.youtube\.com\/shorts\/short1/);
    assert.deepEqual(w.seen.playlistAdds, ['plBath']);
    assert.deepEqual(r.revealVideo.playlists, ['Accessible Bathroom Makeovers']);
    assert.deepEqual(w.seen.pages.sort(), ['cover', 'thumb']);
    // Done: nothing more happens
    const again = await reels.advanceReel(ENV(), CONFIG(), state, { force: true, launch: fakeLaunch(w.seen) });
    assert.equal(again.state, state);
  } finally { w.restore(); }
});

test("GitHub's runner can't be started: the title alone, as a Stream watermark over a copy of the clip, removed once it's made", async () => {
  forgetToken();
  const w = mockWorld({ dispatch: 404 });
  try {
    const reel = reels.startReel({}, SRC, null, { start: 430, end: 450, coverSeconds: 441 });
    const { state } = await runAll(ENV(), CONFIG({ youtube: false }), colinState(reel), w.seen);
    const r = state.reel;
    assert.equal(r.look.video.via, 'stream');
    assert.ok(r.look.notes.some((n) => /GitHub's runner couldn't be started \(GitHub answered 404/.test(n)), r.look.notes.join(' | '));
    assert.ok(w.seen.deleted.includes('words1'), 'the unused upload is taken back');
    assert.deepEqual(w.seen.watermark, ['file', 'name', 'opacity', 'padding', 'scale', 'position']);
    assert.equal(w.seen.copy.watermark.uid, 'wm1');
    assert.match(w.seen.copy.url, /\/clip\.mp4\?time=430s&duration=20s/);
    assert.ok(w.seen.deleted.includes('wm1'), 'the watermark profile goes once the video is made');
    assert.equal(w.seen.container.video_url, 'https://customer-cuav5h47lgfe96ql.cloudflarestream.com/words1/downloads/default.mp4');
    assert.equal(r.short, undefined, 'Shorts switched off');
    assert.ok(w.seen.pages.includes('overlay'));
  } finally { w.restore(); }
});

test("a Reel posted before it could be dressed (Colin's on Dec 4): \"Finish on YouTube and Facebook\" dresses it, Instagram untouched", async () => {
  forgetToken();
  const w = mockWorld();
  try {
    // As production held Colin's Reel: posted to Instagram and Facebook, no look
    const posted = { ...reels.startReel({}, SRC, null), stage: 'done', start: 430, end: 450, coverSeconds: 441, method: 'captions', momentSeconds: 438, live: true,
      mp4Url: `https://customer-cuav5h47lgfe96ql.cloudflarestream.com/${SRC}/clip.mp4?time=430s&duration=20s&filename=colin-reveal-reel.mp4`, permalink: 'https://www.instagram.com/reel/Dgib_AMxWOc/',
      facebook: { stage: 'done', videoId: '9001', permalink: 'https://www.facebook.com/reel/9001/', commentId: '9001_1' } };
    // Left alone, an old Reel never posts an undressed Short
    const idle = await reels.advanceReel(ENV(), CONFIG(), colinState(posted), { force: true, launch: fakeLaunch(w.seen) });
    assert.equal(idle.state.reel.short, undefined);
    assert.equal(w.seen.calls.length, 0);
    const { state, stages } = await runAll(ENV(), CONFIG(), colinState(reels.redressReel(posted)), w.seen);
    const r = state.reel;
    assert.equal(r.look.step, 'done', stages.join(' → '));
    assert.equal(r.stage, 'done');
    assert.equal(w.seen.container, null, 'nothing new on Instagram');
    assert.ok(!w.seen.calls.some((c) => c.includes('/video_reels')), 'no second Facebook Reel');
    assert.equal(r.facebook.cover, 'set');
    assert.equal(r.short.stage, 'done');
    assert.equal(r.mp4Url, 'https://customer-cuav5h47lgfe96ql.cloudflarestream.com/words1/downloads/default.mp4');
    assert.equal(r.revealVideo.stage, 'done');
  } finally { w.restore(); }
});

test('no YouTube live from the site for this reveal: the reveal video step says so and stops; the Short still goes', async () => {
  forgetToken();
  const w = mockWorld();
  try {
    const reel = reels.startReel({}, SRC, null, { start: 430, end: 450, coverSeconds: 441 });
    let state = colinState(reel);
    const env = ENV(fakeDB({ youtubeLive: false }));
    for (let i = 0; i < 40 && !(state.reel.short?.stage === 'done'); i++) state = (await reels.advanceReel(env, CONFIG(), state, { force: true, launch: fakeLaunch(w.seen) })).state;
    assert.equal(state.reel.short.stage, 'done');
    assert.doesNotMatch(w.seen.ytUpload.snippet.description, /whole live reveal: https:\/\/youtu\.be/);
    assert.equal(state.reel.revealVideo.stage, 'find', 'waits half an hour for a live that may still be ending');
    const later = { ...state, reel: { ...state.reel, revealVideo: { ...state.reel.revealVideo, startedAt: new Date(Date.now() - 31 * 60e3).toISOString() } } };
    const r = await reels.advanceReel(env, CONFIG(), later, { force: true, launch: fakeLaunch(w.seen) });
    assert.equal(r.state.reel.revealVideo.stage, 'skipped');
  } finally { w.restore(); }
});

test('Instagram turns down the cover: the Reel goes with the frame instead, and says why', async () => {
  forgetToken();
  const w = mockWorld({ igRefusesCover: true });
  try {
    const reel = reels.startReel({}, SRC, null, { start: 430, end: 450, coverSeconds: 441 });
    let state = colinState(reel);
    for (let i = 0; i < 40 && state.reel.stage !== 'done'; i++) state = (await reels.advanceReel(ENV(), CONFIG({ youtube: false, facebook: false }), state, { force: true, launch: fakeLaunch(w.seen) })).state;
    assert.equal(state.reel.stage, 'done');
    assert.equal(w.seen.container.cover_url, undefined);
    assert.equal(w.seen.container.thumb_offset, '11000');
    assert.match(state.reel.look.coverRefused, /could not be fetched/);
  } finally { w.restore(); }
});
