/**
 * Ramp, while it still pays the bills: which ones are going to a vendor whose papers aren't in
 * ===========================================================================================
 * Until bills move to Mercury (the switch day in Job Costs → Bills →
 * Settings) Ramp pays them. The site only reads Ramp's bills: it never holds,
 * releases or changes one, so a bill someone approved and scheduled in Ramp
 * stays scheduled.
 *
 *  1. Every 15 minutes (the vendors heartbeat, ./_vendors.js) the site reads
 *     Ramp's unpaid bills and finds each one's JobTread vendor: through the
 *     copy of the bill in JobTread (same amount, the vendor's name alike), or
 *     else the one JobTread vendor by that name.
 *  2. Their W-9 or insurance isn't current (billDocs, fresh from JobTread;
 *     "W-9 only" and "Not needed" count as current): the bill is listed in
 *     Job Costs → Bills under "Ramp bills without papers", and the Finance
 *     channel hears once per vendor. Ramp still pays it.
 *  3. Their documents check out (clearRampFlags, from releaseVendorHolds in
 *     ./_bill-pay.js, or the next hourly read), or Ramp no longer has an
 *     unpaid bill of theirs: off the list, and the Slack card is resolved.
 *
 * Until Dec 2 2026 the site put these bills on hold in Ramp. A hold takes a
 * bill off Ramp's payment schedule and taking it off doesn't put it back, so
 * approved, scheduled payments kept coming unscheduled: staff took 18 of 27
 * holds off by hand, and vendor emails were off, so none came off by itself
 * (Peter, Dec 2 2026: "in ramp payments keep unscheduling that were approved
 * and scheduled, whats going on with this?", then "Stop holding Ramp bills").
 *
 * Keys: an API app made in Ramp (client credentials), kept in Cloudflare as
 * RAMP_CLIENT_ID and RAMP_CLIENT_SECRET. Bills are read with bills:read only.
 * The inbox sweep (./_mail-sweep.js) uses the same app for card receipts, with
 * transactions:read, receipts:write and users:read (rampCardCharges, rampAttach).
 */

import { slackIssue, slackResolved, slackOpenPost, SITE_ORIGIN } from './_broadcast-notify.js';
import { slackCard } from './_slack-cards.js';
import { readState, writeState } from './_mercury.js';
import { vendorLikeness, dollars } from './_spend-match.js';
import { billDocs } from './_vendors.js';
import { nameKeyOf } from './_vendor-files.js';

import { ADMIN_ORIGIN } from '../_admin-host.js';
export const RAMP_BASE = 'https://api.ramp.com/developer/v1';
export const STATE_KEY = 'ramp';
const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;
const RECHECK_MS = 60 * MIN;      // a vendor with an unpaid Ramp bill, read again
const READS_PER_RUN = 12;
const ADMIN = `${ADMIN_ORIGIN}/#job-costs/bills`;

// Each unpaid Ramp bill the site has read (named for the holds it made until Dec 2 2026; held_at, released_at, asked_at and note_id are from then)
const SCHEMA = `CREATE TABLE IF NOT EXISTS ramp_holds (
  ramp_id TEXT PRIMARY KEY, account_id TEXT, jt_bill_id TEXT, vendor TEXT, cents INTEGER, invoice TEXT,
  state TEXT NOT NULL, reason TEXT, status TEXT, checked_at TEXT, held_at TEXT, released_at TEXT, asked_at TEXT, note_id TEXT, updated_at TEXT)`;
const _ready = new WeakSet();
export async function ensureRampSchema(DB) {
  if (_ready.has(DB)) return;
  await DB.prepare(SCHEMA).run();
  await DB.prepare('CREATE INDEX IF NOT EXISTS ramp_holds_account ON ramp_holds (account_id)').run();
  const cols = ((await DB.prepare('PRAGMA table_info(ramp_holds)').all()).results || []).map((c) => c.name);
  if (!cols.includes('issued_at')) await DB.prepare('ALTER TABLE ramp_holds ADD COLUMN issued_at TEXT').run();   // the bill's own date in Ramp
  _ready.add(DB);
}

const rowOf = (r) => r && ({
  rampId: r.ramp_id, accountId: r.account_id, jtBillId: r.jt_bill_id, vendor: r.vendor, cents: r.cents, invoice: r.invoice,
  state: r.state, reason: r.reason, status: r.status, checkedAt: r.checked_at, heldAt: r.held_at, releasedAt: r.released_at, askedAt: r.asked_at, noteId: r.note_id,
  issuedAt: r.issued_at || null,
});

async function putRow(DB, rampId, patch, now = Date.now()) {
  const before = rowOf(await DB.prepare('SELECT * FROM ramp_holds WHERE ramp_id = ?').bind(rampId).first()) || { rampId, state: 'new' };
  const r = { ...before, ...patch };
  await DB.prepare(`INSERT OR REPLACE INTO ramp_holds (ramp_id, account_id, jt_bill_id, vendor, cents, invoice, state, reason, status, checked_at, held_at, released_at, asked_at, note_id, issued_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(rampId, r.accountId || null, r.jtBillId || null, r.vendor || null, r.cents ?? null, r.invoice || null, r.state, r.reason || null, r.status || null,
      r.checkedAt || null, r.heldAt || null, r.releasedAt || null, r.askedAt || null, r.noteId || null, r.issuedAt || null, new Date(now).toISOString()).run();
  return r;
}

// ─── Ramp's API ─────────────────────────────────────────────────────

export const rampConfigured = (env) => !!(String(env.RAMP_CLIENT_ID || '').trim() && String(env.RAMP_CLIENT_SECRET || '').trim());

const BILLS_SCOPE = 'bills:read';   // read only: the site never changes a Ramp bill
export const CARD_SCOPE = 'transactions:read receipts:write users:read';
const _tokens = new Map();   // scope → { id, value, until }: one isolate's tokens, until shortly before each ends
export const forgetRampToken = () => { _tokens.clear(); };

const refused = (status, text, scope = BILLS_SCOPE) => Object.assign(new Error(status === 401 || status === 403 || /invalid_scope/.test(String(text))
  ? `Ramp refused the keys (${status}). Check RAMP_CLIENT_ID and RAMP_CLIENT_SECRET in Cloudflare, and that the Ramp app has ${scope.split(' ').join(', ')}.`
  : `Ramp said ${status}: ${String(text || '').slice(0, 200)}`), { status });

async function accessToken(env, fetchImpl, scope = BILLS_SCOPE) {
  const id = String(env.RAMP_CLIENT_ID).trim();
  const held = _tokens.get(scope);
  if (held && held.id === id && Date.now() < held.until) return held.value;
  const res = await fetchImpl(`${RAMP_BASE}/token`, {
    method: 'POST',
    headers: { Authorization: `Basic ${btoa(`${id}:${String(env.RAMP_CLIENT_SECRET).trim()}`)}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', scope }).toString(),
  });
  if (!res.ok) throw refused(res.status, await res.text().catch(() => ''), scope);
  const d = await res.json();
  _tokens.set(scope, { id, value: d.access_token, until: Date.now() + Math.max(60, (Number(d.expires_in) || 3600) - 300) * 1000 });
  return d.access_token;
}

/** One call to Ramp's developer API (path under /developer/v1, or a full `page.next` URL). A FormData body goes as multipart */
export async function ramp(env, path, { method = 'GET', query = null, body = null, scope = BILLS_SCOPE, fetchImpl = fetch } = {}) {
  const url = new URL(path.startsWith('https://') ? path : `${RAMP_BASE}${path}`);
  for (const [k, v] of Object.entries(query || {})) if (v != null) url.searchParams.set(k, String(v));
  const form = typeof FormData !== 'undefined' && body instanceof FormData;
  const call = async () => fetchImpl(url.href, {
    method,
    headers: { Authorization: `Bearer ${await accessToken(env, fetchImpl, scope)}`, Accept: 'application/json', ...(body && !form ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: form ? body : JSON.stringify(body) } : {}),
  });
  let res = await call();
  if (res.status === 401) { _tokens.delete(scope); res = await call(); }   // the token ended early: once more with a new one
  if (!res.ok) throw refused(res.status, await res.text().catch(() => ''), scope);
  return res.status === 204 ? null : res.json();
}

// ─── Card receipts (the inbox sweep) ────────────────────────────────

/** Every page of a Ramp list → its rows (a list's `page.next` is the next page's whole URL) */
async function allPages(env, path, query, fetchImpl, maxPages = 10) {
  const out = [];
  let next = path;
  for (let i = 0; next && i < maxPages; i++) {
    const page = await ramp(env, next, { query: i ? null : query, scope: CARD_SCOPE, fetchImpl });
    out.push(...(page?.data || []));
    next = page?.page?.next || null;
  }
  return out;
}

/**
 * Ramp's card charges since a time, with each cardholder's email (the inbox
 * the sweep looks in) → [{ id, cents, vendor, userId, email, at, hasReceipt }].
 * Declined charges and refunds are left out.
 */
/** Ramp's users → Map(user id → their email now) */
export async function rampUserEmails(env, { fetchImpl = fetch } = {}) {
  return new Map((await allPages(env, '/users', { page_size: 100 }, fetchImpl)).map((u) => [u.id, String(u.email || '').toLowerCase()]));
}

export async function rampCardCharges(env, { since, fetchImpl = fetch } = {}) {
  const emails = await rampUserEmails(env, { fetchImpl });
  const cents = (x) => (Number.isFinite(x.entity_amount?.value) ? x.entity_amount.value : centsOf(x.original_transaction_amount));
  return (await allPages(env, '/transactions', { from_date: new Date(since).toISOString(), state: 'ALL', page_size: 100 }, fetchImpl))
    .filter((x) => x.state !== 'DECLINED' && cents(x) > 0)
    .map((x) => ({
      id: x.id, cents: cents(x), vendor: x.merchant_name || '', userId: x.card_holder?.user_id || null,
      email: emails.get(x.card_holder?.user_id) || '', at: x.user_transaction_time, hasReceipt: (x.receipts || []).length > 0,
    }));
}

/** One Ramp card charge as Ramp has it now (its receipts, say) */
export const rampTransaction = (env, id, { fetchImpl = fetch } = {}) => ramp(env, `/transactions/${encodeURIComponent(id)}`, { scope: CARD_SCOPE, fetchImpl });

/** A receipt file onto a Ramp card charge. The key makes a retry upload it once */
export async function rampAttach(env, { transactionId, userId, bytes, type, name, key }, fetchImpl = fetch) {
  const form = new FormData();
  form.append('idempotency_key', String(key).slice(0, 200));
  form.append('user_id', userId);
  form.append('transaction_id', transactionId);
  form.append('receipt', new Blob([bytes], { type: type || 'application/pdf' }), String(name || 'receipt.pdf').slice(0, 200));
  return ramp(env, '/receipts', { method: 'POST', body: form, scope: CARD_SCOPE, fetchImpl });
}

const centsOf = (amount) => {
  if (!amount || amount.amount == null) return null;
  const rate = Number(amount.minor_unit_conversion_rate) || 100;
  return Math.round((Number(amount.amount) / rate) * 100);
};

/** A Ramp bill, as the site uses it */
export const billOf = (b) => ({
  id: b.id, vendor: b.vendor?.name || b.vendor?.remote_name || '', cents: centsOf(b.amount), invoice: b.invoice_number || null,
  issuedAt: b.issued_at || null, status: b.status_summary || null, paid: b.status === 'PAID', archived: !!b.archived_at,
});

/** Ramp's unpaid bills → [billOf] */
export async function openRampBills(env, { fetchImpl = fetch } = {}) {
  const out = [];
  let next = '/bills';
  let query = { payment_status: 'OPEN', is_archived: false, page_size: 100 };
  for (let i = 0; i < 10 && next; i++) {
    const d = await ramp(env, next, { query, fetchImpl });
    out.push(...(d?.data || []).map(billOf).filter((b) => !b.paid && !b.archived));
    next = d?.page?.next || null;
    query = null;   // page.next carries them
  }
  return out;
}

// ─── Which JobTread vendor ──────────────────────────────────────────

const plainNo = (s) => String(s || '').replace(/[^a-z0-9]/gi, '').toLowerCase();

/**
 * A Ramp bill's JobTread vendor. jtBills: [{ id, vendor, cents, number,
 * date, accountId }]; vendors: [{ jtId, name }]; siteNames: the name keys of
 * the companies SOARD pays outside JobTread (./_vendor-files.js), whose bills
 * are tracked there and never held on a JobTread vendor that's only alike
 * → { accountId, jtBillId } or null when nothing (or more than one) fits
 */
export function matchRampBill(rb, jtBills, vendors, siteNames = null) {
  // "Wiggins Law Group" is a company of its own on the site, not the JobTread vendor "Wiggins", even when Wiggins has a
  // bill for the same amount (a JobTread vendor of that very name is still itself)
  const key = nameKeyOf(rb.vendor);
  if (siteNames?.has(key) && !vendors.some((v) => nameKeyOf(v.name) === key)) return null;
  const like = jtBills.filter((b) => b.accountId && b.cents === rb.cents && vendorLikeness(b.vendor, rb.vendor) >= 0.5);
  const byNo = rb.invoice ? like.filter((b) => b.number && plainNo(b.number) === plainNo(rb.invoice)) : [];
  const one = byNo.length === 1 ? byNo[0] : like.length === 1 ? like[0] : null;
  if (one) return { accountId: one.accountId, jtBillId: one.id };
  // Several copies of the same amount (a monthly bill): still one vendor
  const accounts = [...new Set(like.map((b) => b.accountId))];
  if (accounts.length === 1) return { accountId: accounts[0], jtBillId: null };
  const named = vendors.filter((v) => vendorLikeness(v.name, rb.vendor) === 1);
  return named.length === 1 ? { accountId: named[0].jtId, jtBillId: null } : null;
}

// ─── Bills going to a vendor whose papers aren't in ────────────────

/** What a listed bill is missing, from billDocs' state: "No W-9, no general liability insurance" */
const missingOf = (docs) => {
  const s = String(docs.state?.staff || 'no current W-9 or insurance');
  return (s.charAt(0).toUpperCase() + s.slice(1)).slice(0, 200);
};

/** How the rows were kept before Dec 2 2026, when the site held bills: what people already dealt with is listed without a Slack card */
const HOLD_ERA = new Set(['held', 'watch', 'override', 'released']);

const cardKey = (accountId) => `ramp:papers:${accountId}`;

/** One card per vendor, when an unpaid Ramp bill of theirs turns up without papers and no card of theirs is open */
async function postMissing(env, accountId, list) {
  const v = list[0];
  const total = list.reduce((n, r) => n + (r.cents || 0), 0);
  await slackIssue(env, cardKey(accountId), slackCard({
    icon: '📄', title: `${v.vendor}: ${list.length === 1 ? 'a Ramp bill' : `${list.length} Ramp bills`} without current papers`,
    lead: `${v.reason}. The site doesn’t hold Ramp bills, so Ramp pays ${list.length === 1 ? 'it' : 'them'} once approved and scheduled. Get their papers, or if they need no insurance, set what they need to “W-9 only” or “Nothing” under W-9s & insurance.`,
    facts: [['Amount', dollars(total)], ...list.slice(0, 5).filter((r) => r.invoice).map((r) => ['Invoice', `#${r.invoice}, ${dollars(r.cents)}`])],
    buttons: [{ label: 'Open bills', url: ADMIN }, { label: 'Vendor in JobTread', url: `https://app.jobtread.com/vendors/${accountId}` }],
  }), { title: `${v.vendor}: Ramp bills without papers`, kind: 'attention', area: 'finance' }).catch(() => null);
}

/** A vendor's documents checked out: their Ramp bills come off the list and the card is resolved (nothing in Ramp changes) */
export async function clearRampFlags(env, accountId, { now = Date.now() } = {}) {
  if (!rampConfigured(env) || !accountId || !env.DB) return 0;
  await ensureRampSchema(env.DB);
  const rows = ((await env.DB.prepare("SELECT * FROM ramp_holds WHERE account_id = ? AND state = 'missing'").bind(accountId).all()).results || []).map(rowOf);
  for (const r of rows) await putRow(env.DB, r.rampId, { state: 'clear', reason: null, checkedAt: new Date(now).toISOString() }, now);
  if (rows.length) {
    await slackResolved(env, cardKey(accountId), slackCard({ icon: '✅', title: `${rows[0].vendor}: papers in` }), { summary: 'Their W-9 and insurance are current now.' }).catch(() => null);
  }
  return rows.length;
}

// ─── Each run ───────────────────────────────────────────────────────

/**
 * Ramp's unpaid bills against their vendors' documents, read only: each is
 * clear, missing papers, or a vendor JobTread doesn't have.
 * → { open, missing, clear, unmatched, read } (throws when Ramp doesn't answer)
 */
export async function runRamp(env, { now = Date.now(), fetchImpl = fetch } = {}) {
  await ensureRampSchema(env.DB);
  const DB = env.DB;
  const iso = new Date(now).toISOString();
  const bills = await openRampBills(env, { fetchImpl });
  const rows = new Map(((await DB.prepare('SELECT * FROM ramp_holds').all()).results || []).map((r) => [r.ramp_id, rowOf(r)]));
  const jtBills = ((await DB.prepare('SELECT id, vendor, cents, number, date, account_id FROM spend_bills WHERE account_id IS NOT NULL AND created_at >= ?')
    .bind(new Date(now - 240 * DAY).toISOString()).all().catch(() => ({ results: [] }))).results || [])
    .map((b) => ({ id: b.id, vendor: b.vendor, cents: b.cents, number: b.number, date: b.date, accountId: b.account_id }));
  const vendors = ((await DB.prepare('SELECT jt_id, name FROM vendors WHERE jt_id IS NOT NULL').all().catch(() => ({ results: [] }))).results || [])
    .map((v) => ({ jtId: v.jt_id, name: v.name }));
  const siteNames = new Set(((await DB.prepare("SELECT vkey, payee FROM vendor_papers WHERE id LIKE 's\\_%' ESCAPE '\\'").all().catch(() => ({ results: [] }))).results || [])
    .flatMap((r) => { let aliases = []; try { aliases = JSON.parse(r.payee || '{}')?.aliases || []; } catch { /* none */ } return [r.vkey, ...aliases]; }).filter(Boolean));

  const out = { open: bills.length, missing: 0, clear: 0, unmatched: 0, read: 0 };
  const docsOf = new Map();   // one JobTread read per vendor per run
  const readDocs = async (accountId) => {
    if (!docsOf.has(accountId)) {
      out.read++;
      docsOf.set(accountId, await billDocs(env, accountId, { now, fetchImpl }).catch((e) => ({ error: e.message })));
    }
    return docsOf.get(accountId);
  };
  const missingBefore = new Set([...rows.values()].filter((r) => r.state === 'missing' && r.accountId).map((r) => r.accountId));
  const loud = new Set();   // vendors with a bill found without papers this run (not one people dealt with while bills were held)
  const seen = new Set();
  for (const rb of bills) {
    seen.add(rb.id);
    const row = rows.get(rb.id);
    const base = { vendor: rb.vendor, cents: rb.cents, invoice: rb.invoice, status: rb.status, issuedAt: rb.issuedAt ? String(rb.issuedAt).slice(0, 10) : null };
    const m = row?.accountId ? { accountId: row.accountId, jtBillId: row.jtBillId } : matchRampBill(rb, jtBills, vendors, siteNames);
    if (!m) {
      out.unmatched++;
      await putRow(DB, rb.id, { ...base, state: 'unmatched', checkedAt: row?.state === 'unmatched' ? row.checkedAt : iso }, now);
      continue;
    }
    const due = !row || !['clear', 'missing'].includes(row.state) || !row.checkedAt || now - Date.parse(row.checkedAt) > RECHECK_MS;
    if (!due || (!docsOf.has(m.accountId) && docsOf.size >= READS_PER_RUN)) {
      if (row) await putRow(DB, rb.id, base, now);
      if (row?.state === 'missing') out.missing++;
      else if (row?.state === 'clear') out.clear++;
      continue;
    }
    const docs = await readDocs(m.accountId);
    if (docs.error) { if (row) await putRow(DB, rb.id, base, now); continue; }   // JobTread didn't answer: as it was, until the next run
    if (docs.ok) {
      await putRow(DB, rb.id, { ...base, ...m, state: 'clear', reason: null, checkedAt: iso }, now);
      out.clear++;
      continue;
    }
    if (row?.state !== 'missing' && !HOLD_ERA.has(row?.state)) loud.add(m.accountId);
    await putRow(DB, rb.id, { ...base, ...m, state: 'missing', reason: missingOf(docs), checkedAt: iso }, now);
    out.missing++;
  }
  // Bills Ramp no longer lists as unpaid (paid, archived)
  for (const r of rows.values()) if (!seen.has(r.rampId) && r.state !== 'gone') await putRow(DB, r.rampId, { state: 'gone' }, now);

  // The Finance channel: when a bill turns up without papers and the vendor has no card open, and resolved when none is left
  const after = ((await DB.prepare("SELECT * FROM ramp_holds WHERE state = 'missing' AND account_id IS NOT NULL ORDER BY cents DESC").all()).results || []).map(rowOf);
  const byVendor = new Map();
  for (const r of after) byVendor.set(r.accountId, [...(byVendor.get(r.accountId) || []), r]);
  for (const [accountId, list] of byVendor) if (loud.has(accountId) && !(await slackOpenPost(env, cardKey(accountId)))) await postMissing(env, accountId, list);
  for (const accountId of missingBefore) {
    if (byVendor.has(accountId)) continue;
    const theirs = [...rows.values()].filter((r) => r.accountId === accountId);
    const papersIn = theirs.some((r) => seen.has(r.rampId));   // still unpaid in Ramp, and no longer missing anything
    await slackResolved(env, cardKey(accountId), slackCard({ icon: '✅', title: `${theirs[0]?.vendor || 'Vendor'}: ${papersIn ? 'papers in' : 'Ramp bills closed'}` }), {
      summary: papersIn ? 'Their W-9 and insurance are current now.' : 'Ramp has no unpaid bill of theirs now.',
    }).catch(() => null);
  }
  return out;
}

/** For Job Costs → Bills and the automations map */
export async function rampView(env) {
  if (!rampConfigured(env)) return { connected: false };
  await ensureRampSchema(env.DB);
  const st = await readState(env.DB, STATE_KEY);
  const rows = ((await env.DB.prepare("SELECT * FROM ramp_holds WHERE state IN ('missing', 'unmatched') ORDER BY vendor, issued_at LIMIT 200").all()).results || []).map(rowOf);
  return {
    connected: true, at: st.lastRunAt || null, error: st.error || null,
    missing: rows.filter((r) => r.state === 'missing'), unmatched: rows.filter((r) => r.state === 'unmatched'),
  };
}

/** From the vendors heartbeat: one run, its error kept for the automations map. Never throws. */
export async function maybeRunRamp(env, { now = Date.now(), fetchImpl = fetch } = {}) {
  if (!rampConfigured(env) || !env.DB) return null;
  try {
    const report = await runRamp(env, { now, fetchImpl });
    await writeState(env.DB, STATE_KEY, { lastRunAt: new Date(now).toISOString(), lastRun: report, error: null });
    return report;
  } catch (e) {
    await writeState(env.DB, STATE_KEY, { lastRunAt: new Date(now).toISOString(), error: { at: new Date(now).toISOString(), error: String(e.message).slice(0, 300) } }).catch(() => null);
    return { error: e.message };
  }
}
