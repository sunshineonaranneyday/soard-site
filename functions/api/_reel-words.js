/**
 * The words that go with a reveal's clips: on the cover, on the video, in the post, on YouTube
 * =============================================================================================
 * From the kid's page, so every Reel, Short and reveal video says who this is, what was built and why,
 * the way the YouTube channel's videos do (docs/youtube-api.md → How the channel is kept, Peter's OK
 * Nov 25 2026): "<Name>'s <rooms> Reveal", the story, "<Name>'s story: <link>", the footer, three hashtags.
 *
 *   reelWords(kid, { sponsors })  → { name, room, roomLower, hook, title, story, thanks, hashtags, tags }
 *   reelCaption(template, words)  the Instagram caption (Facebook drops its "link in bio" sentence)
 *   shortSnippet / revealSnippet  YouTube's title, description and tags for the Short and the reveal video
 *   saidLines(cues, start, end)   what's said in the cut, in pieces short enough to read on the video
 */

import { roomCounts, listJoin, shortStory, stripHtml, tidy, twoKids } from './_reveal-invite-email.js';

export const SITE = 'https://sunshineonaranneyday.com';

/** The Settings caption until Dec 2026; a config still holding it gets the new one */
export const OLD_CAPTION = "{kid}'s room reveal, the moment it all came together. Watch the full reveal on our website, link in bio. #SunshineOnARanneyDay #DreamsBuiltHere";
export const DEFAULT_CAPTION = "{hook}.\n\n{story}\n\n{thanks}\n\nWatch {kid}’s whole live reveal at the link in our bio.\n\n{hashtags}";

const FOOTER = [
  'Sunshine on a Ranney Day builds dream bedrooms, accessible bathrooms and therapy rooms for kids with special needs in Greater Atlanta, free for their families. Since 2012: more than 300 rooms for more than 200 kids.',
  '',
  `Give a kid their dream room: ${SITE}/donate/`,
  `Apply for a makeover: ${SITE}/apply/`,
  `Watch reveals live: ${SITE}/live/`,
  'Subscribe: https://www.youtube.com/@sunshineonaranneyday?sub_confirmation=1',
].join('\n');

const ROOM_TAGS = [[/bath/i, 'AccessibleBathroom'], [/bed/i, 'DreamBedroom'], [/sensory/i, 'SensoryRoom'], [/therapy/i, 'TherapyRoom'], [/play/i, 'Playroom']];

/** "he" / "she" / "they" from the page's own words, or null when they don't say clearly */
export function pronounOf(kid = {}) {
  if (twoKids(kid.name) || Number(kid.childCount) > 1) return 'they';
  const text = ` ${stripHtml(kid.bio || '')} ${kid.heroSummary || ''} ${kid.shortDescription || ''} `.toLowerCase();
  const he = (text.match(/\b(he|him|his|himself)\b/g) || []).length;
  const she = (text.match(/\b(she|her|hers|herself)\b/g) || []).length;
  if (he >= 2 && she === 0) return 'he';
  if (she >= 2 && he === 0) return 'she';
  if (he >= 3 * Math.max(1, she) && he >= 4) return 'he';
  if (she >= 3 * Math.max(1, he) && she >= 4) return 'she';
  return null;
}

/** The kid's rooms as the channel names them: "Accessible Bathroom", "Dream Bedroom & Accessible Bathroom", all three "Dream Bedroom, Bathroom & Therapy Room" */
export function roomTitle(names) {
  const list = (names || []).filter(Boolean);
  if (!list.length) return 'Room';
  if (list.length === 1) return list[0];
  const short = list.length > 2 ? list.map((n, i) => (i > 0 ? n.replace(/^Accessible /, '').replace(/^Dream /, '') : n)) : list;
  return `${short.slice(0, -1).join(', ')} & ${short[short.length - 1]}`;
}

/** The page's story for a post: its summary, less the "SOARD is providing…" sentence when the sponsors are thanked on their own line */
function storyFor(kid, thanked) {
  const s = shortStory(kid).replace(/\s+/g, ' ').trim();
  if (!thanked) return s;
  const parts = s.match(/[^.!?]+[.!?]+["”’)]*\s*/g) || [s];
  const kept = parts.filter((p) => !/\bSOARD is (providing|creating|building|giving|making)\b|^\s*thanks to\b/i.test(p)).join('').trim();
  return kept || s;
}

/**
 * Everything the clips say about a kid → { name, room, roomLower, hook, title, story, thanks, hashtags, tags }
 * sponsors: the names of the kid's sponsors (the partners on the page's sponsor list), in order
 */
export function reelWords(kid = {}, { sponsors = [] } = {}) {
  const name = tidy(String(kid.name || '').replace(/\s+/g, ' ').trim()) || 'Reveal day';
  const names = roomCounts(kid).map((r) => r.name);
  const room = roomTitle(names);
  const roomLower = names.length ? listJoin(names).toLowerCase() : 'room';
  const who = pronounOf(kid);
  const sees = who === 'they' ? 'see' : 'sees';
  const whose = { he: 'his', she: 'her', they: 'their' }[who];
  const named = !!String(kid.name || '').trim();
  const hook = !named ? `The moment a child sees their new ${roomLower} for the first time`
    : whose ? `${name} ${sees} ${whose} new ${roomLower} for the first time` : `${name}’s first look at the new ${roomLower}`;
  // The page's own "Thanks to Beazer Homes & the Chattahoochee Plantation Women’s Club, SOARD is…" names them as
  // people say them (the partner list has "CPWC"); else the sponsor list
  const said = (shortStory(kid).match(/\bthanks to ([^.!?]+?),\s*(?:SOARD|we|Sunshine on a Ranney Day)\b/i) || [])[1];
  const thanksNames = [...new Set((sponsors || []).map((s) => tidy(String(s || '').trim())).filter(Boolean))];
  const thanks = said ? `Thank you to ${tidy(said.trim())} for making it possible.` : thanksNames.length ? `Thank you to ${listJoin(thanksNames)} for making it possible.` : '';
  const story = storyFor(kid, !!thanks);
  const roomTags = [...new Set(names.flatMap((n) => ROOM_TAGS.filter(([re]) => re.test(n)).map(([, t]) => t)))];
  const hashtags = ['#SunshineOnARanneyDay', ...roomTags.slice(0, 2).map((t) => `#${t}`), '#DreamsBuiltHere'].join(' ');
  const tags = ['Sunshine on a Ranney Day', 'SOARD', name, `${name} reveal`, 'reveal day', 'room makeover', 'kids with special needs', 'Atlanta nonprofit',
    ...names.map((n) => n.toLowerCase())];
  return { name, slug: kid.slug || null, rooms: names, room, roomLower, hook, title: `${name}’s ${room} Reveal`, story, thanks, hashtags, tags: [...new Set(tags)] };
}

/** The post's caption from a Settings template: {hook} {story} {thanks} {hashtags} {kid} {title} {link}; a line left empty goes */
export function reelCaption(template, w, state = {}) {
  const t = !template || template === OLD_CAPTION ? DEFAULT_CAPTION : String(template);
  const text = t
    .replace(/\{hook\}/g, w.hook)
    .replace(/\{story\}/g, w.story)
    .replace(/\{thanks\}/g, w.thanks)
    .replace(/\{hashtags\}/g, w.hashtags)
    .replace(/\{kid\}/g, w.name)
    .replace(/\{title\}/g, state.title || w.title)
    .replace(/\{link\}/g, 'sunshineonaranneyday.com');
  return text.split('\n').map((l) => l.trimEnd()).join('\n').replace(/^\s*\.\s*$/gm, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, 2200);
}

const clipText = (s, n) => (s.length <= n ? s : `${s.slice(0, n - 1).trimEnd()}…`);
// YouTube refuses < and > in titles and descriptions
const yt = (s) => String(s || '').replace(/[<>]/g, '');

/** The Short's title, description and tags. revealUrl: the whole reveal on YouTube, when there is one */
export function shortSnippet(w, { revealUrl = '' } = {}) {
  const description = [
    `${w.hook}.`,
    w.story,
    w.thanks,
    revealUrl ? `Watch ${w.name}’s whole live reveal: ${revealUrl}` : '',
    w.slug ? `${w.name}’s story: ${SITE}/kids/${w.slug}/` : '',
    FOOTER,
    w.hashtags.replace('#DreamsBuiltHere', '#Shorts'),
  ].filter(Boolean).join('\n\n');
  return { title: yt(clipText(w.hook, 100)), description: yt(description).slice(0, 4900), tags: w.tags, categoryId: '29', defaultLanguage: 'en', defaultAudioLanguage: 'en' };
}

/** "7:05" */
export const clock = (sec) => { const s = Math.max(0, Math.floor(sec)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60; return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`; };

/**
 * The reveal video once it has aired: the channel's title, the story, where the moment is (as chapters when the
 * video runs on past it: YouTube wants three, the first at 0:00, each at least 10 s), the Short, the footer
 */
export function revealSnippet(w, { momentAt = null, shortUrl = '', duration = null } = {}) {
  const m = momentAt != null && momentAt >= 0 ? Math.floor(momentAt) : null;
  let when = '';
  if (m != null && m >= 20 && duration && duration >= m + 75) when = [`0:00 Getting ready`, `${clock(m)} The reveal: ${w.name} sees it`, `${clock(m + 45)} Inside the new ${w.roomLower}`].join('\n');
  else if (m != null) when = `${clock(m)} The moment ${w.name} sees it`;
  const description = [
    w.story,
    w.thanks,
    when,
    shortUrl ? `The moment in under a minute: ${shortUrl}` : '',
    w.slug ? `${w.name}’s story: ${SITE}/kids/${w.slug}/` : '',
    FOOTER,
    w.hashtags.replace('#DreamsBuiltHere', '#RoomMakeover'),
  ].filter(Boolean).join('\n\n');
  return { title: yt(clipText(w.title, 100)), description: yt(description).slice(0, 4900), tags: [...w.tags, 'live reveal'], categoryId: '29', defaultLanguage: 'en', defaultAudioLanguage: 'en' };
}

/**
 * What's said in the cut, as the video shows it: Stream's captions inside [start, end], tidied, each cut into
 * pieces of at most ~32 characters (two short lines) shown for their share of the line's time.
 * → [{ start, end, text }] in seconds from the cut's start
 */
/** A sentence in pieces of at most maxChars: at its commas first, then into even runs of whole words */
function piecesOf(sentence, maxChars) {
  const s = sentence.trim();
  if (s.length <= maxChars) return [s];
  const byComma = s.split(/(?<=,)\s+/);
  if (byComma.length > 1 && byComma.every((p) => p.length <= maxChars)) {
    // Commas' pieces joined again while they fit ("Okay, okay," stays one)
    const out = [];
    for (const p of byComma) { const last = out[out.length - 1]; if (last && (last + ' ' + p).length <= maxChars) out[out.length - 1] = `${last} ${p}`; else out.push(p); }
    return out;
  }
  const words = s.split(' ');
  const n = Math.ceil(s.length / maxChars);
  const target = s.length / n;
  const out = [];
  let cur = '';
  for (const w of words) {
    if (cur && out.length < n - 1 && (cur.length + 1 + w.length) > target + 4) { out.push(cur); cur = w; } else cur = cur ? `${cur} ${w}` : w;
  }
  if (cur) out.push(cur);
  return out.flatMap((p) => (p.length > maxChars && p.includes(' ') ? piecesOf(p, maxChars) : [p]));
}

export function saidLines(cues, start, end, { maxChars = 40, minSeconds = 0.7 } = {}) {
  const out = [];
  for (const c of cues || []) {
    if (c.end <= start || c.start >= end) continue;
    let text = String(c.text || '').replace(/\[[^\]]*\]|\([^)]*\)/g, '').replace(/\s+/g, ' ').trim();
    if (!text || !/[a-z]/i.test(text)) continue;
    text = text.charAt(0).toUpperCase() + text.slice(1);
    const a = Math.max(0, c.start - start), z = Math.min(end - start, c.end - start);
    // Sentences first, then commas, then even runs of words: a piece never ends mid-word
    // ...and short sentences back together while they fit ("Ready Colin? Here we go."): fewer, longer looks
    const pieces = [];
    for (const p of (text.match(/[^.!?]+[.!?]*\s*/g) || [text]).flatMap((s) => piecesOf(s, maxChars)).filter(Boolean)) {
      const last = pieces[pieces.length - 1];
      if (last && /[.!?]$/.test(last) && (last + ' ' + p).length <= maxChars) pieces[pieces.length - 1] = `${last} ${p}`; else pieces.push(p);
    }
    const total = pieces.reduce((n, p) => n + p.length, 0) || 1;
    let t = a;
    pieces.forEach((p, i) => {
      const d = i === pieces.length - 1 ? z - t : (z - a) * (p.length / total);
      out.push({ start: Math.round(t * 100) / 100, end: Math.round((t + Math.max(d, minSeconds)) * 100) / 100, text: p });
      t += d;
    });
  }
  // Each stays up half a second longer to be read (to the cut's end at most), but never two at once
  for (let i = 0; i < out.length; i++) {
    const next = out[i + 1];
    out[i].end = Math.min(end - start, next ? Math.min(next.start, out[i].end + 0.5) : out[i].end + 0.5);
    if (next && out[i].end > next.start) out[i].end = next.start;
  }
  return out.filter((l) => l.end - l.start >= 0.3);
}
