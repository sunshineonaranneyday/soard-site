/**
 * A sent-in photo or video as it came, with nothing of where it was taken (Peter, Nov 28 2026: "its improtant that it
 * quality of the image stays as cloise to the orignal as possible"). The picture and the sound are the sender's own
 * bytes, untouched: only the bytes that say where are blanked, in place, so nothing moves, the file keeps its size and
 * every app still opens it. Before, a photo downloaded as a JPEG made again from it, and a video as Stream's MP4 (made
 * again, never over 1080p).
 *
 *   Photos   the website's own rule (./_photo-location.js stripLocation, which every upload to Cloudflare Images
 *            goes through): EXIF GPS, XMP GPS, in JPEG (an iPhone's gain map too), PNG, WebP, HEIC/HEIF/AVIF, TIFF.
 *            Here its result becomes the few bytes it changed. A PNG whose compressed metadata it had to drop (the file
 *            got shorter) can't be patched: a fresh copy goes out instead
 *   Videos   the place boxes (©xyz and loci in udta, ©xyz in an iTunes list, and the entries of the meta list named
 *            for a place, com.apple.quicktime.location.* and the like, or holding coordinates) turned into 'free'
 *            boxes, which every player skips, their bytes zeroed; XMP in an XMP_ box by the website's XMP rule
 *
 * cleanPatches(read, size, { type, name }) → the overwrites [[at, bytes]], or null when the file can't be cleaned for
 * sure (the caller then hands out a copy made fresh, which carries nothing). Each result is checked: if a place can
 * still be read from the cleaned bytes, it's null. Applied by patchBytes(), or patchStream() as a file streams from the
 * bucket, so a big video is never held whole.
 */

import { stripLocation, hasLocation, wipeXmpGps } from './_photo-location.js';

const MAX_WHOLE = 48 * 1024 * 1024; // a photo read whole to clean it (an email is 25 MB at most)
const MAX_MOOV = 32 * 1024 * 1024; // a movie's moov box read whole (a phone's is well under 1 MB)

const enc = new TextEncoder();
const latin1 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode(...u8.subarray(i, i + 8192)); return s; };
const fourcc = (u8, o) => String.fromCharCode(u8[o], u8[o + 1], u8[o + 2], u8[o + 3]);
const view = (u8) => new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
const ISO6709 = /[+-]\d{1,2}\.\d{3,}[+-]\d{1,3}\.\d{3,}/;

// ─── Patches: [at, Uint8Array] overwrites at file offsets ──────────

const zeros = (at, len) => [at, new Uint8Array(len)];

/** read(at, length) over an object in an R2 bucket, a ranged read each time */
export const bucketReader = (bucket, key) => async (at, length) => {
  const o = await bucket.get(key, { range: { offset: at, length } });
  return o ? new Uint8Array(await o.arrayBuffer()) : new Uint8Array(0);
};

/** The patches as stored with a file (JSON): [[at, hex]] */
export const packPatches = (patches) => patches.map(([at, b]) => [at, b.every((x) => x === 0) ? b.length : [...b].map((x) => x.toString(16).padStart(2, '0')).join('')]);
export const unpackPatches = (packed) => (packed || []).map(([at, v]) => [at, typeof v === 'number' ? new Uint8Array(v) : Uint8Array.from(v.match(/../g) || [], (h) => parseInt(h, 16))]);

/** A copy of the bytes with the patches written in */
export function patchBytes(bytes, patches) {
  const out = new Uint8Array(bytes);
  for (const [at, b] of patches) out.set(b.subarray(0, Math.max(0, out.length - at)), at);
  return out;
}

/** A stream of the file with the patches written in as it passes (nothing held whole) */
export function patchStream(stream, patches) {
  if (!patches.length) return stream;
  const list = [...patches].sort((a, b) => a[0] - b[0]);
  let pos = 0;
  return stream.pipeThrough(new TransformStream({
    transform(chunk, ctl) {
      const end = pos + chunk.length;
      let out = chunk;
      for (const [at, b] of list) {
        if (at >= end || at + b.length <= pos) continue;
        if (out === chunk) out = new Uint8Array(chunk);
        const from = Math.max(at, pos);
        const to = Math.min(at + b.length, end);
        out.set(b.subarray(from - at, to - at), from - pos);
      }
      pos = end;
      ctl.enqueue(out);
    },
  }));
}

/** The bytes b changed from a (same length), as overwrites at base + where; runs a few bytes apart are one */
function diffPatches(a, b, base = 0) {
  const out = [];
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) continue;
    let j = i + 1;
    for (let gap = 0; j < a.length && gap < 16; j++) gap = a[j] === b[j] ? gap + 1 : 0;
    while (j > i && a[j - 1] === b[j - 1]) j--;
    out.push([base + i, b.slice(i, j)]);
    i = j - 1;
  }
  return out;
}

// ─── ISO boxes: MOV, MP4 ───────────────────────────────────────────

/** [{ type, start, body, end }] of the boxes in u8[from, to) */
function boxes(u8, from, to) {
  const v = view(u8);
  const out = [];
  let o = from;
  while (o + 8 <= to && out.length < 4000) {
    let size = v.getUint32(o);
    let head = 8;
    if (size === 1) { if (o + 16 > to) break; size = Number(v.getBigUint64(o + 8)); head = 16; } else if (size === 0) size = to - o;
    if (size < head || o + size > to) return null;
    out.push({ type: fourcc(u8, o + 4), start: o, body: o + head, end: o + size });
    o += size;
  }
  return o === to || o + 8 > to ? out : null;
}

/** A movie's place boxes, from its moov box (read whole) */
async function moviePatches(read, size) {
  let o = 0;
  let moov = null;
  for (let i = 0; i < 200 && o + 8 <= size; i++) {
    const h = await read(o, 16);
    if (h.length < 8) return null;
    const v = view(h);
    let n = v.getUint32(0);
    if (n === 1) n = Number(v.getBigUint64(8)); else if (n === 0) n = size - o;
    if (n < 8) return null;
    if (fourcc(h, 4) === 'moov') { moov = { at: o, size: n }; break; }
    o += n;
  }
  if (!moov || moov.size > MAX_MOOV) return null;
  const u8 = await read(moov.at, moov.size);
  if (u8.length < moov.size) return null;
  const out = [];
  const free = (b) => { out.push([moov.at + b.start + 4, enc.encode('free')], zeros(moov.at + b.body, b.end - b.body)); };
  // QuickTime's meta has no version field; ISO's does
  const metaKids = (m) => boxes(u8, fourcc(u8, m.body + 4) === 'hdlr' ? m.body : m.body + 4, m.end) || [];
  const walk = (list, depth) => {
    for (const b of list || []) {
      if (['trak', 'mdia', 'minf', 'udta'].includes(b.type) && depth < 6) walk(boxes(u8, b.body, b.end), depth + 1);
      else if (b.type === '\u00a9xyz' || b.type === 'loci') free(b);
      else if (b.type === 'XMP_') {
        // XMP: its GPS blanked by the website's own rule, as changed bytes
        const x = u8.slice(b.body, b.end);
        wipeXmpGps(x);
        out.push(...diffPatches(u8.subarray(b.body, b.end), x, moov.at + b.body));
      }
      else if (b.type === 'meta') {
        const kids = metaKids(b);
        const keys = kids.find((k) => k.type === 'keys');
        const ilst = kids.find((k) => k.type === 'ilst');
        const place = new Set();
        if (keys) {
          const v = view(u8);
          const count = v.getUint32(keys.body + 4);
          let p = keys.body + 8;
          for (let i = 1; i <= count && p + 8 <= keys.end; i++) {
            const n = v.getUint32(p);
            if (n < 8) break;
            if (/location|gps|iso6709|coordinates/i.test(latin1(u8.subarray(p + 8, p + n)))) place.add(i);
            p += n;
          }
        }
        for (const item of (ilst && boxes(u8, ilst.body, ilst.end)) || []) {
          const index = view(u8).getUint32(item.start + 4);
          // (a place under any name: its key says so, or its value reads as coordinates)
          if (item.type === '\u00a9xyz' || (keys && place.has(index)) || ISO6709.test(latin1(u8.subarray(item.body, item.end)))) free(item);
        }
      }
    }
  };
  walk(boxes(u8, view(u8).getUint32(0) === 1 ? 16 : 8, u8.length), 0);
  return { patches: out, moov: { at: moov.at, bytes: u8 } };
}

// ─── The patches for one file ──────────────────────────────────────

const PICTURE = /^image\/(jpe?g|png|webp|hei[cf]|avif|tiff|gif)/;
const PICTURE_EXT = new Set(['jpg', 'jpeg', 'png', 'webp', 'heic', 'heif', 'hif', 'avif', 'tif', 'tiff', 'gif']);
const MOVIE_EXT = new Set(['mov', 'mp4', 'm4v', '3gp', '3g2', 'qt']);

/**
 * The patches that take where it was taken out of a file, or null when it can't be done for sure.
 * read(at, length) → Promise<Uint8Array> (shorter at the end of the file)
 */
export async function cleanPatches(read, size, { type = '', name = '' } = {}) {
  const t = String(type).toLowerCase();
  const ext = (String(name).match(/\.([a-z0-9]+)$/i)?.[1] || '').toLowerCase();
  try {
    if (/^video\//.test(t) || MOVIE_EXT.has(ext)) {
      const r = await moviePatches(read, size);
      if (!r) return null;
      const after = patchBytes(r.moov.bytes, r.patches.map(([at, b]) => [at - r.moov.at, b]));
      return ISO6709.test(latin1(after)) || /:gps/i.test(latin1(after)) ? null : r.patches;
    }
    if (PICTURE.test(t) || PICTURE_EXT.has(ext)) {
      if (size > MAX_WHOLE) return null;
      const u8 = await read(0, size);
      if (u8.length !== size) return null;
      const r = stripLocation(u8);
      if (!r.kind) return null; // not a picture it can read
      if (r.bytes.length !== u8.length) return null;
      if (hasLocation(r.bytes)) return null;
      return diffPatches(u8, r.bytes);
    }
  } catch {
    return null;
  }
  return null;
}
