/**
 * Headshots named in Google Drive itself (functions/api/_drive-names.js): the name each gets, the site's own account
 * waiting to be added, renames and descriptions written, a description someone wrote kept, a file renamed by hand left
 * alone, a name taken off putting the file's own name back. Made-up people and ids only.
 * Run: node --test tests/
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { createD1 } from './lib/d1-shim.mjs';
import { ensureMediaIndex, setPeople } from '../functions/api/_media-index.js';
import { targetName, descriptionFor, maybeNameInDrive, driveNamesFacts, namesToWrite } from '../functions/api/_drive-names.js';
import { PHOTOS_DRIVE } from '../functions/api/_past-photos.js';
import { clearTokenCache } from '../functions/api/_google-calendar.js';

const { privateKey: SA_PEM } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const ACCOUNT = 'site@example.iam.gserviceaccount.com';
const KEY = JSON.stringify({ type: 'service_account', client_email: ACCOUNT, client_id: '1', private_key: SA_PEM, token_uri: 'https://oauth2.googleapis.com/token', project_id: 'p' });
const HEADS = '06 Team, Board & Office/Headshots/Team Headshots';

test('the name a headshot gets in Drive', () => {
  assert.equal(targetName('DSC_9995-Edit.jpg', ['Jane Doe']), 'Jane Doe headshot - DSC_9995-Edit.jpg');
  assert.equal(targetName('SamSample.JPG', ['Sam Roe']), 'Sam Roe headshot - SamSample.JPG', 'a different name: the file’s kept after it');
  assert.equal(targetName('JaneDoe.JPG', ['Jane Doe']), 'Jane Doe headshot.JPG');
  assert.equal(targetName('Jane_Doe.png', ['Jane Doe']), 'Jane Doe headshot.png');
  assert.equal(targetName('Jane Doe square.jpg', ['Jane Doe']), 'Jane Doe square headshot.jpg');
  assert.equal(targetName('Jane Doe Headshot.png', ['Jane Doe']), 'Jane Doe Headshot.png', 'named already');
  assert.equal(targetName('IMG_0001.HEIC', ['Jane Doe', 'Pat Lee', 'Sam Roe']), 'Jane Doe, Pat Lee and Sam Roe headshot - IMG_0001.HEIC');
  assert.equal(targetName('DSC_0001.jpg', []), 'DSC_0001.jpg', 'nobody: its own name');
  assert.equal(descriptionFor(['Jane Doe'], 'A woman smiling against a gray backdrop'), 'Jane Doe, headshot. A woman smiling against a gray backdrop');
  assert.equal(descriptionFor([], 'x'), '');
});

/** A made-up Drive: the files, whether the site's account is on the shared drive, and what was asked */
function fakeDrive(files) {
  const state = { member: false, asked: [], patched: [], subs: [] };
  const real = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    state.asked.push(`${init.method || 'GET'} ${url}`);
    if (url.startsWith('https://oauth2.googleapis.com/token')) {
      const jwt = new URLSearchParams(String(init.body)).get('assertion');
      state.subs.push(JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString()).sub ?? null);
      return Response.json({ access_token: 'tok', expires_in: 3600 });
    }
    if (url.startsWith(`https://www.googleapis.com/drive/v3/drives/${PHOTOS_DRIVE}`)) return state.member ? Response.json({ id: PHOTOS_DRIVE }) : Response.json({ error: { message: 'Shared drive not found' } }, { status: 404 });
    const m = url.match(/^https:\/\/www\.googleapis\.com\/drive\/v3\/files\/([^?]+)\?/);
    if (m) {
      const f = files[decodeURIComponent(m[1])];
      if (!state.member || !f) return Response.json({ error: { message: 'File not found' } }, { status: 404 });
      if ((init.method || 'GET') === 'PATCH') {
        const body = JSON.parse(init.body);
        state.patched.push({ id: m[1], ...body });
        Object.assign(f, body);
        return Response.json({ id: m[1], name: f.name });
      }
      return Response.json({ id: m[1], name: f.name, description: f.description, driveId: f.driveId ?? PHOTOS_DRIVE, trashed: false, capabilities: { canRename: true, canEdit: true } });
    }
    return new Response('offline', { status: 503 });
  };
  return { state, restore: () => { globalThis.fetch = real; } };
}

async function world() {
  clearTokenCache();
  const DB = await createD1({ schemaSql: ['CREATE TABLE audit_log (id INTEGER PRIMARY KEY, user_email TEXT, action TEXT, entity_type TEXT, entity_slug TEXT, entity_name TEXT, changes TEXT, path TEXT, git_status TEXT, created_at TEXT)'] });
  await ensureMediaIndex(DB);
  const row = (id, name, path, who = null, people = null) => DB.prepare(`INSERT INTO media_items (id, source, kind, album, name, path, base, words, gate, prio, updated_at, who, people)
    VALUES (?, 'drive', 'photo', 'drive:06 Team, Board & Office', ?, ?, '', '', 'check', 1, '2026-11-30', ?, ?)`).bind(`drv:${id}`, name, path, who && JSON.stringify(who), people && JSON.stringify(people)).run();
  await row('frameJane000', 'DSC_9995-Edit.jpg', HEADS, ['Jane Doe']);
  await row('fileSam00000', 'SamSample.JPG', '06 Team, Board & Office/Headshots/2021 Headshots', ['Sam Sample']);
  await row('namedLee0000', 'Lee Poe Headshot.png', '05 Sponsors & Partners/Headshots', ['Lee Poe']);
  await row('galaJane0000', 'Jane Doe at the gala.jpg', '03 Events/Gala 2025', ['Jane Doe']);
  await row('staffRobin00', 'DSC_0006-Edit.jpg', HEADS, null, ['Robin Example']);
  await row('handKim00000', 'DSC_0008-Edit.jpg', HEADS, ['Kim Example']);
  await row('goneFile0000', 'DSC_0010-Edit.jpg', HEADS, ['Pat Lee']);
  await row('unnamed00000', 'DSC_0012-Edit.jpg', HEADS);
  const files = {
    frameJane000: { name: 'DSC_9995-Edit.jpg', description: '' },
    fileSam00000: { name: 'SamSample.JPG', description: 'Board chair, 2021 gala' },
    namedLee0000: { name: 'Lee Poe Headshot.png' },
    galaJane0000: { name: 'Jane Doe at the gala.jpg' },
    staffRobin00: { name: 'DSC_0006-Edit.jpg' },
    handKim00000: { name: 'Kim at the office.jpg' },
    unnamed00000: { name: 'DSC_0012-Edit.jpg' },
  };
  return { env: { DB, GOOGLE_CALENDAR_KEY: KEY }, files };
}
const T0 = Date.parse('2026-12-01T15:00:00Z');
const MIN = 60e3;

test('headshots renamed in Drive with who’s in them, once the site’s own account is on the shared drive', async () => {
  const { env, files } = await world();
  const g = fakeDrive(files);
  try {
    // Not added yet: nothing renamed, and Photos & Videos says which account to add
    let r = await maybeNameInDrive(env, { now: T0 });
    assert.equal(r.waiting, true);
    assert.deepEqual(g.state.patched, []);
    let facts = await driveNamesFacts(env);
    assert.deepEqual([facts.waiting, facts.account, facts.named], [true, ACCOUNT, 0]);
    assert.ok(g.state.subs.every((s) => s === null), 'the site acts as its own account, never as a person');
    assert.equal(await maybeNameInDrive(env, { now: T0 + 1000 }), null, 'once a minute');
    assert.deepEqual(await maybeNameInDrive(env, { now: T0 + 2 * MIN }), { waiting: true }, 'asked again only every 15 minutes while waiting');
    // Added as a Contributor
    g.state.member = true;
    r = await maybeNameInDrive(env, { now: T0 + 16 * MIN });
    assert.equal(r.renamed, 4, JSON.stringify(r));
    assert.equal(files.frameJane000.name, 'Jane Doe headshot - DSC_9995-Edit.jpg');
    assert.equal(files.frameJane000.description, 'Jane Doe, headshot.');
    assert.equal(files.fileSam00000.name, 'Sam Sample headshot.JPG');
    assert.equal(files.fileSam00000.description, 'Board chair, 2021 gala', 'a description someone wrote is kept');
    assert.equal(files.namedLee0000.name, 'Lee Poe Headshot.png', 'named already: only a description');
    assert.equal(files.namedLee0000.description, 'Lee Poe, headshot.');
    assert.equal(files.staffRobin00.name, 'Robin Example headshot - DSC_0006-Edit.jpg', 'a name staff gave');
    assert.equal(files.galaJane0000.name, 'Jane Doe at the gala.jpg', 'only headshots are renamed');
    assert.equal(files.handKim00000.name, 'Kim at the office.jpg', 'renamed by hand since: left as they named it');
    assert.equal(files.unnamed00000.name, 'DSC_0012-Edit.jpg');
    assert.ok(!g.state.patched.some((p) => p.id === 'unnamed00000' || p.id === 'handKim00000'));
    const rec = (id) => env.DB.prepare('SELECT * FROM drive_names WHERE drive_id = ?').bind(id).first();
    assert.equal((await rec('handKim00000')).state, 'left');
    assert.equal((await rec('goneFile0000')).state, 'failed', 'gone from the Drive: noted, the rest go on');
    assert.equal((await rec('frameJane000')).from_name, 'DSC_9995-Edit.jpg', 'its own name kept, to put back');
    assert.equal((await env.DB.prepare("SELECT name FROM media_items WHERE id = 'drv:frameJane000'").first()).name, 'Jane Doe headshot - DSC_9995-Edit.jpg', 'the index has the new name at once');
    facts = await driveNamesFacts(env);
    assert.deepEqual([facts.waiting, facts.named], [false, 4]);
    // Nothing more to do: nothing asked of Drive
    assert.deepEqual(await namesToWrite(env.DB), []);
    const asked = g.state.asked.length;
    await maybeNameInDrive(env, { now: T0 + 18 * MIN });
    assert.equal(g.state.asked.length, asked);
    // Staff put someone else's name on it: renamed from its own name, never stacked
    await setPeople(env.DB, 'drv:staffRobin00', 'Sam Roe');
    await maybeNameInDrive(env, { now: T0 + 20 * MIN });
    assert.equal(files.staffRobin00.name, 'Sam Roe headshot - DSC_0006-Edit.jpg');
    // The describer saw it: the description we wrote says more
    await env.DB.prepare("UPDATE media_items SET description = 'A woman smiling against a gray backdrop' WHERE id = 'drv:frameJane000'").run();
    await maybeNameInDrive(env, { now: T0 + 22 * MIN });
    assert.equal(files.frameJane000.description, 'Jane Doe, headshot. A woman smiling against a gray backdrop');
    // Staff take the name off: its own name back, our description gone
    await setPeople(env.DB, 'drv:frameJane000', '');
    await maybeNameInDrive(env, { now: T0 + 24 * MIN });
    assert.equal(files.frameJane000.name, 'DSC_9995-Edit.jpg');
    assert.equal(files.frameJane000.description, '');
    assert.equal((await rec('frameJane000')).state, 'restored');
    assert.deepEqual(await namesToWrite(env.DB), []);
  } finally { g.restore(); }
});
