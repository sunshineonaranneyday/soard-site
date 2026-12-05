/**
 * The words that go with a reveal's clips (functions/api/_reel-words.js) and where the look puts things
 * (functions/api/_reel-look.js). Kids as their pages had them on Dec 4 2026 (Colin's reveal that day, Max's
 * Nov 20), with what Stream's captions said in their cuts.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { reelWords, reelCaption, pronounOf, roomTitle, saidLines, shortSnippet, revealSnippet, clock, OLD_CAPTION, DEFAULT_CAPTION } from '../functions/api/_reel-words.js';
import { coverHtml, thumbHtml, overlayHtml, saidPlace } from '../functions/api/_reel-look.js';
import { coverFrames, frameSeconds } from '../functions/api/_reel-render.js';
import { parseVtt } from '../functions/api/_broadcast-reel.js';

const COLIN = {
  name: 'Colin', slug: 'colin', age: 17, roomTypes: ['Accessible Bathroom'], bathroomCount: 1,
  heroSummary: "Colin lives with STXBP1, a rare neurological disorder affecting his movement and independence. Thanks to Beazer Homes & the Chattahoochee Plantation Women's Club, SOARD is providing him with an accessible bathroom.",
  bio: '<p>Colin’s diagnosis took years. His mother searched for answers until, at age 10, Colin learned he had STXBP1.</p>',
};
const MAX = {
  name: 'Max', slug: 'max', roomTypes: ['Accessible Bathroom'],
  heroSummary: 'Max has a rare genetic disorder often called childhood dementia, causing progressive loss of skills. Now fully dependent on care, he needs a safe, accessible bathroom to support his comfort, dignity, and daily needs.',
  bio: '<p>Max was born with a rare genetic disorder that prevents his body from clearing cellular waste. This causes a harmful buildup, especially in his brain.</p>',
};

test("Colin's words: the hook, the channel's title, the story without the SOARD sentence, the sponsors as the page names them", () => {
  const w = reelWords(COLIN, { sponsors: ['Beazer Homes', 'CPWC'] });
  assert.equal(w.hook, 'Colin sees his new accessible bathroom for the first time');
  assert.equal(w.title, 'Colin’s Accessible Bathroom Reveal');
  assert.equal(w.room, 'Accessible Bathroom');
  assert.deepEqual(w.rooms, ['Accessible Bathroom']);
  assert.equal(w.story, 'Colin lives with STXBP1, a rare neurological disorder affecting his movement and independence.');
  // The page's own words for the sponsors ("CPWC" is the partner list's name for the club)
  assert.equal(w.thanks, 'Thank you to Beazer Homes & the Chattahoochee Plantation Women’s Club for making it possible.');
  assert.equal(w.hashtags, '#SunshineOnARanneyDay #AccessibleBathroom #DreamsBuiltHere');
  assert.equal(reelCaption(null, w), [
    'Colin sees his new accessible bathroom for the first time.',
    'Colin lives with STXBP1, a rare neurological disorder affecting his movement and independence.',
    'Thank you to Beazer Homes & the Chattahoochee Plantation Women’s Club for making it possible.',
    'Watch Colin’s whole live reveal at the link in our bio.',
    '#SunshineOnARanneyDay #AccessibleBathroom #DreamsBuiltHere',
  ].join('\n\n'));
});

test("Max's words: no thanks in the summary, so the sponsor list's; his whole summary stays", () => {
  const w = reelWords(MAX, { sponsors: ['Detwiler Family Foundation', 'JM Wilkerson Construction'] });
  assert.equal(w.hook, 'Max sees his new accessible bathroom for the first time');
  assert.equal(w.thanks, 'Thank you to Detwiler Family Foundation and JM Wilkerson Construction for making it possible.');
  assert.equal(w.story, MAX.heroSummary);
});

test('he, she, they, or no pronoun at all when the page doesn’t say clearly', () => {
  assert.equal(pronounOf(COLIN), 'he');
  assert.equal(pronounOf({ name: 'Jocelyn', bio: 'She was four when she was diagnosed. Her family tried every option.' }), 'she');
  assert.equal(pronounOf({ name: 'Aidan & Brendan', bio: 'The boys enjoy Pokemon.' }), 'they');
  assert.equal(pronounOf({ name: 'Sam', childCount: 2 }), 'they');
  assert.equal(pronounOf({ name: 'Sam', bio: 'Sam loves music.' }), null);
  assert.equal(pronounOf({ name: 'Sam', bio: 'He told her about it. She smiled at him.' }), null);
  assert.equal(reelWords({ name: 'Sam', roomTypes: ['Dream Bedroom'] }).hook, 'Sam’s first look at the new dream bedroom');
  assert.equal(reelWords({ name: 'Aidan & Brendan', roomTypes: ['Sensory Room'] }).hook, 'Aidan & Brendan see their new sensory room for the first time');
  assert.equal(reelWords({}).hook, 'The moment a child sees their new room for the first time');
});

test("rooms as the channel names them, two with '&', all three short", () => {
  assert.equal(roomTitle(['Dream Bedroom', 'Accessible Bathroom']), 'Dream Bedroom & Accessible Bathroom');
  assert.equal(roomTitle(['Dream Bedroom', 'Accessible Bathroom', 'Therapy Room']), 'Dream Bedroom, Bathroom & Therapy Room');
  assert.equal(roomTitle([]), 'Room');
  const w = reelWords({ name: 'Ava', roomTypes: ['Dream Bedroom', 'Accessible Bathroom'], bio: 'She loves art. Her mom says she paints daily.' });
  assert.equal(w.hook, 'Ava sees her new dream bedroom and accessible bathroom for the first time');
  assert.equal(w.hashtags, '#SunshineOnARanneyDay #DreamBedroom #AccessibleBathroom #DreamsBuiltHere');
});

test("the caption template: the old one becomes the new, staff's own is filled as written, an empty line goes", () => {
  const w = reelWords(COLIN, { sponsors: [] });
  assert.equal(reelCaption(OLD_CAPTION, w), reelCaption(DEFAULT_CAPTION, w));
  assert.equal(reelCaption('{hook}!\n\n{thanks}\n\n{kid} {hashtags}', { ...w, thanks: '' }), 'Colin sees his new accessible bathroom for the first time!\n\nColin #SunshineOnARanneyDay #AccessibleBathroom #DreamsBuiltHere');
});

test("what's said in Colin's cut: Stream's lines inside it, short sentences together, each up to the next", () => {
  const vtt = `WEBVTT

00:07:09.066 --> 00:07:09.886
Are you holding me?

00:07:11.346 --> 00:07:12.986
Oh, hold it.

00:07:13.080 --> 00:07:16.380
Ready Colin? Here we go. Slide the door.

00:07:16.840 --> 00:07:17.920
Oh my goodness.

00:07:18.380 --> 00:07:19.900
Hold on. No way.

00:07:26.700 --> 00:07:27.520
Wow.

00:07:29.714 --> 00:07:30.954
[music] look at  him exploring.`;
  const said = saidLines(parseVtt(vtt), 430, 450);
  assert.deepEqual(said.map((l) => l.text), ['Oh, hold it.', 'Ready Colin? Here we go. Slide the door.', 'Oh my goodness.', 'Hold on. No way.', 'Wow.']);
  assert.equal(said[0].start, 1.35);
  for (let i = 0; i < said.length - 1; i++) assert.ok(said[i].end <= said[i + 1].start, 'never two at once');
  assert.ok(said.every((l) => l.end <= 20));
  // A long line: at its comma, then even runs of words, never mid-word
  const long = saidLines([{ start: 0, end: 6, text: 'Alright Max, are you ready to see it? Here we go, everybody is so excited for you buddy' }], 0, 20);
  assert.deepEqual(long.map((l) => l.text), ['Alright Max, are you ready to see it?', 'Here we go,', 'everybody is so excited for you buddy']);
});

test('the Short and the reveal video on YouTube: the hook, the story, the links, the channel footer; chapters when the video runs on', () => {
  const w = reelWords(COLIN, { sponsors: [] });
  const sh = shortSnippet(w, { revealUrl: 'https://youtu.be/4IU3FUOqD-0' });
  assert.equal(sh.title, 'Colin sees his new accessible bathroom for the first time');
  assert.match(sh.description, /Watch Colin’s whole live reveal: https:\/\/youtu\.be\/4IU3FUOqD-0/);
  assert.match(sh.description, /Colin’s story: https:\/\/sunshineonaranneyday\.com\/kids\/colin\//);
  assert.match(sh.description, /#SunshineOnARanneyDay #AccessibleBathroom #Shorts$/);
  assert.equal(sh.categoryId, '29');
  const rv = revealSnippet(w, { momentAt: 421, duration: 757, shortUrl: 'https://www.youtube.com/shorts/abc' });
  assert.equal(rv.title, 'Colin’s Accessible Bathroom Reveal');
  assert.match(rv.description, /^0:00 Getting ready\n7:01 The reveal: Colin sees it\n7:46 Inside the new accessible bathroom$/m);
  assert.match(rv.description, /The moment in under a minute: https:\/\/www\.youtube\.com\/shorts\/abc/);
  assert.doesNotMatch(rv.description, /[<>]/);
  // Too near the end for chapters: the moment alone
  assert.match(revealSnippet(w, { momentAt: 421, duration: 470 }).description, /^7:01 The moment Colin sees it$/m);
  assert.equal(clock(3725), '1:02:05');
});

test('the look escapes what it shows and keeps what is said clear of the apps’ buttons', () => {
  const html = coverHtml({ frames: ['https://x/a.jpg?time=1s'], name: '<b>Zoë</b>', room: 'Dream & Bedroom' });
  assert.match(html, /&lt;b&gt;Zoë&lt;\/b&gt;/);
  assert.match(html, /Dream &amp; Bedroom/);
  assert.match(thumbHtml({ photoUrl: 'https://x/p.jpg', name: 'Colin', room: 'Accessible Bathroom', label: 'Live · Fri, Dec 4 · 2 PM' }), /Live · Fri, Dec 4 · 2 PM/);
  assert.match(overlayHtml({ title: 'Colin sees', caption: 'Wow.', saidY: 3000 }), /top: 1380px/);
  assert.match(overlayHtml({ title: 'Colin sees', caption: 'Wow.', saidY: 100 }), /top: 620px/);
  assert.doesNotMatch(overlayHtml({ title: 'Colin sees' }), /class="said"/);
});

test("what's said goes where the clip's faces aren't: low by default, higher when a face sits low (Max in his wheelchair)", () => {
  assert.equal(saidPlace([{ w: 540, h: 960, faces: [] }]), 1170);
  // Faces up top (standing family): the low band
  assert.equal(saidPlace([{ w: 540, h: 960, faces: [{ x: 270, y: 300, w: 50, h: 50 }] }]), 1170);
  // A big face at y 1100 to 1300 of 1920 (550 to 650 of 960): the band moves off it
  const y = saidPlace([{ w: 540, h: 960, faces: [{ x: 200, y: 550, w: 100, h: 100 }] }]);
  assert.ok(y !== 1170 && (y + 95 < 1080 || y - 95 > 1320), `y ${y}`);
});

test('the cover looks a second either side of its moment, inside the cut', () => {
  const f = coverFrames('cuav5h47lgfe96ql', 'abc', 441, { start: 430, end: 450 });
  assert.deepEqual(f.map(frameSeconds), [440, 441, 442]);
  assert.match(f[0], /^https:\/\/customer-cuav5h47lgfe96ql\.cloudflarestream\.com\/abc\/thumbnails\/thumbnail\.jpg\?time=440s&width=1080&height=1920&fit=crop$/);
  assert.deepEqual(coverFrames('c', 'abc', 449, { start: 430, end: 450 }).map(frameSeconds), [448, 449]);
});
