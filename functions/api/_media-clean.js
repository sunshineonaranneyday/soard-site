/**
 * A sent-in photo or video as it came, with nothing of where it was taken (Peter, Nov 28 2026: "its improtant that it
 * quality of the image stays as cloise to the orignal as possible"). The picture and the sound are the sender's own
 * bytes, untouched: only the bytes that say where are blanked, in place, so nothing moves, the file keeps its size and
 * every app still opens it. Before this, a photo downloaded as a JPEG made again from it, and a video as Stream's MP4
 * (made again, and never over 1080p).
 *
 *   JPEG               each EXIF block's GPS directory emptied (its entries and their values zeroed, its count 0);
 *                      XMP's place fields blanked with spaces
 *   HEIC, HEIF, AVIF   the same, in the Exif item and any XMP item the file's item list points at
 *   PNG                the same, in its eXIf and XMP (iTXt) chunks, each chunk's checksum written again
 *   MOV, MP4, M4V, 3GP the place boxes (©xyz and loci in udta, ©xyz in an iTunes list, and the entries of its meta
 *                      list named for a place, com.apple.quicktime.location.* and the like, or holding coordinates)
 *                      turned into 'free' boxes, which every player skips, their bytes zeroed; XMP in an XMP_ box
 *                      blanked
 *
 * cleanPatches(read, size, { type, name }) → the overwrites, or null when the file can't be read for sure (the caller
 * then hands out a copy made fresh, which carries nothing). Each result is checked: if a place can still be read from
 * the cleaned bytes, it's null. Applied by patchBytes() or, for a file streamed from the bucket, patchStream().
 */

const MAX_WHOLE = 48 * 1024 * 1024; // a photo read whole to clean it (an email is 25 MB at most)
const MAX_MOOV = 32 * 1024 * 1024; // a movie's moov box read whole (a phone's is well under 1 MB)

const enc = new TextEncoder();
const latin1 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode(...u8.subarray(i, i + 8192)); return s; };
const fourcc = (u8, o) => String.fromCharCode(u8[o], u8[o + 1], u8[o + 2], u8[o + 3]);
const view = (u8) => new DataView(u8.buffer, u8.byteOffset, u8.byteLength);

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

// ─── EXIF (TIFF): the GPS directory emptied ────────────────────────

const SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 };

/**
 * Patches emptying the GPS directory of the TIFF block whose header is at `start` in `u8` (ending at `end`); `base` is
 * where u8 sits in the file. [] when there's no GPS; null when the block can't be read for sure
 */
function tiffPatches(u8, start, end, base) {
  const v = view(u8);
  if (start + 8 > end) return null;
  const order = v.getUint16(start);
  if (order !== 0x4949 && order !== 0x4d4d) return null;
  const le = order === 0x4949;
  const u16 = (o) => v.getUint16(start + o, le);
  const u32 = (o) => v.getUint32(start + o, le);
  if (u16(2) !== 42) return null;
  const len = end - start;
  const ifd0 = u32(4);
  if (ifd0 + 2 > len) return null;
  const n0 = u16(ifd0);
  if (ifd0 + 2 + n0 * 12 > len) return null;
  let gps = null;
  for (let i = 0; i < n0; i++) if (u16(ifd0 + 2 + i * 12) === 0x8825) gps = u32(ifd0 + 2 + i * 12 + 8);
  if (gps === null || gps === 0) return [];
  if (gps + 2 > len) return null;
  const n = u16(gps);
  const dirEnd = gps + 2 + n * 12 + 4;
  if (dirEnd > len) return null;
  const out = [];
  for (let i = 0; i < n; i++) {
    const e = gps + 2 + i * 12;
    const bytes = (SIZE[u16(e + 2)] || 1) * u32(e + 4);
    if (bytes > 4) {
      const at = u32(e + 8);
      if (at + bytes > len) return null;
      out.push(zeros(base + start + at, bytes));
    }
  }
  // The directory itself: a count of 0, no entries, no next directory
  out.push(zeros(base + start + gps, dirEnd - gps));
  return out;
}

// ─── XMP: place fields blanked ─────────────────────────────────────

const XMP_PLACE = '(?:exif:GPS\\w+|exifEX:\\w*GPS\\w*|photoshop:(?:City|State|Country)|Iptc4xmpCore:(?:Location|CountryCode)|Iptc4xmpExt:(?:City|CountryName|CountryCode|ProvinceState|Sublocation|LocationCreated|LocationShown))';
const XMP_ATTR = new RegExp(`${XMP_PLACE}\\s*=\\s*(["'])([^"']*)\\1`, 'g');
const XMP_ELEM = new RegExp(`<(${XMP_PLACE})(\\s[^>]*)?>([\\s\\S]*?)</\\1>`, 'g');

/** Patches blanking XMP's place fields (values become spaces: still XML) in u8[from, to); base is u8's place in the file */
function xmpPatches(u8, from, to, base) {
  const text = latin1(u8.subarray(from, to));
  const out = [];
  const blank = (at, len) => { if (len > 0) out.push([base + from + at, enc.encode(' '.repeat(len))]); };
  for (const m of text.matchAll(XMP_ATTR)) blank(m.index + m[0].length - 1 - m[2].length, m[2].length);
  for (const m of text.matchAll(XMP_ELEM)) {
    const openLen = m[0].indexOf('>') + 1;
    // (a field holding others, Iptc4xmpExt:LocationCreated's City and the like, is all spaces between its tags)
    blank(m.index + openLen, m[3].length);
  }
  return out;
}

// ─── JPEG ──────────────────────────────────────────────────────────

/**
 * Each Exif and XMP segment of each picture in the file, { kind: 'exif'|'xmp', from, to } (an iPhone's HDR photo
 * carries a second picture, with its own). Segments are walked by their lengths from each picture's start to its
 * coded data; the next picture starts after it (FF D8 can't occur inside coded data). null if it doesn't read as JPEG
 */
function jpegSegments(u8) {
  const v = view(u8);
  if (u8.length < 4 || v.getUint16(0) !== 0xffd8) return null;
  const out = [];
  let start = 0;
  for (let pictures = 0; start >= 0 && pictures < 8; pictures++) {
    let o = start + 2;
    for (;;) {
      if (o + 2 > u8.length) return pictures ? out : null;
      if (u8[o] !== 0xff) return null;
      const m = u8[o + 1];
      if (m === 0xff) { o++; continue; }
      if (m === 0xd9) break;
      if (m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { o += 2; continue; }
      if (o + 4 > u8.length) return pictures ? out : null;
      const end = o + 2 + v.getUint16(o + 2);
      if (end > u8.length) return null;
      if (m === 0xe1) {
        if (fourcc(u8, o + 4) === 'Exif' && u8[o + 8] === 0 && u8[o + 9] === 0) out.push({ kind: 'exif', from: o + 10, to: end });
        else if (/^http:\/\/ns\.adobe\.com\/(xap\/1\.0\/|xmp\/extension\/)/.test(latin1(u8.subarray(o + 4, o + 40)))) out.push({ kind: 'xmp', from: o + 4, to: end });
      }
      o = end;
      if (m === 0xda) break; // the coded picture follows
    }
    // The next picture in the file, if any
    start = -1;
    for (let i = o; i + 3 < u8.length; i++) if (u8[i] === 0xff && u8[i + 1] === 0xd8 && u8[i + 2] === 0xff) { start = i; break; }
  }
  return out;
}

function jpegPatches(u8) {
  const segs = jpegSegments(u8);
  if (!segs) return null;
  const out = [];
  for (const s of segs) {
    if (s.kind === 'xmp') { out.push(...xmpPatches(u8, s.from, s.to, 0)); continue; }
    const p = tiffPatches(u8, s.from, s.to, 0);
    if (p === null) return null;
    out.push(...p);
  }
  return out;
}
const jpegClean = (u8) => { const segs = jpegSegments(u8); return !!segs && segs.every((s) => (s.kind === 'exif' ? gpsCount(u8, s.from, s.to) === 0 : xmpBlank(u8, s.from, s.to))); };

// ─── ISO boxes: HEIC, MOV, MP4 ─────────────────────────────────────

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

/** A HEIC's items: { id, type, mime, at, length } (one piece each; an item in more than one piece: null) */
function heicItems(u8) {
  const v = view(u8);
  const top = boxes(u8, 0, Math.min(u8.length, top0(u8)));
  const meta = top?.find((b) => b.type === 'meta');
  if (!meta) return null;
  const kids = boxes(u8, meta.body + 4, meta.end);
  const iinf = kids?.find((b) => b.type === 'iinf');
  const iloc = kids?.find((b) => b.type === 'iloc');
  const idat = kids?.find((b) => b.type === 'idat');
  if (!iinf || !iloc) return null;
  const types = new Map();
  const iv = u8[iinf.body];
  for (const e of boxes(u8, iinf.body + 4 + (iv ? 4 : 2), iinf.end) || []) {
    if (e.type !== 'infe') continue;
    const ev = u8[e.body];
    if (ev < 2) continue;
    const id = ev === 2 ? v.getUint16(e.body + 4) : v.getUint32(e.body + 4);
    const typeAt = e.body + 4 + (ev === 2 ? 2 : 4) + 2;
    const type = fourcc(u8, typeAt);
    let mime = '';
    if (type === 'mime') { let s = typeAt + 4; while (s < e.end && u8[s]) s++; let t = s + 1; while (t < e.end && u8[t]) t++; mime = latin1(u8.subarray(s + 1, t)); }
    types.set(id, { type, mime });
  }
  let p = iloc.body;
  const version = u8[p];
  p += 4;
  const offSize = u8[p] >> 4;
  const lenSize = u8[p] & 15;
  const baseSize = u8[p + 1] >> 4;
  const idxSize = version >= 1 ? u8[p + 1] & 15 : 0;
  p += 2;
  const read = (size) => { let x = 0; if (size === 2) x = v.getUint16(p); else if (size === 4) x = v.getUint32(p); else if (size === 8) x = Number(v.getBigUint64(p)); p += size; return x; };
  const out = [];
  const count = version < 2 ? read(2) : read(4);
  for (let i = 0; i < count; i++) {
    const id = version < 2 ? read(2) : read(4);
    const method = version >= 1 ? read(2) & 15 : 0;
    read(2);
    const base = read(baseSize);
    const extents = read(2);
    const parts = [];
    for (let e = 0; e < extents; e++) { if (idxSize) read(idxSize); parts.push({ off: read(offSize), len: read(lenSize) }); }
    const t = types.get(id);
    if (!t || (t.type !== 'Exif' && !(t.type === 'mime' && /xml/.test(t.mime)))) continue;
    if (parts.length !== 1 || (method !== 0 && method !== 1)) return null;
    const at = method === 1 ? (idat ? idat.body + base + parts[0].off : -1) : base + parts[0].off;
    if (at < 0) return null;
    out.push({ id, ...t, at, length: parts[0].len });
  }
  return out;
}
// (where the top-level boxes end, as far as these bytes go: a box past them is left unread)
function top0(u8) {
  const v = view(u8);
  let o = 0;
  while (o + 8 <= u8.length) {
    let size = v.getUint32(o);
    if (size === 1) size = Number(v.getBigUint64(o + 8)); else if (size === 0) return u8.length;
    if (size < 8 || o + size > u8.length) return o;
    o += size;
  }
  return o;
}

async function heicPatches(read, size) {
  const head = await read(0, Math.min(size, 1024 * 1024));
  const items = heicItems(head);
  if (!items) return null;
  const out = [];
  for (const it of items) {
    const bytes = it.at + it.length <= head.length ? head.subarray(it.at, it.at + it.length) : await read(it.at, it.length);
    if (bytes.length < it.length) return null;
    if (it.type === 'Exif') {
      const skip = view(bytes).getUint32(0);
      const p = tiffPatches(bytes, 4 + skip, bytes.length, it.at);
      if (p === null) return null;
      out.push(...p);
    } else out.push(...xmpPatches(bytes, 0, bytes.length, it.at));
  }
  return out;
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
      else if (b.type === 'XMP_') out.push(...xmpPatches(u8, b.body, b.end, moov.at));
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

// ─── PNG ───────────────────────────────────────────────────────────

const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (u8) => { let c = 0xffffffff; for (let i = 0; i < u8.length; i++) c = CRC[(c ^ u8[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

function pngPatches(u8) {
  const v = view(u8);
  if (v.getUint32(0) !== 0x89504e47 || v.getUint32(4) !== 0x0d0a1a0a) return null;
  const out = [];
  let o = 8;
  while (o + 12 <= u8.length) {
    const n = v.getUint32(o);
    const type = fourcc(u8, o + 4);
    if (o + 12 + n > u8.length) return null;
    let p = [];
    // (EXIF kept as a compressed or hex "raw profile" text can't be blanked in place)
    if ((type === 'zTXt' || type === 'tEXt' || type === 'iTXt') && /^Raw profile type (exif|APP1)/i.test(latin1(u8.subarray(o + 8, o + 8 + 26)))) return null;
    if (type === 'eXIf') p = tiffPatches(u8, o + 8, o + 8 + n, 0);
    else if (type === 'iTXt' && latin1(u8.subarray(o + 8, o + 8 + 17)) === 'XML:com.adobe.xmp') {
      if (u8[o + 8 + 18] !== 0) return null; // compressed XMP: can't be blanked in place
      p = xmpPatches(u8, o + 8, o + 8 + n, 0);
    }
    if (p === null) return null;
    if (p.length) {
      // The chunk's checksum, over its type and its bytes as they'll be
      const chunk = patchBytes(u8.subarray(0, o + 8 + n), p).subarray(o + 4, o + 8 + n);
      const sum = new Uint8Array(4);
      view(sum).setUint32(0, crc32(chunk));
      out.push(...p, [o + 8 + n, sum]);
    }
    if (type === 'IEND') break;
    o += 12 + n;
  }
  return out;
}

/** Every eXIf's GPS directory empty, every XMP place blank, every chunk's checksum right */
function pngClean(u8) {
  const v = view(u8);
  let o = 8;
  while (o + 12 <= u8.length) {
    const n = v.getUint32(o);
    const type = fourcc(u8, o + 4);
    if (o + 12 + n > u8.length) return false;
    if (crc32(u8.subarray(o + 4, o + 8 + n)) !== v.getUint32(o + 8 + n)) return false;
    if (type === 'eXIf' && gpsCount(u8, o + 8, o + 8 + n) !== 0) return false;
    if (type === 'iTXt' && latin1(u8.subarray(o + 8, o + 8 + 17)) === 'XML:com.adobe.xmp' && !xmpBlank(u8, o + 8, o + 8 + n)) return false;
    if (type === 'IEND') return true;
    o += 12 + n;
  }
  return false;
}

// ─── Is anything of where still there? ─────────────────────────────

const ISO6709 = /[+-]\d{1,2}\.\d{3,}[+-]\d{1,3}\.\d{3,}/;
/** How many entries the GPS directory of a TIFF block holds (0: none or emptied), or null if it can't be read */
function gpsCount(u8, start, end) {
  const p = tiffPatches(u8, start, end, 0);
  if (p === null) return null;
  if (!p.length) return 0;
  const dir = p[p.length - 1][0];
  return view(u8).getUint16(dir, view(u8).getUint16(start) === 0x4949);
}
/** XMP in u8[from, to) has no place field left with anything in it */
const xmpBlank = (u8, from, to) => xmpPatches(u8, from, to, 0).every(([at, b]) => !latin1(u8.subarray(at, at + b.length)).trim());

/**
 * The patches that take where it was taken out of a file, or null when it can't be done for sure.
 * read(at, length) → Promise<Uint8Array> (shorter at the end of the file)
 */
export async function cleanPatches(read, size, { type = '', name = '' } = {}) {
  const t = String(type).toLowerCase();
  const ext = (String(name).match(/\.([a-z0-9]+)$/i)?.[1] || '').toLowerCase();
  try {
    if (/^image\/jpe?g$/.test(t) || ['jpg', 'jpeg'].includes(ext)) {
      if (size > MAX_WHOLE) return null;
      const u8 = await read(0, size);
      const p = jpegPatches(u8);
      return p && jpegClean(patchBytes(u8, p)) ? p : null;
    }
    if (/^image\/png$/.test(t) || ext === 'png') {
      if (size > MAX_WHOLE) return null;
      const u8 = await read(0, size);
      const p = pngPatches(u8);
      return p && pngClean(patchBytes(u8, p)) ? p : null;
    }
    if (/^image\/(hei[cf]|avif)/.test(t) || ['heic', 'heif', 'avif', 'hif'].includes(ext)) {
      const p = await heicPatches(read, size);
      if (!p) return null;
      const items = heicItems(await read(0, Math.min(size, 1024 * 1024)));
      for (const it of items || []) {
        const bytes = patchBytes(await read(it.at, it.length), p.filter(([at]) => at >= it.at && at < it.at + it.length).map(([at, b]) => [at - it.at, b]));
        if (it.type === 'Exif' ? gpsCount(bytes, 4 + view(bytes).getUint32(0), bytes.length) !== 0 : !xmpBlank(bytes, 0, bytes.length)) return null;
      }
      return p;
    }
    if (/^video\//.test(t) || ['mov', 'mp4', 'm4v', '3gp', '3g2', 'qt'].includes(ext)) {
      const r = await moviePatches(read, size);
      if (!r) return null;
      const after = patchBytes(r.moov.bytes, r.patches.map(([at, b]) => [at - r.moov.at, b]));
      return ISO6709.test(latin1(after)) ? null : r.patches;
    }
    if (/^image\/gif$/.test(t) || ext === 'gif') return []; // a GIF carries no place
  } catch {
    return null;
  }
  return null;
}
