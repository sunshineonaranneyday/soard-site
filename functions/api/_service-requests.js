/**
 * Service Requests (Admin → Service Requests, #requests)
 * ===========================================================================
 * A place for SOARD staff in /admin/ to request site changes, fixes, or new
 * features. Peter's Herdr Deck watcher polls /api/service-requests-agent with
 * an agent key, starts a Gemini 4 Neon session on its own branch, and holds
 * completed work for human review on his Deck before opening a GitHub PR.
 *
 * Tables (created on first use and documented in scripts/schema.sql):
 *   service_requests       one row per request, its lifecycle, branch, PR and summary
 *   service_request_notes  staff comments, agent summaries and status notes
 *   service_request_state  key/value state for the agent key and watcher heartbeat
 */

import { safeEqual, clientIp } from './_secure.js';
import { limit, tooMany } from './_rate-limit.js';

export const SR_STATUSES = Object.freeze([
  'submitted',
  'in_progress',
  'ready_for_review',
  'pr_opened',
  'shipped',
  'cancelled',
]);

export const SR_PRIORITIES = Object.freeze(['normal', 'urgent']);
export const SR_OPEN_STATUSES = Object.freeze(['submitted', 'in_progress', 'ready_for_review', 'pr_opened']);
const AGENT_STATE_KEY = 'agent';
const WATCHER_STATE_KEY = 'watcher';
const PR_URL_RE = /^https:\/\/github\.com\/sunshineonaranneyday\/soard-site\/pull\/(\d+)(?:\/)?$/i;
const BRANCH_RE = /^[A-Za-z0-9._/-]{1,120}$/;
const WATCHER_CONNECTED_MS = 5 * 60 * 1000;

const _schemaReady = new WeakSet();

export async function ensureServiceRequestSchema(DB) {
  if (!DB || _schemaReady.has(DB)) return;
  await DB.batch([
    DB.prepare(`CREATE TABLE IF NOT EXISTS service_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      details TEXT NOT NULL,
      page_url TEXT,
      priority TEXT NOT NULL DEFAULT 'normal',
      status TEXT NOT NULL DEFAULT 'submitted',
      submitted_by TEXT NOT NULL,
      submitted_name TEXT,
      branch TEXT,
      worktree TEXT,
      deck_ask_id INTEGER,
      session_agent TEXT,
      pr_url TEXT,
      pr_number INTEGER,
      summary TEXT,
      checks TEXT,
      claimed_at TEXT,
      review_ready_at TEXT,
      pr_opened_at TEXT,
      shipped_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`),
    DB.prepare('CREATE INDEX IF NOT EXISTS idx_sr_status_created ON service_requests(status, created_at)'),
    DB.prepare('CREATE INDEX IF NOT EXISTS idx_sr_updated ON service_requests(updated_at)'),
    DB.prepare(`CREATE TABLE IF NOT EXISTS service_request_notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      request_id INTEGER NOT NULL,
      author TEXT NOT NULL,
      author_kind TEXT NOT NULL DEFAULT 'staff',
      body TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`),
    DB.prepare('CREATE INDEX IF NOT EXISTS idx_sr_notes_req ON service_request_notes(request_id, id)'),
    DB.prepare(`CREATE TABLE IF NOT EXISTS service_request_state (
      key TEXT PRIMARY KEY,
      data TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`),
  ]);
  _schemaReady.add(DB);
}

const cleanText = (v, max) => String(v ?? '').replace(/\r\n/g, '\n').trim().slice(0, max);

/** Optional page path or sunshineonaranneyday.com URL; rejects javascript:, backslash redirects, and arbitrary hosts */
export function cleanPageUrl(raw) {
  const s = cleanText(raw, 300);
  if (!s) return null;
  if (s.startsWith('/')) {
    if (s.startsWith('//') || s.startsWith('/\\')) return null;
    try {
      const u = new URL(s, 'https://sunshineonaranneyday.com');
      if (u.hostname === 'sunshineonaranneyday.com') return `${u.pathname}${u.search}${u.hash}`;
    } catch {
      // fall through
    }
    return null;
  }
  try {
    const u = new URL(s.startsWith('http://') || s.startsWith('https://') ? s : `https://${s}`);
    if ((u.protocol === 'https:' || u.protocol === 'http:') && /(^|\.)sunshineonaranneyday\.com$/i.test(u.hostname)) {
      return `${u.pathname}${u.search}${u.hash}` || '/';
    }
  } catch {
    // fall through
  }
  return null;
}

export function displayNameFromEmail(email) {
  const local = String(email || '').split('@')[0] || '';
  if (!local) return 'Staff';
  return local
    .split(/[._+-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

export function formatRequestRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    title: row.title,
    details: row.details,
    pageUrl: row.page_url || null,
    priority: row.priority === 'urgent' ? 'urgent' : 'normal',
    status: row.status,
    submittedBy: row.submitted_by,
    submittedName: row.submitted_name || displayNameFromEmail(row.submitted_by),
    branch: row.branch || null,
    worktree: row.worktree || null,
    deckAskId: row.deck_ask_id != null ? Number(row.deck_ask_id) : null,
    sessionAgent: row.session_agent || null,
    prUrl: row.pr_url || null,
    prNumber: row.pr_number != null ? Number(row.pr_number) : null,
    summary: row.summary || null,
    checks: row.checks || null,
    claimedAt: row.claimed_at || null,
    reviewReadyAt: row.review_ready_at || null,
    prOpenedAt: row.pr_opened_at || null,
    shippedAt: row.shipped_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    noteCount: row.note_count != null ? Number(row.note_count) : undefined,
  };
}

export function formatNoteRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    requestId: Number(row.request_id),
    author: row.author,
    authorKind: row.author_kind || 'staff',
    body: row.body,
    createdAt: row.created_at,
  };
}

// ─── State & Agent Key ──────────────────────────────────────────────

async function readState(DB, key = AGENT_STATE_KEY) {
  await ensureServiceRequestSchema(DB);
  const row = await DB.prepare('SELECT data FROM service_request_state WHERE key = ?').bind(key).first();
  if (!row?.data) return {};
  try { return JSON.parse(row.data); } catch { return {}; }
}

async function writeState(DB, key, patch) {
  await ensureServiceRequestSchema(DB);
  const cur = await readState(DB, key);
  const next = { ...cur, ...patch };
  const now = new Date().toISOString();
  await DB.prepare(
    `INSERT INTO service_request_state (key, data, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`
  ).bind(key, JSON.stringify(next), now).run();
  return next;
}

function randomHexKey(bytesLen = 24) {
  const bytes = crypto.getRandomValues(new Uint8Array(bytesLen));
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Ensures a 48-char hex agent key exists in D1 and returns it (or env.SR_AGENT_KEY if configured) */
export async function getOrCreateAgentKey(env) {
  const fromEnv = String(env?.SR_AGENT_KEY || '').trim();
  if (fromEnv) return { key: fromEnv, source: 'env' };
  const st = await readState(env.DB, AGENT_STATE_KEY);
  if (st.key) return { key: st.key, source: 'd1', createdAt: st.at || null };
  const key = randomHexKey(24);
  const at = new Date().toISOString();
  await writeState(env.DB, AGENT_STATE_KEY, { key, at });
  return { key, source: 'd1', createdAt: at };
}

export async function rotateAgentKey(env) {
  if (String(env?.SR_AGENT_KEY || '').trim()) {
    throw Object.assign(new Error('SR_AGENT_KEY is set as a Cloudflare environment variable. Change it in Cloudflare Pages settings.'), { status: 400 });
  }
  const key = randomHexKey(24);
  const at = new Date().toISOString();
  await writeState(env.DB, AGENT_STATE_KEY, { key, at });
  return { key, source: 'd1', createdAt: at };
}

export async function watcherStatus(env, now = Date.now()) {
  const [agentSt, watcherSt] = await Promise.all([
    readState(env.DB, AGENT_STATE_KEY),
    readState(env.DB, WATCHER_STATE_KEY),
  ]);
  const configured = Boolean(String(env?.SR_AGENT_KEY || '').trim() || agentSt.key);
  const lastPollAt = watcherSt.lastPollAt || agentSt.lastPollAt || null;
  const lastActionAt = watcherSt.lastUsedAt || agentSt.lastUsedAt || null;
  const ageMs = lastPollAt ? now - Date.parse(lastPollAt) : null;
  return {
    configured,
    lastPollAt,
    lastActionAt,
    connected: Boolean(lastPollAt && Number.isFinite(ageMs) && ageMs <= WATCHER_CONNECTED_MS),
  };
}

/**
 * Auth gate for /api/service-requests-agent (public route in _middleware.js).
 * Checks rate limit and constant-time X-Agent-Key match. Returns null if allowed, else a Response.
 */
export async function srAgentGate(env, request) {
  if (!env?.DB) return Response.json({ ok: false, error: 'D1 binding missing' }, { status: 503 });
  const rl = await limit(env.DB, `sr-agent:${clientIp(request)}`, 120, 60);
  if (!rl.ok) return tooMany(rl.retryAfter);
  const sent = String(request.headers.get('X-Agent-Key') || '').trim();
  const envKey = String(env.SR_AGENT_KEY || '').trim();
  const st = envKey ? {} : await readState(env.DB, AGENT_STATE_KEY);
  const expected = envKey || String(st.key || '').trim();
  if (!expected || !sent || !safeEqual(sent, expected)) {
    return Response.json({ ok: false, error: 'Invalid or missing agent key' }, { status: 401, headers: { 'Cache-Control': 'no-store' } });
  }
  const url = new URL(request.url);
  await writeState(env.DB, WATCHER_STATE_KEY, { lastUsedAt: new Date().toISOString(), lastPath: url.pathname });
  return null;
}

export async function recordAgentPoll(DB) {
  await writeState(DB, WATCHER_STATE_KEY, { lastPollAt: new Date().toISOString() });
}

// ─── Staff Operations ───────────────────────────────────────────────

export async function createRequest(DB, { title, details, pageUrl, priority = 'normal', submittedBy, submittedName }) {
  await ensureServiceRequestSchema(DB);
  const cleanTitle = cleanText(title, 200);
  const cleanDetails = cleanText(details, 10000);
  if (cleanTitle.length < 3) throw Object.assign(new Error('Add a short title (at least 3 characters).'), { status: 400 });
  if (cleanDetails.length < 5) throw Object.assign(new Error('Describe what you want changed or added.'), { status: 400 });
  const rawPage = cleanText(pageUrl, 300);
  const normalizedPage = rawPage ? cleanPageUrl(rawPage) : null;
  if (rawPage && !normalizedPage) {
    throw Object.assign(new Error('Page path must start with / or be a sunshineonaranneyday.com link.'), { status: 400 });
  }
  const cleanPriority = priority === 'urgent' ? 'urgent' : 'normal';
  const email = cleanText(submittedBy || 'admin', 200).toLowerCase();
  const name = cleanText(submittedName || displayNameFromEmail(email), 120);
  const now = new Date().toISOString();

  const row = await DB.prepare(
    `INSERT INTO service_requests
      (title, details, page_url, priority, status, submitted_by, submitted_name, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'submitted', ?, ?, ?, ?)
     RETURNING *`
  ).bind(cleanTitle, cleanDetails, normalizedPage, cleanPriority, email, name, now, now).first();

  return formatRequestRow(row);
}

export async function listRequests(DB, { status = null, limitCount = 200 } = {}) {
  await ensureServiceRequestSchema(DB);
  const cap = Math.max(1, Math.min(500, Number(limitCount) || 200));
  const where = status && SR_STATUSES.includes(status) ? 'WHERE r.status = ?' : '';
  const sql = `
    SELECT r.*, (SELECT COUNT(*) FROM service_request_notes n WHERE n.request_id = r.id) AS note_count
    FROM service_requests r
    ${where}
    ORDER BY
      CASE r.status
        WHEN 'ready_for_review' THEN 0
        WHEN 'in_progress' THEN 1
        WHEN 'submitted' THEN 2
        WHEN 'pr_opened' THEN 3
        WHEN 'shipped' THEN 4
        ELSE 5
      END,
      CASE WHEN r.priority = 'urgent' AND r.status IN ('submitted','in_progress','ready_for_review') THEN 0 ELSE 1 END,
      r.id DESC
    LIMIT ?`;
  const stmt = where ? DB.prepare(sql).bind(status, cap) : DB.prepare(sql).bind(cap);
  const { results } = await stmt.all();
  return (results || []).map(formatRequestRow);
}

export async function countRequests(DB) {
  await ensureServiceRequestSchema(DB);
  const { results } = await DB.prepare('SELECT status, COUNT(*) AS n FROM service_requests GROUP BY status').all();
  const counts = { submitted: 0, in_progress: 0, ready_for_review: 0, pr_opened: 0, shipped: 0, cancelled: 0 };
  for (const r of results || []) {
    if (r.status in counts) counts[r.status] = Number(r.n || 0);
  }
  const open = counts.submitted + counts.in_progress + counts.ready_for_review + counts.pr_opened;
  return { ...counts, open };
}

export async function getRequestDetail(DB, id) {
  await ensureServiceRequestSchema(DB);
  const numId = Number(id);
  if (!Number.isInteger(numId) || numId < 1) return null;
  const row = await DB.prepare('SELECT * FROM service_requests WHERE id = ?').bind(numId).first();
  if (!row) return null;
  const { results } = await DB.prepare(
    'SELECT * FROM service_request_notes WHERE request_id = ? ORDER BY id ASC'
  ).bind(numId).all();
  return {
    request: formatRequestRow(row),
    notes: (results || []).map(formatNoteRow),
  };
}

export async function addNote(DB, requestId, { author, authorKind = 'staff', body }) {
  await ensureServiceRequestSchema(DB);
  const numId = Number(requestId);
  if (!Number.isInteger(numId) || numId < 1) throw Object.assign(new Error('Which request?'), { status: 400 });
  const text = cleanText(body, 4000);
  if (!text) throw Object.assign(new Error('Write a note first.'), { status: 400 });
  const existing = await DB.prepare('SELECT id FROM service_requests WHERE id = ?').bind(numId).first();
  if (!existing) throw Object.assign(new Error('That request does not exist.'), { status: 404 });
  const kind = ['staff', 'agent', 'system'].includes(authorKind) ? authorKind : 'staff';
  const now = new Date().toISOString();

  const note = await DB.prepare(
    `INSERT INTO service_request_notes (request_id, author, author_kind, body, created_at)
     VALUES (?, ?, ?, ?, ?)
     RETURNING *`
  ).bind(numId, cleanText(author || 'staff', 200), kind, text, now).first();
  await DB.prepare('UPDATE service_requests SET updated_at = ? WHERE id = ?').bind(now, numId).run();
  return formatNoteRow(note);
}

export async function updateRequestFromStaff(DB, id, { title, details, pageUrl, priority, by }) {
  await ensureServiceRequestSchema(DB);
  const numId = Number(id);
  if (!Number.isInteger(numId) || numId < 1) throw Object.assign(new Error('Which request?'), { status: 400 });
  const row = await DB.prepare('SELECT * FROM service_requests WHERE id = ?').bind(numId).first();
  if (!row) throw Object.assign(new Error('That request does not exist.'), { status: 404 });
  if (row.status !== 'submitted') {
    throw Object.assign(new Error('Only waiting requests can be edited. Add a note instead.'), { status: 400 });
  }
  const cleanTitle = title !== undefined ? cleanText(title, 200) : row.title;
  const cleanDetails = details !== undefined ? cleanText(details, 10000) : row.details;
  if (cleanTitle.length < 3) throw Object.assign(new Error('Add a short title (at least 3 characters).'), { status: 400 });
  if (cleanDetails.length < 5) throw Object.assign(new Error('Describe what you want changed or added.'), { status: 400 });
  let normalizedPage = row.page_url || null;
  if (pageUrl !== undefined) {
    const rawPage = cleanText(pageUrl, 300);
    normalizedPage = rawPage ? cleanPageUrl(rawPage) : null;
    if (rawPage && !normalizedPage) {
      throw Object.assign(new Error('Page path must start with / or be a sunshineonaranneyday.com link.'), { status: 400 });
    }
  }
  const cleanPriority = priority !== undefined ? (priority === 'urgent' ? 'urgent' : 'normal') : row.priority;
  const now = new Date().toISOString();

  const updated = await DB.prepare(
    `UPDATE service_requests
     SET title = ?, details = ?, page_url = ?, priority = ?, updated_at = ?
     WHERE id = ? AND status = 'submitted' RETURNING *`
  ).bind(cleanTitle, cleanDetails, normalizedPage, cleanPriority, now, numId).first();
  if (!updated) throw Object.assign(new Error('That request was already picked up. Add a note instead.'), { status: 409 });

  const changed = [];
  if (cleanTitle !== row.title) changed.push('title');
  if (cleanDetails !== row.details) changed.push('details');
  if ((normalizedPage || null) !== (row.page_url || null)) changed.push('page link');
  if (cleanPriority !== row.priority) changed.push(`priority (${cleanPriority})`);
  if (changed.length) {
    await addNote(DB, numId, {
      author: by || 'staff',
      authorKind: 'system',
      body: `Updated ${changed.join(', ')}.`,
    });
  }
  return formatRequestRow(updated);
}

export async function cancelRequest(DB, id, { by, reason = '' }) {
  await ensureServiceRequestSchema(DB);
  const numId = Number(id);
  if (!Number.isInteger(numId) || numId < 1) throw Object.assign(new Error('Which request?'), { status: 400 });
  const row = await DB.prepare('SELECT * FROM service_requests WHERE id = ?').bind(numId).first();
  if (!row) throw Object.assign(new Error('That request does not exist.'), { status: 404 });
  if (row.status === 'shipped') throw Object.assign(new Error('A live request cannot be cancelled.'), { status: 400 });
  if (row.status === 'cancelled') return formatRequestRow(row);
  const now = new Date().toISOString();
  const updated = await DB.prepare(
    `UPDATE service_requests SET status = 'cancelled', updated_at = ? WHERE id = ? RETURNING *`
  ).bind(now, numId).first();
  const cleanReason = cleanText(reason, 1000);
  await addNote(DB, numId, {
    author: by || 'staff',
    authorKind: 'system',
    body: cleanReason ? `Cancelled: ${cleanReason}` : 'Cancelled by staff.',
  });
  return formatRequestRow(updated);
}

export async function reopenRequest(DB, id, { by }) {
  await ensureServiceRequestSchema(DB);
  const numId = Number(id);
  if (!Number.isInteger(numId) || numId < 1) throw Object.assign(new Error('Which request?'), { status: 400 });
  const row = await DB.prepare('SELECT * FROM service_requests WHERE id = ?').bind(numId).first();
  if (!row) throw Object.assign(new Error('That request does not exist.'), { status: 404 });
  if (row.status !== 'cancelled') throw Object.assign(new Error('Only cancelled requests can be reopened.'), { status: 400 });
  const now = new Date().toISOString();
  const updated = await DB.prepare(
    `UPDATE service_requests
     SET status = 'submitted', branch = NULL, worktree = NULL, deck_ask_id = NULL,
         session_agent = NULL, pr_url = NULL, pr_number = NULL, summary = NULL,
         checks = NULL, claimed_at = NULL, review_ready_at = NULL, pr_opened_at = NULL,
         updated_at = ?
     WHERE id = ? RETURNING *`
  ).bind(now, numId).first();
  await addNote(DB, numId, { author: by || 'staff', authorKind: 'system', body: 'Reopened and returned to the queue.' });
  return formatRequestRow(updated);
}

// ─── Agent Operations ───────────────────────────────────────────────

export async function listAgentQueue(DB) {
  await ensureServiceRequestSchema(DB);
  const [pendingRes, activeRes] = await Promise.all([
    DB.prepare(
      `SELECT * FROM service_requests
       WHERE status = 'submitted'
       ORDER BY CASE WHEN priority = 'urgent' THEN 0 ELSE 1 END, id ASC
       LIMIT 50`
    ).all(),
    DB.prepare(
      `SELECT * FROM service_requests
       WHERE status IN ('in_progress', 'ready_for_review', 'pr_opened')
       ORDER BY id ASC
       LIMIT 100`
    ).all(),
  ]);
  const pending = (pendingRes.results || []).map(formatRequestRow);
  const active = (activeRes.results || []).map(formatRequestRow);
  // Attach staff notes for pending requests in one query so the agent starts with full context
  if (pending.length) {
    const placeholders = pending.map(() => '?').join(', ');
    const { results: noteRows } = await DB.prepare(
      `SELECT * FROM service_request_notes WHERE request_id IN (${placeholders}) ORDER BY id ASC`
    ).bind(...pending.map((r) => r.id)).all();
    const byReq = new Map();
    for (const row of noteRows || []) {
      const note = formatNoteRow(row);
      const list = byReq.get(note.requestId) || [];
      list.push(note);
      byReq.set(note.requestId, list);
    }
    for (const r of pending) r.notes = byReq.get(r.id) || [];
  }
  return { pending, active };
}

/**
 * Atomically claim a submitted request. Returns { claimed: true, request } or { claimed: false, reason }.
 */
export async function claimRequest(DB, id, { branch, worktree = null, agent = 'gemini-4-neon-high' }) {
  await ensureServiceRequestSchema(DB);
  const numId = Number(id);
  if (!Number.isInteger(numId) || numId < 1) throw Object.assign(new Error('Invalid request id'), { status: 400 });
  const cleanBranch = cleanText(branch, 120);
  if (!BRANCH_RE.test(cleanBranch)) throw Object.assign(new Error('Invalid branch name'), { status: 400 });
  const cleanWorktree = cleanText(worktree, 300) || null;
  const cleanAgent = cleanText(agent, 80) || 'gemini-4-neon-high';
  const now = new Date().toISOString();

  const res = await DB.prepare(
    `UPDATE service_requests
     SET status = 'in_progress', branch = ?, worktree = ?, session_agent = ?, claimed_at = ?, updated_at = ?
     WHERE id = ? AND status = 'submitted'`
  ).bind(cleanBranch, cleanWorktree, cleanAgent, now, now, numId).run();

  if (!res?.meta?.changes) {
    const cur = await DB.prepare('SELECT status FROM service_requests WHERE id = ?').bind(numId).first();
    if (!cur) return { claimed: false, status: 404, reason: 'Request not found' };
    return { claimed: false, status: 409, reason: `Request is already ${cur.status}` };
  }

  await addNote(DB, numId, {
    author: 'agent',
    authorKind: 'system',
    body: `Picked up by ${cleanAgent} on branch ${cleanBranch}.`,
  });
  const detail = await getRequestDetail(DB, numId);
  return { claimed: true, ...detail };
}

export async function releaseRequest(DB, id, { reason = '' } = {}) {
  await ensureServiceRequestSchema(DB);
  const numId = Number(id);
  if (!Number.isInteger(numId) || numId < 1) throw Object.assign(new Error('Invalid request id'), { status: 400 });
  const now = new Date().toISOString();
  const res = await DB.prepare(
    `UPDATE service_requests
     SET status = 'submitted', branch = NULL, worktree = NULL, claimed_at = NULL, updated_at = ?
     WHERE id = ? AND status = 'in_progress'`
  ).bind(now, numId).run();
  if (!res?.meta?.changes) return { released: false };
  const cleanReason = cleanText(reason, 500);
  await addNote(DB, numId, {
    author: 'agent',
    authorKind: 'system',
    body: cleanReason ? `Returned to queue: ${cleanReason}` : 'Returned to queue.',
  });
  return { released: true };
}

const AGENT_ALLOWED_TRANSITIONS = Object.freeze({
  in_progress: new Set(['in_progress', 'ready_for_review', 'pr_opened', 'shipped', 'submitted']),
  ready_for_review: new Set(['ready_for_review', 'in_progress', 'pr_opened', 'shipped']),
  pr_opened: new Set(['pr_opened', 'shipped']),
});

export async function updateRequestFromAgent(DB, id, patch = {}) {
  await ensureServiceRequestSchema(DB);
  const numId = Number(id);
  if (!Number.isInteger(numId) || numId < 1) throw Object.assign(new Error('Invalid request id'), { status: 400 });
  const row = await DB.prepare('SELECT * FROM service_requests WHERE id = ?').bind(numId).first();
  if (!row) throw Object.assign(new Error('Request not found'), { status: 404 });

  const nextStatus = patch.status ? String(patch.status).trim() : row.status;
  const allowed = AGENT_ALLOWED_TRANSITIONS[row.status];
  if (patch.status && (!allowed || !allowed.has(nextStatus))) {
    throw Object.assign(new Error(`Cannot move request from ${row.status} to ${nextStatus}`), { status: 400 });
  }

  let prUrl = row.pr_url;
  let prNumber = row.pr_number;
  if (patch.prUrl !== undefined && patch.prUrl !== null && String(patch.prUrl).trim() !== '') {
    const rawPr = String(patch.prUrl).trim();
    const m = PR_URL_RE.exec(rawPr);
    if (!m) throw Object.assign(new Error('PR URL must be a sunshineonaranneyday/soard-site pull request URL'), { status: 400 });
    prUrl = `https://github.com/sunshineonaranneyday/soard-site/pull/${m[1]}`;
    prNumber = Number(m[1]);
  }
  if (patch.prNumber !== undefined && patch.prNumber !== null) {
    const n = Number(patch.prNumber);
    if (!Number.isInteger(n) || n < 1) throw Object.assign(new Error('Invalid PR number'), { status: 400 });
    prNumber = n;
    if (!prUrl) prUrl = `https://github.com/sunshineonaranneyday/soard-site/pull/${n}`;
  }

  let branch = row.branch;
  if (patch.branch !== undefined && patch.branch !== null && String(patch.branch).trim() !== '') {
    const b = cleanText(patch.branch, 120);
    if (!BRANCH_RE.test(b)) throw Object.assign(new Error('Invalid branch name'), { status: 400 });
    branch = b;
  }

  const rawAsk = patch.deckAskId != null && String(patch.deckAskId).trim() !== '' ? Number(patch.deckAskId) : NaN;
  const deckAskId = Number.isInteger(rawAsk) && rawAsk >= 1 ? rawAsk : row.deck_ask_id;
  const summary = patch.summary !== undefined ? cleanText(patch.summary, 4000) || null : row.summary;
  const checks = patch.checks !== undefined ? cleanText(patch.checks, 2000) || null : row.checks;

  const now = new Date().toISOString();
  const returningToQueue = nextStatus === 'submitted' && row.status !== 'submitted';
  const finalBranch = returningToQueue ? null : branch;
  const finalWorktree = returningToQueue ? null : row.worktree;
  const finalClaimedAt = returningToQueue ? null : row.claimed_at;
  const reviewReadyAt = nextStatus === 'ready_for_review' && !row.review_ready_at ? now : row.review_ready_at;
  const prOpenedAt = nextStatus === 'pr_opened' && !row.pr_opened_at ? now : row.pr_opened_at;
  const shippedAt = nextStatus === 'shipped' && !row.shipped_at ? now : row.shipped_at;

  const updated = await DB.prepare(
    `UPDATE service_requests
     SET status = ?, branch = ?, worktree = ?, claimed_at = ?, deck_ask_id = ?, pr_url = ?, pr_number = ?,
         summary = ?, checks = ?, review_ready_at = ?, pr_opened_at = ?, shipped_at = ?, updated_at = ?
     WHERE id = ? RETURNING *`
  ).bind(
    nextStatus, finalBranch, finalWorktree, finalClaimedAt, deckAskId, prUrl, prNumber,
    summary, checks, reviewReadyAt, prOpenedAt, shippedAt, now, numId
  ).first();

  const noteText = cleanText(patch.note, 4000);
  if (noteText) {
    await addNote(DB, numId, { author: 'agent', authorKind: 'agent', body: noteText });
  } else if (nextStatus !== row.status) {
    const statusMessages = {
      ready_for_review: summary ? `Ready for human review: ${summary}` : 'Work finished and waiting for human review on Herdr Deck.',
      pr_opened: prUrl ? `Approved and PR opened: ${prUrl}` : 'Approved and PR opened.',
      shipped: prUrl ? `Merged and live (${prUrl}).` : 'Merged and live on the site.',
    };
    if (statusMessages[nextStatus]) {
      await addNote(DB, numId, { author: 'agent', authorKind: 'system', body: statusMessages[nextStatus] });
    }
  }

  return formatRequestRow(updated);
}
