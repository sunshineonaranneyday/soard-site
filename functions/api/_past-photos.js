/**
 * Past makeovers' photos onto their JobTread jobs
 * ===========================================================================
 * Peter, Nov 25 2026: "make the rest, will you put the photos in there too?",
 * then "keep going". Each past makeover's job (./_past-jobs.js) gets the
 * photos from its folder in Drive: Sunshine - Photos & Video / _Makeover
 * Photos (to JobTread) / <the project's folder>, where the Dropbox move left
 * them waiting (about 30,000 for the 191 projects).
 *
 *   - The jobs the site made for past projects (a job with nothing on it)
 *     get every photo. A page whose job JobTread already had (has-job, or a
 *     person's "Its job is …") is compared first: JobTread's files on that
 *     job and its customer against the folder's photos, so a photo already
 *     there (a CompanyCam copy, a hand upload) never lands twice. See
 *     compareNext.
 *   - Photos only, picked by type or by name (Drive calls an iPhone's HEIC
 *     or a camera's RAW file a plain file): videos wait for the website
 *     library (reveal videos never go to JobTread), papers for the
 *     documents step.
 *   - Each gets its stage tag when something says so (./_file-tags.js):
 *     the folder it's in (Before, Home visit, Existing → Before; Demo,
 *     Progress, Construction, Build → During; Reveal, After, Finished →
 *     After), else the day it was taken against the reveal date (that day or
 *     later → After). Anything else gets no tag and stays staff only, as the
 *     plan has it: a photo nothing settles is never guessed.
 *   - JobTread fetches each file itself from a short link the site signs for
 *     six hours (/api/drive-file), which streams it from Drive, so no photo
 *     is ever held in memory. Up to 100 MB a file (JobTread's limit).
 *   - Every file is one row in D1 (past_photos): listed, copied with its
 *     JobTread file id, or skipped or failed with why, so a run that stops
 *     part way picks up where it left off and never copies a photo twice.
 *     Drive keeps every original; nothing is moved or deleted there.
 *   - Off until a founder turns it on (Admin → Kids → Past makeovers in
 *     JobTread): the first job's photos alone first, to check them in
 *     JobTread, then every job's. On the live hub's heartbeat, a folder
 *     listed or a few photos copied each minute, inside the heartbeat's time.
 */

import { pave, SOARD_ORG_ID, todayEastern, easternParts } from './_reveals.js';
import { accessToken } from './_google-calendar.js';
import { DRIVE_READ_SCOPE } from './_drive-search.js';
import { tagIds } from './_file-tags.js';
import { ensurePastJobs } from './_past-jobs.js';
import { fetchTaken, readTaken } from './_photo-stages.js';
import { ensureKidFolders, refreshFromDrive } from './_kid-folders.js';

export const PHOTOS_DRIVE = '0AIx702eEXf12Uk9PVA';              // Sunshine - Photos & Video
export const HOLDING = '_Makeover Photos (to JobTread)';
const READER = 'peter@soardcharity.com';                       // a member of Photos & Video, read through the site's delegation
const DRIVE = 'https://www.googleapis.com/drive/v3';
const FOLDER = 'application/vnd.google-apps.folder';
const MAX_BYTES = 100 * 1024 * 1024;                           // JobTread's limit for a file
const LINK_TTL_MS = 6 * 60 * 60 * 1000;
const TURN_MS = 60 * 1000;
const COPY_MS = 18 * 1000;                                     // inside the heartbeat's 28 seconds
const AT_ONCE = 3;                                             // photos copied side by side
const KEEP_AHEAD = 60;                                         // photos waiting before the next folder is read
const SITE = 'https://sunshineonaranneyday.com';
const iso = (t = Date.now()) => new Date(t).toISOString();
const enc = new TextEncoder();

export const SCHEMA = `CREATE TABLE IF NOT EXISTS past_photos (
  drive_id TEXT PRIMARY KEY, key TEXT NOT NULL, job_id TEXT NOT NULL, name TEXT NOT NULL, path TEXT, size INTEGER,
  taken_at TEXT, stage TEXT, stage_how TEXT, state TEXT NOT NULL DEFAULT 'listed', jt_file_id TEXT, error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0, claimed_at TEXT, listed_at TEXT NOT NULL, copied_at TEXT)`;
const INDEX = 'CREATE INDEX IF NOT EXISTS past_photos_by_state ON past_photos (state, key)';
const STATE = 'CREATE TABLE IF NOT EXISTS past_photos_state (key TEXT PRIMARY KEY, value TEXT NOT NULL)';
// A job JobTread already had: its files (on the job and its customer) and the time each photo was taken, to compare
export const JT_SCHEMA = `CREATE TABLE IF NOT EXISTS past_photos_jt (
  file_id TEXT PRIMARY KEY, key TEXT NOT NULL, target TEXT NOT NULL, target_id TEXT NOT NULL, name TEXT, size INTEGER, type TEXT,
  taken TEXT, camera TEXT, state TEXT NOT NULL, reads INTEGER NOT NULL DEFAULT 0, listed_at TEXT NOT NULL)`;
const JT_INDEX = 'CREATE INDEX IF NOT EXISTS past_photos_jt_by_key ON past_photos_jt (key, state)';
// Added Nov 28 for the compare: the camera's own time to the second and its model (read from the photo's first
// bytes, as JobTread's are), the reads tried, and why a photo counts as already in JobTread
const LATER_COLUMNS = { taken_exact: 'TEXT', camera: 'TEXT', reads: 'INTEGER NOT NULL DEFAULT 0', matched: 'TEXT', width: 'INTEGER', height: 'INTEGER' };
// and on JobTread's side, when each file was added and the picture's size (to look at what can't be compared by time)
const LATER_JT_COLUMNS = { created_at: 'TEXT', width: 'INTEGER', height: 'INTEGER' };
const _ready = new WeakSet();
export async function ensurePastPhotos(DB) {
  if (_ready.has(DB)) return;
  await ensurePastJobs(DB);
  await DB.batch([DB.prepare(SCHEMA), DB.prepare(INDEX), DB.prepare(STATE), DB.prepare(JT_SCHEMA), DB.prepare(JT_INDEX)]);
  for (const [table, cols] of [['past_photos', LATER_COLUMNS], ['past_photos_jt', LATER_JT_COLUMNS]]) {
    const { results } = await DB.prepare(`PRAGMA table_info(${table})`).all();
    const have = new Set((results || []).map((c) => c.name));
    for (const [col, type] of Object.entries(cols)) {
      if (have.has(col)) continue;
      try { await DB.prepare(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`).run(); } catch (e) { if (!/duplicate column/i.test(String(e?.message || e))) throw e; }
    }
  }
  _ready.add(DB);
}
async function getState(DB, key) {
  const row = await DB.prepare('SELECT value FROM past_photos_state WHERE key = ?').bind(key).first();
  try { return row ? JSON.parse(row.value) : null; } catch { return null; }
}
const setState = (DB, key, value) => DB.prepare('INSERT OR REPLACE INTO past_photos_state (key, value) VALUES (?, ?)').bind(key, JSON.stringify(value)).run();

// ── Pure rules ────────────────────────────────────────────────────────

/** A photo by its type, or by its name when Drive calls it a plain file (HEIC, camera RAW) */
const PHOTO_EXT = /\.(jpe?g|png|heic|heif|gif|webp|tiff?|bmp|dng|arw|cr2|cr3|nef|orf|raf|rw2)$/i;
export const isPhoto = (f) => f.mimeType !== FOLDER && (/^image\//.test(f.mimeType || '') || PHOTO_EXT.test(f.name || ''));

const STAGE_WORDS = [
  ['Before', /\b(before|home ?visits?|existing|pre[- ]?build)\b/i],
  ['During', /\b(demo|demolition|progress|construction|build|during|install)\b/i],
  ['After', /\b(reveal|after|finished|final|professional)\b/i],
];

/**
 * The photo's stage and how it was decided, or { stage: null }: its folders' names first (the nearest that says),
 * then the day it was taken (Eastern) on or after the reveal day → After. A job closed on Dec 31 for want of a reveal
 * date goes by folders only.
 */
export function stageFor({ path = '', takenAt = null }, { closeOn = null, closeHow = '' } = {}) {
  const parts = String(path).split('/').filter(Boolean).reverse();
  for (const part of parts) {
    for (const [stage, re] of STAGE_WORDS) if (re.test(part)) return { stage, how: `folder “${part}”` };
  }
  const reliable = closeOn && !/Dec 31 of the year/.test(String(closeHow || ''));
  const day = takenAt ? easternParts(takenAt)?.date : null;
  if (reliable && day && day >= closeOn) return { stage: 'After', how: `taken ${day}, on or after reveal day ${closeOn}` };
  return { stage: null, how: day ? `taken ${day}, before reveal day: nothing says which stage` : 'no folder or date says' };
}

/** A name to compare: lower case, no extension, no " (1)" a copy adds */
const baseName = (n) => String(n || '').toLowerCase().replace(/\.[a-z0-9]{2,5}$/, '').replace(/\s*\(\d+\)$/, '').trim();
// Names too plain to say two files are one photo ("image", "photo 2" are on every phone)
const plainName = (b) => b.length < 5 || /^(image|photo|picture|pic|img|untitled|download|file|scan)[\s_-]*\d{0,2}$/.test(b);
/** One camera model: "Apple iPhone 12 Pro" and "iPhone 12 Pro" are the same camera */
const sameCamera = (a, b) => {
  const k = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!a || !b) return true;
  const [x, y] = [k(a), k(b)];
  return x === y || x.endsWith(y) || y.endsWith(x);
};

/**
 * Which of a folder's photos JobTread already holds, one JobTread file for one photo → Map(drive id → { id, how }).
 *   drive: [{ drive_id, name, size, taken_exact, camera }]; jt: [{ file_id, name, size, taken, camera }]
 * The very same file (name and size), else the same second on the same camera (a CompanyCam copy keeps the
 * camera's time but not the name or bytes), else the same name when no time says otherwise. Plain names
 * ("image.jpg") never count by name alone.
 */
export function matchPhotos(drive, jt) {
  const free = new Set(jt.map((f) => f.file_id));
  const index = (keyOf) => {
    const m = new Map();
    for (const f of jt) { const k = keyOf(f); if (k) (m.get(k) || m.set(k, []).get(k)).push(f); }
    return m;
  };
  const byFile = index((f) => (f.size ? `${String(f.name).toLowerCase()}|${f.size}` : null));
  const byTime = index((f) => f.taken || null);
  const byName = index((f) => { const b = baseName(f.name); return plainName(b) ? null : b; });
  const take = (list, ok = () => true) => {
    const f = (list || []).find((x) => free.has(x.file_id) && ok(x));
    if (f) free.delete(f.file_id);
    return f || null;
  };
  const out = new Map();
  for (const d of drive) {
    const f = d.size ? take(byFile.get(`${String(d.name).toLowerCase()}|${d.size}`)) : null;
    if (f) out.set(d.drive_id, { id: f.file_id, how: 'the same file (name and size)' });
  }
  for (const d of drive) {
    if (out.has(d.drive_id) || !d.taken_exact) continue;
    const list = byTime.get(d.taken_exact);
    const f = take(list, (x) => sameCamera(x.camera, d.camera) && baseName(x.name) === baseName(d.name)) || take(list, (x) => sameCamera(x.camera, d.camera));
    if (f) out.set(d.drive_id, { id: f.file_id, how: `taken the same second (${d.taken_exact}) on the same camera` });
  }
  for (const d of drive) {
    if (out.has(d.drive_id)) continue;
    const b = baseName(d.name);
    if (plainName(b)) continue;
    const f = take(byName.get(b), (x) => !x.taken || !d.taken_exact || x.taken === d.taken_exact);
    if (f) out.set(d.drive_id, { id: f.file_id, how: 'the same name' });
  }
  return out;
}

/**
 * Of the photos matchPhotos left new, the ones that might still be in JobTread: the same size (either way up) as a
 * JobTread photo nothing can compare it by (one with no camera time, or a folder photo with none, since a phone app or
 * a text message strips it, and the name is random). One JobTread photo for one, so at most as many as JobTread has
 * like that. → Map(drive id → JobTread file id). These stay in Drive for a person to look at; never a guess either way.
 */
export function maybeSame(drive, jt, same) {
  const used = new Set([...same.values()].map((m) => m.id));
  const dims = (x) => (x.width && x.height ? [x.width, x.height].sort((a, b) => a - b).join('x') : null);
  const out = new Map();
  for (const d of drive) {
    if (same.has(d.drive_id) || !dims(d)) continue;
    const f = jt.find((x) => !used.has(x.file_id) && dims(x) === dims(d) && (!x.taken || !d.taken_exact));
    if (f) { used.add(f.file_id); out.set(d.drive_id, f.file_id); }
  }
  return out;
}

// ── The short link JobTread fetches ───────────────────────────────────

async function hmacHex(key, message) {
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(message)));
  return [...sig].map((b) => b.toString(16).padStart(2, '0')).join('');
}
// The key is worked out from the Google service account's own key, so there's no new secret to keep
const linkKey = async (env) => {
  const k = String(env?.GOOGLE_CALENDAR_KEY || '').trim();
  return k ? hmacHex(k, 'soard-site drive file link v1') : null;
};

/** The link's query for one Drive file: { d, e, s } (file id, expiry in ms, signature) */
export async function signDriveLink(env, fileId, now = Date.now()) {
  const key = await linkKey(env);
  if (!key) return null;
  const q = { d: String(fileId), e: String(now + LINK_TTL_MS) };
  return { ...q, s: await hmacHex(key, `${q.d}.${q.e}`) };
}

/** A link's query, checked: signed with this site's key and not yet expired */
export async function checkDriveLink(env, { d, e, s } = {}, now = Date.now()) {
  if (![d, e, s].every((x) => typeof x === 'string' && x) || !/^[A-Za-z0-9_-]{10,200}$/.test(d) || !/^\d+$/.test(e) || Number(e) < now) return false;
  const key = await linkKey(env);
  if (!key) return false;
  const want = await hmacHex(key, `${d}.${e}`);
  if (want.length !== s.length) return false;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ s.charCodeAt(i);
  return diff === 0;
}

// ── Drive ─────────────────────────────────────────────────────────────

export const driveToken = (env, { fetchImpl = fetch, now = Date.now() } = {}) => accessToken(env, READER, { fetchImpl, now, scope: DRIVE_READ_SCOPE });

async function drive(token, path, fetchImpl) {
  const res = await fetchImpl(`${DRIVE}${path}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20000) });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`Google Drive answered ${res.status}: ${body?.error?.message || ''}`.trim());
  return body;
}
const q = (s) => `'${String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
const inDrive = `&corpora=drive&driveId=${PHOTOS_DRIVE}&includeItemsFromAllDrives=true&supportsAllDrives=true`;

/** A folder's children by name: the holding folder at the top of the drive, a project's folder inside it */
async function childFolder(token, parentId, name, fetchImpl) {
  const query = encodeURIComponent(`${q(parentId)} in parents and name = ${q(name)} and mimeType = '${FOLDER}' and trashed = false`);
  const r = await drive(token, `/files?q=${query}&fields=files(id,name)&pageSize=10${inDrive}`, fetchImpl);
  const f = r.files || [];
  if (f.length > 1) throw new Error(`two folders named “${name}”`);
  return f[0] || null;
}

/** A project's folder in the holding folder, or null */
async function projectFolder(token, name, fetchImpl) {
  const holding = await childFolder(token, PHOTOS_DRIVE, HOLDING, fetchImpl);
  if (!holding) throw new Error(`no “${HOLDING}” folder in Photos & Video`);
  return childFolder(token, holding.id, name, fetchImpl);
}

/** Every file under a folder, with its path below it: [{ id, name, mimeType, size, takenAt, path }] */
export async function listTree(token, folderId, fetchImpl = fetch) {
  const out = [];
  const queue = [{ id: folderId, path: '' }];
  while (queue.length) {
    const dir = queue.shift();
    let page = null;
    do {
      const query = encodeURIComponent(`${q(dir.id)} in parents and trashed = false`);
      const r = await drive(token, `/files?q=${query}&pageSize=1000&fields=nextPageToken,files(id,name,mimeType,size,createdTime,imageMediaMetadata(time))${inDrive}${page ? `&pageToken=${page}` : ''}`, fetchImpl);
      for (const f of r.files || []) {
        if (f.mimeType === FOLDER) queue.push({ id: f.id, path: dir.path ? `${dir.path}/${f.name}` : f.name });
        else out.push({ id: f.id, name: f.name, mimeType: f.mimeType, size: Number(f.size) || null, takenAt: exifTime(f.imageMediaMetadata?.time), path: dir.path });
      }
      page = r.nextPageToken || null;
    } while (page);
  }
  return out;
}
/** Drive's "2014:07:12 15:03:22" (camera time, no zone) as an ISO time read as Eastern; null when it isn't one */
function exifTime(t) {
  const m = String(t || '').match(/^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2})/);
  if (!m || Number(m[1]) < 2005) return null;
  return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:00-05:00`;
}

// ── Listing and copying ───────────────────────────────────────────────

/** The next made past job whose folder hasn't been listed, listed into past_photos → { key, photos, skipped } or null */
export async function listNext(env, { scope, fetchImpl = fetch, now = Date.now() } = {}) {
  const { DB } = env;
  const where = scope?.key ? 'AND key = ?' : '';
  const row = await DB.prepare(`SELECT * FROM past_jobs WHERE state = 'made' AND job_id IS NOT NULL AND folder IS NOT NULL AND folder <> ''
      AND photos_listed_at IS NULL ${where} ORDER BY close_on, name LIMIT 1`).bind(...(scope?.key ? [scope.key] : [])).first();
  if (!row) return null;
  const token = await driveToken(env, { fetchImpl, now });
  const folder = await projectFolder(token, row.folder, fetchImpl);
  if (!folder) {
    await DB.prepare('UPDATE past_jobs SET photos_listed_at = ?, photos_note = ? WHERE key = ?').bind(iso(now), `no folder “${row.folder}” in ${HOLDING}`, row.key).run();
    return { key: row.key, photos: 0, skipped: 0, note: 'no folder' };
  }
  const files = await listTree(token, folder.id, fetchImpl);
  const photos = files.filter(isPhoto);
  const stmts = photos.map((f) => {
    const big = f.size && f.size > MAX_BYTES;
    const { stage, how } = stageFor(f, { closeOn: row.close_on, closeHow: row.close_how });
    return DB.prepare(`INSERT OR IGNORE INTO past_photos (drive_id, key, job_id, name, path, size, taken_at, stage, stage_how, state, error, listed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(f.id, row.key, row.job_id, f.name, f.path || null, f.size, f.takenAt, stage, how, big ? 'skipped' : 'listed', big ? 'over JobTread’s 100 MB' : null, iso(now));
  });
  for (let i = 0; i < stmts.length; i += 50) await DB.batch(stmts.slice(i, i + 50));
  const others = files.length - photos.length;
  await DB.prepare('UPDATE past_jobs SET photos_listed_at = ?, photos_note = ? WHERE key = ?')
    .bind(iso(now), `${photos.length} photos${others ? `; ${others} other files (videos, papers) left for their own steps` : ''}`, row.key).run();
  return { key: row.key, photos: photos.length, others };
}

/** A file JobTread already holds on the job by that exact name (a copy whose answer never came back) */
async function fileOnJob(grant, jobId, name, fetchImpl) {
  const body = await pave(grant, { job: { $: { id: jobId }, files: { $: { size: 2, where: ['name', '=', name] }, nodes: { id: {} } } } }, fetchImpl);
  return body?.job?.files?.nodes?.[0]?.id || null;
}

/** One photo onto its job: JobTread fetches it from the signed link, then it's filed with its stage tag */
async function copyOne(env, p, { tags, fetchImpl, now }) {
  const grant = env.JOBTREAD_GRANT_KEY;
  if (p.attempts > 0) {
    const found = await fileOnJob(grant, p.job_id, p.name, fetchImpl);
    if (found) return found;
  }
  const link = await signDriveLink(env, p.drive_id, now);
  if (!link) throw new Error('GOOGLE_CALENDAR_KEY is not set, so there is no link to sign');
  const url = `${SITE}/api/drive-file?${new URLSearchParams(link)}`;
  const up = await pave(grant, { createUploadRequest: { $: { organizationId: SOARD_ORG_ID, url }, createdUploadRequest: { id: {} } } }, fetchImpl);
  const uploadRequestId = up?.createUploadRequest?.createdUploadRequest?.id;
  if (!uploadRequestId) throw new Error('JobTread didn’t take the file');
  const tagId = p.stage ? tags.get(p.stage) : null;
  const made = await pave(grant, { createFile: { $: { name: p.name, targetType: 'job', targetId: p.job_id, uploadRequestId, ...(tagId ? { fileTagIds: [tagId] } : {}) }, createdFile: { id: {} } } }, fetchImpl);
  const id = made?.createFile?.createdFile?.id;
  if (!id) throw new Error('JobTread didn’t make the file');
  return id;
}

/** Copies listed photos, oldest project first, until the time is up → { copied, failed } */
export async function copySome(env, { scope, fetchImpl = fetch, now = Date.now(), until = Date.now() + COPY_MS } = {}) {
  const { DB } = env;
  const tags = await tagIds(DB);
  const where = scope?.key ? 'AND p.key = ?' : '';
  const { results } = await DB.prepare(`SELECT p.* FROM past_photos p JOIN past_jobs j ON j.key = p.key WHERE p.state = 'listed' ${where}
      AND (p.claimed_at IS NULL OR p.claimed_at < ?) ORDER BY j.close_on, p.key, p.path, p.name LIMIT 40`)
    .bind(...(scope?.key ? [scope.key] : []), iso(now - 10 * 60 * 1000)).all();
  const out = { copied: 0, failed: 0 };
  const one = async (p) => {
    const claim = await DB.prepare("UPDATE past_photos SET claimed_at = ? WHERE drive_id = ? AND state = 'listed' AND (claimed_at IS NULL OR claimed_at < ?)")
      .bind(iso(now), p.drive_id, iso(now - 10 * 60 * 1000)).run();
    if (!claim?.meta?.changes) return;
    try {
      const id = await copyOne(env, p, { tags, fetchImpl, now });
      await DB.prepare("UPDATE past_photos SET state = 'copied', jt_file_id = ?, copied_at = ?, error = NULL, claimed_at = NULL WHERE drive_id = ?").bind(id, iso(Date.now()), p.drive_id).run();
      out.copied++;
    } catch (e) {
      const attempts = (p.attempts || 0) + 1;
      await DB.prepare('UPDATE past_photos SET attempts = ?, error = ?, state = ?, claimed_at = NULL WHERE drive_id = ?')
        .bind(attempts, String(e.message || e).slice(0, 300), attempts >= 3 ? 'failed' : 'listed', p.drive_id).run();
      out.failed++;
    }
  };
  // A few at once (JobTread fetches each from the link while its call waits, about 2 seconds a photo), never past the time
  const list = results || [];
  for (let i = 0; i < list.length && Date.now() <= until; i += AT_ONCE) await Promise.all(list.slice(i, i + AT_ONCE).map(one));
  return out;
}

// ── Pages whose job JobTread already had: compared first ──────────────

const READ_TRIES = 3;
const READS_AT_ONCE = 6;
const JT_PAGES_MAX = 40;                                       // 4,000 files on a job, and as many on its customer
const HAD = "job_id IS NULL AND linked_job_id IS NOT NULL AND folder IS NOT NULL AND folder <> ''";

const HEAD_BYTES = 256 * 1024;
/** A JPEG's width and height, from its frame header in the first bytes ({ width: null, height: null } when it isn't one) */
export function jpegSize(buf) {
  const v = new DataView(buf);
  try {
    if (v.byteLength >= 4 && v.getUint16(0) === 0xffd8) {
      for (let o = 2; o + 9 <= v.byteLength && v.getUint8(o) === 0xff;) {
        const m = v.getUint8(o + 1);
        if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { width: v.getUint16(o + 7), height: v.getUint16(o + 5) };
        if (m === 0xda || m === 0xd9) break;
        o += 2 + v.getUint16(o + 2);
      }
    }
  } catch { /* cut short */ }
  return { width: null, height: null };
}
/** A photo's camera time and model, and its size, from its first bytes: { taken, camera, width, height } */
async function readPhoto(url, fetchImpl) {
  const res = await fetchImpl(url, { headers: { Range: `bytes=0-${HEAD_BYTES - 1}` } });
  if (!res.ok) throw new Error(`file link answered ${res.status}`);
  const buf = (await res.arrayBuffer()).slice(0, HEAD_BYTES);
  let t = readTaken(buf);
  // A HEIC whose Exif sits further in: the stage sorter's reader fetches just those bytes
  if (t?.needs || t?.needsAt != null) t = await fetchTaken(url, fetchImpl);
  return { taken: t?.taken || null, camera: t?.camera || null, ...jpegSize(buf) };
}

/** Every file JobTread holds on the job and on its customer: [{ id, target, targetId, name, size, type }] */
async function jobTreadFiles(grant, jobId, fetchImpl) {
  const head = await pave(grant, { job: { $: { id: jobId }, id: {}, location: { account: { id: {} } } } }, fetchImpl);
  if (!head?.job?.id) throw new Error(`JobTread has no job ${jobId}`);
  const out = [];
  for (const [target, id] of [['job', jobId], ['account', head.job.location?.account?.id || null]]) {
    if (!id) continue;
    let page = null;
    for (let i = 0; i < JT_PAGES_MAX; i++) {
      const body = await pave(grant, { [target]: { $: { id }, files: { $: { size: 100, ...(page ? { page } : {}) }, nextPage: {}, nodes: { id: {}, name: {}, size: {}, type: {}, createdAt: {} } } } }, fetchImpl);
      const conn = body?.[target]?.files;
      if (!conn) throw new Error('JobTread sent no files');
      for (const f of conn.nodes || []) out.push({ id: f.id, target, targetId: id, name: f.name || '', size: Number(f.size) || null, type: String(f.type || '').toLowerCase(), createdAt: f.createdAt || null });
      page = conn.nextPage || null;
      if (!page) break;
    }
  }
  return out;
}

/** The camera's time on JobTread's photos, from each one's first bytes (links asked for fresh), until the time is up */
async function readJobTreadTimes(env, key, { fetchImpl, until }) {
  const { DB } = env;
  let read = 0;
  while (Date.now() < until) {
    const list = (await DB.prepare("SELECT file_id, target, target_id FROM past_photos_jt WHERE key = ? AND state = 'to-read' ORDER BY file_id LIMIT 12").bind(key).all()).results || [];
    if (!list.length) break;
    const urls = new Map();
    for (const target of ['job', 'account']) {
      const part = list.filter((r) => r.target === target);
      if (!part.length) continue;
      const body = await pave(env.JOBTREAD_GRANT_KEY, { [target]: { $: { id: part[0].target_id }, files: { $: { size: part.length, where: [['id'], 'in', part.map((r) => r.file_id)] },
        nodes: { id: {}, url: { $: { original: true } } } } } }, fetchImpl);
      for (const f of body?.[target]?.files?.nodes || []) urls.set(f.id, f.url);
    }
    const one = async (r) => {
      try {
        if (!urls.get(r.file_id)) throw new Error('no link');
        const t = await readPhoto(urls.get(r.file_id), fetchImpl);
        await DB.prepare("UPDATE past_photos_jt SET taken = ?, camera = ?, width = ?, height = ?, state = 'read', reads = reads + 1 WHERE file_id = ?")
          .bind(t.taken, t.camera, t.width, t.height, r.file_id).run();
      } catch {
        await DB.prepare("UPDATE past_photos_jt SET reads = reads + 1, state = CASE WHEN reads + 1 >= ? THEN 'read' ELSE state END WHERE file_id = ?").bind(READ_TRIES, r.file_id).run();
      }
      read++;
    };
    for (let i = 0; i < list.length; i += READS_AT_ONCE) await Promise.all(list.slice(i, i + READS_AT_ONCE).map(one));
  }
  return read;
}

/** The same for the folder's photos, read from Drive the same way (so both sides' times come from one reader) */
async function readDriveTimes(env, key, token, { fetchImpl, until }) {
  const { DB } = env;
  const authed = (u, init = {}) => fetchImpl(u, { ...init, headers: { ...(init.headers || {}), Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20000) });
  let read = 0;
  while (Date.now() < until) {
    const list = (await DB.prepare("SELECT drive_id FROM past_photos WHERE key = ? AND state = 'comparing' AND taken_exact IS NULL AND reads < ? ORDER BY drive_id LIMIT 12")
      .bind(key, READ_TRIES).all()).results || [];
    if (!list.length) break;
    const one = async (r) => {
      try {
        const t = await readPhoto(`${DRIVE}/files/${r.drive_id}?alt=media&supportsAllDrives=true`, authed);
        await DB.prepare('UPDATE past_photos SET taken_exact = ?, camera = ?, width = ?, height = ?, reads = ? WHERE drive_id = ?').bind(t.taken, t.camera, t.width, t.height, READ_TRIES, r.drive_id).run();
      } catch {
        await DB.prepare('UPDATE past_photos SET reads = reads + 1 WHERE drive_id = ?').bind(r.drive_id).run();
      }
      read++;
    };
    for (let i = 0; i < list.length; i += READS_AT_ONCE) await Promise.all(list.slice(i, i + READS_AT_ONCE).map(one));
  }
  return read;
}

/**
 * The next folder to compare, a step a turn: first each page whose job JobTread already had (its own folder), then
 * each folder a person named for a kid page in Photo folders to name (./_kid-folders.js), once that page's job is
 * known and its own folder done. Each: JobTread's files on the job and its customer; the folder's photos; the camera's
 * time on each, both sides; then each photo is already in JobTread (matchPhotos), might be (maybeSame, left in Drive),
 * or new, held until a founder starts the copy (setPhotosScope 'had-first', then 'had-all').
 * → { key, step: 'jobtread' | 'drive' | 'reading' | 'compared', … } or null when every one is compared
 */
export async function compareNext(env, { fetchImpl = fetch, now = Date.now(), until = Date.now() + 10000 } = {}) {
  const { DB } = env;
  const row = await DB.prepare(`SELECT * FROM past_jobs WHERE ${HAD} AND photos_listed_at IS NULL ORDER BY close_on, name LIMIT 1`).first();
  if (row) {
    return compareFolder(env, {
      row, jobId: row.linked_job_id, folder: row.folder, markKey: `had:${row.key}`,
      done: (note) => DB.prepare('UPDATE past_jobs SET photos_listed_at = ?, photos_note = ? WHERE key = ?').bind(iso(now), note, row.key).run(),
    }, { fetchImpl, now, until });
  }
  await ensureKidFolders(DB);
  const extra = await DB.prepare(`SELECT f.folder AS named_folder, j.* FROM kid_folders f JOIN past_jobs j ON j.key = f.kid_slug
      WHERE f.decision = 'kid' AND (j.job_id IS NOT NULL OR j.linked_job_id IS NOT NULL)
        AND (j.photos_listed_at IS NOT NULL OR j.folder IS NULL OR j.folder = '')
        AND NOT EXISTS (SELECT 1 FROM past_photos_state s WHERE s.key = 'folder:' || f.folder AND json_extract(s.value, '$.done') IS NOT NULL)
      ORDER BY j.close_on, f.folder LIMIT 1`).first();
  if (!extra) return null;
  const markKey = `folder:${extra.named_folder}`;
  return compareFolder(env, {
    row: extra, jobId: extra.job_id || extra.linked_job_id, folder: extra.named_folder, markKey,
    done: async (note) => setState(DB, markKey, { ...((await getState(DB, markKey)) || {}), done: iso(now), note }),
  }, { fetchImpl, now, until });
}

/** One folder against one job, a step a turn (see compareNext) */
async function compareFolder(env, { row, jobId, folder: folderName, markKey, done }, { fetchImpl, now, until }) {
  const { DB } = env;
  let mark = (await getState(DB, markKey)) || {};
  // A person picked another job since JobTread's files were read: start this one over
  if (mark.jobId && mark.jobId !== jobId) {
    await DB.batch([DB.prepare('DELETE FROM past_photos_jt WHERE key = ?').bind(row.key), DB.prepare("DELETE FROM past_photos WHERE key = ? AND state IN ('comparing', 'skipped')").bind(row.key)]);
    mark = {};
  }
  if (mark.jobtread == null) {
    const files = await jobTreadFiles(env.JOBTREAD_GRANT_KEY, jobId, fetchImpl);
    const stmts = files.map((f) => DB.prepare(`INSERT OR IGNORE INTO past_photos_jt (file_id, key, target, target_id, name, size, type, created_at, state, listed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(f.id, row.key, f.target, f.targetId, f.name, f.size, f.type, f.createdAt, isPhoto({ name: f.name, mimeType: f.type }) ? 'to-read' : 'not-photo', iso(now)));
    for (let i = 0; i < stmts.length; i += 50) await DB.batch(stmts.slice(i, i + 50));
    // Times the stage sorter already read on an open job
    try {
      await DB.prepare(`UPDATE past_photos_jt SET taken = (SELECT s.taken FROM photo_stages s WHERE s.file_id = past_photos_jt.file_id), state = 'read'
        WHERE key = ? AND state = 'to-read' AND file_id IN (SELECT file_id FROM photo_stages WHERE taken IS NOT NULL)`).bind(row.key).run();
    } catch { /* no stage sorter here */ }
    // The site's own copies from another folder: what was read from the Drive original holds for the copy
    await DB.prepare(`UPDATE past_photos_jt SET state = 'read',
        taken = (SELECT p.taken_exact FROM past_photos p WHERE p.jt_file_id = past_photos_jt.file_id),
        camera = (SELECT p.camera FROM past_photos p WHERE p.jt_file_id = past_photos_jt.file_id),
        width = (SELECT p.width FROM past_photos p WHERE p.jt_file_id = past_photos_jt.file_id),
        height = (SELECT p.height FROM past_photos p WHERE p.jt_file_id = past_photos_jt.file_id)
      WHERE key = ? AND state = 'to-read' AND file_id IN (SELECT jt_file_id FROM past_photos WHERE key = ? AND state = 'copied' AND taken_exact IS NOT NULL)`).bind(row.key, row.key).run();
    await setState(DB, markKey, { jobId, jobtread: files.length, at: iso(now) });
    return { key: row.key, step: 'jobtread', files: files.length };
  }
  if (mark.drive == null) {
    const token = await driveToken(env, { fetchImpl, now });
    const folder = await projectFolder(token, folderName, fetchImpl);
    if (!folder) {
      await done(`no folder “${folderName}” in ${HOLDING}`);
      return { key: row.key, step: 'compared', note: 'no folder' };
    }
    const files = await listTree(token, folder.id, fetchImpl);
    const photos = files.filter(isPhoto);
    const stmts = photos.map((f) => {
      const big = f.size && f.size > MAX_BYTES;
      const { stage, how } = stageFor(f, { closeOn: row.close_on, closeHow: row.close_how });
      return DB.prepare(`INSERT OR IGNORE INTO past_photos (drive_id, key, job_id, name, path, size, taken_at, stage, stage_how, state, error, listed_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(f.id, row.key, jobId, f.name, f.path || null, f.size, f.takenAt, stage, how, big ? 'skipped' : 'comparing', big ? 'over JobTread’s 100 MB' : null, iso(now));
    });
    for (let i = 0; i < stmts.length; i += 50) await DB.batch(stmts.slice(i, i + 50));
    await setState(DB, markKey, { ...mark, drive: photos.length, others: files.length - photos.length });
    return { key: row.key, step: 'drive', photos: photos.length };
  }
  const token = await driveToken(env, { fetchImpl, now });
  const read = (await readJobTreadTimes(env, row.key, { fetchImpl, until })) + (Date.now() < until ? await readDriveTimes(env, row.key, token, { fetchImpl, until }) : 0);
  const left = await DB.prepare(`SELECT (SELECT count(*) FROM past_photos_jt WHERE key = ? AND state = 'to-read')
      + (SELECT count(*) FROM past_photos WHERE key = ? AND state = 'comparing' AND taken_exact IS NULL AND reads < ?) AS n`).bind(row.key, row.key, READ_TRIES).first();
  if (left?.n) return { key: row.key, step: 'reading', read, left: left.n };
  const jt = (await DB.prepare("SELECT file_id, name, size, taken, camera, width, height FROM past_photos_jt WHERE key = ? AND state <> 'not-photo'").bind(row.key).all()).results || [];
  const drive = (await DB.prepare("SELECT drive_id, name, size, taken_exact, camera, width, height FROM past_photos WHERE key = ? AND state = 'comparing' ORDER BY path, name").bind(row.key).all()).results || [];
  const same = matchPhotos(drive, jt);
  const maybe = maybeSame(drive, jt, same);
  const stmts = drive.map((d) => (same.has(d.drive_id)
    ? DB.prepare("UPDATE past_photos SET state = 'in-jobtread', jt_file_id = ?, matched = ? WHERE drive_id = ?").bind(same.get(d.drive_id).id, same.get(d.drive_id).how, d.drive_id)
    : maybe.has(d.drive_id)
      ? DB.prepare("UPDATE past_photos SET state = 'maybe', jt_file_id = ?, matched = ? WHERE drive_id = ?").bind(maybe.get(d.drive_id), 'the same size as a JobTread photo with no camera time to compare by', d.drive_id)
      : DB.prepare("UPDATE past_photos SET state = 'held' WHERE drive_id = ?").bind(d.drive_id)));
  for (let i = 0; i < stmts.length; i += 50) await DB.batch(stmts.slice(i, i + 50));
  const fresh = drive.length - same.size - maybe.size;
  const note = `${drive.length} photos: ${same.size} already in JobTread, ${fresh} new${maybe.size ? `, ${maybe.size} that might be (left in Drive to look at)` : ''}${mark.others ? `; ${mark.others} other files (videos, papers) left for their own steps` : ''}`;
  await done(note);
  return { key: row.key, step: 'compared', same: same.size, fresh, maybe: maybe.size };
}

const LEFTOVERS_EVERY_MS = 6 * 60 * 60 * 1000;
/**
 * Photo folders to name, as Drive has them: every folder in the holding folder that no past makeover's job takes,
 * with its id and its photo and video counts from Photos & Videos' index (./_media-index.js) → refreshFromDrive
 */
export async function refreshLeftovers(env, { fetchImpl = fetch, now = Date.now() } = {}) {
  const { DB } = env;
  const token = await driveToken(env, { fetchImpl, now });
  const holding = await childFolder(token, PHOTOS_DRIVE, HOLDING, fetchImpl);
  if (!holding) throw new Error(`no “${HOLDING}” folder in Photos & Video`);
  const all = [];
  let page = null;
  do {
    const query = encodeURIComponent(`${q(holding.id)} in parents and mimeType = '${FOLDER}' and trashed = false`);
    const r = await drive(token, `/files?q=${query}&pageSize=1000&fields=nextPageToken,files(id,name)${inDrive}${page ? `&pageToken=${page}` : ''}`, fetchImpl);
    all.push(...(r.files || []));
    page = r.nextPageToken || null;
  } while (page);
  const taken = new Set(((await DB.prepare("SELECT folder FROM past_jobs WHERE folder IS NOT NULL AND folder <> ''").all()).results || []).map((r) => r.folder));
  const counts = new Map();
  try {
    const { results } = await DB.prepare("SELECT substr(album, 7) AS folder, sum(kind = 'photo') AS p, sum(kind = 'video') AS v FROM media_items WHERE source = 'drive' AND album LIKE 'drive:%' GROUP BY album").all();
    for (const r of results || []) counts.set(r.folder, r);
  } catch { /* no index here */ }
  // A folder with no photo or video in it needs no name (only once the index has read the Drive, so an unread one is never left out)
  const folders = all.filter((f) => !taken.has(f.name)).map((f) => ({ folder: f.name, driveId: f.id, photos: counts.get(f.name)?.p || 0, videos: counts.get(f.name)?.v || 0 }))
    .filter((f) => !counts.size || f.photos || f.videos);
  const r = await refreshFromDrive(DB, folders, { now });
  await setState(DB, 'leftovers', { at: iso(now), ...r });
  return r;
}

/**
 * On the heartbeat, once a founder has turned it on: one folder listed, or photos copied, within the heartbeat's time.
 * Scope 'first' (the first past job only) until a founder turns on every job.
 */
// deadline is on the real clock (the heartbeat's), whatever `now` says
export async function maybeRunPastPhotos(env, { fetchImpl = fetch, now = Date.now(), deadline = Date.now() + COPY_MS + 2000 } = {}) {
  const { DB } = env;
  if (!DB || !env.JOBTREAD_GRANT_KEY) return null;
  try {
    await ensurePastPhotos(DB);
    const on = await getState(DB, 'on');
    if (!on?.scope) return null;
    const next = String(now + TURN_MS);
    const ins = await DB.prepare("INSERT OR IGNORE INTO past_photos_state (key, value) VALUES ('turn', ?)").bind(next).run();
    if (!ins?.meta?.changes) {
      const upd = await DB.prepare("UPDATE past_photos_state SET value = ? WHERE key = 'turn' AND CAST(value AS INTEGER) <= ?").bind(next, now).run();
      if (!upd?.meta?.changes) return null;
    }
    const scope = on.scope === 'first' ? { key: on.key } : null;
    // A page whose job JobTread already had: its new photos go once a founder starts them (the first one's alone first)
    const had = scope ? null : await getState(DB, 'had');
    if (had?.scope) await DB.prepare(`UPDATE past_photos SET state = 'listed' WHERE state = 'held'${had.scope === 'first' ? ' AND key = ?' : ''}`).bind(...(had.scope === 'first' ? [had.key] : [])).run();
    // The next folder is read while few photos wait, so copying never stops for reading and reading keeps ahead
    const waiting = await DB.prepare(`SELECT count(*) AS n FROM past_photos WHERE state = 'listed'${scope ? ' AND key = ?' : ''}`).bind(...(scope ? [scope.key] : [])).first();
    const listed = (waiting?.n || 0) < KEEP_AHEAD ? await listNext(env, { scope, fetchImpl, now }) : null;
    // Then the pages that had a job, compared a step a turn (more of the turn while nothing waits to be copied)
    let compared = null;
    if (!scope && !listed && (waiting?.n || 0) < KEEP_AHEAD) {
      // As many steps as the turn has room for (reading stops at the time itself)
      const until = Math.min(deadline - 4000, Date.now() + (waiting?.n ? 8000 : 14000));
      for (let r = 'go'; r && Date.now() < until - 2000 && compared?.step !== 'reading';) compared = (r = await compareNext(env, { fetchImpl, now, until })) || compared;
      // Nothing to compare: the folders to name follow Drive, every few hours
      if (!compared) {
        const last = await getState(DB, 'leftovers');
        if (!last?.at || now - Date.parse(last.at) >= LEFTOVERS_EVERY_MS) {
          // Never in the copy's way: a failed read is tried again next time
          try { await refreshLeftovers(env, { fetchImpl, now }); } catch (e) { await setState(DB, 'leftovers', { at: iso(now), error: String(e.message || e).slice(0, 200) }); }
        }
      }
    }
    const copied = await copySome(env, { scope, fetchImpl, now, until: Math.min(deadline - 2000, Date.now() + COPY_MS) });
    // Once every job's photos are in, JobTread is asked whether it holds them all, once (the admin shows its answer)
    let checked = null;
    if (!scope && !listed && !compared && !copied.copied && !copied.failed && !waiting?.n) {
      const [last, done] = await Promise.all([getState(DB, 'check'), DB.prepare("SELECT count(*) AS n FROM past_photos WHERE state = 'copied' AND jt_file_id IS NOT NULL").first()]);
      if (done?.n && last?.site !== done.n) {
        const c = await checkInJobTread(DB, env.JOBTREAD_GRANT_KEY, { fetchImpl, now });
        checked = c.error ? `couldn’t: ${c.error}` : `${c.match} of ${c.jobs} jobs match`;
      }
    }
    const run = { at: iso(now), listed: listed ? `${listed.key}: ${listed.photos}` : null,
      ...(compared ? { compared: `${compared.key}: ${compared.step === 'compared' ? (compared.note || `${compared.same} already in JobTread, ${compared.fresh} new`) : compared.step === 'reading' ? `${compared.left} times still to read` : compared.step}` } : {}),
      ...copied, ...(checked ? { checked } : {}) };
    await setState(DB, 'lastRun', run);
    return run;
  } catch (e) {
    try { await setState(DB, 'lastError', { at: iso(now), error: String(e.message || e).slice(0, 300) }); } catch { /* nothing more to do */ }
    return { error: e.message };
  }
}

/**
 * Founders turn it on: 'first' (the first past job's photos alone), 'all', or 'off'. For the pages whose job JobTread
 * already had, once compared: 'had-first' (the first one's new photos alone), 'had-all', 'had-off'
 */
export async function setPhotosScope(DB, scope, { by = null, now = Date.now() } = {}) {
  await ensurePastPhotos(DB);
  if (scope === 'off') { await setState(DB, 'on', { scope: null, at: iso(now), by }); return { ok: true }; }
  if (scope === 'had-off') { await setState(DB, 'had', { scope: null, at: iso(now), by }); return { ok: true }; }
  if (scope === 'had-first') {
    // Only a compared page's photos are ever held
    const next = await DB.prepare("SELECT j.key FROM past_photos p JOIN past_jobs j ON j.key = p.key WHERE p.state = 'held' ORDER BY j.close_on, j.name LIMIT 1").first();
    if (!next) return { ok: false, error: 'No compared job has new photos waiting.' };
    await setState(DB, 'had', { scope: 'first', key: next.key, at: iso(now), by });
    return { ok: true };
  }
  if (scope === 'had-all') {
    const had = await getState(DB, 'had');
    const done = had?.key ? await DB.prepare("SELECT count(*) AS n FROM past_photos WHERE key = ? AND state = 'copied'").bind(had.key).first() : null;
    if (!done?.n) return { ok: false, error: 'Copy the first one’s new photos and check them first.' };
    await setState(DB, 'had', { scope: 'all', key: had.key, at: iso(now), by });
    return { ok: true };
  }
  const first = await DB.prepare("SELECT value FROM past_jobs_state WHERE key = 'first'").first();
  const firstKey = first ? JSON.parse(first.value)?.key : null;
  if (scope === 'first') {
    if (!firstKey) return { ok: false, error: 'Make the first job first.' };
    await setState(DB, 'on', { scope: 'first', key: firstKey, at: iso(now), by });
    return { ok: true };
  }
  if (scope === 'all') {
    const done = await DB.prepare("SELECT count(*) AS n FROM past_photos WHERE key = ? AND state = 'copied'").bind(firstKey || '').first();
    if (!done?.n) return { ok: false, error: 'Copy the first job’s photos and check them first.' };
    await setState(DB, 'on', { scope: 'all', at: iso(now), by });
    return { ok: true };
  }
  return { ok: false, error: 'first, all or off?' };
}

/** For the admin and Automations: photo counts by state, per job and in all, and the last run */
export async function photosStatus(DB) {
  await ensurePastPhotos(DB);
  const { results } = await DB.prepare('SELECT state, count(*) AS n FROM past_photos GROUP BY state').all();
  const by = Object.fromEntries((results || []).map((r) => [r.state, r.n]));
  const stages = Object.fromEntries(((await DB.prepare("SELECT coalesce(stage, 'none') AS s, count(*) AS n FROM past_photos GROUP BY s").all()).results || []).map((r) => [r.s, r.n]));
  const listed = await DB.prepare("SELECT count(*) AS n FROM past_jobs WHERE photos_listed_at IS NOT NULL").first();
  const toList = await DB.prepare("SELECT count(*) AS n FROM past_jobs WHERE state = 'made' AND folder IS NOT NULL AND folder <> '' AND photos_listed_at IS NULL").first();
  const failed = (await DB.prepare("SELECT key, name, error FROM past_photos WHERE state = 'failed' ORDER BY key LIMIT 5").all()).results || [];
  // The newest copied, with the stage each was given (to set beside JobTread's own view of the same files)
  const newest = (await DB.prepare("SELECT key, name, stage, stage_how, copied_at FROM past_photos WHERE state = 'copied' ORDER BY copied_at DESC LIMIT 6").all()).results || [];
  const [on, lastRun, lastError, check, hadOn] = await Promise.all([getState(DB, 'on'), getState(DB, 'lastRun'), getState(DB, 'lastError'), getState(DB, 'check'), getState(DB, 'had')]);
  // The pages whose job JobTread already had: compared, and what's already there or new
  const hadRows = ((await DB.prepare(`SELECT key, name, year, photos_listed_at, photos_note FROM past_jobs WHERE ${HAD} ORDER BY close_on, name`).all()).results || [])
    .map((r) => ({ ...r, name: `${r.name} (${r.year})` }));
  const hadBy = Object.fromEntries(((await DB.prepare(`SELECT p.state, count(*) AS n FROM past_photos p JOIN past_jobs j ON j.key = p.key WHERE j.job_id IS NULL GROUP BY p.state`).all()).results || []).map((r) => [r.state, r.n]));
  const heldFirst = await DB.prepare("SELECT j.key FROM past_photos p JOIN past_jobs j ON j.key = p.key WHERE p.state = 'held' ORDER BY j.close_on, j.name LIMIT 1").first();
  const had = { jobs: hadRows.length, compared: hadRows.filter((r) => r.photos_listed_at).length, by: hadBy, scope: hadOn?.scope || null,
    first: hadOn?.key ? { key: hadOn.key, name: hadRows.find((r) => r.key === hadOn.key)?.name || hadOn.key } : null,
    next: hadRows.find((r) => !r.photos_listed_at)?.name || null,
    held: hadRows.find((r) => r.key === heldFirst?.key)?.name || null,
    rows: hadRows.filter((r) => r.photos_listed_at).map((r) => ({ key: r.key, name: r.name, note: r.photos_note })),
    // The ones left in Drive for a person to look at, with the JobTread photo of the same size
    maybe: (((await DB.prepare("SELECT key, drive_id, name, path, jt_file_id FROM past_photos WHERE state = 'maybe' ORDER BY key, path, name LIMIT 40").all()).results) || [])
      .map((r) => ({ ...r, job: hadRows.find((h) => h.key === r.key)?.name || r.key })),
    named: await namedFolders(DB) };
  return { by, stages, jobsListed: listed?.n || 0, jobsToList: toList?.n || 0, failed, newest, on, lastRun, lastError, check, had, today: todayEastern() };
}

/** The folders a person named for a kid page (Photo folders to name), each with where its photos stand */
async function namedFolders(DB) {
  await ensureKidFolders(DB);
  const { results } = await DB.prepare(`SELECT f.folder, j.key, j.name, j.year, j.job_id, j.linked_job_id FROM kid_folders f LEFT JOIN past_jobs j ON j.key = f.kid_slug
    WHERE f.decision = 'kid' ORDER BY f.decided_at`).all();
  const out = [];
  for (const r of results || []) {
    const mark = await getState(DB, `folder:${r.folder}`);
    const note = mark?.done ? mark.note : !r.key ? 'its page isn’t on the past-makeovers list' : !(r.job_id || r.linked_job_id) ? 'waiting for its page’s job' : 'waiting its turn';
    out.push({ folder: r.folder, name: r.key ? `${r.name} (${r.year})` : null, note });
  }
  return out;
}

/**
 * Every past job's photos as JobTread holds them, beside the site's own count (read only). Peter, Nov 27 2026: "#56
 * where does this stand? Finish it if you can": the copy is done when JobTread says so, not only D1.
 *   - Each job's file count in JobTread against the photos the site copied to it (50 jobs a call).
 *   - For a few jobs (the most photos, and the most of each stage), each copied photo's tag in JobTread against the
 *     stage the site gave it, by JobTread's file id.
 * Saved as the 'check' state for the admin → { at, jobs, match, short, extra, site, jobtread, tags } or { error }
 */
export async function checkInJobTread(DB, grant, { fetchImpl = fetch, now = Date.now(), sample = 4 } = {}) {
  await ensurePastPhotos(DB);
  const rows = (await DB.prepare("SELECT key, job_id, count(*) AS n FROM past_photos WHERE state = 'copied' AND jt_file_id IS NOT NULL GROUP BY key, job_id ORDER BY key").all()).results || [];
  const held = new Map();
  try {
    for (let i = 0; i < rows.length; i += 50) {
      const ids = rows.slice(i, i + 50).map((r) => r.job_id);
      const body = await pave(grant, { organization: { $: { id: SOARD_ORG_ID }, jobs: { $: { size: 50, where: [['id'], 'in', ids] },
        nodes: { id: {}, files: { $: { size: 1 }, count: {} } } } } }, fetchImpl);
      for (const j of body?.organization?.jobs?.nodes || []) held.set(j.id, Number(j.files?.count ?? 0));
    }
    // A job JobTread already had holds files of its own (and the team keeps adding): there, the site's copies are
    // looked for by their ids, so the count says how many of them JobTread holds
    const hadKeys = new Set(((await DB.prepare(`SELECT key FROM past_jobs WHERE ${HAD}`).all()).results || []).map((r) => r.key));
    for (const r of rows.filter((x) => hadKeys.has(x.key))) {
      const ids = ((await DB.prepare("SELECT jt_file_id FROM past_photos WHERE key = ? AND state = 'copied' AND jt_file_id IS NOT NULL").bind(r.key).all()).results || []).map((x) => x.jt_file_id);
      let found = 0;
      for (let i = 0; i < ids.length; i += 100) {
        const part = ids.slice(i, i + 100);
        const body = await pave(grant, { job: { $: { id: r.job_id }, files: { $: { size: 1, where: [['id'], 'in', part] }, count: {} } } }, fetchImpl);
        found += Number(body?.job?.files?.count ?? 0);
      }
      held.set(r.job_id, found);
    }
    const short = [], extra = [];
    for (const r of rows) {
      const jt = held.has(r.job_id) ? held.get(r.job_id) : null;
      if (jt === null || jt < r.n) short.push({ key: r.key, site: r.n, jobtread: jt });
      else if (jt > r.n) extra.push({ key: r.key, site: r.n, jobtread: jt });
    }
    // The tag on each copied photo, for the jobs with the most photos and the most of each stage
    const pick = new Set([rows.slice().sort((a, b) => b.n - a.n)[0]?.key].filter(Boolean));
    for (const stage of ['Before', 'During', 'After']) {
      const top = await DB.prepare("SELECT key FROM past_photos WHERE state = 'copied' AND stage = ? GROUP BY key ORDER BY count(*) DESC LIMIT 1").bind(stage).first();
      if (top?.key && pick.size < sample) pick.add(top.key);
    }
    const tags = { files: 0, same: 0, differ: [] };
    for (const key of pick) {
      const jobId = rows.find((r) => r.key === key)?.job_id;
      const body = await pave(grant, { job: { $: { id: jobId }, files: { $: { size: 100, sortBy: [{ field: 'createdAt', order: 'desc' }] },
        nodes: { id: {}, name: {}, fileTags: { $: { size: 3 }, nodes: { name: {} } } } } } }, fetchImpl);
      const theirs = new Map((body?.job?.files?.nodes || []).map((f) => [f.id, (f.fileTags?.nodes || []).map((t) => t.name).sort().join(',')]));
      const ours = (await DB.prepare("SELECT jt_file_id, name, stage FROM past_photos WHERE key = ? AND state = 'copied'").bind(key).all()).results || [];
      for (const p of ours) {
        if (!theirs.has(p.jt_file_id)) continue;                  // past JobTread's first 100 on a big job
        tags.files++;
        if (theirs.get(p.jt_file_id) === (p.stage || '')) tags.same++;
        else if (tags.differ.length < 5) tags.differ.push({ key, name: p.name, site: p.stage, jobtread: theirs.get(p.jt_file_id) || null });
      }
    }
    const site = rows.reduce((t, r) => t + r.n, 0);
    const jobtread = rows.reduce((t, r) => t + (held.get(r.job_id) || 0), 0);
    const out = { at: iso(now), jobs: rows.length, match: rows.length - short.length - extra.length, short: short.slice(0, 10), shortJobs: short.length,
      extra: extra.slice(0, 10), extraJobs: extra.length, site, jobtread, tags: { ...tags, jobs: [...pick] } };
    await setState(DB, 'check', out);
    return out;
  } catch (e) {
    return { error: String(e.message || e).slice(0, 200) };
  }
}

/**
 * Who JobTread would tell about each photo (read only): every role's and member's "Jobs: File Uploaded" subscription,
 * and custom notifications on new files → { subscribed: ['Role: Admin (email)'…], custom: [names] } or { error }
 */
export async function uploadNotices(grant, fetchImpl = fetch) {
  try {
    // Only "Jobs: File Uploaded" (all of every list at once is more than JobTread answers)
    const subs = { $: { size: 5, where: ['notificationType', '=', 'jobFileCreated'] }, nodes: { notificationType: {}, viaEmail: {}, viaPushNotification: {}, condition: {} } };
    const body = await pave(grant, { organization: { $: { id: SOARD_ORG_ID },
      roles: { $: { size: 50 }, nodes: { name: {}, notificationSubscriptions: subs } },
      memberships: { $: { size: 50 }, nodes: { user: { name: {} }, useRoleNotificationSubscriptions: {}, notificationSubscriptions: subs } },
    } }, fetchImpl);
    const org = body?.organization;
    const fileSubs = (list) => (list?.nodes || []).filter((n) => n.notificationType === 'jobFileCreated' && (n.viaEmail || n.viaPushNotification));
    const how = (n) => [n.viaEmail ? 'email' : null, n.viaPushNotification ? 'push' : null].filter(Boolean).join(' and ') + (n.condition ? `, ${n.condition}` : '');
    const subscribed = [
      ...(org?.roles?.nodes || []).flatMap((r) => fileSubs(r.notificationSubscriptions).map((n) => `Role ${r.name} (${how(n)})`)),
      ...(org?.memberships?.nodes || []).filter((m) => !m.useRoleNotificationSubscriptions).flatMap((m) => fileSubs(m.notificationSubscriptions).map((n) => `${m.user?.name || 'Someone'} (${how(n)})`)),
    ];
    return { subscribed };
  } catch (e) {
    return { error: String(e.message || e).slice(0, 200) };
  }
}
