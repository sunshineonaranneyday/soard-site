/**
 * /api/service-requests-admin — Admin → Service Requests (public/admin/service-requests.js)
 * =====================================================================
 * Behind Cloudflare Access (not in _middleware.js PUBLIC_ROUTES). Only active
 * @soardcharity.com staff reach this endpoint.
 *
 * GET ?list=1[&status=...]  → { ok, requests, counts, watcher, me }
 * GET ?count=1              → { ok, open, submitted, in_progress, ready_for_review, pr_opened }
 * GET ?id=<n>               → { ok, request, notes }
 *
 * POST { action: 'create', title, details, pageUrl?, priority? }
 * POST { action: 'edit', id, title?, details?, pageUrl?, priority? }
 * POST { action: 'comment', id, body }
 * POST { action: 'cancel', id, reason? }
 * POST { action: 'reopen', id }
 * POST { action: 'setup-key', rotate?: boolean }
 */

import {
  ensureServiceRequestSchema,
  createRequest,
  updateRequestFromStaff,
  listRequests,
  countRequests,
  getRequestDetail,
  addNote,
  cancelRequest,
  reopenRequest,
  getOrCreateAgentKey,
  rotateAgentKey,
  watcherStatus,
} from './_service-requests.js';
import { logAudit } from './_audit.js';

const ok = (body = {}) => Response.json({ ok: true, success: true, ...body }, { headers: { 'Cache-Control': 'no-store' } });
const fail = (error, status = 400, extra = {}) => Response.json({ ok: false, success: false, error, ...extra }, { status, headers: { 'Cache-Control': 'no-store' } });

export async function onRequestGet(context) {
  const { env, request } = context;
  if (!env.DB) return fail('DB not bound', 500);
  const url = new URL(request.url);
  try {
    await ensureServiceRequestSchema(env.DB);
    if (url.searchParams.get('count')) {
      const counts = await countRequests(env.DB);
      return ok(counts);
    }
    const id = url.searchParams.get('id');
    if (id) {
      const detail = await getRequestDetail(env.DB, id);
      return detail ? ok(detail) : fail('That request is not on the list.', 404);
    }
    if (url.searchParams.get('list')) {
      const status = url.searchParams.get('status') || null;
      const [requests, counts, watcher] = await Promise.all([
        listRequests(env.DB, { status }),
        countRequests(env.DB),
        watcherStatus(env),
      ]);
      return ok({ requests, counts, watcher, me: context.data?.userEmail || null });
    }
    return fail('Missing query parameter (?list=1, ?count=1, or ?id=N).');
  } catch (e) {
    console.error('[service-requests-admin GET]', e);
    return fail(e.message || 'Could not load service requests.', e.status || 500);
  }
}

export async function onRequestPost(context) {
  const { env, request } = context;
  if (!env.DB) return fail('DB not bound', 500);
  let body = {};
  try { body = await request.json(); } catch { return fail('Invalid JSON body.'); }
  const user = context.data?.userEmail || 'admin';
  const audit = (action, id, name, changes) =>
    logAudit(env.DB, { userEmail: user, action, entityType: 'service-request', entitySlug: id ? String(id) : null, entityName: name || null, changes }).catch(() => {});

  try {
    await ensureServiceRequestSchema(env.DB);
    const action = String(body.action || '').trim();

    if (action === 'create') {
      const created = await createRequest(env.DB, {
        title: body.title,
        details: body.details,
        pageUrl: body.pageUrl,
        priority: body.priority,
        submittedBy: user,
        submittedName: body.submittedName,
      });
      await audit('sr-created', created.id, created.title, [{ field: 'priority', to: created.priority }]);
      const counts = await countRequests(env.DB);
      return ok({ request: created, counts });
    }

    if (action === 'edit') {
      const updated = await updateRequestFromStaff(env.DB, body.id, {
        title: body.title,
        details: body.details,
        pageUrl: body.pageUrl,
        priority: body.priority,
        by: user,
      });
      const detail = await getRequestDetail(env.DB, updated.id);
      const counts = await countRequests(env.DB);
      await audit('sr-updated', updated.id, updated.title, [{ field: 'priority', to: updated.priority }]);
      return ok({ ...detail, counts });
    }

    if (action === 'comment') {
      const note = await addNote(env.DB, body.id, { author: user, authorKind: 'staff', body: body.body });
      const detail = await getRequestDetail(env.DB, body.id);
      await audit('sr-comment', body.id, detail?.request?.title, [{ field: 'note', to: note.body.slice(0, 120) }]);
      return ok({ note, ...detail });
    }

    if (action === 'cancel') {
      const updated = await cancelRequest(env.DB, body.id, { by: user, reason: body.reason });
      const detail = await getRequestDetail(env.DB, body.id);
      const counts = await countRequests(env.DB);
      await audit('sr-cancelled', updated.id, updated.title, [{ field: 'status', to: 'cancelled' }]);
      return ok({ ...detail, counts });
    }

    if (action === 'reopen') {
      const updated = await reopenRequest(env.DB, body.id, { by: user });
      const detail = await getRequestDetail(env.DB, body.id);
      const counts = await countRequests(env.DB);
      await audit('sr-reopened', updated.id, updated.title, [{ field: 'status', to: 'submitted' }]);
      return ok({ ...detail, counts });
    }

    if (action === 'setup-key') {
      const info = body.rotate ? await rotateAgentKey(env) : await getOrCreateAgentKey(env);
      await audit(body.rotate ? 'sr-key-rotated' : 'sr-key-viewed', null, 'Watcher key', [{ field: 'source', to: info.source }]);
      const safeKey = String(info.key).replace(/'/g, "'\\''");
      const command = `security add-generic-password -U -s soard-sr -a AGENT_KEY -w '${safeKey}'`;
      return ok({ key: info.key, source: info.source, command });
    }

    return fail('Unknown action.');
  } catch (e) {
    console.error('[service-requests-admin POST]', e);
    return fail(e.message || 'That did not work.', e.status || 500);
  }
}
