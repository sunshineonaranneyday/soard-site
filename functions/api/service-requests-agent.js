/**
 * /api/service-requests-agent — Herdr Deck watcher endpoint
 * =====================================================================
 * Public route in _middleware.js; authenticated here via X-Agent-Key
 * (constant-time compare + per-IP rate limit in ./_service-requests.js).
 *
 * GET  → records watcher heartbeat and returns { ok, pending, active }
 * POST { action: 'claim', id, branch, worktree?, agent? }
 * POST { action: 'update', id, status?, summary?, checks?, prUrl?, prNumber?, deckAskId?, note? }
 * POST { action: 'release', id, reason? }
 */

import {
  srAgentGate,
  recordAgentPoll,
  listAgentQueue,
  claimRequest,
  updateRequestFromAgent,
  releaseRequest,
} from './_service-requests.js';

const ok = (body = {}) => Response.json({ ok: true, ...body }, { headers: { 'Cache-Control': 'no-store' } });
const fail = (error, status = 400, extra = {}) => Response.json({ ok: false, error, ...extra }, { status, headers: { 'Cache-Control': 'no-store' } });

export async function onRequestGet(context) {
  const { env, request } = context;
  const blocked = await srAgentGate(env, request);
  if (blocked) return blocked;
  try {
    await recordAgentPoll(env.DB);
    const queue = await listAgentQueue(env.DB);
    return ok(queue);
  } catch (e) {
    console.error('[service-requests-agent GET]', e);
    return fail(e.message || 'Could not read queue', e.status || 500);
  }
}

export async function onRequestPost(context) {
  const { env, request } = context;
  const blocked = await srAgentGate(env, request);
  if (blocked) return blocked;
  let body = {};
  try { body = await request.json(); } catch { return fail('Invalid JSON body.'); }

  try {
    const action = String(body.action || '').trim();

    if (action === 'claim') {
      const res = await claimRequest(env.DB, body.id, {
        branch: body.branch,
        worktree: body.worktree,
        agent: body.agent,
      });
      if (!res.claimed) return fail(res.reason || 'Could not claim request', res.status || 409);
      return ok({ request: res.request, notes: res.notes });
    }

    if (action === 'update') {
      const updated = await updateRequestFromAgent(env.DB, body.id, body);
      return ok({ request: updated });
    }

    if (action === 'release') {
      const res = await releaseRequest(env.DB, body.id, { reason: body.reason });
      return ok(res);
    }

    return fail('Unknown action.');
  } catch (e) {
    console.error('[service-requests-agent POST]', e);
    return fail(e.message || 'Update failed', e.status || 500);
  }
}
