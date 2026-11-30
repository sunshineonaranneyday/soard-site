/**
 * Past projects' papers onto their JobTread jobs (functions/api/_past-papers.js, functions/api/drive-file.js): each
 * Drive folder matched to its project or left for a person, the list read from Drive, the first project's papers alone
 * first, untagged (staff only), Google's own files as PDF / Excel, and the check that JobTread holds them.
 * Run: node --test tests/past-papers.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { createD1 } from './lib/d1-shim.mjs';
import { matchProject, jobTreadName, cannotCopy, importPapers, answerFolder, setPapersScope, maybeRunPastPapers, papersStatus,
  checkPapersInJobTread, MAIN_DRIVE, PAPERS_FILE } from '../functions/api/_past-papers.js';
import { signDriveLink, checkDriveLink, PHOTOS_DRIVE } from '../functions/api/_past-photos.js';
import { checkImport, importRows, ensurePastJobs } from '../functions/api/_past-jobs.js';
import { onRequestGet as driveFile } from '../functions/api/drive-file.js';

const { privateKey: SA_PEM } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const SERVICE_ACCOUNT = JSON.stringify({ type: 'service_account', client_email: 'site@example.iam.gserviceaccount.com', client_id: '1', private_key: SA_PEM, token_uri: 'https://oauth2.googleapis.com/token', project_id: 'p' });

const JOBS = [
  { key: 'mathew', name: 'Mathew', year: 2012, folder: 'Mathew 2012' },
  { key: 'christian-b', name: 'Christian B', year: 2021, folder: 'Christian B 2019' },
  { key: 'christian-v', name: 'Christian V', year: 2019, folder: 'Christian V 2019' },
  { key: 'dylan', name: 'Dylan Marchena', year: 2017, folder: 'Dylan Marchena 2017' },
  { key: 'dex', name: 'Dex', year: 2026, folder: 'Dex 2026' },
  { key: 'elizabeth', name: 'Elizabeth', year: 2019, folder: 'SOARD-ElizabethReveal' },
  { key: 'lizzie', name: 'Lizzie', year: 2026, folder: 'Lizzie 2026' },
  { key: 'amari', name: 'Amari', year: 2026, folder: 'Amari 2026' },
  { key: 'hudson-2024', name: 'Hudson', year: 2024, folder: 'Hudson 2024' },
];

test('a folder goes to its project only when the name says so; anything else waits for a person', () => {
  const m = (name, path) => matchProject(name, JOBS, { path });
  assert.deepEqual(m('Mathew 2012'), { key: 'mathew', how: 'the same folder name as its photos' });
  assert.equal(m('Christian Bell 2019').key, 'christian-b', 'two Christians in 2019: the last initial on the page tells them apart');
  assert.equal(m('Christian Valcheff 2019').key, 'christian-v');
  assert.equal(m('Dylan Marchena 2016').key, 'dylan', 'a year off, but the last name agrees');
  assert.equal(m('Hudson Carver 2023').key, null, 'a year off and no last name to agree: waits');
  assert.equal(m('Hudson Carver 2024').key, 'hudson-2024');
  assert.equal(m('Declan "Dex" Noel 2026').key, 'dex', 'the name in quotes is what the page uses');
  assert.equal(m('Elizabeth "Lizzy" Francis', 'Makeovers/2026 Makeovers/Elizabeth "Lizzy" Francis/Plans').key, null,
    'no year in the name: the folder above says 2026, and the only Elizabeth is 2019');
  assert.equal(m('Amari Boyd', 'Makeovers/2026 Makeovers/Amari Boyd').key, 'amari');
  assert.equal(m('Amari Boyd', 'Makeovers/Amari Boyd/2019 notes').key, 'amari', 'a year inside its own folder never counts; only one Amari');
  assert.deepEqual(m('Selections 2022'), { key: null, why: 'not one project’s folder' });
  assert.equal(m('Resumes 2024').key, null);
  assert.equal(m('Key Kids 2019').why, 'no project with that name and year');
  assert.deepEqual(m('Christina Smith 2019').candidates, ['christian-b', 'christian-v'], 'none fits, so the near ones are offered: same year, a name that starts alike');
});

test('names and what stays in Drive', () => {
  assert.equal(jobTreadName('Scope of work', 'application/vnd.google-apps.document'), 'Scope of work.pdf');
  assert.equal(jobTreadName('Budget', 'application/vnd.google-apps.spreadsheet'), 'Budget.xlsx');
  assert.equal(jobTreadName('Quote.pdf', 'application/pdf'), 'Quote.pdf');
  assert.match(cannotCopy({ type: 'application/vnd.google-apps.form' }), /stays in Drive/);
  assert.match(cannotCopy({ type: 'application/pdf', size: 200 * 1024 * 1024 }), /100 MB/);
  assert.equal(cannotCopy({ type: 'application/pdf', size: 1000 }), null);
});

// ── A fake Google (token, Drive: the list file and the papers) and JobTread ──
function world({ rows, driveIdOf = () => MAIN_DRIVE, typeOf = () => 'application/pdf' } = {}) {
  const st = { calls: [], files: [], n: 0 };
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith('https://oauth2.googleapis.com/token')) return Response.json({ access_token: 'tok', expires_in: 3600 });
    if (u.startsWith('https://www.googleapis.com/drive/v3/files')) {
      const p = new URL(u);
      const rest = p.pathname.split('/files/')[1] || '';
      const [id, sub] = rest.split('/');
      if (!id) return Response.json({ files: p.searchParams.get('q').includes(PAPERS_FILE) ? [{ id: 'LISTFILE0001', name: PAPERS_FILE }] : [] });
      if (id === 'LISTFILE0001') return Response.json({ at: '2026-11-30T18:00:00Z', rows });
      if (sub === 'export') return new Response(`EXPORT ${p.searchParams.get('mimeType')}`, { status: 200 });
      if (p.searchParams.get('alt') === 'media') return new Response('PAPERBYTES', { status: 200 });
      return Response.json({ id, name: id === 'GDOCPAPER001' ? 'Scope of work' : 'quote.pdf', mimeType: typeOf(id), size: '10', driveId: driveIdOf(id), trashed: false });
    }
    if (u.includes('jobtread')) {
      const q = JSON.parse(init.body).query; delete q.$;
      const op = Object.keys(q)[0];
      st.calls.push({ op, input: q[op].$ });
      if (op === 'createUploadRequest') return Response.json({ createUploadRequest: { createdUploadRequest: { id: `U${++st.n}` } } });
      if (op === 'createFile') { const f = { id: `F${++st.n}`, ...q.createFile.$ }; st.files.push(f); return Response.json({ createFile: { createdFile: { id: f.id } } }); }
      if (op === 'job') {
        const where = q.job.files.$.where;
        const nodes = st.files.filter((f) => f.targetId === q.job.$.id && (where[0][0] === 'id' ? where[2].includes(f.id) : f.name === where[2]));
        return Response.json({ job: { files: { count: nodes.length, nodes: nodes.map((f) => ({ id: f.id })) } } });
      }
    }
    throw new Error(`no fake answer for ${u}`);
  };
  return { st, fetchImpl, made: (op) => st.calls.filter((c) => c.op === op) };
}

async function site() {
  const DB = await createD1({ schemaFiles: ['scripts/schema.sql'] });
  await ensurePastJobs(DB);
  await importRows(DB, checkImport({ rows: [
    { kind: 'kid', slug: 'mathew', name: 'Mathew', year: 2012, date: '2012-07-14', folder: 'Mathew 2012' },
    { kind: 'kid', slug: 'glass-family', name: 'Glass Family', year: 2012, date: '2012-10-20', folder: 'Glass 2012' },
    { kind: 'kid', slug: 'abby', name: 'Abby', year: 2019, date: '2019-05-01', folder: 'Abby 2019' },
  ] }).rows);
  await DB.prepare("UPDATE past_jobs SET state = 'made', job_id = 'JMATHEW' WHERE key = 'mathew'").run();
  await DB.prepare("UPDATE past_jobs SET state = 'has-job', linked_job_id = 'JGLASS' WHERE key = 'glass-family'").run();
  return { DB, JOBTREAD_GRANT_KEY: 'g', GOOGLE_CALENDAR_KEY: SERVICE_ACCOUNT };
}
const ROWS = [
  ['PAPERMATHEW1', 'quote.pdf', 'documents', 'Main', 'Makeovers/Past Makeovers/2012/Mathew 2012', 'Mathew 2012', 'application/pdf', 1000],
  ['GDOCPAPER001', 'Scope of work', 'documents', 'Main', 'Makeovers/Past Makeovers/2012/Mathew 2012/Scope', 'Mathew 2012', 'application/vnd.google-apps.document', 0],
  ['GFORMPAPER01', 'Sign-up', 'documents', 'Main', 'Makeovers/Past Makeovers/2012/Mathew 2012', 'Mathew 2012', 'application/vnd.google-apps.form', 0],
  ['PAPERGLASS01', 'plan.pdf', 'documents', 'Main', 'Makeovers/Past Makeovers/2012/Glass Family 2012', 'Glass Family 2012', 'application/pdf', 1000],
  ['PAPERABBY001', 'consent.pdf', 'documents', 'Main', 'Makeovers/Past Makeovers/2019/Abby 2019', 'Abby 2019', 'application/pdf', 1000],
  ['PAPERSELECT1', 'tile.pdf', 'documents', 'Main', 'Makeovers/Selections 2022', 'Selections 2022', 'application/pdf', 1000],
];

test('read from Drive, matched, the first project alone first, untagged under its own name; then all; then JobTread checked', async () => {
  const env = await site();
  const w = world({ rows: ROWS, typeOf: (id) => (id === 'GDOCPAPER001' ? 'application/vnd.google-apps.document' : 'application/pdf') });
  let now = Date.parse('2026-11-30T19:00:00Z');
  const imp = await importPapers(env, { fetchImpl: w.fetchImpl, now });
  assert.deepEqual([imp.rows, imp.added, imp.folders, imp.matched, imp.ready, imp.waiting], [6, 6, 4, 3, 2, 2]);
  let st = await papersStatus(env.DB);
  assert.deepEqual(st.by, { listed: 3, skipped: 1, waiting: 2 });
  assert.deepEqual(st.waiting.map((f) => [f.project, f.why]), [['Abby 2019', 'its project has no JobTread job yet'], ['Selections 2022', 'not one project’s folder']]);
  // Off until a founder turns it on, and every project only once the first one's papers are in
  assert.equal(await maybeRunPastPapers(env, { fetchImpl: w.fetchImpl, now }), null);
  assert.equal((await setPapersScope(env.DB, 'all')).ok, false);
  assert.equal((await setPapersScope(env.DB, 'first', { by: 'peter@soardcharity.com' })).ok, true);
  const first = await maybeRunPastPapers(env, { fetchImpl: w.fetchImpl, now, deadline: Date.now() + 20000 });
  assert.deepEqual([first.copied, first.failed], [2, 0]);
  const files = w.made('createFile').map((c) => [c.input.name, c.input.targetId, c.input.fileTagIds ?? null]).sort((a, b) => a[0].localeCompare(b[0]));
  assert.deepEqual(files, [['quote.pdf', 'JMATHEW', null], ['Scope of work.pdf', 'JMATHEW', null]], 'no tag: staff only; a Google Doc as a PDF');
  const link = new URL(w.made('createUploadRequest')[0].input.url);
  assert.equal(await checkDriveLink(env, Object.fromEntries(link.searchParams), now), true);
  assert.equal(await maybeRunPastPapers(env, { fetchImpl: w.fetchImpl, now: now + 30e3 }), null, 'one turn a minute');
  assert.equal((await maybeRunPastPapers(env, { fetchImpl: w.fetchImpl, now: now += 61e3, deadline: Date.now() + 20000 })).copied, 0, 'only the first project');
  // Every project: Glass Family's job JobTread already had
  assert.equal((await setPapersScope(env.DB, 'all')).ok, true);
  assert.equal((await maybeRunPastPapers(env, { fetchImpl: w.fetchImpl, now: now += 61e3, deadline: Date.now() + 20000 })).copied, 1);
  assert.equal(w.made('createFile').at(-1).input.targetId, 'JGLASS');
  // A person says a waiting folder isn't one project
  assert.equal((await answerFolder(env.DB, { project: 'Selections 2022', key: 'nobody' })).ok, false);
  assert.equal((await answerFolder(env.DB, { project: 'Selections 2022', key: 'none' }, { by: 'linzi@example.org' })).ok, true);
  // Abby's job made later (an "Its job is …" answered): within the hour her papers follow by themselves
  await env.DB.prepare("UPDATE past_jobs SET state = 'has-job', linked_job_id = 'JABBY' WHERE key = 'abby'").run();
  assert.equal((await maybeRunPastPapers(env, { fetchImpl: w.fetchImpl, now: now += 61e3, deadline: Date.now() + 20000 })).copied, 0, 'not yet');
  assert.equal((await maybeRunPastPapers(env, { fetchImpl: w.fetchImpl, now: now += 3600e3, deadline: Date.now() + 20000 })).copied, 1);
  assert.equal(w.made('createFile').at(-1).input.targetId, 'JABBY');
  // Nothing left: JobTread is asked once whether it holds them all
  const last = await maybeRunPastPapers(env, { fetchImpl: w.fetchImpl, now: now += 61e3, deadline: Date.now() + 20000 });
  assert.equal(last.checked, '3 of 3 jobs hold every paper');
  st = await papersStatus(env.DB);
  assert.deepEqual(st.by, { copied: 4, skipped: 1, waiting: 1 });
  assert.deepEqual([st.check.site, st.check.jobtread], [4, 4]);
  // Imported again: nothing twice
  const again = await importPapers(env, { fetchImpl: w.fetchImpl, now: now += 1000 });
  assert.equal(again.rows, 6);
  assert.deepEqual((await papersStatus(env.DB)).by, { copied: 4, skipped: 1, waiting: 1 });
});

test('a lost answer: the next try finds the paper JobTread made and never copies it twice', async () => {
  const env = await site();
  const w = world({ rows: ROWS.slice(0, 1) });
  const now = Date.parse('2026-11-30T19:00:00Z');
  await importPapers(env, { fetchImpl: w.fetchImpl, now });
  await env.DB.prepare("UPDATE past_papers SET attempts = 1").run();
  w.st.files.push({ id: 'FOLD', name: 'quote.pdf', targetId: 'JMATHEW' });
  await setPapersScope(env.DB, 'first');
  const r = await maybeRunPastPapers(env, { fetchImpl: w.fetchImpl, now, deadline: Date.now() + 20000 });
  assert.equal(r.copied, 1);
  assert.equal(w.made('createFile').length, 0);
  assert.equal((await env.DB.prepare('SELECT jt_file_id FROM past_papers').first()).jt_file_id, 'FOLD');
  assert.equal((await checkPapersInJobTread(env.DB, 'g', { fetchImpl: w.fetchImpl, now })).match, 1);
});

test('/api/drive-file: papers in Main, a Google Doc as a PDF; a Google Form or another drive is 404', async () => {
  const env = { GOOGLE_CALENDAR_KEY: SERVICE_ACCOUNT };
  const w = world({ driveIdOf: (id) => (id === 'OTHERDRIVEFILE1' ? 'ELSEWHERE' : id === 'PHOTOFILE00001' ? PHOTOS_DRIVE : MAIN_DRIVE),
    typeOf: (id) => (id === 'GDOCPAPER001' ? 'application/vnd.google-apps.document' : id === 'GFORMPAPER01' ? 'application/vnd.google-apps.form' : 'application/pdf') });
  const get = async (id) => driveFile({ env, request: new Request(`https://x/api/drive-file?${new URLSearchParams(await signDriveLink(env, id))}`), fetchImpl: w.fetchImpl });
  const paper = await get('PAPERMATHEW1');
  assert.equal(paper.status, 200);
  assert.equal(await paper.text(), 'PAPERBYTES');
  assert.equal((await get('PHOTOFILE00001')).status, 200, 'photos as before');
  const doc = await get('GDOCPAPER001');
  assert.equal(doc.status, 200);
  assert.equal(await doc.text(), 'EXPORT application/pdf');
  assert.equal(doc.headers.get('content-type'), 'application/pdf');
  assert.match(doc.headers.get('content-disposition'), /Scope%20of%20work\.pdf/);
  assert.equal((await get('GFORMPAPER01')).status, 404);
  assert.equal((await get('OTHERDRIVEFILE1')).status, 404);
});
