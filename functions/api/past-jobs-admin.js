/**
 * /api/past-jobs-admin — past makeovers and community projects as closed JobTread jobs (Admin → Kids)
 * ===========================================================================
 * GET                                   → { success, rows, summary, imported, planned, first, queued, lastRun }  (D1 only)
 * POST { action: 'import', rows }       → loads the reviewed list (new rows added; rows not made yet take its dates)
 * POST { action: 'plan' }               → reads JobTread and the site again and saves each row's plan (JobTread is only read)
 * POST { action: 'checks' }             → QuickBooks' project setting, JobTread's active workflows and, once made, the first
 *                                         job as JobTread has it with every workflow run since (read only)
 * POST { action: 'answer', key, jobId | accountId | account: 'new' | clear } → a person's answer for a question row
 * POST { action: 'first' }              → makes the first job alone, to check JobTread's workflows, QuickBooks and DataX
 * POST { action: 'rest' }               → queues every ready row; the application sweep makes a few each run
 * POST { action: 'photos', scope: 'first' | 'all' | 'off' } → the past jobs' photos from Drive (./_past-photos.js)
 * POST { action: 'photo-notices' }      → who JobTread would tell about each photo (read only)
 * POST { action: 'photo-check' }        → each job's photos in JobTread beside the site's count, and a few jobs' tags (read only)
 * POST { action: 'papers-import' }      → each project's papers: the filing script's list read from Drive, folders matched
 * POST { action: 'papers', scope: 'first' | 'all' | 'off' } → copying them onto the jobs (./_past-papers.js)
 * POST { action: 'papers-answer', project, key | clear } → a person's answer for a folder ('none': not one project)
 * POST { action: 'papers-check' }       → each job's copied papers looked for in JobTread (read only)
 *
 * See ./_past-jobs.js. Founders only (People → Team), like the Drive and mail readers; never cached.
 */

import { canRead } from './_mailbox.js';
import { checkImport, importRows, planAll, answerRow, makeFirst, queueRest, pastJobsStatus, readQuickBooks, readWorkflows, readFirstCheck } from './_past-jobs.js';
import { photosStatus, setPhotosScope, uploadNotices, checkInJobTread } from './_past-photos.js';
import { papersStatus, importPapers, setPapersScope, answerFolder, checkPapersInJobTread } from './_past-papers.js';

const headers = { 'Cache-Control': 'private, no-store' };
const reply = (body, status = 200) => Response.json(body, { status, headers });
const FOUNDERS_ONLY = 'Past jobs in JobTread are open only to the founders on People → Team';

export async function onRequestGet(context) {
  const { env } = context;
  try {
    if (!(await canRead(env, context.data?.userEmail || ''))) return reply({ success: false, error: FOUNDERS_ONLY }, 403);
    return reply({ success: true, ...(await pastJobsStatus(env.DB)), photos: await photosStatus(env.DB), papers: await papersStatus(env.DB) });
  } catch (err) {
    // 500, not 502: Cloudflare replaces 502 bodies with its own error page
    return reply({ success: false, error: err.message }, err.status || 500);
  }
}

export async function onRequestPost(context) {
  const { env } = context;
  const by = context.data?.userEmail || null;
  try {
    if (!(await canRead(env, by || ''))) return reply({ success: false, error: FOUNDERS_ONLY }, 403);
    const body = await context.request.json().catch(() => null);
    switch (body?.action) {
      case 'import': {
        const checked = checkImport(body);
        if (!checked.ok) return reply({ success: false, error: checked.error || checked.errors.slice(0, 5).join('; ') }, 400);
        return reply({ success: true, ...(await importRows(env.DB, checked.rows, { by })) });
      }
      case 'plan':
        return reply({ success: true, ...(await planAll(env)) });
      case 'checks': {
        const { first } = await pastJobsStatus(env.DB);
        const [quickbooks, workflows, firstJob] = await Promise.all([readQuickBooks(env.JOBTREAD_GRANT_KEY), readWorkflows(env.JOBTREAD_GRANT_KEY), readFirstCheck(env.JOBTREAD_GRANT_KEY, first)]);
        return reply({ success: true, quickbooks, workflows, firstJob });
      }
      case 'answer': {
        const r = await answerRow(env.DB, body, { by });
        return r.ok ? reply({ success: true }) : reply({ success: false, error: r.error }, 400);
      }
      case 'first': {
        const r = await makeFirst(env, { by });
        return r.ok ? reply({ success: true, made: r.made }) : reply({ success: false, error: r.error, key: r.key || null }, 409);
      }
      case 'photos': {
        // Photos onto the past jobs: 'first' (the first job's alone), 'all', or 'off' (./_past-photos.js)
        const r = await setPhotosScope(env.DB, body.scope, { by });
        return r.ok ? reply({ success: true, photos: await photosStatus(env.DB) }) : reply({ success: false, error: r.error }, 409);
      }
      case 'photo-notices':
        return reply({ success: true, notices: await uploadNotices(env.JOBTREAD_GRANT_KEY) });
      case 'photo-check': {
        const r = await checkInJobTread(env.DB, env.JOBTREAD_GRANT_KEY);
        return r.error ? reply({ success: false, error: r.error }, 500) : reply({ success: true, check: r });
      }
      case 'papers-import':
        return reply({ success: true, imported: await importPapers(env), papers: await papersStatus(env.DB) });
      case 'papers': {
        const r = await setPapersScope(env.DB, body.scope, { by });
        return r.ok ? reply({ success: true, papers: await papersStatus(env.DB) }) : reply({ success: false, error: r.error }, 409);
      }
      case 'papers-answer': {
        const r = await answerFolder(env.DB, body, { by });
        return r.ok ? reply({ success: true, papers: await papersStatus(env.DB) }) : reply({ success: false, error: r.error }, 400);
      }
      case 'papers-check': {
        const r = await checkPapersInJobTread(env.DB, env.JOBTREAD_GRANT_KEY);
        return r.error ? reply({ success: false, error: r.error }, 500) : reply({ success: true, check: r });
      }
      case 'rest': {
        const r = await queueRest(env, { by });
        return r.ok ? reply({ success: true, queued: r.queued, summary: r.summary }) : reply({ success: false, error: r.error }, 409);
      }
      default:
        return reply({ success: false, error: 'Which action?' }, 400);
    }
  } catch (err) {
    return reply({ success: false, error: err.message }, err.status || 500);
  }
}
