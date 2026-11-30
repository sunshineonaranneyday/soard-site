/**
 * Headshots named in Google Drive itself
 * ===========================================================================
 * Peter, Nov 30 2026: "in google drive for sunshine, are headshots tagged and
 * searchable???", then "i am talking about finding things easier in google
 * drive" and "Rename them in Drive with names".
 *
 * A headshot in the shared drive "Sunshine - Photos & Video" (in a Headshots
 * or board photos folder: ./_media-index.js isHeadshot) whose person the index
 * knows (People, a file named for someone, the same camera frame as someone's
 * website photo, or a name staff gave in Admin → Photos & Videos) is renamed in
 * Drive to say who it is, so Drive's own search finds it by name:
 *   DSC_9995-Edit.jpg        → Jane Doe headshot - DSC_9995-Edit.jpg
 *   PatLee.JPG               → Pat Lee headshot.JPG
 *   Sam Roe square.jpg       → Sam Roe square headshot.jpg
 * and, when the file has no description of its own, given one: who it is and
 * what the describer saw in it. A description someone wrote is never touched.
 *
 * The site acts as its own Google account here (its service account, without
 * the domain-wide delegation the rest of the site reads Drive with), which
 * reaches only the shared drives it's a member of. As a Contributor on
 * Sunshine - Photos & Video it can rename a file and write its description,
 * never move, trash or delete one (Google's rule for the role). Until it's
 * added, nothing is renamed and Photos & Videos says which account to add.
 *
 * Every rename is one row (drive_names) with the file's own name, so a name
 * staff take off puts that name back, and any rename can be undone. A file
 * someone renamed by hand since is left as they named it. Ten a minute, on the
 * heartbeat (maybeNameInDrive).
 */

import { accessToken, parseServiceAccount } from './_google-calendar.js';
import { PHOTOS_DRIVE } from './_past-photos.js';
import { ensureMediaIndex, namesOf, isHeadshot, nameWords, norm, getState, setState } from './_media-index.js';

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive';
const API = 'https://www.googleapis.com/drive/v3';
const A_TURN = 10;
const TURN_MS = 60e3;
const iso = (t = Date.now()) => new Date(t).toISOString();

const SCHEMA = `CREATE TABLE IF NOT EXISTS drive_names (
  drive_id TEXT PRIMARY KEY, from_name TEXT NOT NULL, to_name TEXT, description TEXT,
  state TEXT NOT NULL, why TEXT, updated_at TEXT NOT NULL)`;
const _ready = new WeakSet();
async function ensure(DB) {
  if (_ready.has(DB)) return;
  await ensureMediaIndex(DB);
  await DB.prepare(SCHEMA).run();
  _ready.add(DB);
}

/** "Jane Doe", "Jane Doe and Pat Lee", "Jane Doe, Pat Lee and Sam Roe" */
export const phrase = (names) => (names.length < 3 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

/** What a headshot is called in Drive once we know who's in it (its own name with none) */
export function targetName(original, names) {
  const own = String(original || '');
  if (!names.length) return own;
  const m = own.match(/^(.*?)(\.[A-Za-z0-9]{2,5})?$/);
  const stem = m[1] || own;
  const ext = m[2] || '';
  const who = phrase(names);
  const readable = ` ${norm(stem)} `;
  const hasAll = names.every((n) => readable.includes(` ${norm(n)} `));
  // Named already, headshot and all: "Jane Doe Headshot.png"
  if (hasAll && /head ?shots?/i.test(stem)) return own;
  // Only their name, maybe run together: "PatLee.JPG", "Pat_Lee.png"
  if (nameWords(stem) === norm(names.join(' '))) return `${who} headshot${ext}`;
  // Their name and more: "Sam Roe square.jpg"
  if (hasAll) return `${stem} headshot${ext}`;
  // A camera's name: "DSC_9995-Edit.jpg", kept after who it is
  return `${who} headshot - ${stem}${ext}`;
}

/** The description it's given (only where it has none of its own): who, and what the describer saw */
export const descriptionFor = (names, seen) => (names.length ? `${phrase(names)}, headshot.${seen ? ` ${seen}` : ''}` : '');

/** The site's own Google account, the one to add to the shared drive */
export function siteAccount(env) {
  try { return parseServiceAccount(env.GOOGLE_CALENDAR_KEY).client_email || null; } catch { return null; }
}

const fail = (status, message, code = null) => Object.assign(new Error(message), { status, code });
async function drive(token, method, path, body, fetchImpl) {
  const res = await fetchImpl(`${API}${path}`, {
    method, headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000),
  });
  const out = await res.json().catch(() => null);
  if (!res.ok) throw fail(res.status, `Google Drive answered ${res.status}: ${out?.error?.message || ''}`.trim());
  return out;
}

/**
 * The headshots whose name in Drive isn't what it should be → [{ row, rec, names, want, desc }]: named ones, ones whose
 * names changed, ones whose names were taken off (back to their own name), ones whose description can now say more
 */
export async function namesToWrite(DB) {
  await ensure(DB);
  const rows = ((await DB.prepare(`SELECT id, name, path, who, people, description FROM media_items
    WHERE source = 'drive' AND kind = 'photo' AND (who IS NOT NULL OR people IS NOT NULL)`).all()).results || []).filter(isHeadshot);
  const recs = new Map();
  for (let i = 0; i < rows.length; i += 90) {
    const ids = rows.slice(i, i + 90).map((r) => r.id.slice(4));
    const r = await DB.prepare(`SELECT * FROM drive_names WHERE drive_id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all();
    for (const x of r.results || []) recs.set(x.drive_id, x);
  }
  const out = [];
  for (const row of rows) {
    const rec = recs.get(row.id.slice(4)) || null;
    if (rec?.state === 'left' || rec?.state === 'failed') continue;
    const names = namesOf(row);
    // (never named and nobody in it: nothing to put back)
    if (!rec && !names.length) continue;
    const want = targetName(rec?.from_name ?? row.name, names);
    const desc = descriptionFor(names, row.description);
    if (row.name === want && (rec?.description ?? '') === desc) continue;
    out.push({ row, rec, names, want, desc });
  }
  return out;
}

/**
 * One headshot named (or given its own name back) in Drive → 'named' | 'restored' | 'left' | 'same'. Throws a 403 or
 * 404 when the site's account isn't a Contributor on the shared drive (code 'access').
 */
export async function writeName(env, token, { row, rec, names, want, desc }, { fetchImpl = fetch, now = Date.now() } = {}) {
  const { DB } = env;
  const id = row.id.slice(4);
  let live;
  try {
    live = await drive(token, 'GET', `/files/${encodeURIComponent(id)}?supportsAllDrives=true&fields=id,name,description,driveId,trashed,capabilities(canRename,canEdit)`, null, fetchImpl);
  } catch (e) {
    if (e.status !== 404 && e.status !== 403) throw e;
    // Not found: gone from the Drive (the index hasn't read that yet), or the site's account isn't on the shared drive
    const member = await drive(token, 'GET', `/drives/${PHOTOS_DRIVE}?fields=id`, null, fetchImpl).then(() => true, () => false);
    if (!member) throw fail(e.status, 'The site’s account isn’t on the shared drive yet', 'access');
    await DB.prepare(`INSERT OR REPLACE INTO drive_names (drive_id, from_name, to_name, description, state, why, updated_at) VALUES (?, ?, NULL, NULL, 'failed', 'Not in the Drive any more', ?)`)
      .bind(id, rec?.from_name ?? row.name, iso(now)).run();
    return 'left';
  }
  const record = (state, fields = {}) => DB.prepare(`INSERT INTO drive_names (drive_id, from_name, to_name, description, state, why, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(drive_id) DO UPDATE SET to_name = excluded.to_name, description = excluded.description, state = excluded.state, why = excluded.why, updated_at = excluded.updated_at`)
    .bind(id, rec?.from_name ?? row.name, fields.to ?? rec?.to_name ?? null, fields.description ?? rec?.description ?? null, state, fields.why ?? null, iso(now)).run();
  if (live.driveId !== PHOTOS_DRIVE || live.trashed) {
    await record('failed', { why: live.trashed ? 'In the trash' : 'Not in Sunshine - Photos & Video' });
    return 'left';
  }
  // Someone renamed it by hand since the index read it (or since we named it): theirs stays
  const ours = [row.name, want, rec?.to_name, rec?.from_name].filter(Boolean);
  if (!ours.includes(live.name)) {
    await record('left', { why: `Renamed by hand to ${live.name}`.slice(0, 200) });
    await DB.prepare('UPDATE media_items SET name = ?, hash = NULL WHERE id = ?').bind(live.name, row.id).run();
    return 'left';
  }
  if (live.capabilities && live.capabilities.canRename === false) throw fail(403, 'The site’s account can see the shared drive but not rename in it: make it a Contributor', 'access');
  const patch = {};
  if (live.name !== want) patch.name = want;
  // A description: written where there's none, or where it's the one we wrote; taken off with the names. (The row keeps
  // the one we'd write, written or not: a description someone wrote is never asked about again)
  const theirs = (live.description ?? '') !== '' && live.description !== (rec?.description ?? null);
  if (!theirs && (live.description ?? '') !== desc) patch.description = desc;
  if (Object.keys(patch).length) await drive(token, 'PATCH', `/files/${encodeURIComponent(id)}?supportsAllDrives=true&fields=id,name`, patch, fetchImpl);
  await record(names.length ? 'named' : 'restored', { to: names.length ? want : null, description: desc });
  if (row.name !== want) await DB.prepare('UPDATE media_items SET name = ?, hash = NULL WHERE id = ?').bind(want, row.id).run();
  return Object.keys(patch).length ? (names.length ? 'named' : 'restored') : 'same';
}

/** How the naming stands, for Photos & Videos: { account, named, waiting, error, at } */
export async function driveNamesFacts(env) {
  const { DB } = env;
  await ensure(DB);
  const [st, n] = await Promise.all([getState(DB, 'drive-names'), DB.prepare("SELECT COUNT(*) AS n FROM drive_names WHERE state = 'named'").first()]);
  return { account: siteAccount(env), named: n?.n || 0, waiting: !!st?.waiting, error: st?.error || null, at: st?.at || null };
}

/** The heartbeat's turn (a minute at most, whoever asks): up to ten headshots named in Drive. Never throws */
export async function maybeNameInDrive(env, { fetchImpl = fetch, now = Date.now(), deadline = now + 20000 } = {}) {
  const { DB } = env;
  if (!DB || !env.GOOGLE_CALENDAR_KEY) return null;
  try {
    await ensure(DB);
    const next = String(now + TURN_MS);
    const ins = await DB.prepare("INSERT OR IGNORE INTO media_state (key, value) VALUES ('drive-names-turn', ?)").bind(next).run();
    if (!ins?.meta?.changes) {
      const upd = await DB.prepare("UPDATE media_state SET value = ? WHERE key = 'drive-names-turn' AND CAST(value AS INTEGER) <= ?").bind(next, now).run();
      if (!upd?.meta?.changes) return null;
    }
    const work = await namesToWrite(DB);
    if (!work.length) return { renamed: 0 };
    const was = (await getState(DB, 'drive-names')) || {};
    // Waiting for the site's account to be added: asked again every 15 minutes, not every minute
    if (was.waiting && now - Date.parse(was.at || 0) < 15 * TURN_MS) return { waiting: true };
    const out = { renamed: 0, restored: 0, left: 0, waiting: false, error: null };
    try {
      const token = await accessToken(env, undefined, { fetchImpl, now, scope: DRIVE_SCOPE });
      for (const job of work.slice(0, A_TURN)) {
        if (Date.now() > deadline - 3000) break;
        try {
          const r = await writeName(env, token, job, { fetchImpl, now });
          if (r === 'named') out.renamed++;
          else if (r === 'restored') out.restored++;
          else if (r === 'left') out.left++;
        } catch (e) {
          if (e.code === 'access') { out.waiting = true; break; }
          out.error = String(e.message || e).slice(0, 200);
        }
      }
    } catch (e) {
      out.error = String(e.message || e).slice(0, 200);
    }
    await setState(DB, 'drive-names', { ...out, at: iso(now), account: siteAccount(env), waitingFiles: work.length });
    return out;
  } catch (e) {
    return { error: e.message };
  }
}
