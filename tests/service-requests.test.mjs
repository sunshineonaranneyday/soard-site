/**
 * Service Requests API & middleware tests
 * Run: node --test tests/service-requests.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createD1 } from './lib/d1-shim.mjs';
import { onRequest as middleware } from '../functions/api/_middleware.js';
import { onRequestGet as adminGet, onRequestPost as adminPost } from '../functions/api/service-requests-admin.js';
import { onRequestGet as agentGet, onRequestPost as agentPost } from '../functions/api/service-requests-agent.js';
import { cleanPageUrl, ensureServiceRequestSchema, getOrCreateAgentKey } from '../functions/api/_service-requests.js';

async function makeEnv(extra = {}) {
  const DB = await createD1({ schemaFiles: ['scripts/schema.sql'] });
  await ensureServiceRequestSchema(DB);
  return { DB, ...extra };
}

const adminCtx = (env, method, path, body, email = 'linzi@soardcharity.com') => ({
  env,
  data: { userEmail: email },
  request: new Request(`https://sunshineonaranneyday.com${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  }),
});

const agentCtx = (env, method, key, body) => ({
  env,
  data: {},
  request: new Request('https://sunshineonaranneyday.com/api/service-requests-agent', {
    method,
    headers: {
      ...(key ? { 'X-Agent-Key': key } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      'CF-Connecting-IP': '198.51.100.10',
    },
    body: body ? JSON.stringify(body) : undefined,
  }),
});

test('cleanPageUrl normalizes SOARD paths and rejects unsafe or off-site links', () => {
  assert.equal(cleanPageUrl('/donate/'), '/donate/');
  assert.equal(cleanPageUrl('/admin/#kids'), '/admin/#kids');
  assert.equal(cleanPageUrl('https://sunshineonaranneyday.com/events/gala/?tab=1'), '/events/gala/?tab=1');
  assert.equal(cleanPageUrl('sunshineonaranneyday.com/apply/'), '/apply/');
  assert.equal(cleanPageUrl('javascript:alert(1)'), null);
  assert.equal(cleanPageUrl('//evil.example/x'), null);
  assert.equal(cleanPageUrl('/\\evil.example/x'), null);
  assert.equal(cleanPageUrl('https://evil.example/donate/'), null);
  assert.equal(cleanPageUrl(''), null);
});

test('staff CRUD: create, list, count, detail, comment, cancel, reopen', async () => {
  const env = await makeEnv();

  // Bad input rejected
  const bad = await adminPost(adminCtx(env, 'POST', '/api/service-requests-admin', { action: 'create', title: 'Hi', details: 'ok' }));
  assert.equal(bad.status, 400);

  const badUrl = await adminPost(adminCtx(env, 'POST', '/api/service-requests-admin', {
    action: 'create', title: 'Update banner', details: 'Please update the hero banner text.', pageUrl: 'https://evil.example/phish',
  }));
  assert.equal(badUrl.status, 400);

  // Valid request created
  const createdRes = await adminPost(adminCtx(env, 'POST', '/api/service-requests-admin', {
    action: 'create',
    title: 'Add 2026 Gala sponsor logo',
    details: 'Add Acme Co to the gold sponsor section on the gala page.',
    pageUrl: 'https://sunshineonaranneyday.com/events/gala/',
    priority: 'urgent',
  }, 'linzi@soardcharity.com'));
  assert.equal(createdRes.status, 200);
  const created = await createdRes.json();
  assert.equal(created.ok, true);
  assert.equal(created.request.id, 1);
  assert.equal(created.request.status, 'submitted');
  assert.equal(created.request.priority, 'urgent');
  assert.equal(created.request.pageUrl, '/events/gala/');
  assert.equal(created.request.submittedName, 'Linzi');
  assert.equal(created.counts.open, 1);

  // List & count
  const listRes = await (await adminGet(adminCtx(env, 'GET', '/api/service-requests-admin?list=1'))).json();
  assert.equal(listRes.requests.length, 1);
  assert.equal(listRes.watcher.connected, false);
  const countRes = await (await adminGet(adminCtx(env, 'GET', '/api/service-requests-admin?count=1'))).json();
  assert.equal(countRes.open, 1);
  assert.equal(countRes.submitted, 1);

  // Edit while submitted works and logs a system note; bad pageUrl rejected
  const badEdit = await adminPost(adminCtx(env, 'POST', '/api/service-requests-admin', {
    action: 'edit', id: 1, pageUrl: 'https://evil.example/x',
  }));
  assert.equal(badEdit.status, 400);

  const editRes = await (await adminPost(adminCtx(env, 'POST', '/api/service-requests-admin', {
    action: 'edit', id: 1, title: 'Add 2026 Gala sponsor logo & link', pageUrl: '/events/gala/?tier=gold', priority: 'normal',
  }))).json();
  assert.equal(editRes.ok, true);
  assert.equal(editRes.request.title, 'Add 2026 Gala sponsor logo & link');
  assert.equal(editRes.request.pageUrl, '/events/gala/?tier=gold');
  assert.equal(editRes.request.priority, 'normal');
  assert.ok(editRes.notes.some((n) => n.authorKind === 'system' && n.body.includes('Updated')));

  // Comment
  const noteRes = await (await adminPost(adminCtx(env, 'POST', '/api/service-requests-admin', {
    action: 'comment', id: 1, body: 'Logo SVG is in Google Drive under Gala 2026.',
  }))).json();
  assert.equal(noteRes.ok, true);
  assert.equal(noteRes.notes.length, 2);
  assert.equal(noteRes.notes[1].authorKind, 'staff');

  // Cancel is idempotent (second cancel does not add a duplicate note)
  const cancelRes = await (await adminPost(adminCtx(env, 'POST', '/api/service-requests-admin', {
    action: 'cancel', id: 1, reason: 'Waiting on final logo',
  }))).json();
  assert.equal(cancelRes.request.status, 'cancelled');
  assert.equal(cancelRes.counts.open, 0);
  const notesAfterFirstCancel = cancelRes.notes.length;
  const cancelAgain = await (await adminPost(adminCtx(env, 'POST', '/api/service-requests-admin', {
    action: 'cancel', id: 1, reason: 'Duplicate click',
  }))).json();
  assert.equal(cancelAgain.notes.length, notesAfterFirstCancel);

  const reopenRes = await (await adminPost(adminCtx(env, 'POST', '/api/service-requests-admin', {
    action: 'reopen', id: 1,
  }))).json();
  assert.equal(reopenRes.request.status, 'submitted');
  assert.equal(reopenRes.counts.open, 1);
});

test('agent auth, atomic claim, release, review gate, PR URL check, and shipped lifecycle', async () => {
  const env = await makeEnv();

  // Create two requests (normal first, urgent second -> urgent should come first in queue)
  await adminPost(adminCtx(env, 'POST', '/api/service-requests-admin', {
    action: 'create', title: 'Normal request', details: 'Fix typo on FAQ page.', priority: 'normal',
  }));
  await adminPost(adminCtx(env, 'POST', '/api/service-requests-admin', {
    action: 'create', title: 'Urgent request', details: 'Fix broken donate button link.', priority: 'urgent',
  }));

  // Provision key via setup-key action
  const keyRes = await (await adminPost(adminCtx(env, 'POST', '/api/service-requests-admin', { action: 'setup-key' }))).json();
  assert.equal(keyRes.ok, true);
  assert.match(keyRes.key, /^[0-9a-f]{48}$/);
  assert.match(keyRes.command, /security add-generic-password -U -s soard-sr -a AGENT_KEY/);

  // Missing or wrong key rejected
  assert.equal((await agentGet(agentCtx(env, 'GET', ''))).status, 401);
  assert.equal((await agentGet(agentCtx(env, 'GET', 'wrong-key'))).status, 401);

  // Query-string key must NOT work (header only)
  const qsRes = await agentGet({
    env,
    data: {},
    request: new Request(`https://sunshineonaranneyday.com/api/service-requests-agent?key=${keyRes.key}`),
  });
  assert.equal(qsRes.status, 401);

  // Valid key reads queue (urgent first) and records watcher heartbeat
  const qRes = await (await agentGet(agentCtx(env, 'GET', keyRes.key))).json();
  assert.equal(qRes.ok, true);
  assert.equal(qRes.pending.length, 2);
  assert.equal(qRes.pending[0].id, 2);
  assert.equal(qRes.pending[0].priority, 'urgent');

  const listAfterPoll = await (await adminGet(adminCtx(env, 'GET', '/api/service-requests-admin?list=1'))).json();
  assert.equal(listAfterPoll.watcher.connected, true);
  assert.ok(listAfterPoll.watcher.lastPollAt);

  // Atomic claim: first succeeds, second conflicts (409)
  const claim1 = await agentPost(agentCtx(env, 'POST', keyRes.key, {
    action: 'claim', id: 2, branch: 'sr-2-urgent-request', worktree: '/tmp/wt', agent: 'gemini-4-neon-high',
  }));
  assert.equal(claim1.status, 200);
  const claim2 = await agentPost(agentCtx(env, 'POST', keyRes.key, {
    action: 'claim', id: 2, branch: 'sr-2-duplicate',
  }));
  assert.equal(claim2.status, 409);

  // Once claimed (in_progress), staff edit is rejected
  const editLocked = await adminPost(adminCtx(env, 'POST', '/api/service-requests-admin', {
    action: 'edit', id: 2, title: 'Cannot edit while in progress',
  }));
  assert.equal(editLocked.status, 400);

  // Release puts it back in queue, then re-claim works
  const rel = await (await agentPost(agentCtx(env, 'POST', keyRes.key, {
    action: 'release', id: 2, reason: 'Launch failed',
  }))).json();
  assert.equal(rel.released, true);
  const claim3 = await agentPost(agentCtx(env, 'POST', keyRes.key, {
    action: 'claim', id: 2, branch: 'sr-2-urgent-request',
  }));
  assert.equal(claim3.status, 200);

  // Agent marks ready_for_review (human review gate)
  const ready = await (await agentPost(agentCtx(env, 'POST', keyRes.key, {
    action: 'update',
    id: 2,
    status: 'ready_for_review',
    summary: 'Fixed donate button URL in donate.astro.',
    checks: 'npm test passed (all green), astro build clean.',
    deckAskId: 812,
  }))).json();
  assert.equal(ready.ok, true);
  assert.equal(ready.request.status, 'ready_for_review');
  assert.equal(ready.request.deckAskId, 812);
  assert.ok(ready.request.reviewReadyAt);

  // Empty string or zero deckAskId keeps the existing value
  const keepAsk = await (await agentPost(agentCtx(env, 'POST', keyRes.key, {
    action: 'update', id: 2, deckAskId: '', note: 'Checking mobile spacing',
  }))).json();
  assert.equal(keepAsk.request.deckAskId, 812);

  // Arbitrary PR URL rejected
  const badPr = await agentPost(agentCtx(env, 'POST', keyRes.key, {
    action: 'update', id: 2, status: 'pr_opened', prUrl: 'https://evil.example/pull/1',
  }));
  assert.equal(badPr.status, 400);

  // Valid PR URL accepted -> pr_opened -> shipped
  const prRes = await (await agentPost(agentCtx(env, 'POST', keyRes.key, {
    action: 'update', id: 2, status: 'pr_opened', prUrl: 'https://github.com/sunshineonaranneyday/soard-site/pull/42',
  }))).json();
  assert.equal(prRes.ok, true);
  assert.equal(prRes.request.status, 'pr_opened');
  assert.equal(prRes.request.prNumber, 42);

  const shipRes = await (await agentPost(agentCtx(env, 'POST', keyRes.key, {
    action: 'update', id: 2, status: 'shipped',
  }))).json();
  assert.equal(shipRes.request.status, 'shipped');
  assert.ok(shipRes.request.shippedAt);

  // Agent returning an in_progress request to submitted via update clears branch/claimedAt
  await agentPost(agentCtx(env, 'POST', keyRes.key, { action: 'claim', id: 1, branch: 'sr-1-return-test' }));
  const retRes = await (await agentPost(agentCtx(env, 'POST', keyRes.key, {
    action: 'update', id: 1, status: 'submitted',
  }))).json();
  assert.equal(retRes.request.status, 'submitted');
  assert.equal(retRes.request.branch, null);
  assert.equal(retRes.request.claimedAt, null);

  // Cancelling a pr_opened request and reopening clears stale PR/review/summary fields
  await adminPost(adminCtx(env, 'POST', '/api/service-requests-admin', {
    action: 'create', title: 'Reopen lifecycle check', details: 'Check reopening clears old PR metadata.',
  }));
  await agentPost(agentCtx(env, 'POST', keyRes.key, { action: 'claim', id: 3, branch: 'sr-3-reopen-check' }));
  await agentPost(agentCtx(env, 'POST', keyRes.key, {
    action: 'update', id: 3, status: 'pr_opened',
    summary: 'Old attempt', checks: 'Old checks', deckAskId: 901,
    prUrl: 'https://github.com/sunshineonaranneyday/soard-site/pull/99',
  }));
  await adminPost(adminCtx(env, 'POST', '/api/service-requests-admin', { action: 'cancel', id: 3 }));
  const reopened3 = await (await adminPost(adminCtx(env, 'POST', '/api/service-requests-admin', { action: 'reopen', id: 3 }))).json();
  assert.equal(reopened3.request.status, 'submitted');
  assert.equal(reopened3.request.branch, null);
  assert.equal(reopened3.request.prUrl, null);
  assert.equal(reopened3.request.prNumber, null);
  assert.equal(reopened3.request.summary, null);
  assert.equal(reopened3.request.checks, null);
  assert.equal(reopened3.request.deckAskId, null);
  assert.equal(reopened3.request.sessionAgent, null);
  assert.equal(reopened3.request.reviewReadyAt, null);
  assert.equal(reopened3.request.prOpenedAt, null);

  // Rotating key invalidates old key immediately and preserves watcher state separately
  const rotRes = await (await adminPost(adminCtx(env, 'POST', '/api/service-requests-admin', {
    action: 'setup-key', rotate: true,
  }))).json();
  assert.notEqual(rotRes.key, keyRes.key);
  assert.equal((await agentGet(agentCtx(env, 'GET', keyRes.key))).status, 401);
  assert.equal((await agentGet(agentCtx(env, 'GET', rotRes.key))).status, 200);
  const afterRot = await (await adminGet(adminCtx(env, 'GET', '/api/service-requests-admin?list=1'))).json();
  assert.equal(afterRot.watcher.connected, true);
});

test('middleware protects service-requests-admin and lets service-requests-agent reach its key gate', async () => {
  const env = await makeEnv();
  const { key } = await getOrCreateAgentKey(env);

  // Cross-site POST to admin is blocked by middleware
  const evil = await middleware({
    request: new Request('https://sunshineonaranneyday.com/api/service-requests-admin', {
      method: 'POST', headers: { Origin: 'https://evil.example' },
    }),
    env,
    data: {},
    next: async () => new Response('should-not-run'),
  });
  assert.equal(evil.status, 403);

  // Same-origin admin without Access config fails closed (503)
  const unauth = await middleware({
    request: new Request('https://sunshineonaranneyday.com/api/service-requests-admin?list=1', {
      method: 'GET', headers: { Origin: 'https://sunshineonaranneyday.com' },
    }),
    env,
    data: {},
    next: async () => new Response('should-not-run'),
  });
  assert.equal(unauth.status, 503);

  // Agent route passes middleware to its own X-Agent-Key handler
  const agentThrough = await middleware({
    request: new Request('https://sunshineonaranneyday.com/api/service-requests-agent', {
      method: 'GET', headers: { 'X-Agent-Key': key },
    }),
    env,
    data: {},
    next: async () => agentGet(agentCtx(env, 'GET', key)),
  });
  assert.equal(agentThrough.status, 200);
});
