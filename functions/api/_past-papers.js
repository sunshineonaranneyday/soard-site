/**
 * Past projects' papers onto their JobTread jobs
 * ===========================================================================
 * The Drive cleanup's documents plan (v2, Peter's OK Nov 24 2026: "yes to both, start the documents") gives each
 * makeover's and community project's papers one home: that project's JobTread job, staff only, not a new drive.
 * Peter, Nov 30: "#56 where does this stand? Finish it if you can."
 *
 *   - The list is the filing script's dry run (the Drive listing Sheet's "doc dry run", each paper marked "JobTread
 *     job" with its project's folder), written by its papersExport() as papers-to-jobtread.json in SOARD Leadership /
 *     Drive records. The site reads that file through its own Drive access (read only) and keeps one row a paper in
 *     D1 (past_papers): about 4,665 papers in 226 folders, most in Sunshine - Main.
 *   - Each folder is matched to a past project (./_past-jobs.js): the same folder name as its photos, else its first
 *     name and year when exactly one project has them (a year off only when the last name agrees too). A folder that
 *     isn't one project (Selections, Resumes, a design meeting…) or matches none or several waits for a person in
 *     Admin → Kids → Past makeovers in JobTread. Nothing is guessed.
 *   - A paper goes onto its project's job (the one the site made, or the one JobTread already had) with no tag, so
 *     only staff see it, under its own name. A Google Doc or Slides goes as a PDF and a Sheet as an Excel file
 *     (Drive's own export); a Google Form or a file over 100 MB stays in Drive.
 *   - JobTread fetches each from the same signed six-hour link as the photos (/api/drive-file), which now also opens
 *     papers in Sunshine - Main. Drive keeps every original until the old drives are emptied, on Peter's OK.
 *   - Off until a founder turns it on: the first project's papers alone first, to look at in JobTread, then all.
 *     On the live hub's heartbeat after the photos, a few papers a minute.
 */

import { pave, SOARD_ORG_ID, todayEastern } from './_reveals.js';
import { ensurePastJobs } from './_past-jobs.js';
import { driveToken, signDriveLink, PHOTOS_DRIVE } from './_past-photos.js';

const iso = (t = Date.now()) => new Date(t).toISOString();
export const MAIN_DRIVE = '0AOjBZVFxmJrdUk9PVA';                 // Sunshine - Main
export const PAPER_DRIVES = [PHOTOS_DRIVE, MAIN_DRIVE];           // where a paper may be read from
export const PAPERS_FILE = 'papers-to-jobtread.json';
const DRIVE = 'https://www.googleapis.com/drive/v3';
const MAX_BYTES = 100 * 1024 * 1024;                               // JobTread's limit for a file
const SITE = 'https://sunshineonaranneyday.com';
const TURN_MS = 60 * 1000;
const AT_ONCE = 3;
const RETRY_AFTER_MS = 10 * 60 * 1000;
const MATCH_EVERY_MS = 60 * 60 * 1000;                             // a project's job made or linked later is picked up hourly

// Google's own files have no bytes to hand over: Drive exports them (≤10 MB) as these
export const EXPORTS = {
  'application/vnd.google-apps.document': { type: 'application/pdf', ext: '.pdf' },
  'application/vnd.google-apps.presentation': { type: 'application/pdf', ext: '.pdf' },
  'application/vnd.google-apps.drawing': { type: 'application/pdf', ext: '.pdf' },
  'application/vnd.google-apps.spreadsheet': { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ext: '.xlsx' },
};
const GOOGLE = 'application/vnd.google-apps.';

export const SCHEMA = `CREATE TABLE IF NOT EXISTS past_papers (
  drive_id TEXT PRIMARY KEY, project TEXT NOT NULL, from_drive TEXT, from_folder TEXT, name TEXT NOT NULL, kind TEXT,
  type TEXT, size INTEGER, state TEXT NOT NULL DEFAULT 'waiting', why TEXT, key TEXT, job_id TEXT, jt_name TEXT,
  jt_file_id TEXT, error TEXT, attempts INTEGER NOT NULL DEFAULT 0, claimed_at TEXT, listed_at TEXT NOT NULL, copied_at TEXT)`;
const INDEX = 'CREATE INDEX IF NOT EXISTS past_papers_by_state ON past_papers (state, project)';
// One row a folder: the project it was matched to and how, or why it waits (a person's answer wins)
export const PROJECTS = `CREATE TABLE IF NOT EXISTS past_papers_projects (
  project TEXT PRIMARY KEY, papers INTEGER NOT NULL DEFAULT 0, key TEXT, how TEXT, why TEXT, candidates TEXT,
  answer TEXT, answered_by TEXT, answered_at TEXT, updated_at TEXT NOT NULL)`;
const STATE = 'CREATE TABLE IF NOT EXISTS past_papers_state (key TEXT PRIMARY KEY, value TEXT NOT NULL)';

const _ready = new WeakSet();
export async function ensurePastPapers(DB) {
  if (_ready.has(DB)) return;
  await ensurePastJobs(DB);
  await DB.batch([DB.prepare(SCHEMA), DB.prepare(INDEX), DB.prepare(PROJECTS), DB.prepare(STATE)]);
  _ready.add(DB);
}
async function getState(DB, key) {
  const row = await DB.prepare('SELECT value FROM past_papers_state WHERE key = ?').bind(key).first();
  try { return row ? JSON.parse(row.value) : null; } catch { return null; }
}
const setState = (DB, key, value) => DB.prepare('INSERT OR REPLACE INTO past_papers_state (key, value) VALUES (?, ?)').bind(key, JSON.stringify(value)).run();

// ── Matching a folder to its project (pure) ───────────────────────────

const norm = (s) => String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
  .replace(/\b((?:19|20)\d\d) \1$/, '$1');                          // "Junailiz 2026 2026"
const yearOf = (s) => { const m = String(s || '').match(/\b(?:19|20)\d\d\b/g); return m ? Number(m[m.length - 1]) : null; };
const FILLER = new Set(['and', 'the', 'soard', 'makeover', 'documents', 'special', 'jr', 'reveal']);
const wordsOf = (s) => norm(s).split(' ').filter((w) => w && !/^\d+$/.test(w) && !FILLER.has(w));
// Folders that hold the papers of many projects or of none: they wait for a person (or the Team drive), never a job
const NOT_ONE_PROJECT = /^(selections|resumes|inkinds?|fall \d{4} design meeting|on ?site visits|onsite|special projects|project close ?out|qualification committee|\d{4} makeovers|cay communications)\b/;

/**
 * A project folder → { key, how } or { key: null, why, candidates }. jobs: past_jobs rows { key, name, year, folder, kind };
 * path: where the folder sits ("Makeovers/2026 Makeovers"), whose year counts when the folder's own name has none.
 */
export function matchProject(project, jobs, { path = '' } = {}) {
  const n = norm(project);
  if (!n) return { key: null, why: 'no folder name' };
  if (NOT_ONE_PROJECT.test(n)) return { key: null, why: 'not one project’s folder' };
  const same = jobs.filter((j) => j.folder && norm(j.folder) === n);
  if (same.length === 1) return { key: same[0].key, how: 'the same folder name as its photos' };
  const words = wordsOf(project.replace(/["“”][^"“”]*["“”]/g, ' '));
  if (!words.length) return { key: null, why: 'no name in it' };
  const [first, ...rest] = words;
  const nick = (String(project).match(/["“]([^"”]+)["”]/) || [])[1];            // Declan "Dex" Noel
  const firsts = new Set([first, ...(nick ? wordsOf(nick).slice(0, 1) : [])]);
  // The year of the folders above it (a year inside the project's own folder could be any paper's)
  const segs = String(path || '').split('/');
  const at = segs.lastIndexOf(String(project));
  const y = yearOf(project) || (at > 0 ? yearOf(segs.slice(0, at).join('/')) : null);
  const jobWords = (j) => new Set([...wordsOf(j.name), ...wordsOf(j.folder)]);
  const years = (j) => [j.year, yearOf(j.folder)].filter(Boolean).map(Number);
  // A last name (or a page's last initial, like christian-b) agrees when the folder has one
  const lastAgrees = (j) => {
    if (!rest.length) return false;
    const w = jobWords(j);
    if (rest.some((x) => w.has(x))) return true;
    const initial = String(j.key || '').match(/-([a-z])$/);
    return !!initial && rest.some((x) => x[0] === initial[1]);
  };
  const byFirst = jobs.filter((j) => firsts.has(wordsOf(j.name)[0]) || firsts.has(wordsOf(j.folder)[0]));
  let cands = byFirst;
  if (y) cands = cands.filter((j) => years(j).includes(y) || (years(j).some((x) => Math.abs(x - y) === 1) && lastAgrees(j)));
  else {
    // No year anywhere: its last name must agree, unless only one project in all has that first name
    cands = cands.filter(lastAgrees);
    if (!cands.length && byFirst.length === 1) return { key: byFirst[0].key, how: 'its first name (the only project with it)' };
  }
  if (cands.length > 1) {
    const agree = cands.filter(lastAgrees);
    if (agree.length) cands = agree;
  }
  if (cands.length === 1) return { key: cands[0].key, how: y ? 'its first name and year' : 'its first and last name' };
  if (cands.length) return { key: null, why: 'more than one project could be it', candidates: cands.map((j) => j.key).slice(0, 5) };
  // None: offer the near ones for a person (Benjamin → Ben, Abigail → Abby; the year or the one next to it)
  const near = jobs.filter((j) => {
    const jw = [...jobWords(j)];
    const close = !y || years(j).some((x) => Math.abs(x - y) <= 1);
    return close && jw.some((w) => w.length >= 3 && [...firsts, ...rest].some((x) => x.length >= 3 && (w.startsWith(x.slice(0, 3)) || x.startsWith(w.slice(0, 3)))));
  });
  return { key: null, why: 'no project with that name and year', candidates: near.map((j) => j.key).slice(0, 5) };
}

/** The name a paper gets in JobTread: Google's own files get their export's ending */
export function jobTreadName(name, type) {
  const ex = EXPORTS[type];
  if (!ex) return String(name);
  return String(name).toLowerCase().endsWith(ex.ext) ? String(name) : `${name}${ex.ext}`;
}

/** Why a paper can't go to JobTread, or null */
export function cannotCopy({ type, size }) {
  if (type && type.startsWith(GOOGLE) && !EXPORTS[type]) return `a ${type.slice(GOOGLE.length)} in Google's own format, which can't be copied as a file: stays in Drive`;
  if (size && Number(size) > MAX_BYTES) return 'over JobTread’s 100 MB: stays in Drive';
  return null;
}

// ── The list from Drive ───────────────────────────────────────────────

async function drive(token, path, fetchImpl, { raw = false } = {}) {
  const res = await fetchImpl(`${DRIVE}${path}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(25000) });
  if (raw) { if (!res.ok) throw new Error(`Google Drive answered ${res.status}`); return res; }
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`Google Drive answered ${res.status}: ${body?.error?.message || ''}`.trim());
  return body;
}

/** The filing script's list, read from Drive → { at, rows: [[id, name, kind, fromDrive, fromFolder, project, type, bytes]] } */
export async function readPapersFile(env, { fetchImpl = fetch, now = Date.now() } = {}) {
  const token = await driveToken(env, { fetchImpl, now });
  const query = encodeURIComponent(`name = '${PAPERS_FILE}' and trashed = false`);
  const found = await drive(token, `/files?q=${query}&corpora=allDrives&includeItemsFromAllDrives=true&supportsAllDrives=true&fields=files(id,name,modifiedTime)&pageSize=5`, fetchImpl);
  const files = found.files || [];
  if (!files.length) throw new Error(`no ${PAPERS_FILE} in Drive yet: the filing script's papersExport() writes it`);
  if (files.length > 1) throw new Error(`${files.length} files named ${PAPERS_FILE} in Drive`);
  const res = await drive(token, `/files/${encodeURIComponent(files[0].id)}?alt=media&supportsAllDrives=true`, fetchImpl, { raw: true });
  const body = await res.json().catch(() => null);
  if (!Array.isArray(body?.rows)) throw new Error(`${PAPERS_FILE} has no rows`);
  return { at: body.at || files[0].modifiedTime || null, rows: body.rows };
}

/**
 * Loads the list (new papers added; a paper already listed keeps its place) and matches every folder again → summary
 */
export async function importPapers(env, { fetchImpl = fetch, now = Date.now() } = {}) {
  const { DB } = env;
  await ensurePastPapers(DB);
  const { at, rows } = await readPapersFile(env, { fetchImpl, now });
  const good = rows.filter((r) => Array.isArray(r) && /^[A-Za-z0-9_-]{10,200}$/.test(String(r[0])) && r[1] && r[5]);
  const stmts = good.map((r) => {
    const [id, name, kind, fromDrive, fromFolder, project, type, bytes] = r;
    const why = cannotCopy({ type, size: bytes });
    return DB.prepare(`INSERT OR IGNORE INTO past_papers (drive_id, project, from_drive, from_folder, name, kind, type, size, state, why, jt_name, listed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(String(id), String(project), String(fromDrive || ''), String(fromFolder || ''), String(name), String(kind || ''), String(type || ''),
        Number(bytes) || null, why ? 'skipped' : 'waiting', why, jobTreadName(name, type), iso(now));
  });
  for (let i = 0; i < stmts.length; i += 50) await DB.batch(stmts.slice(i, i + 50));
  const matched = await matchAll(DB, { now });
  await setState(DB, 'matched', { at: iso(now), ...matched });
  const out = { file: at, rows: rows.length, added: good.length, ...matched };
  await setState(DB, 'imported', { at: iso(now), ...out });
  return out;
}

/** Every folder matched (a person's answer kept), and each paper given its project's job → { folders, matched, ready, waiting } */
export async function matchAll(DB, { now = Date.now() } = {}) {
  await ensurePastPapers(DB);
  const jobs = (await DB.prepare('SELECT key, kind, name, year, folder, job_id, linked_job_id FROM past_jobs').all()).results || [];
  const byKey = new Map(jobs.map((j) => [j.key, j]));
  // Each folder with where it sits (the shortest path among its papers: the folder itself, not one inside it)
  const folders = (await DB.prepare('SELECT project, count(*) AS n, min(from_folder) AS path FROM past_papers GROUP BY project').all()).results || [];
  const answers = new Map(((await DB.prepare('SELECT project, answer FROM past_papers_projects WHERE answer IS NOT NULL').all()).results || []).map((r) => [r.project, r.answer]));
  const stmts = [];
  let matched = 0, ready = 0;
  for (const f of folders) {
    const answer = answers.get(f.project);
    const m = answer ? (answer === 'none' ? { key: null, why: 'a person said it isn’t one project' } : { key: answer, how: 'a person said so' }) : matchProject(f.project, jobs, { path: f.path || '' });
    const job = m.key ? byKey.get(m.key) : null;
    const jobId = job ? job.job_id || job.linked_job_id || null : null;
    if (m.key) matched++;
    if (jobId) ready++;
    stmts.push(DB.prepare(`INSERT INTO past_papers_projects (project, papers, key, how, why, candidates, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(project) DO UPDATE SET papers = excluded.papers, key = excluded.key, how = excluded.how, why = excluded.why,
        candidates = excluded.candidates, updated_at = excluded.updated_at`)
      .bind(f.project, f.n, m.key || null, m.how || null, m.key && !jobId ? 'its project has no JobTread job yet' : m.why || null,
        m.candidates?.length ? JSON.stringify(m.candidates) : null, iso(now)));
    // Papers not yet copied follow the folder's match: listed onto the job, or waiting
    stmts.push(DB.prepare(`UPDATE past_papers SET key = ?, job_id = ?, state = ? WHERE project = ? AND state IN ('waiting', 'listed')`)
      .bind(m.key || null, jobId, jobId ? 'listed' : 'waiting', f.project));
  }
  for (let i = 0; i < stmts.length; i += 50) await DB.batch(stmts.slice(i, i + 50));
  return { folders: folders.length, matched, ready, waiting: folders.length - ready };
}

/** A person's answer for a folder: a past project's key, or 'none' (not one project), or clear → { ok } */
export async function answerFolder(DB, { project, key, clear } = {}, { by = null, now = Date.now() } = {}) {
  await ensurePastPapers(DB);
  const row = await DB.prepare('SELECT project FROM past_papers_projects WHERE project = ?').bind(String(project || '')).first();
  if (!row) return { ok: false, error: 'No such folder' };
  if (!clear && key !== 'none' && !(await DB.prepare('SELECT key FROM past_jobs WHERE key = ?').bind(String(key || '')).first())) return { ok: false, error: 'No such past project' };
  await DB.prepare('UPDATE past_papers_projects SET answer = ?, answered_by = ?, answered_at = ? WHERE project = ?')
    .bind(clear ? null : String(key), clear ? null : by, clear ? null : iso(now), row.project).run();
  await matchAll(DB, { now });
  return { ok: true };
}

// ── Copying ───────────────────────────────────────────────────────────

async function fileOnJob(grant, jobId, name, fetchImpl) {
  const body = await pave(grant, { job: { $: { id: jobId }, files: { $: { size: 2, where: ['name', '=', name] }, nodes: { id: {} } } } }, fetchImpl);
  return body?.job?.files?.nodes?.[0]?.id || null;
}

/** One paper onto its job, untagged: JobTread fetches it from the signed link */
async function copyOne(env, p, { fetchImpl, now }) {
  const grant = env.JOBTREAD_GRANT_KEY;
  if (p.attempts > 0) {
    const found = await fileOnJob(grant, p.job_id, p.jt_name || p.name, fetchImpl);
    if (found) return found;
  }
  const link = await signDriveLink(env, p.drive_id, now);
  if (!link) throw new Error('GOOGLE_CALENDAR_KEY is not set, so there is no link to sign');
  const url = `${SITE}/api/drive-file?${new URLSearchParams(link)}`;
  const up = await pave(grant, { createUploadRequest: { $: { organizationId: SOARD_ORG_ID, url }, createdUploadRequest: { id: {} } } }, fetchImpl);
  const uploadRequestId = up?.createUploadRequest?.createdUploadRequest?.id;
  if (!uploadRequestId) throw new Error('JobTread didn’t take the file');
  const made = await pave(grant, { createFile: { $: { name: p.jt_name || p.name, targetType: 'job', targetId: p.job_id, uploadRequestId }, createdFile: { id: {} } } }, fetchImpl);
  const id = made?.createFile?.createdFile?.id;
  if (!id) throw new Error('JobTread didn’t make the file');
  return id;
}

/** Copies listed papers, oldest project first, until the time is up → { copied, failed } */
export async function copyPapers(env, { scope, fetchImpl = fetch, now = Date.now(), until = Date.now() + 15000 } = {}) {
  const { DB } = env;
  const where = scope?.key ? 'AND p.key = ?' : '';
  const { results } = await DB.prepare(`SELECT p.* FROM past_papers p LEFT JOIN past_jobs j ON j.key = p.key WHERE p.state = 'listed' AND p.job_id IS NOT NULL ${where}
      AND (p.claimed_at IS NULL OR p.claimed_at < ?) ORDER BY j.close_on, p.project, p.from_folder, p.name LIMIT 30`)
    .bind(...(scope?.key ? [scope.key] : []), iso(now - RETRY_AFTER_MS)).all();
  const out = { copied: 0, failed: 0 };
  const one = async (p) => {
    const claim = await DB.prepare("UPDATE past_papers SET claimed_at = ? WHERE drive_id = ? AND state = 'listed' AND (claimed_at IS NULL OR claimed_at < ?)")
      .bind(iso(now), p.drive_id, iso(now - RETRY_AFTER_MS)).run();
    if (!claim?.meta?.changes) return;
    try {
      const id = await copyOne(env, p, { fetchImpl, now });
      await DB.prepare("UPDATE past_papers SET state = 'copied', jt_file_id = ?, copied_at = ?, error = NULL, claimed_at = NULL WHERE drive_id = ?").bind(id, iso(Date.now()), p.drive_id).run();
      out.copied++;
    } catch (e) {
      const attempts = (p.attempts || 0) + 1;
      await DB.prepare('UPDATE past_papers SET attempts = ?, error = ?, state = ?, claimed_at = NULL WHERE drive_id = ?')
        .bind(attempts, String(e.message || e).slice(0, 300), attempts >= 3 ? 'failed' : 'listed', p.drive_id).run();
      out.failed++;
    }
  };
  const list = results || [];
  for (let i = 0; i < list.length && Date.now() <= until; i += AT_ONCE) await Promise.all(list.slice(i, i + AT_ONCE).map(one));
  return out;
}

/** Founders turn it on: 'first' (the first matched project's papers alone), 'all', or 'off' → { ok } */
export async function setPapersScope(DB, scope, { by = null, now = Date.now() } = {}) {
  await ensurePastPapers(DB);
  if (scope === 'off') { await setState(DB, 'on', { scope: null, at: iso(now), by }); return { ok: true }; }
  if (scope === 'first') {
    const first = await DB.prepare(`SELECT p.key FROM past_papers p JOIN past_jobs j ON j.key = p.key WHERE p.state = 'listed' AND p.job_id IS NOT NULL
        GROUP BY p.key ORDER BY count(*) DESC LIMIT 1`).first();
    if (!first) return { ok: false, error: 'No project has papers ready to copy.' };
    await setState(DB, 'on', { scope: 'first', key: first.key, at: iso(now), by });
    return { ok: true };
  }
  if (scope === 'all') {
    const on = await getState(DB, 'on');
    const done = on?.key ? await DB.prepare("SELECT count(*) AS n FROM past_papers WHERE key = ? AND state = 'copied'").bind(on.key).first() : null;
    if (!done?.n) return { ok: false, error: 'Copy the first project’s papers and look at them in JobTread first.' };
    await setState(DB, 'on', { scope: 'all', key: on.key, at: iso(now), by });
    return { ok: true };
  }
  return { ok: false, error: 'Which: first, all or off?' };
}

/** On the heartbeat (after the photos), once a founder has turned it on: papers copied inside the time left */
export async function maybeRunPastPapers(env, { fetchImpl = fetch, now = Date.now(), deadline = Date.now() + 15000 } = {}) {
  const { DB } = env;
  if (!DB || !env.JOBTREAD_GRANT_KEY) return null;
  try {
    await ensurePastPapers(DB);
    const on = await getState(DB, 'on');
    if (!on?.scope) return null;
    const next = String(now + TURN_MS);
    const ins = await DB.prepare("INSERT OR IGNORE INTO past_papers_state (key, value) VALUES ('turn', ?)").bind(next).run();
    if (!ins?.meta?.changes) {
      const upd = await DB.prepare("UPDATE past_papers_state SET value = ? WHERE key = 'turn' AND CAST(value AS INTEGER) <= ?").bind(next, now).run();
      if (!upd?.meta?.changes) return null;
    }
    const scope = on.scope === 'first' ? { key: on.key } : null;
    // A folder waiting on its project's job (an "Its job is …" answered, a job made since) follows it, hourly
    const matched = await getState(DB, 'matched');
    if (!matched?.at || now - Date.parse(matched.at) >= MATCH_EVERY_MS) await setState(DB, 'matched', { at: iso(now), ...(await matchAll(DB, { now })) });
    const copied = await copyPapers(env, { scope, fetchImpl, now, until: deadline - 2000 });
    const run = { at: iso(now), ...copied };
    // Once nothing is left to copy, JobTread is asked whether it holds them all, once
    if (!scope && !copied.copied && !copied.failed) {
      const [left, last, done] = await Promise.all([DB.prepare("SELECT count(*) AS n FROM past_papers WHERE state = 'listed'").first(), getState(DB, 'check'),
        DB.prepare("SELECT count(*) AS n FROM past_papers WHERE state = 'copied'").first()]);
      if (!left?.n && done?.n && last?.site !== done.n) {
        const c = await checkPapersInJobTread(DB, env.JOBTREAD_GRANT_KEY, { fetchImpl, now });
        run.checked = c.error ? `couldn’t: ${c.error}` : `${c.match} of ${c.jobs} jobs hold every paper`;
      }
    }
    await setState(DB, 'lastRun', run);
    return run;
  } catch (e) {
    try { await setState(DB, 'lastError', { at: iso(now), error: String(e.message || e).slice(0, 300) }); } catch { /* nothing more to do */ }
    return { error: e.message };
  }
}

/** Each job's copied papers looked for in JobTread by their file ids (read only) → { at, jobs, match, short, site, jobtread } */
export async function checkPapersInJobTread(DB, grant, { fetchImpl = fetch, now = Date.now() } = {}) {
  await ensurePastPapers(DB);
  const rows = (await DB.prepare("SELECT key, job_id, count(*) AS n FROM past_papers WHERE state = 'copied' AND jt_file_id IS NOT NULL GROUP BY key, job_id ORDER BY key").all()).results || [];
  try {
    const short = [];
    let jobtread = 0;
    for (const r of rows) {
      const ids = ((await DB.prepare("SELECT jt_file_id FROM past_papers WHERE key = ? AND job_id = ? AND state = 'copied' AND jt_file_id IS NOT NULL").bind(r.key, r.job_id).all()).results || []).map((x) => x.jt_file_id);
      let found = 0;
      for (let i = 0; i < ids.length; i += 100) {
        const body = await pave(grant, { job: { $: { id: r.job_id }, files: { $: { size: 1, where: [['id'], 'in', ids.slice(i, i + 100)] }, count: {} } } }, fetchImpl);
        found += Number(body?.job?.files?.count ?? 0);
      }
      jobtread += found;
      if (found < r.n) short.push({ key: r.key, site: r.n, jobtread: found });
    }
    const site = rows.reduce((t, r) => t + r.n, 0);
    const out = { at: iso(now), jobs: rows.length, match: rows.length - short.length, short: short.slice(0, 10), shortJobs: short.length, site, jobtread };
    await setState(DB, 'check', out);
    return out;
  } catch (e) {
    return { error: String(e.message || e).slice(0, 200) };
  }
}

/** For the admin: where the papers stand, and the folders waiting for a person */
export async function papersStatus(DB) {
  await ensurePastPapers(DB);
  const by = Object.fromEntries((((await DB.prepare('SELECT state, count(*) AS n FROM past_papers GROUP BY state').all()).results) || []).map((r) => [r.state, r.n]));
  const folders = await DB.prepare('SELECT count(*) AS n, sum(key IS NOT NULL) AS matched FROM past_papers_projects').first();
  const waiting = (((await DB.prepare(`SELECT f.project, f.papers, f.key, f.why, f.candidates, f.answer FROM past_papers_projects f
      WHERE f.key IS NULL OR f.why IS NOT NULL ORDER BY f.papers DESC, f.project`).all()).results) || [])
    .map((r) => ({ project: r.project, papers: r.papers, key: r.key, why: r.why, candidates: r.candidates ? JSON.parse(r.candidates) : [], answer: r.answer }));
  const failed = (((await DB.prepare("SELECT project, name, error FROM past_papers WHERE state = 'failed' ORDER BY project LIMIT 5").all()).results) || []);
  const [on, imported, lastRun, lastError, check] = await Promise.all(['on', 'imported', 'lastRun', 'lastError', 'check'].map((k) => getState(DB, k)));
  const first = on?.key ? await DB.prepare('SELECT key, name, year FROM past_jobs WHERE key = ?').bind(on.key).first() : null;
  return { by, folders: folders?.n || 0, matched: folders?.matched || 0, waiting, failed, on, first: first ? { key: first.key, name: `${first.name} (${first.year})` } : null,
    imported, lastRun, lastError, check, today: todayEastern() };
}
