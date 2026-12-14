/**
 * Sunny & Ranney's "Bought at a store" page → its receipt on the SOARD card charge
 * ===========================================================================
 * Staff buy things to sell at the store (blankets at Ross) on a SOARD Mercury
 * card. The store's admin (admin.sunnyandranney.com) takes the receipt photo
 * and the items, then asks the site here for the card charges still missing a
 * receipt; the person picks theirs, and the photo goes onto that charge in
 * Mercury through SOARD's relay (attachToCharge). The charge is sorted as the
 * store's too, so its Mercury note says "Sunny & Ranney (store)" (writeNotes)
 * and it isn't taken for a makeover or the office.
 *
 * Nothing is matched by itself: the person picks the charge. The store's
 * admin sends STORE_RECEIPTS_KEY (a secret on both sites) as X-Store-Key.
 */

import { safeEqual, clientIp } from './_secure.js';
import { limit, tooMany } from './_rate-limit.js';
import { mercuryConfigured } from './_mercury.js';
import { attachToCharge } from './_spend-receipts.js';
import { ensureSpendSchema, placeCharge } from './_spend.js';
import { CARD_KINDS } from './_spend-match.js';

const DAY_MS = 24 * 3600e3;
export const LOOK_BACK_DAYS = 30;
const MAX_CHARGES = 60;
const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
const TYPES = new Map([['image/jpeg', 'jpg'], ['image/png', 'png'], ['image/webp', 'webp'], ['application/pdf', 'pdf']]);
const json = (body, status = 200) => Response.json(body, { status });

/** null when the request may go on, else the Response to send */
export async function storeGate(env, request) {
  const expected = String(env.STORE_RECEIPTS_KEY || '').trim();
  if (!expected) return json({ ok: false, error: 'STORE_RECEIPTS_KEY is not set on the SOARD site' }, 503);
  if (!env.DB) return json({ ok: false, error: 'D1 binding missing' }, 503);
  const rl = await limit(env.DB, `store-receipts:${clientIp(request)}`, 60, 60);
  if (!rl.ok) return tooMany(rl.retryAfter);
  const sent = String(request.headers.get('X-Store-Key') || '').trim();
  if (!sent || !safeEqual(sent, expected)) return json({ ok: false, error: 'bad key' }, 401);
  return null;
}

const firstName = (email) => {
  const name = String(email || '').split('@')[0].split(/[._-]/)[0];
  return name ? name[0].toUpperCase() + name.slice(1) : null;
};

/**
 * SOARD card charges of the last month with no receipt yet, newest first.
 * → [{ id, vendor, cents, at, cardholder }]
 */
export async function chargesWaiting(DB, { now = Date.now() } = {}) {
  await ensureSpendSchema(DB);
  const kinds = [...CARD_KINDS];
  const rows = (await DB.prepare(`SELECT id, vendor, cents, email, created_at FROM spend_charges
      WHERE kind IN (${kinds.map(() => '?').join(', ')}) AND cents > 0 AND COALESCE(has_receipt, 0) = 0
        AND status IN ('pending', 'sent') AND created_at >= ?
      ORDER BY created_at DESC LIMIT ?`)
    .bind(...kinds, new Date(now - LOOK_BACK_DAYS * DAY_MS).toISOString(), MAX_CHARGES).all()).results || [];
  return rows.map((r) => ({ id: r.id, vendor: r.vendor, cents: r.cents, at: r.created_at, cardholder: firstName(r.email) }));
}

/** base64 → bytes, or null when it isn't base64 */
function bytesOf(data) {
  try {
    const bin = atob(String(data || ''));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

/**
 * The receipt onto the charge, and the charge sorted as the store's.
 * body: { charge_id, receipt: { type, data (base64) }, name, by }
 * → { status, body }. The same name on the same charge twice is sent once.
 */
export async function attachStoreReceipt(env, body, { fetchImpl = fetch } = {}) {
  const chargeId = String(body?.charge_id || '').trim();
  const name = String(body?.name || '').trim().slice(0, 120);
  const by = String(body?.by || '').trim().slice(0, 120) || 'Sunny & Ranney admin';
  const type = String(body?.receipt?.type || '');
  if (!chargeId || !name) return { status: 400, body: { ok: false, error: 'Pick the card charge' } };
  if (!TYPES.has(type)) return { status: 400, body: { ok: false, error: 'The receipt has to be a photo or a PDF' } };
  const bytes = bytesOf(body?.receipt?.data);
  if (!bytes?.length) return { status: 400, body: { ok: false, error: 'The receipt photo is missing' } };
  if (bytes.length > MAX_PHOTO_BYTES) return { status: 413, body: { ok: false, error: 'The receipt photo is over 8 MB' } };
  if (!mercuryConfigured(env)) return { status: 503, body: { ok: false, error: 'Mercury isn’t connected on the SOARD site' } };

  await ensureSpendSchema(env.DB);
  const charge = await env.DB.prepare('SELECT id, kind, bill_id, bucket FROM spend_charges WHERE id = ?').bind(chargeId).first();
  if (!charge || !CARD_KINDS.has(charge.kind)) return { status: 404, body: { ok: false, error: 'That card charge isn’t in SOARD’s Mercury' } };

  const file = `${name}.${TYPES.get(type)}`;
  const sent = await env.DB.prepare(`SELECT 1 FROM spend_receipts WHERE charge_id = ? AND way = 'to-mercury' AND state = 'sent' AND detail = ?`)
    .bind(chargeId, file).first().catch(() => null);
  if (!sent) {
    try {
      await attachToCharge(env, chargeId, { bytes, type, name: file }, fetchImpl);
    } catch (e) {
      const why = e.relay ? e.message
        : e.status === 401 || e.status === 403 ? `Mercury refused the receipt (${e.message})` : `Mercury didn’t take the receipt: ${e.message}`;
      return { status: 502, body: { ok: false, error: why } };
    }
  }
  await env.DB.prepare('UPDATE spend_charges SET has_receipt = 1, updated_at = ? WHERE id = ?').bind(new Date().toISOString(), chargeId).run();
  // A charge with a makeover's JobTread bill stays that job's
  if (!charge.bill_id && charge.bucket !== 'store') await placeCharge(env, chargeId, { bucket: 'store', by });
  return { status: sent ? 200 : 201, body: { ok: true, charge_id: chargeId, already: !!sent } };
}
