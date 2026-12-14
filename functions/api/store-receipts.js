/**
 * /api/store-receipts — Sunny & Ranney's admin puts a store-buy receipt on its SOARD card charge
 * ===========================================================================
 * GET: the card charges of the last month still missing a receipt.
 * POST { charge_id, receipt: { type, data }, name, by }: the receipt onto
 * that charge in Mercury, and the charge sorted as the store's.
 * Public (in _middleware's PUBLIC_ROUTES): X-Store-Key is checked inside
 * against STORE_RECEIPTS_KEY. See ./_store-receipts.js.
 */

import { storeGate, chargesWaiting, attachStoreReceipt } from './_store-receipts.js';

export async function onRequestGet({ env, request }) {
  const stop = await storeGate(env, request);
  if (stop) return stop;
  return Response.json({ ok: true, charges: await chargesWaiting(env.DB) });
}

export async function onRequestPost({ env, request }) {
  const stop = await storeGate(env, request);
  if (stop) return stop;
  const body = await request.json().catch(() => null);
  if (!body) return Response.json({ ok: false, error: 'Send JSON' }, { status: 400 });
  const out = await attachStoreReceipt(env, body);
  return Response.json(out.body, { status: out.status });
}
