/**
 * Past makeovers' photos onto their JobTread jobs (functions/api/_past-photos.js, functions/api/drive-file.js):
 * which files are photos, each photo's stage, the signed link JobTread fetches, listing a project's Drive folder,
 * copying with the stage tag, a lost answer never copied twice, off until a founder turns it on (the first job's
 * photos alone first), who JobTread would tell, and the check that JobTread holds what the site copied.
 * Run: node --test tests/
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { createD1 } from './lib/d1-shim.mjs';
import { isPhoto, stageFor, signDriveLink, checkDriveLink, maybeRunPastPhotos, setPhotosScope, photosStatus, uploadNotices, ensurePastPhotos, checkInJobTread, matchPhotos, maybeSame, jpegSize, compareNext, PHOTOS_DRIVE, HOLDING } from '../functions/api/_past-photos.js';
import { checkImport, importRows, ensurePastJobs } from '../functions/api/_past-jobs.js';
import { onRequestGet as driveFile } from '../functions/api/drive-file.js';

const { privateKey: SA_PEM } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const SERVICE_ACCOUNT = JSON.stringify({ type: 'service_account', client_email: 'site@example.iam.gserviceaccount.com', client_id: '1', private_key: SA_PEM, token_uri: 'https://oauth2.googleapis.com/token', project_id: 'p' });
const FOLDER = 'application/vnd.google-apps.folder';

test('photos by type, or by name when Drive calls them plain files', () => {
  assert.equal(isPhoto({ name: 'a.jpg', mimeType: 'image/jpeg' }), true);
  assert.equal(isPhoto({ name: 'IMG_1234.HEIC', mimeType: 'application/octet-stream' }), true, 'an iPhone photo Drive mislabels');
  assert.equal(isPhoto({ name: 'DSC0001.ARW', mimeType: 'application/octet-stream' }), true, 'a camera RAW');
  assert.equal(isPhoto({ name: 'reveal.mov', mimeType: 'video/quicktime' }), false, 'videos wait for the library');
  assert.equal(isPhoto({ name: 'Medical form.pdf', mimeType: 'application/pdf' }), false);
  assert.equal(isPhoto({ name: 'Before', mimeType: FOLDER }), false);
});

test('each photo’s stage: the nearest folder that says, else taken on or after reveal day; never a guess', () => {
  const job = { closeOn: '2014-07-12', closeHow: 'most reveal photos (162 of 162)' };
  assert.deepEqual(stageFor({ path: 'Before Pictures' }, job), { stage: 'Before', how: 'folder “Before Pictures”' });
  assert.equal(stageFor({ path: 'Demo Day/Misc' }, job).stage, 'During', 'a parent folder that says');
  assert.equal(stageFor({ path: 'Reveal/Before and after' }, job).stage, 'Before', 'the nearest folder wins');
  assert.equal(stageFor({ path: 'Professional Reveal' }, job).stage, 'After');
  assert.equal(stageFor({ path: '', takenAt: '2014-07-12T15:03:00-05:00' }, job).stage, 'After', 'reveal day itself');
  assert.equal(stageFor({ path: 'From Old computer', takenAt: '2014-08-01T10:00:00-05:00' }, job).stage, 'After');
  const early = stageFor({ path: 'Misc', takenAt: '2014-05-01T10:00:00-05:00' }, job);
  assert.deepEqual([early.stage, /before reveal day/.test(early.how)], [null, true], 'before reveal day with no folder: no tag');
  assert.equal(stageFor({ path: '', takenAt: '2015-01-01T10:00:00-05:00' }, { closeOn: '2014-12-31', closeHow: 'no reveal date found, so Dec 31 of the year' }).stage, null,
    'a job closed on Dec 31 for want of a date goes by folders only');
  assert.equal(stageFor({}, job).stage, null);
});

test('the link JobTread fetches: signed, six hours, a Drive id only', async () => {
  const env = { GOOGLE_CALENDAR_KEY: SERVICE_ACCOUNT };
  const now = Date.parse('2026-11-25T20:00:00Z');
  const q = await signDriveLink(env, '1AbCdEfGhIjKlMnOp', now);
  assert.equal(await checkDriveLink(env, q, now), true);
  assert.equal(await checkDriveLink(env, q, now + 7 * 3600e3), false, 'expired');
  assert.equal(await checkDriveLink(env, { ...q, d: '1AbCdEfGhIjKlMnOX' }, now), false, 'another file');
  assert.equal(await checkDriveLink({ GOOGLE_CALENDAR_KEY: '' }, q, now), false);
  assert.equal(await signDriveLink({}, 'x'), null);
});

// ── A fake Google (token, Drive) and JobTread ─────────────────────────
function world({ files = {}, failCreateOnce = false, driveIdOf = () => PHOTOS_DRIVE } = {}) {
  const st = { calls: [], jtFiles: [], n: 0, lost: false };
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith('https://oauth2.googleapis.com/token')) return Response.json({ access_token: 'tok', expires_in: 3600 });
    if (u.startsWith('https://www.googleapis.com/drive/v3/files')) {
      const p = new URL(u);
      const id = p.pathname.split('/files/')[1];
      if (id && p.searchParams.get('alt') === 'media') return new Response('JPEGBYTES', { status: 200 });
      if (id) return Response.json({ id, name: 'x.jpg', mimeType: 'image/jpeg', size: '9', driveId: driveIdOf(id), trashed: false });
      const q = p.searchParams.get('q');
      const parent = q.match(/^'([^']+)' in parents/)[1];
      const named = q.match(/name = '([^']+)'/);
      const kids = (files[parent] || []).filter((f) => !named || (f.name === named[1] && f.mimeType === FOLDER));
      return Response.json({ files: kids });
    }
    if (u.includes('jobtread')) {
      const q = JSON.parse(init.body).query; delete q.$;
      const op = Object.keys(q)[0];
      st.calls.push({ op, input: q[op].$ });
      if (op === 'createUploadRequest') return Response.json({ createUploadRequest: { createdUploadRequest: { id: `U${++st.n}` } } });
      if (op === 'createFile') {
        const f = { id: `F${++st.n}`, ...q.createFile.$ };
        st.jtFiles.push(f);
        if (failCreateOnce && !st.lost) { st.lost = true; return new Response('timeout', { status: 504 }); }
        return Response.json({ createFile: { createdFile: { id: f.id } } });
      }
      if (op === 'job') {
        const name = q.job.files.$.where[2];
        return Response.json({ job: { files: { nodes: st.jtFiles.filter((f) => f.targetId === q.job.$.id && f.name === name).map((f) => ({ id: f.id })) } } });
      }
    }
    throw new Error(`no fake answer for ${u}`);
  };
  return { st, fetchImpl, made: (op) => st.calls.filter((c) => c.op === op) };
}

async function site() {
  const DB = await createD1({ schemaFiles: ['scripts/schema.sql'] });
  await ensurePastJobs(DB);
  await ensurePastPhotos(DB);
  await DB.prepare('CREATE TABLE IF NOT EXISTS file_tags (name TEXT PRIMARY KEY, id TEXT NOT NULL, updated_at TEXT NOT NULL)').run();
  for (const [n, id] of [['Before', 'TB'], ['During', 'TD'], ['After', 'TA']]) await DB.prepare('INSERT INTO file_tags VALUES (?, ?, ?)').bind(n, id, 'x').run();
  await importRows(DB, checkImport({ rows: [
    { kind: 'kid', slug: 'mathew', name: 'Mathew', year: 2012, date: '2012-07-14', folder: 'Mathew 2012' },
    { kind: 'kid', slug: 'glass-family', name: 'Glass Family', year: 2012, date: '2012-10-20', folder: 'Glass 2012' },
  ] }).rows);
  // Both made, as _past-jobs.js leaves them
  await DB.prepare("UPDATE past_jobs SET state = 'made', job_id = 'JMATHEW', close_on = '2012-07-14', close_how = 'most photos' WHERE key = 'mathew'").run();
  await DB.prepare("UPDATE past_jobs SET state = 'made', job_id = 'JGLASS', close_on = '2012-10-20', close_how = 'most photos' WHERE key = 'glass-family'").run();
  await DB.prepare("INSERT INTO past_jobs_state (key, value) VALUES ('first', ?)").bind(JSON.stringify({ key: 'mathew', jobId: 'JMATHEW' })).run();
  return { DB, JOBTREAD_GRANT_KEY: 'g', GOOGLE_CALENDAR_KEY: SERVICE_ACCOUNT };
}
const tree = {
  [PHOTOS_DRIVE]: [{ id: 'HOLD', name: HOLDING, mimeType: FOLDER }],
  HOLD: [{ id: 'FMATHEW', name: 'Mathew 2012', mimeType: FOLDER }, { id: 'FGLASS', name: 'Glass 2012', mimeType: FOLDER }],
  FMATHEW: [
    { id: 'FBEFORE', name: 'Before', mimeType: FOLDER },
    { id: 'PHOTOID0003', name: 'IMG_0003.jpg', mimeType: 'image/jpeg', size: '2000', imageMediaMetadata: { time: '2012:07:14 18:00:00' } },
    { id: 'PHOTOID0004', name: 'IMG_0004.HEIC', mimeType: 'application/octet-stream', size: '3000', imageMediaMetadata: { time: '2012:06:01 10:00:00' } },
    { id: 'VIDEOID0001', name: 'reveal.mov', mimeType: 'video/quicktime', size: '9000000' },
    { id: 'PHOTOIDBIG1', name: 'huge.tif', mimeType: 'image/tiff', size: String(150 * 1024 * 1024) },
  ],
  FBEFORE: [{ id: 'PHOTOID0001', name: 'IMG_0001.jpg', mimeType: 'image/jpeg', size: '1000' }],
  FGLASS: [{ id: 'PHOTOIDG001', name: 'g1.jpg', mimeType: 'image/jpeg', size: '1000', imageMediaMetadata: { time: '2012:10:20 12:00:00' } }],
};

test('off until a founder turns it on; the first job’s photos alone first, each with its stage tag', async () => {
  const env = await site();
  const w = world({ files: tree });
  const now = Date.parse('2026-11-25T21:00:00Z');
  assert.equal(await maybeRunPastPhotos(env, { fetchImpl: w.fetchImpl, now }), null, 'off');
  assert.equal((await setPhotosScope(env.DB, 'all')).ok, false, 'not every job before the first job’s photos');
  assert.equal((await setPhotosScope(env.DB, 'first', { by: 'peter@soardcharity.com' })).ok, true);
  // Each turn reads a folder while few photos wait, then copies
  const first = await maybeRunPastPhotos(env, { fetchImpl: w.fetchImpl, now });
  assert.equal(first.listed, 'mathew: 4');
  assert.deepEqual([first.copied, first.failed], [3, 0], 'read and copied in the same turn');
  const rows = (await env.DB.prepare('SELECT drive_id, stage, state FROM past_photos ORDER BY drive_id').all()).results;
  assert.deepEqual(rows.map((r) => [r.drive_id, r.stage, r.state]), [['PHOTOID0001', 'Before', 'copied'], ['PHOTOID0003', 'After', 'copied'], ['PHOTOID0004', null, 'copied'], ['PHOTOIDBIG1', null, 'skipped']]);
  const note = (await env.DB.prepare("SELECT photos_note FROM past_jobs WHERE key = 'mathew'").first()).photos_note;
  assert.match(note, /4 photos; 1 other files/);
  assert.equal(await maybeRunPastPhotos(env, { fetchImpl: w.fetchImpl, now: now + 30e3 }), null, 'one turn a minute');
  // Three at once, so in whatever order JobTread answers
  const files = w.made('createFile').map((c) => [c.input.name, c.input.targetId, c.input.fileTagIds || null]).sort((a, b) => a[0].localeCompare(b[0]));
  assert.deepEqual(files, [['IMG_0001.jpg', 'JMATHEW', ['TB']], ['IMG_0003.jpg', 'JMATHEW', ['TA']], ['IMG_0004.HEIC', 'JMATHEW', null]]);
  const link = new URL(w.made('createUploadRequest')[0].input.url);
  assert.equal(link.pathname, '/api/drive-file');
  assert.equal(await checkDriveLink(env, Object.fromEntries(link.searchParams), now), true, 'JobTread gets a signed link');
  // Glass Family waits: only the first job while the scope is 'first'
  assert.equal(await maybeRunPastPhotos(env, { fetchImpl: w.fetchImpl, now: now + 61e3 }).then((r) => r.listed), null);
  assert.equal(w.made('createFile').length, 3);
  // Then every job
  assert.equal((await setPhotosScope(env.DB, 'all')).ok, true);
  const all = await maybeRunPastPhotos(env, { fetchImpl: w.fetchImpl, now: now + 122e3 });
  assert.deepEqual([all.listed, all.copied], ['glass-family: 1', 1]);
  assert.deepEqual(w.made('createFile').at(-1).input.name, 'g1.jpg');
  assert.deepEqual(w.made('createFile').at(-1).input.fileTagIds, ['TA']);
  const st = await photosStatus(env.DB);
  assert.deepEqual(st.by, { copied: 4, skipped: 1 });
  assert.equal(st.jobsToList, 0);
  assert.equal(st.newest.length, 4);
});

test('the check: each job’s files in JobTread beside the site’s count, and the tags JobTread shows', async () => {
  const env = await site();
  const w = world({ files: tree });
  const now = Date.parse('2026-11-25T21:00:00Z');
  await setPhotosScope(env.DB, 'first');
  await maybeRunPastPhotos(env, { fetchImpl: w.fetchImpl, now });
  await setPhotosScope(env.DB, 'all');
  await maybeRunPastPhotos(env, { fetchImpl: w.fetchImpl, now: now + 61e3 });
  const tagName = { TA: 'After', TB: 'Before', TD: 'During' };
  const jt = (extraOn = {}, retag = {}) => async (url, init = {}) => {
    const q = JSON.parse(init.body).query; delete q.$;
    if (q.organization) {
      const ids = q.organization.jobs.$.where[2];
      return Response.json({ organization: { jobs: { nodes: ids.map((id) => ({ id, files: { count: w.st.jtFiles.filter((f) => f.targetId === id).length + (extraOn[id] || 0) } })) } } });
    }
    const files = w.st.jtFiles.filter((f) => f.targetId === q.job.$.id)
      .map((f) => ({ id: f.id, name: f.name, fileTags: { nodes: (retag[f.name] ?? f.fileTagIds ?? []).map((t) => ({ name: tagName[t] })) } }));
    return Response.json({ job: { files: { nodes: files } } });
  };
  const ok = await checkInJobTread(env.DB, 'g', { fetchImpl: jt(), now });
  assert.deepEqual([ok.jobs, ok.match, ok.site, ok.jobtread, ok.shortJobs, ok.extraJobs], [2, 2, 4, 4, 0, 0]);
  assert.deepEqual([ok.tags.files, ok.tags.same, ok.tags.differ], [4, 4, []], 'every sampled photo has the tag the site gave it');
  assert.deepEqual((await photosStatus(env.DB)).check.match, 2, 'kept for the admin');
  // A job with a file someone else added, and a photo JobTread shows with another tag
  const off = await checkInJobTread(env.DB, 'g', { fetchImpl: jt({ JGLASS: 1 }, { 'IMG_0001.jpg': ['TA'] }), now });
  assert.deepEqual(off.extra, [{ key: 'glass-family', site: 1, jobtread: 2 }]);
  assert.deepEqual(off.tags.differ, [{ key: 'mathew', name: 'IMG_0001.jpg', site: 'Before', jobtread: 'After' }]);
  // A job JobTread holds fewer on, or doesn't answer for
  const short = await checkInJobTread(env.DB, 'g', { fetchImpl: jt({ JMATHEW: -2 }), now });
  assert.deepEqual(short.short, [{ key: 'mathew', site: 3, jobtread: 1 }]);
  assert.match((await checkInJobTread(env.DB, 'g', { fetchImpl: async () => new Response('x', { status: 500 }), now })).error, /500/);
  // The heartbeat asks once by itself when every photo is in, and not again until more are copied
  await env.DB.prepare("DELETE FROM past_photos_state WHERE key = 'check'").run();
  const asked = [];
  const both = async (url, init) => { if (String(url).includes('jobtread')) asked.push(1); return String(url).includes('jobtread') ? jt()(url, init) : w.fetchImpl(url, init); };
  const turn = await maybeRunPastPhotos(env, { fetchImpl: both, now: now + 5 * 61e3 });
  assert.equal(turn.checked, '2 of 2 jobs match');
  const n = asked.length;
  assert.equal((await maybeRunPastPhotos(env, { fetchImpl: both, now: now + 6 * 61e3 })).checked, undefined);
  assert.equal(asked.length, n, 'not asked again');
});

test('a lost answer: the next try finds the photo JobTread made and never copies it twice', async () => {
  const env = await site();
  const w = world({ files: { ...tree, FMATHEW: [tree.FMATHEW[1]] }, failCreateOnce: true });
  const now = Date.parse('2026-11-25T21:00:00Z');
  await setPhotosScope(env.DB, 'first');
  const r1 = await maybeRunPastPhotos(env, { fetchImpl: w.fetchImpl, now });
  assert.equal(r1.failed, 1);
  const r2 = await maybeRunPastPhotos(env, { fetchImpl: w.fetchImpl, now: now + 61e3 });
  assert.equal(r2.copied, 1);
  assert.equal(w.made('createFile').length, 1, 'found by its name on the job, not made again');
});

test('/api/drive-file: a signed link streams the file; anything else, or a file outside Photos & Video, is 404', async () => {
  const env = { GOOGLE_CALENDAR_KEY: SERVICE_ACCOUNT };
  const w = world({ driveIdOf: (id) => (id === 'OTHERDRIVEFILE1' ? 'ELSEWHERE' : PHOTOS_DRIVE) });
  const get = async (q) => driveFile({ env, request: new Request(`https://x/api/drive-file?${new URLSearchParams(q)}`), fetchImpl: w.fetchImpl });
  const ok = await get(await signDriveLink(env, 'PHOTOFILE00001'));
  assert.equal(ok.status, 200);
  assert.equal(await ok.text(), 'JPEGBYTES');
  assert.equal(ok.headers.get('cache-control'), 'no-store');
  assert.equal((await get({ d: 'PHOTOFILE00001', e: String(Date.now() + 1e6), s: 'bad' })).status, 404);
  assert.equal((await get(await signDriveLink(env, 'OTHERDRIVEFILE1'))).status, 404, 'only Photos & Video');
});

test('who JobTread would tell about each photo', async () => {
  const fetchImpl = async () => Response.json({ organization: {
    roles: { nodes: [{ name: 'Admin', notificationSubscriptions: { nodes: [{ notificationType: 'jobFileCreated', viaEmail: true, viaPushNotification: false, condition: 'participating' }] } },
      { name: 'Designer', notificationSubscriptions: { nodes: [] } }] },
    memberships: { nodes: [{ user: { name: 'Linzi Lawsky' }, useRoleNotificationSubscriptions: false, notificationSubscriptions: { nodes: [{ notificationType: 'jobFileCreated', viaEmail: false, viaPushNotification: true, condition: null }] } },
      { user: { name: 'Holly' }, useRoleNotificationSubscriptions: true, notificationSubscriptions: { nodes: [{ notificationType: 'jobFileCreated', viaEmail: true }] } }] },
  } });
  assert.deepEqual((await uploadNotices('g', fetchImpl)).subscribed, ['Role Admin (email, participating)', 'Linzi Lawsky (push)']);
  assert.match((await uploadNotices('g', async () => new Response('x', { status: 413 }))).error, /413/);
});

// ── Pages whose job JobTread already had: compared first ──────────────
/** A JPEG holding only the camera's EXIF: its make and model, and DateTimeOriginal */
function jpeg({ taken = null, make = null, model = null } = {}) {
  const u16 = (n) => [(n >> 8) & 255, n & 255];
  const u32 = (n) => [(n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255];
  const ascii = (x) => [...Buffer.from(`${x}\0`, 'latin1')];
  const ifd0 = [make && [0x010f, ascii(make)], model && [0x0110, ascii(model)]].filter(Boolean);
  const exif = taken ? [[0x9003, ascii(taken.replace(/-/g, ':'))]] : [];
  const exifAt = 8 + 2 + 12 * (ifd0.length + 1) + 4;
  const dataAt = exifAt + 2 + 12 * exif.length + 4;
  const data = [];
  const entry = ([tag, bytes]) => { const e = [...u16(tag), ...u16(2), ...u32(bytes.length), ...u32(dataAt + data.length)]; data.push(...bytes); return e; };
  const t = [0x4d, 0x4d, ...u16(42), ...u32(8), ...u16(ifd0.length + 1)];
  for (const e of ifd0) t.push(...entry(e));
  t.push(...u16(0x8769), ...u16(4), ...u32(1), ...u32(exifAt), ...u32(0), ...u16(exif.length));
  for (const e of exif) t.push(...entry(e));
  t.push(...u32(0), ...data);
  const app1 = [0x45, 0x78, 0x69, 0x66, 0, 0, ...t];
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe1, ...u16(app1.length + 2), ...app1, 0xff, 0xda, 0, 2, 0xff, 0xd9]);
}

test('a page whose job JobTread already had: compared first, only the new photos copied, once a founder starts them', async () => {
  const env = await site();
  // The two made jobs' folders are done, so the heartbeat moves on to the page that had its job
  await env.DB.prepare("UPDATE past_jobs SET photos_listed_at = 'x'").run();
  await importRows(env.DB, checkImport({ rows: [{ kind: 'kid', slug: 'logan-2023', name: 'Logan', year: 2023, date: '2023-11-08', folder: 'Logan 2023' }] }).rows);
  await env.DB.prepare("UPDATE past_jobs SET state = 'has-job', linked_job_id = 'JLOGAN', close_on = '2023-11-08', close_how = 'most photos' WHERE key = 'logan-2023'").run();
  await env.DB.prepare("INSERT INTO past_photos_state (key, value) VALUES ('on', ?)").bind(JSON.stringify({ scope: 'all' })).run();
  const T1 = '2023-11-08 15:03:22', T2 = '2023-11-08 15:10:00';
  const iphone = { make: 'Apple', model: 'iPhone 12' };
  // JobTread: a hand upload, two CompanyCam copies (the camera's time kept, not the name), a paper; a home-visit photo on the customer
  const jt = [
    { id: 'JF1', on: 'job', name: 'IMG_0100.jpg', size: 5000, type: 'image/jpeg', bytes: jpeg({ taken: '2023-10-01 09:00:00', ...iphone }) },
    { id: 'JF2', on: 'job', name: 'CompanyCam 123', size: 800, type: 'image/jpeg', bytes: jpeg({ taken: T1, ...iphone }) },
    { id: 'JF4', on: 'job', name: 'CompanyCam 124', size: 810, type: 'image/jpeg', bytes: jpeg({ taken: T2, ...iphone }) },
    { id: 'JF3', on: 'job', name: 'Logan plan.pdf', size: 900, type: 'application/pdf' },
    { id: 'AF1', on: 'account', name: 'home visit 1.jpg', size: 700, type: 'image/jpeg', bytes: jpeg({}) },
  ];
  const drive = [
    { id: 'DRIVE000001', name: 'IMG_0100.jpg', size: 5000, bytes: jpeg({ taken: '2023-10-01 09:00:00', ...iphone }) },  // the same file
    { id: 'DRIVE000002', name: 'IMG_7777.HEIC', size: 3000000, bytes: jpeg({ taken: T1, ...iphone }) },                 // JF2, by its time
    { id: 'DRIVE000003', name: 'IMG_7778.jpg', size: 4000, bytes: jpeg({ taken: '2023-11-08 16:00:00', ...iphone }) },  // new
    { id: 'DRIVE000004', name: 'IMG_7779.jpg', size: 4100, bytes: jpeg({ taken: T1, ...iphone }) },                     // a burst: JF2 is already IMG_7777's
    { id: 'DRIVE000005', name: 'home visit 1.JPG', size: 9999, bytes: jpeg({ taken: '2023-06-01 10:00:00', ...iphone }) }, // AF1, by its name
    { id: 'DRIVE000006', name: 'image.jpg', size: 100, bytes: jpeg({}) },                                                // too plain a name to count
    { id: 'DRIVE000007', name: 'DSC_0001.jpg', size: 6000, bytes: jpeg({ taken: T2, make: 'NIKON CORPORATION', model: 'NIKON D750' }) }, // T2 on another camera
  ];
  const st = { calls: [], made: [], n: 0 };
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith('https://oauth2.googleapis.com/token')) return Response.json({ access_token: 'tok', expires_in: 3600 });
    if (u.startsWith('https://jt.example/')) return new Response(jt.find((f) => f.id === u.split('/').pop()).bytes, { status: 206 });
    if (u.startsWith('https://www.googleapis.com/drive/v3/files')) {
      const p = new URL(u);
      const id = p.pathname.split('/files/')[1];
      if (id && p.searchParams.get('alt') === 'media') {
        assert.equal(init.headers?.Authorization, 'Bearer tok');
        return new Response(drive.find((f) => f.id === id).bytes, { status: 206 });
      }
      const parent = p.searchParams.get('q').match(/^'([^']+)' in parents/)[1];
      const named = p.searchParams.get('q').match(/name = '([^']+)'/);
      const kids = { [PHOTOS_DRIVE]: [{ id: 'HOLD', name: HOLDING, mimeType: FOLDER }], HOLD: [{ id: 'FLOGAN', name: 'Logan 2023', mimeType: FOLDER }],
        FLOGAN: drive.map((f) => ({ id: f.id, name: f.name, mimeType: /heic/i.test(f.name) ? 'application/octet-stream' : 'image/jpeg', size: String(f.size) })) }[parent] || [];
      return Response.json({ files: kids.filter((f) => !named || (f.name === named[1] && f.mimeType === FOLDER)) });
    }
    if (u.includes('jobtread')) {
      const q = JSON.parse(init.body).query; delete q.$;
      const op = Object.keys(q)[0];
      st.calls.push(op);
      if (op === 'createUploadRequest') return Response.json({ createUploadRequest: { createdUploadRequest: { id: `U${++st.n}` } } });
      if (op === 'createFile') { const f = { id: `NEW${++st.n}`, ...q.createFile.$ }; st.made.push(f); return Response.json({ createFile: { createdFile: { id: f.id } } }); }
      if (op === 'organization') return Response.json({ organization: { jobs: { nodes: q.organization.jobs.$.where[2].map((id) => ({ id, files: { count: jt.filter((f) => f.on === 'job').length + st.made.length } })) } } });
      const target = q.job ? 'job' : 'account';
      const a = q[target];
      if (a.location) return Response.json({ job: { id: 'JLOGAN', location: { account: { id: 'ALOGAN' } } } });
      const where = a.files.$.where;
      if (a.files.count) return Response.json({ job: { files: { count: st.made.filter((f) => where[2].includes(f.id)).length } } });
      if (a.files.$.sortBy) return Response.json({ job: { files: { nodes: st.made.map((f) => ({ id: f.id, name: f.name, fileTags: { nodes: (f.fileTagIds || []).map(() => ({ name: 'After' })) } })) } } });
      const mine = jt.filter((f) => f.on === target);
      if (where) return Response.json({ [target]: { files: { nodes: mine.filter((f) => where[2].includes(f.id)).map((f) => ({ id: f.id, url: `https://jt.example/${f.id}` })) } } });
      return Response.json({ [target]: { files: { nextPage: null, nodes: mine.map(({ id, name, size, type }) => ({ id, name, size, type, createdAt: '2023-11-01T12:00:00Z' })) } } });
    }
    throw new Error(`no fake answer for ${u}`);
  };
  let t = Date.parse('2026-11-28T15:00:00Z');
  const turn = () => maybeRunPastPhotos(env, { fetchImpl, now: (t += 61e3) });
  // What JobTread holds, then the folder, then every photo's time, then compared: all in one turn while it has room
  assert.match((await turn()).compared, /logan-2023: 3 already in JobTread, 4 new/);
  assert.equal((await env.DB.prepare("SELECT count(*) AS n FROM past_photos_jt WHERE key = 'logan-2023' AND created_at = '2023-11-01T12:00:00Z'").first()).n, 5, 'when each was added');
  const rows = Object.fromEntries((await env.DB.prepare('SELECT drive_id, state, jt_file_id, matched, taken_exact FROM past_photos ORDER BY drive_id').all()).results.map((r) => [r.drive_id, r]));
  assert.deepEqual(Object.values(rows).map((r) => [r.drive_id, r.state, r.jt_file_id]), [
    ['DRIVE000001', 'in-jobtread', 'JF1'], ['DRIVE000002', 'in-jobtread', 'JF2'], ['DRIVE000003', 'held', null], ['DRIVE000004', 'held', null],
    ['DRIVE000005', 'in-jobtread', 'AF1'], ['DRIVE000006', 'held', null], ['DRIVE000007', 'held', null]]);
  assert.match(rows.DRIVE000002.matched, /same second/);
  assert.equal(rows.DRIVE000003.taken_exact, '2023-11-08 16:00:00', 'read from the photo itself, to the second');
  assert.match((await env.DB.prepare("SELECT photos_note FROM past_jobs WHERE key = 'logan-2023'").first()).photos_note, /^7 photos: 3 already in JobTread, 4 new/);
  // Nothing copied until a founder starts it
  await turn();
  assert.equal(st.made.length, 0, 'held');
  let ph = await photosStatus(env.DB);
  assert.deepEqual([ph.had.jobs, ph.had.compared, ph.had.by['in-jobtread'], ph.had.by.held, ph.had.held], [1, 1, 3, 4, 'Logan (2023)']);
  assert.equal((await setPhotosScope(env.DB, 'had-all')).ok, false, 'the first one’s first');
  assert.equal((await setPhotosScope(env.DB, 'had-first', { by: 'peter@soardcharity.com' })).ok, true);
  const go = await turn();
  assert.equal(go.copied, 4);
  assert.deepEqual(st.made.map((f) => [f.name, f.targetId]).sort(), [['DSC_0001.jpg', 'JLOGAN'], ['IMG_7778.jpg', 'JLOGAN'], ['IMG_7779.jpg', 'JLOGAN'], ['image.jpg', 'JLOGAN']]);
  assert.equal((await setPhotosScope(env.DB, 'had-all')).ok, true);
  ph = await photosStatus(env.DB);
  assert.deepEqual([ph.had.scope, ph.had.by.copied, ph.had.rows[0].name, ph.had.first.name, ph.had.maybe], ['all', 4, 'Logan (2023)', 'Logan (2023)', []]);
  // The check looks for the site's copies by their ids on a job that has its own files too
  const c = await checkInJobTread(env.DB, 'g', { fetchImpl, now: t });
  assert.deepEqual([c.jobs, c.match, c.site, c.jobtread, c.extraJobs], [1, 1, 4, 4, 0]);
});

test('matching: the very same file, the same second on the same camera, else the same name; one JobTread file for one photo', () => {
  const m = matchPhotos(
    [{ drive_id: 'a', name: 'X.jpg', size: 10, taken_exact: null }, { drive_id: 'b', name: 'X (1).jpg', size: 11, taken_exact: null },
      { drive_id: 'c', name: 'photo 2.jpg', size: 12, taken_exact: null }, { drive_id: 'd', name: 'Reveal-04.jpg', size: 13, taken_exact: '2024-01-01 10:00:00' }],
    [{ file_id: '1', name: 'x.jpg', size: 10, taken: null }, { file_id: '2', name: 'photo 2.png', size: 99, taken: null },
      { file_id: '3', name: 'Reveal-04.jpg', size: 77, taken: '2024-01-01 11:00:00' }]);
  assert.deepEqual([...m].map(([k, v]) => [k, v.id]), [['a', '1']], 'b’s name is taken by a; c is too plain; d’s times differ');
});

test('a JPEG’s size from its frame header, past its EXIF', () => {
  const exif = jpeg({ taken: '2024-01-01 10:00:00', make: 'Apple', model: 'iPhone 15' });
  const sof = [0xff, 0xc0, 0, 17, 8, 0x0b, 0xd0, 0x0f, 0xc0, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1];  // 3024 high, 4032 wide
  const both = new Uint8Array([...exif.slice(0, -6), ...sof, ...exif.slice(-6)]);
  assert.deepEqual(jpegSize(both.buffer), { width: 4032, height: 3024 });
  assert.deepEqual(jpegSize(exif.buffer), { width: null, height: null }, 'no frame header before the picture');
  assert.deepEqual(jpegSize(new Uint8Array([1, 2, 3, 4]).buffer), { width: null, height: null });
});

test('a new photo the same size as a JobTread phone upload with no camera time might be there: left in Drive, one for one', () => {
  const drive = [
    { drive_id: 'a', name: 'IMG_0802.JPG', width: 3024, height: 4032, taken_exact: null },              // a texted photo: no time
    { drive_id: 'b', name: 'IMG_0803.JPG', width: 4032, height: 3024, taken_exact: null },              // the other way up
    { drive_id: 'c', name: 'IMG_0804.JPG', width: 4032, height: 3024, taken_exact: null },              // only two uploads like that
    { drive_id: 'd', name: 'DSC02027.jpg', width: 5144, height: 3432, taken_exact: '2023-07-24 10:56:46' }, // a size no upload has
    { drive_id: 'e', name: 'IMG_1.jpg', width: 1200, height: 1600, taken_exact: '2023-07-24 10:00:00' },    // timed, against a timed one
  ];
  const jt = [{ file_id: 'J1', width: 4032, height: 3024, taken: null }, { file_id: 'J2', width: 3024, height: 4032, taken: null },
    { file_id: 'J3', width: 1200, height: 1600, taken: '2023-07-24 11:00:00' }, { file_id: 'J4', width: 4032, height: 3024, taken: null }];
  const m = maybeSame(drive, jt, new Map([['x', { id: 'J4' }]]));
  assert.deepEqual([...m], [['a', 'J1'], ['b', 'J2']], 'J4 is already another photo’s; two timed photos of one size are two photos');
});

test('a folder named for a kid page in Photo folders to name: listed from Drive, then compared with that job and only the new photos copied', async () => {
  const { saveAnswer } = await import('../functions/api/_kid-folders.js');
  const env = await site();
  await env.DB.prepare("UPDATE past_jobs SET photos_listed_at = 'x'").run();
  await env.DB.prepare("INSERT INTO past_photos_state (key, value) VALUES ('on', ?), ('had', ?)").bind(JSON.stringify({ scope: 'all' }), JSON.stringify({ scope: 'all' })).run();
  const drive = [
    { id: 'DRIVEXTRA01', name: 'IMG_0001.jpg', size: 1000, bytes: jpeg({ taken: '2012-07-14 10:00:00' }) },  // the copy Mathew's job already has
    { id: 'DRIVEXTRA02', name: 'IMG_0500.jpg', size: 2000, bytes: jpeg({ taken: '2012-07-14 11:00:00' }) },  // new
  ];
  const jt = [{ id: 'JM1', name: 'IMG_0001.jpg', size: 1000, type: 'image/jpeg', bytes: jpeg({ taken: '2012-07-14 10:00:00' }) }];
  const made = [];
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith('https://oauth2.googleapis.com/token')) return Response.json({ access_token: 'tok', expires_in: 3600 });
    if (u.startsWith('https://jt.example/')) return new Response(jt.find((f) => f.id === u.split('/').pop()).bytes, { status: 206 });
    if (u.startsWith('https://www.googleapis.com/drive/v3/files')) {
      const p = new URL(u);
      const id = p.pathname.split('/files/')[1];
      if (id) return new Response(drive.find((f) => f.id === id).bytes, { status: 206 });
      const parent = p.searchParams.get('q').match(/^'([^']+)' in parents/)[1];
      const named = p.searchParams.get('q').match(/name = '([^']+)'/);
      const kids = { [PHOTOS_DRIVE]: [{ id: 'HOLD', name: HOLDING, mimeType: FOLDER }],
        HOLD: [{ id: 'FMATHEW', name: 'Mathew 2012', mimeType: FOLDER }, { id: 'FEXTRA', name: 'SOARD-MathewReveal', mimeType: FOLDER }, { id: 'FLEFT', name: 'Unknown 2019', mimeType: FOLDER }, { id: 'FEMPTY', name: 'Angel Reveal (1)', mimeType: FOLDER }],
        FEXTRA: drive.map((f) => ({ id: f.id, name: f.name, mimeType: 'image/jpeg', size: String(f.size) })) }[parent] || [];
      return Response.json({ files: kids.filter((f) => !named || (f.name === named[1] && f.mimeType === FOLDER)) });
    }
    const q = JSON.parse(init.body).query; delete q.$;
    const op = Object.keys(q)[0];
    if (op === 'createUploadRequest') return Response.json({ createUploadRequest: { createdUploadRequest: { id: 'U1' } } });
    if (op === 'createFile') { made.push(q.createFile.$); return Response.json({ createFile: { createdFile: { id: `NEW${made.length}` } } }); }
    const a = q[op];
    if (a.location) return Response.json({ job: { id: a.$.id, location: { account: null } } });
    if (a.files.$.where) return Response.json({ [op]: { files: { nodes: jt.filter((f) => a.files.$.where[2].includes(f.id)).map((f) => ({ id: f.id, url: `https://jt.example/${f.id}` })) } } });
    return Response.json({ [op]: { files: { nextPage: null, nodes: jt.map(({ id, name, size, type }) => ({ id, name, size, type, createdAt: '2012-08-01T12:00:00Z' })) } } });
  };
  // What the site's media index has read in each folder (an empty one has nothing)
  await env.DB.prepare('CREATE TABLE media_items (id TEXT PRIMARY KEY, source TEXT, kind TEXT, album TEXT)').run();
  for (const [id, kind, album] of [['drv:DRIVEXTRA01', 'photo', 'drive:SOARD-MathewReveal'], ['drv:DRIVEXTRA02', 'photo', 'drive:SOARD-MathewReveal'], ['drv:V1', 'video', 'drive:Unknown 2019'], ['drv:K1', 'photo', 'kid:mathew']]) {
    await env.DB.prepare('INSERT INTO media_items VALUES (?, ?, ?, ?)').bind(id, 'drive', kind, album).run();
  }
  let t = Date.parse('2026-11-28T19:00:00Z');
  const turn = () => maybeRunPastPhotos(env, { fetchImpl, now: (t += 61e3) });
  // Nothing to compare yet: the list follows Drive (every folder no page takes, with a photo or video in it)
  await turn();
  const listed = (await env.DB.prepare('SELECT folder, drive_id, photos, videos FROM kid_folders ORDER BY folder').all()).results;
  assert.deepEqual(listed.map((r) => [r.folder, r.drive_id, r.photos, r.videos]), [['SOARD-MathewReveal', 'FEXTRA', 2, 0], ['Unknown 2019', 'FLEFT', 0, 1]],
    'an empty folder needs no name; one with only a video does');
  // Linzi names one for Mathew's page: its photos are compared with his job, and only the new one is copied
  await saveAnswer(env.DB, { folder: 'SOARD-MathewReveal', decision: 'kid', kid_slug: 'mathew', new_name: null, new_year: null, note: null }, { by: 'linzi@example.org' });
  assert.match((await turn()).compared, /mathew: 1 already in JobTread, 1 new/);
  await turn();
  assert.deepEqual(made.map((f) => [f.name, f.targetId]), [['IMG_0500.jpg', 'JMATHEW']]);
  const st = await photosStatus(env.DB);
  assert.deepEqual(st.had.named, [{ folder: 'SOARD-MathewReveal', name: 'Mathew (2012)', note: '2 photos: 1 already in JobTread, 1 new' }]);
  assert.equal(await compareNext(env, { fetchImpl, now: t }), null, 'done, not compared again');
});
