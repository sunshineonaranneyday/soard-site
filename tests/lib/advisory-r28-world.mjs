/**
 * Advisory Board QA round 28: round 27's world (./advisory-r27-world.mjs: Run it and People → Applications as a made-up
 * founder, Resend faked as the real one is, keeping each Idempotency-Key, answering its own no for one address or a 502,
 * 429 or a lost answer once, a database whose statements fail one at a time, a member's own page, the heartbeat at any
 * offset), plus what this round needs: a member's email changed on People (the real setBoardEmail) as a press runs, right
 * after a statement of its own; the site's email not set up; a member pressing "I can help" in the very email they got;
 * Run it's lists of what may not have gone and what didn't go. Made-up people only (the repo is public); nothing leaves
 * this machine.
 */
import { resend, isWrite } from './advisory-r25-world.mjs';

export * from './advisory-r27-world.mjs';

/** A member's email on People changed, as People's editor saves it (the real setBoardEmail), and the sign-in told */
export async function setEmail(env, slug, email) {
  const { setBoardEmail } = await import('../../functions/api/_reveal-invites.js');
  await setBoardEmail(env.DB, slug, email);
  const { syncBoardAccess } = await import('../../functions/api/_board-access.js');
  await syncBoardAccess(env).catch(() => null);
}

/**
 * The database a press meets, with `fn()` run once right after the first statement for which `test(sql)` holds has run
 * (before its answer comes back): something on People changing between a press's write and its send
 */
export function after(DB, test, fn) {
  let done = false;
  const gate = async (sql, run) => {
    const out = await run();
    if (!done && test(sql)) { done = true; await fn(); }
    return out;
  };
  const wrap = (st) => ({ ...st, bind: (...p) => wrap(st.bind(...p)), first: (c) => gate(st._sql, () => st.first(c)), all: () => gate(st._sql, () => st.all()), run: () => gate(st._sql, () => st.run()) });
  return { ...DB, prepare: (sql) => wrap(DB.prepare(sql)), batch: (s) => gate(`[batch] ${s.map((x) => x._sql).join(' ; ')}`, () => DB.batch(s)) };
}
/** A write that owes an Advisory Board email (its row in the outbox, made or owed again) */
export const owesMail = (sql) => isWrite(sql) && /advisory_outbox/.test(sql) && /INSERT INTO advisory_outbox|SET idem = \?, outcome = NULL/.test(sql);

/** The site's email not set up (no Resend key), or set up again */
export const noKey = (env) => { env.RESEND_API_KEY = ''; return env; };
export const setUp = (env) => { env.RESEND_API_KEY = 're_test'; return env; };

/** Run it's two lists: what may not have gone, and what didn't go */
export async function lists(env) {
  const { runIt } = await import('./advisory-r25-world.mjs');
  const g = await runIt(env);
  return { unsure: g.unsure || [], unsent: g.unsent || [], g };
}

/** The ask's email to `to`, as it came: its "I can help" link's token */
export function linkIn(to, title = '') {
  const m = resend.delivered.filter((x) => [x.to].flat().includes(to) && /^This month’s ask: /.test(x.subject || '') && (!title || x.subject.includes(title))).at(-1);
  const t = /\/api\/advisory-action\?t=([^&\s]+)&do=yes/.exec(m?.text || '')?.[1];
  return t ? decodeURIComponent(t) : null;
}
/** A member pressing a button in the ask's email (the form it opens, posted) */
export async function pressLink(env, token, answer = 'yes', note = '') {
  const { onRequestPost } = await import('../../functions/api/advisory-action.js');
  const form = new FormData();
  form.set('t', token);
  form.set('do', answer);
  if (note) form.set('note', note);
  const res = await onRequestPost({ env, request: new Request(`https://site.test/api/advisory-action?t=${encodeURIComponent(token)}&do=${answer}`, { method: 'POST', body: form }) });
  return { status: res.status, text: await res.text() };
}
/** The mail log staff read ("What's gone out"), as Run it shows it */
export async function goneOut(env) {
  const { runIt } = await import('./advisory-r25-world.mjs');
  return ((await runIt(env)).mail || []).map((l) => l.what || l.kind);
}
