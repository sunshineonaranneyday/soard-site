/**
 * Admin → Service Requests (#requests, #requests/<id>)
 * ===========================================================================
 * A place for SOARD staff to request changes, fixes, or new features for the
 * website. A Herdr Deck watcher on Peter's Mac polls /api/service-requests-agent,
 * starts a Gemini 4 Neon session on its own branch, and holds completed work for
 * human review on Herdr Deck before opening a GitHub PR.
 *
 * Server: /api/service-requests-admin (functions/api/service-requests-admin.js,
 * _service-requests.js).
 */

import { h, htm, useState, useEffect, useMemo, useRef, useCallback } from './vendor.js';
import { ask } from './ask.js';
import { useDialog } from './dialog.js';

const html = htm.bind(h);
const API = '/api/service-requests-admin';

const STATUS_META = {
  submitted: { label: 'Waiting to start', tone: 'neutral', step: 0 },
  in_progress: { label: 'Working', tone: 'info', step: 1 },
  ready_for_review: { label: 'Ready for review', tone: 'warn', step: 2 },
  pr_opened: { label: 'PR opened', tone: 'ready', step: 3 },
  shipped: { label: 'Live', tone: 'on', step: 4 },
  cancelled: { label: 'Closed', tone: 'muted', step: -1 },
};

const STEPS = [
  'Submitted',
  'Working',
  'Human review',
  'PR opened',
  'Live',
];

const FILTERS = [
  ['open', 'Open'],
  ['ready_for_review', 'Ready for review'],
  ['in_progress', 'Working'],
  ['submitted', 'Waiting'],
  ['pr_opened', 'PR opened'],
  ['shipped', 'Live'],
  ['cancelled', 'Closed'],
  ['all', 'All'],
];

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const day = (iso) => (iso ? new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '');
const when = (iso) => {
  if (!iso) return '';
  const diffMs = Date.now() - Date.parse(iso);
  if (!Number.isFinite(diffMs)) return '';
  const secs = Math.max(0, Math.round(diffMs / 1000));
  if (secs < 45) return 'just now';
  const mins = Math.round(secs / 60);
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs} hr ago`;
  return day(iso);
};
const who = (by) => {
  if (!by) return 'Staff';
  if (by === 'agent') return 'Agent';
  if (!String(by).includes('@')) return String(by);
  return String(by)
    .split('@')[0]
    .split(/[._+-]+/)
    .filter(Boolean)
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join(' ');
};

const hashId = () => {
  const m = String(location.hash || '').match(/^#requests\/(\d+)\b/);
  return m ? Number(m[1]) : null;
};
const isSafePagePath = (p) => typeof p === 'string' && p.startsWith('/') && !p.startsWith('//') && !p.startsWith('/\\');
const isSafePrUrl = (u) => typeof u === 'string' && /^https:\/\/github\.com\/sunshineonaranneyday\/soard-site\/pull\/\d+$/i.test(u);

const STYLES = `
  .sr-root { display: grid; gap: 1rem; }
  .sr-root > .card { margin-bottom: 0; }
  .sr-head { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 0.75rem 1rem; }
  .sr-head h2 { margin: 0; font-size: var(--fs-xl, 1.35rem); }
  .sr-sub { margin: 0.25rem 0 0; color: var(--color-text-secondary); font-size: var(--fs-sm); max-width: 58ch; line-height: 1.5; }
  .sr-head-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; }
  .sr-watcher {
    display: inline-flex; align-items: center; gap: 0.45rem;
    padding: 0.35rem 0.7rem; border-radius: 999px; border: 1px solid var(--color-border);
    background: var(--color-bg-card); color: var(--color-text-secondary);
    font-size: var(--fs-xs); font-weight: 600; cursor: pointer; min-height: 34px;
  }
  .sr-watcher:hover { border-color: var(--color-text-muted); color: var(--color-text); }
  .sr-watcher:focus-visible { outline: none; box-shadow: var(--focus-ring-strong); }
  .sr-dot { width: 8px; height: 8px; border-radius: 50%; flex: none; background: var(--tone-warn-dot, #d97706); }
  .sr-dot--on { background: var(--tone-success-dot, #16a34a); }
  .sr-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 0.6rem 0.75rem; }
  .sr-bar .search-bar { flex: 1 1 16rem; max-width: 22rem; }
  .sr-filters { display: flex; flex-wrap: wrap; gap: 0.35rem; }
  .sr-filter {
    border: 1px solid var(--color-border); background: var(--color-bg-card); border-radius: 999px;
    padding: 0.3rem 0.75rem; font-size: var(--fs-xs); font-weight: 600;
    color: var(--color-text-secondary); cursor: pointer; min-height: 32px;
  }
  .sr-filter[aria-pressed="true"] { background: var(--color-text); border-color: var(--color-text); color: var(--color-bg-card); }
  .sr-filter:focus-visible, .sr-row:focus-visible { outline: none; box-shadow: var(--focus-ring-strong); }
  .sr-filter span { margin-left: 0.35rem; opacity: 0.75; font-variant-numeric: tabular-nums; }
  .sr-chip {
    display: inline-flex; align-items: center; gap: 0.3rem; min-height: 22px;
    padding: 0.1rem 0.55rem; border-radius: 999px; font-size: var(--fs-2xs); font-weight: 600;
    line-height: 1.35; white-space: nowrap; background: var(--tone-neutral-bg); color: var(--tone-neutral-fg);
  }
  .sr-chip--on { background: var(--tone-success-bg); color: var(--tone-success-fg); }
  .sr-chip--info { background: var(--tone-info-bg); color: var(--tone-info-fg); }
  .sr-chip--ready { background: var(--tone-info-bg); color: var(--tone-info-fg); box-shadow: inset 0 0 0 1px var(--tone-info-line, rgba(0,0,0,0.08)); }
  .sr-chip--warn { background: var(--tone-warn-bg); color: var(--tone-warn-fg); box-shadow: inset 0 0 0 1px var(--tone-warn-line); }
  .sr-chip--urgent { background: var(--tone-danger-bg, #fee2e2); color: var(--tone-danger-fg, #b91c1c); }
  .sr-chip--muted { color: var(--color-text-muted); }
  .sr-list { display: grid; }
  .sr-row {
    display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 0.35rem 1rem; align-items: center;
    padding: 0.85rem 1rem; border-bottom: 1px solid var(--color-border);
    cursor: pointer; text-align: left; background: none; border-left: 0; border-right: 0; border-top: 0; width: 100%;
    color: inherit; font: inherit;
  }
  .sr-row:last-child { border-bottom: 0; }
  .sr-row:hover { background: var(--color-bg-hover); }
  .sr-row-title { display: flex; flex-wrap: wrap; align-items: center; gap: 0.45rem; font-weight: 700; font-size: var(--fs-sm); }
  .sr-id { font-variant-numeric: tabular-nums; color: var(--color-text-muted); font-weight: 600; }
  .sr-row-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 0.35rem 0.7rem; margin-top: 0.25rem; font-size: var(--fs-xs); color: var(--color-text-secondary); }
  .sr-row-right { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 0.4rem; }
  .sr-path {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: var(--fs-2xs);
    background: var(--color-bg-secondary); padding: 0.1rem 0.4rem; border-radius: 5px; color: var(--color-text-secondary);
  }
  .sr-empty { padding: 2.5rem 1rem; text-align: center; color: var(--color-text-secondary); }
  .sr-empty h3 { margin: 0 0 0.35rem; color: var(--color-text); font-size: var(--fs-md); }
  .sr-empty p { margin: 0 auto 1rem; max-width: 44ch; font-size: var(--fs-sm); line-height: 1.5; }
  .sr-back {
    display: inline-flex; align-items: center; gap: 0.35rem; color: var(--color-text-secondary);
    font-size: var(--fs-sm); font-weight: 600; background: none; border: 0; padding: 0; cursor: pointer;
  }
  .sr-back:hover { color: var(--color-text); }
  .sr-steps {
    display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 0.4rem;
    margin-top: 0.9rem; padding-top: 0.9rem; border-top: 1px solid var(--color-border);
  }
  .sr-step {
    display: flex; align-items: center; gap: 0.4rem; font-size: var(--fs-xs);
    color: var(--color-text-muted); font-weight: 500;
  }
  .sr-step-dot {
    width: 18px; height: 18px; border-radius: 50%; flex: none; display: grid; place-items: center;
    font-size: 11px; font-weight: 700; border: 1.5px solid var(--color-border); background: var(--color-bg-card);
  }
  .sr-step.is-done { color: var(--color-text); }
  .sr-step.is-done .sr-step-dot { background: var(--tone-success-bg); border-color: var(--tone-success-dot, #16a34a); color: var(--tone-success-fg); }
  .sr-step.is-now { color: var(--color-text); font-weight: 700; }
  .sr-step.is-now .sr-step-dot { background: var(--color-primary); border-color: var(--color-text); color: #1A1B1F; }
  .sr-banner {
    display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.6rem;
    padding: 0.85rem 1rem; border-radius: var(--radius-md);
    background: var(--tone-warn-bg); color: var(--tone-warn-fg); border: 1px solid var(--tone-warn-line);
    font-size: var(--fs-sm); line-height: 1.45;
  }
  .sr-banner--muted {
    background: var(--color-bg-secondary); color: var(--color-text-secondary); border-color: var(--color-border);
  }
  .sr-detail-grid { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 1fr); gap: 1rem; align-items: start; }
  .sr-body { white-space: pre-wrap; line-height: 1.6; font-size: var(--fs-sm); margin: 0.5rem 0 0; overflow-wrap: anywhere; }
  .sr-kv { display: grid; gap: 0.55rem; margin: 0.6rem 0 0; font-size: var(--fs-sm); }
  .sr-kv dt { font-size: var(--fs-2xs); font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: var(--color-text-muted); }
  .sr-kv dd { margin: 0.15rem 0 0; overflow-wrap: anywhere; }
  .sr-notes { display: grid; gap: 0.65rem; margin-top: 0.75rem; }
  .sr-note { padding: 0.7rem 0.85rem; border-radius: var(--radius-md); background: var(--color-bg-secondary); font-size: var(--fs-sm); }
  .sr-note--agent { background: var(--tone-info-bg); }
  .sr-note--system { background: transparent; border: 1px dashed var(--color-border); font-size: var(--fs-xs); color: var(--color-text-secondary); }
  .sr-note-head { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; font-size: var(--fs-xs); color: var(--color-text-muted); margin-bottom: 0.25rem; }
  .sr-note-head strong { color: var(--color-text); }
  .sr-note-body { white-space: pre-wrap; line-height: 1.5; overflow-wrap: anywhere; }
  .sr-form { display: grid; gap: 0.85rem; }
  .sr-field { display: grid; gap: 0.3rem; }
  .sr-field label { font-size: var(--fs-xs); font-weight: 700; color: var(--color-text); }
  .sr-field small { font-size: var(--fs-xs); color: var(--color-text-muted); }
  .sr-field input, .sr-field textarea, .sr-field select {
    width: 100%; padding: 0.55rem 0.7rem; border: 1px solid var(--color-border); border-radius: var(--radius-md);
    background: var(--color-bg-card); color: var(--color-text); font: inherit; font-size: var(--fs-sm);
  }
  .sr-field textarea { min-height: 120px; resize: vertical; line-height: 1.5; }
  .sr-two { display: grid; grid-template-columns: minmax(0, 1fr) 160px; gap: 0.75rem; }
  .sr-code {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: var(--fs-xs);
    padding: 0.7rem 0.8rem; border-radius: var(--radius-md); background: var(--color-bg-secondary);
    border: 1px solid var(--color-border); overflow-x: auto; word-break: break-all; line-height: 1.5;
  }
  @media (max-width: 860px) {
    .sr-detail-grid { grid-template-columns: minmax(0, 1fr); }
    .sr-steps { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .sr-two { grid-template-columns: minmax(0, 1fr); }
    .sr-row { grid-template-columns: minmax(0, 1fr); }
    .sr-row-right { justify-content: flex-start; }
  }
`;

if (typeof document !== 'undefined' && !document.getElementById('sr-area-css')) {
  const s = document.createElement('style');
  s.id = 'sr-area-css';
  s.textContent = STYLES;
  document.head.appendChild(s);
}

async function apiGet(qs) {
  const res = await fetch(`${API}?${qs}`, { cache: 'no-store' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) throw new Error(data.error || `Server answered ${res.status}`);
  return data;
}

async function apiPost(body) {
  const res = await fetch(API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) throw new Error(data.error || `Server answered ${res.status}`);
  return data;
}

function StatusChip({ status }) {
  const meta = STATUS_META[status] || STATUS_META.submitted;
  return html`<span class=${`sr-chip sr-chip--${meta.tone}`}>${meta.label}</span>`;
}

function RequestFormDialog({ initial = null, onClose, onSaved, addToast }) {
  const editing = Boolean(initial?.id);
  const [title, setTitle] = useState(initial?.title || '');
  const [pageUrl, setPageUrl] = useState(initial?.pageUrl || '');
  const [priority, setPriority] = useState(initial?.priority === 'urgent' ? 'urgent' : 'normal');
  const [details, setDetails] = useState(initial?.details || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const dialogRef = useRef(null);
  const titleRef = useRef(null);
  useDialog(dialogRef, onClose, busy);

  useEffect(() => { titleRef.current?.focus(); }, []);

  const submit = async (e) => {
    e?.preventDefault?.();
    if (busy) return;
    setError('');
    if (title.trim().length < 3) { setError('Add a short title (at least 3 characters).'); return; }
    if (details.trim().length < 5) { setError('Describe what you want changed or added.'); return; }
    setBusy(true);
    try {
      const payload = editing
        ? {
            action: 'edit',
            id: initial.id,
            title: title.trim(),
            details: details.trim(),
            pageUrl: pageUrl.trim(),
            priority,
          }
        : {
            action: 'create',
            title: title.trim(),
            details: details.trim(),
            pageUrl: pageUrl.trim() || undefined,
            priority,
          };
      const res = await apiPost(payload);
      window.dispatchEvent(new CustomEvent('soard-sr-changed', { detail: Number.isFinite(res.counts?.open) ? { value: res.counts.open } : undefined }));
      addToast?.(editing ? `Service Request #${res.request.id} updated` : `Service Request #${res.request.id} submitted`, 'success');
      onSaved(res);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  const onKeySubmit = (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      submit();
    }
  };

  return html`<div class="modal-overlay kd-overlay" onClick=${(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
    <div class="modal kd-dialog" role="dialog" aria-modal="true" aria-labelledby="sr-new-title" tabindex="-1" ref=${dialogRef}>
      <div class="kd-dialog__head">
        <div class="kd-dialog__titles">
          <h2 id="sr-new-title">${editing ? `Edit Service Request #${initial.id}` : 'New Service Request'}</h2>
          <p class="kd-dialog__sub">${editing
            ? 'Update the request details before a session picks it up.'
            : 'An agent picks this up on a branch and holds it for human review before opening a PR.'}</p>
        </div>
        <button type="button" class="kd-x" aria-label="Close" disabled=${busy} onClick=${onClose}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg></button>
      </div>
      <form onSubmit=${submit}>
        <div class="kd-dialog__body sr-form">
          ${error ? html`<div class="alert alert-error" role="alert">${error}</div>` : null}
          <div class="sr-field">
            <label for="sr-title">Short title</label>
            <input id="sr-title" ref=${titleRef} type="text" required maxLength=${200} value=${title}
              placeholder="e.g. Add sponsor banner to the Gala page"
              onInput=${(e) => setTitle(e.target.value)} />
          </div>
          <div class="sr-two">
            <div class="sr-field">
              <label for="sr-page">Page link or path (optional)</label>
              <input id="sr-page" type="text" maxLength=${300} value=${pageUrl}
                placeholder="/events/gala/ or https://sunshineonaranneyday.com/..."
                onInput=${(e) => setPageUrl(e.target.value)} />
              <small>Start with / or paste a sunshineonaranneyday.com link.</small>
            </div>
            <div class="sr-field">
              <label for="sr-priority">Priority</label>
              <select id="sr-priority" value=${priority} onChange=${(e) => setPriority(e.target.value)}>
                <option value="normal">Normal</option>
                <option value="urgent">Urgent</option>
              </select>
            </div>
          </div>
          <div class="sr-field">
            <label for="sr-details">What needs to change?</label>
            <textarea id="sr-details" required maxLength=${10000} value=${details}
              placeholder="Explain what should change, any exact wording or links to use, and how you will know it looks right."
              onInput=${(e) => setDetails(e.target.value)}
              onKeyDown=${onKeySubmit} />
          </div>
        </div>
        <footer class="kd-dialog__foot">
          <button type="button" class="btn btn-ghost" disabled=${busy} onClick=${onClose}>Cancel</button>
          <button type="submit" class="btn btn-primary" disabled=${busy}>${busy ? (editing ? 'Saving…' : 'Submitting…') : (editing ? 'Save changes' : 'Submit request')}</button>
        </footer>
      </form>
    </div>
  </div>`;
}

function WatcherSetupDialog({ watcher, onClose, onConfigured, addToast }) {
  const [setup, setSetup] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const dialogRef = useRef(null);
  useDialog(dialogRef, onClose, busy);

  const loadKey = async (rotate = false) => {
    if (rotate) {
      const ok = await ask({
        title: 'Rotate watcher key?',
        text: 'The current key stops working right away. Run the new Keychain command on your Mac to reconnect the watcher.',
        yes: 'Rotate key',
        danger: true,
      });
      if (!ok) return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await apiPost({ action: 'setup-key', rotate });
      setSetup(res);
      onConfigured?.();
      if (rotate) addToast?.('Watcher key rotated', 'success');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const copyCmd = async () => {
    if (!setup?.command) return;
    try {
      await navigator.clipboard.writeText(setup.command);
      addToast?.('Keychain command copied', 'success');
    } catch {
      addToast?.('Copy failed: select and copy the command manually', 'error');
    }
  };

  return html`<div class="modal-overlay kd-overlay" onClick=${(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
    <div class="modal kd-dialog" role="dialog" aria-modal="true" aria-labelledby="sr-setup-title" tabindex="-1" ref=${dialogRef}>
      <div class="kd-dialog__head">
        <div class="kd-dialog__titles">
          <h2 id="sr-setup-title">Herdr Deck watcher setup</h2>
          <p class="kd-dialog__sub">
            ${watcher?.connected
              ? `Connected: last checked ${when(watcher.lastPollAt)}.`
              : watcher?.lastPollAt
                ? `Last checked ${when(watcher.lastPollAt)}.`
                : 'Not connected yet.'}
          </p>
        </div>
        <button type="button" class="kd-x" aria-label="Close" disabled=${busy} onClick=${onClose}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg></button>
      </div>
      <div class="kd-dialog__body sr-form">
        ${error ? html`<div class="alert alert-error" role="alert">${error}</div>` : null}
        <p style="margin:0;font-size:var(--fs-sm);line-height:1.5;color:var(--color-text-secondary)">
          The watcher runs on your Mac via Herdr Deck (<code>deck sr poll</code>). It reads the secret key from macOS Keychain, never from a file in git.
        </p>
        ${setup
          ? html`
              <div class="sr-field">
                <label>1. Save the key to macOS Keychain (run once in Terminal)</label>
                <div class="sr-code">${setup.command}</div>
                <div style="display:flex;gap:0.5rem;flex-wrap:wrap;margin-top:0.35rem">
                  <button type="button" class="btn btn-primary btn-sm" onClick=${copyCmd}>Copy command</button>
                  ${setup.source === 'd1'
                    ? html`<button type="button" class="btn btn-ghost btn-sm" disabled=${busy} onClick=${() => loadKey(true)}>Rotate key</button>`
                    : null}
                </div>
              </div>
              <div class="sr-field">
                <label>2. Turn on the watcher and check its status</label>
                <div class="sr-code">deck sr on && deck sr status</div>
                <small>Checks for new requests every 60 seconds and launches Gemini 4 Neon in Herdr. If <code>deck sr</code> is not installed yet, run <code>cd ~/Developer/personal/herdr-deck && ./install.sh</code> first.</small>
              </div>`
          : html`
              <div>
                <button type="button" class="btn btn-primary" disabled=${busy} onClick=${() => loadKey(false)}>
                  ${busy ? 'Loading key…' : 'Show Keychain setup command'}
                </button>
              </div>`}
      </div>
      <footer class="kd-dialog__foot">
        <button type="button" class="btn btn-ghost" onClick=${onClose}>Done</button>
      </footer>
    </div>
  </div>`;
}

function RequestDetail({ id, watcher, onOpenSetup, onBack, addToast, onChanged }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [comment, setComment] = useState('');
  const [posting, setPosting] = useState(false);
  const [mutating, setMutating] = useState(false);
  const [editing, setEditing] = useState(false);

  const load = useCallback(async ({ silent = false } = {}) => {
    if (!silent) { setLoading(true); setError(''); }
    try {
      const res = await apiGet(`id=${encodeURIComponent(id)}`);
      setData(res);
      setError('');
    } catch (err) {
      if (!silent) setError(err.message);
    } finally {
      if (!silent) setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    load();
    const timer = setInterval(() => { if (!document.hidden) load({ silent: true }); }, 30000);
    return () => clearInterval(timer);
  }, [load]);

  const sendComment = async (e) => {
    e.preventDefault();
    if (!comment.trim()) return;
    setPosting(true);
    try {
      const res = await apiPost({ action: 'comment', id, body: comment.trim() });
      setData({ request: res.request, notes: res.notes });
      setComment('');
      addToast?.('Note added', 'success');
      onChanged?.();
    } catch (err) {
      addToast?.(err.message, 'error');
    } finally {
      setPosting(false);
    }
  };

  const doCancel = async () => {
    if (mutating) return;
    const ok = await ask({
      title: `Close Service Request #${id}?`,
      text: 'This stops the request from being picked up. You can reopen it later if needed.',
      yes: 'Close request',
      danger: true,
    });
    if (!ok) return;
    setMutating(true);
    try {
      const res = await apiPost({ action: 'cancel', id });
      setData({ request: res.request, notes: res.notes });
      window.dispatchEvent(new CustomEvent('soard-sr-changed', { detail: Number.isFinite(res.counts?.open) ? { value: res.counts.open } : undefined }));
      addToast?.(`Request #${id} closed`, 'success');
      onChanged?.();
    } catch (err) {
      addToast?.(err.message, 'error');
    } finally {
      setMutating(false);
    }
  };

  const doReopen = async () => {
    if (mutating) return;
    setMutating(true);
    try {
      const res = await apiPost({ action: 'reopen', id });
      setData({ request: res.request, notes: res.notes });
      window.dispatchEvent(new CustomEvent('soard-sr-changed', { detail: Number.isFinite(res.counts?.open) ? { value: res.counts.open } : undefined }));
      addToast?.(`Request #${id} reopened`, 'success');
      onChanged?.();
    } catch (err) {
      addToast?.(err.message, 'error');
    } finally {
      setMutating(false);
    }
  };

  if (loading && !data) {
    return html`<div class="sr-root"><div class="card" style="text-align:center;padding:2rem"><span class="spinner" /></div></div>`;
  }
  if (error || !data?.request) {
    return html`<div class="sr-root">
      <div><button type="button" class="sr-back" onClick=${onBack}>← All Service Requests</button></div>
      <div class="card sr-empty" role="alert">
        <h3>Could not open request #${id}</h3>
        <p>${error || 'That request is not on the list.'}</p>
        <button type="button" class="btn btn-ghost btn-sm" onClick=${() => load()}>Try again</button>
      </div>
    </div>`;
  }

  const req = data.request;
  const notes = data.notes || [];
  const meta = STATUS_META[req.status] || STATUS_META.submitted;

  return html`<div class="sr-root">
    <div><button type="button" class="sr-back" onClick=${onBack}>← All Service Requests</button></div>

    <div class="card">
      <div class="sr-head">
        <div>
          <div style="display:flex;flex-wrap:wrap;align-items:center;gap:0.45rem;margin-bottom:0.25rem">
            <span class="sr-id">#${req.id}</span>
            <${StatusChip} status=${req.status} />
            ${req.priority === 'urgent' ? html`<span class="sr-chip sr-chip--urgent">Urgent</span>` : null}
          </div>
          <h2>${req.title}</h2>
          <p class="sr-sub">Submitted by ${req.submittedName || who(req.submittedBy)} · ${when(req.createdAt)}</p>
        </div>
        <div class="sr-head-actions">
          ${isSafePrUrl(req.prUrl)
            ? html`<a class="btn btn-primary btn-sm" href=${req.prUrl} target="_blank" rel="noopener">Open PR #${req.prNumber || ''}</a>`
            : null}
          ${req.status === 'submitted'
            ? html`<button type="button" class="btn btn-ghost btn-sm" disabled=${mutating} onClick=${() => setEditing(true)}>Edit</button>`
            : null}
          ${req.status === 'cancelled'
            ? html`<button type="button" class="btn btn-ghost btn-sm" disabled=${mutating} onClick=${doReopen}>${mutating ? 'Reopening…' : 'Reopen'}</button>`
            : req.status !== 'shipped'
              ? html`<button type="button" class="btn btn-ghost btn-sm" disabled=${mutating} onClick=${doCancel}>${mutating ? 'Closing…' : 'Close request'}</button>`
              : null}
        </div>
      </div>

      ${req.status !== 'cancelled'
        ? html`<div class="sr-steps" aria-label="Request progress">
            ${STEPS.map((label, idx) => {
              const done = req.status === 'shipped' ? true : meta.step > idx;
              const now = req.status !== 'shipped' && meta.step === idx;
              return html`<div key=${label} class=${`sr-step ${done ? 'is-done' : ''} ${now ? 'is-now' : ''}`}>
                <span class="sr-step-dot" aria-hidden="true">${done ? '✓' : idx + 1}</span>
                <span>${label}</span>
              </div>`;
            })}
          </div>`
        : null}
    </div>

    ${req.status === 'submitted' && watcher && !watcher.connected
      ? html`<div class="sr-banner sr-banner--muted" role="status">
          <div><strong>Waiting for the Mac watcher:</strong> ${watcher.lastPollAt
            ? `The Herdr Deck watcher last checked ${when(watcher.lastPollAt)}. It will pick this up once it is running.`
            : 'The Herdr Deck watcher is not connected yet. Connect it to pick up queued requests automatically.'}</div>
          ${onOpenSetup ? html`<button type="button" class="btn btn-ghost btn-sm" onClick=${onOpenSetup}>Watcher setup</button>` : null}
        </div>`
      : null}

    ${req.status === 'ready_for_review'
      ? html`<div class="sr-banner" role="status">
          <div><strong>Waiting for human review:</strong> The coding session finished its work on branch <code>${req.branch || 'its branch'}</code> and is waiting for approval on Peter's Herdr Deck before opening a PR.</div>
        </div>`
      : null}

    <div class="sr-detail-grid">
      <div class="card">
        <h3 style="margin:0;font-size:var(--fs-md)">Request details</h3>
        <p class="sr-body">${req.details}</p>

        ${req.summary
          ? html`<div style="margin-top:1.15rem;padding-top:1rem;border-top:1px solid var(--color-border)">
              <h3 style="margin:0;font-size:var(--fs-md)">What the session changed</h3>
              <p class="sr-body">${req.summary}</p>
            </div>`
          : null}

        ${req.checks
          ? html`<div style="margin-top:0.85rem">
              <div style="font-size:var(--fs-xs);font-weight:700;color:var(--color-text-muted);text-transform:uppercase;letter-spacing:0.05em">Checks run</div>
              <p class="sr-body" style="font-size:var(--fs-xs);color:var(--color-text-secondary)">${req.checks}</p>
            </div>`
          : null}

        <div style="margin-top:1.25rem;padding-top:1rem;border-top:1px solid var(--color-border)">
          <h3 style="margin:0;font-size:var(--fs-md)">Notes and activity (${notes.length})</h3>
          ${notes.length
            ? html`<div class="sr-notes">
                ${notes.map((n) => html`<div key=${n.id} class=${`sr-note sr-note--${n.authorKind}`}>
                  <div class="sr-note-head">
                    <strong>${n.authorKind === 'agent' ? 'Agent session' : n.authorKind === 'system' ? 'Status update' : who(n.author)}</strong>
                    <span>${when(n.createdAt)}</span>
                  </div>
                  <div class="sr-note-body">${n.body}</div>
                </div>`)}
              </div>`
            : html`<p style="color:var(--color-text-muted);font-size:var(--fs-sm);margin:0.5rem 0 0">No notes yet.</p>`}

          <form onSubmit=${sendComment} style="margin-top:0.85rem;display:grid;gap:0.5rem">
            <label for="sr-note-input" class="sr-only">Add a note</label>
            <textarea id="sr-note-input" rows="3" value=${comment} maxLength=${4000}
              placeholder="Add extra context or a follow-up note…"
              style="width:100%;padding:0.55rem 0.7rem;border:1px solid var(--color-border);border-radius:var(--radius-md);font:inherit;font-size:var(--fs-sm);background:var(--color-bg-card);color:var(--color-text)"
              onInput=${(e) => setComment(e.target.value)}
              onKeyDown=${(e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && comment.trim() && !posting) sendComment(e); }} />
            <div style="display:flex;justify-content:flex-end">
              <button type="submit" class="btn btn-primary btn-sm" disabled=${posting || !comment.trim()}>${posting ? 'Posting…' : 'Add note'}</button>
            </div>
          </form>
        </div>
      </div>

      <div class="card">
        <h3 style="margin:0;font-size:var(--fs-md)">Session info</h3>
        <dl class="sr-kv">
          <div>
            <dt>Page or area</dt>
            <dd>${isSafePagePath(req.pageUrl)
              ? html`<a href=${req.pageUrl} target="_blank" rel="noopener" class="sr-path">${req.pageUrl}</a>`
              : req.pageUrl
                ? html`<span class="sr-path">${req.pageUrl}</span>`
                : html`<span style="color:var(--color-text-muted)">Not specified</span>`}</dd>
          </div>
          <div>
            <dt>Submitted by</dt>
            <dd>${req.submittedName || who(req.submittedBy)} <small style="color:var(--color-text-muted)">(${req.submittedBy})</small></dd>
          </div>
          <div>
            <dt>Branch</dt>
            <dd>${req.branch ? html`<span class="sr-path">${req.branch}</span>` : html`<span style="color:var(--color-text-muted)">Not picked up yet</span>`}</dd>
          </div>
          <div>
            <dt>Agent</dt>
            <dd>${req.sessionAgent || html`<span style="color:var(--color-text-muted)">Gemini 4 Neon</span>`}</dd>
          </div>
          ${req.deckAskId
            ? html`<div><dt>Herdr Deck ask</dt><dd>#${req.deckAskId}</dd></div>`
            : null}
          <div>
            <dt>Pull request</dt>
            <dd>${isSafePrUrl(req.prUrl)
              ? html`<a href=${req.prUrl} target="_blank" rel="noopener">PR #${req.prNumber || 'view'}</a>`
              : html`<span style="color:var(--color-text-muted)">Held until human review</span>`}</dd>
          </div>
          <div>
            <dt>Last updated</dt>
            <dd>${when(req.updatedAt)} (${day(req.updatedAt)})</dd>
          </div>
        </dl>
      </div>
    </div>

    ${editing
      ? html`<${RequestFormDialog}
          initial=${req}
          addToast=${addToast}
          onClose=${() => setEditing(false)}
          onSaved=${(res) => { setEditing(false); setData({ request: res.request, notes: res.notes }); onChanged?.(); }} />`
      : null}
  </div>`;
}

export function ServiceRequestsArea({ addToast }) {
  const [selectedId, setSelectedId] = useState(hashId);
  const [requests, setRequests] = useState([]);
  const [counts, setCounts] = useState({});
  const [watcher, setWatcher] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('open');
  const [search, setSearch] = useState('');
  const [showNew, setShowNew] = useState(false);
  const [showSetup, setShowSetup] = useState(false);

  const load = useCallback(async ({ silent = false } = {}) => {
    if (!silent) { setLoading(true); setError(''); }
    try {
      const res = await apiGet('list=1');
      setRequests(res.requests || []);
      setCounts(res.counts || {});
      setWatcher(res.watcher || null);
      setError('');
    } catch (err) {
      if (!silent) setError(err.message);
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (selectedId) return undefined;
    const timer = setInterval(() => { if (!document.hidden) load({ silent: true }); }, 30000);
    return () => clearInterval(timer);
  }, [load, selectedId]);

  useEffect(() => {
    const onAddress = () => setSelectedId(hashId());
    const onNav = (e) => {
      if (e.detail === 'requests') {
        setSelectedId(null);
        if (location.hash !== '#requests') history.replaceState(null, '', '#requests');
        load({ silent: true });
      }
    };
    window.addEventListener('popstate', onAddress);
    window.addEventListener('hashchange', onAddress);
    window.addEventListener('soard-nav', onNav);
    return () => {
      window.removeEventListener('popstate', onAddress);
      window.removeEventListener('hashchange', onAddress);
      window.removeEventListener('soard-nav', onNav);
    };
  }, [load]);

  const openDetail = (id) => {
    setSelectedId(id);
    const next = `#requests/${id}`;
    if (location.hash !== next) history.pushState(null, '', next);
    requestAnimationFrame(() => (document.querySelector('.main') || document.scrollingElement)?.scrollTo?.({ top: 0 }));
  };
  const closeDetail = () => {
    setSelectedId(null);
    if (location.hash !== '#requests') history.pushState(null, '', '#requests');
    load({ silent: true });
  };

  const countFor = useCallback((key) => {
    if (key === 'all') {
      if (Number.isFinite(counts.open)) {
        return Number(counts.open) + Number(counts.shipped || 0) + Number(counts.cancelled || 0);
      }
      return requests.length;
    }
    if (key === 'open') return Number(counts.open ?? requests.filter((r) => !['shipped', 'cancelled'].includes(r.status)).length);
    return Number(counts[key] ?? requests.filter((r) => r.status === key).length);
  }, [counts, requests]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return requests.filter((r) => {
      if (filter === 'open' && ['shipped', 'cancelled'].includes(r.status)) return false;
      if (filter !== 'all' && filter !== 'open' && r.status !== filter) return false;
      if (!q) return true;
      const hay = `#${r.id} ${r.title} ${r.details} ${r.pageUrl || ''} ${r.submittedName || ''} ${r.submittedBy || ''} ${r.branch || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [requests, filter, search]);

  if (selectedId) {
    return html`<div>
      <${RequestDetail}
        key=${selectedId}
        id=${selectedId}
        watcher=${watcher}
        onOpenSetup=${() => setShowSetup(true)}
        onBack=${closeDetail}
        addToast=${addToast}
        onChanged=${() => load({ silent: true })} />
      ${showSetup
        ? html`<${WatcherSetupDialog}
            watcher=${watcher}
            addToast=${addToast}
            onConfigured=${() => load({ silent: true })}
            onClose=${() => setShowSetup(false)} />`
        : null}
    </div>`;
  }

  return html`<div class="sr-root">
    <div class="card">
      <div class="sr-head">
        <div>
          <h2>Service Requests</h2>
          <p class="sr-sub">Submit website changes or fixes. A Gemini 4 Neon session picks up new requests on a branch and holds for human review on Herdr Deck before opening a PR.</p>
        </div>
        <div class="sr-head-actions">
          <button type="button" class="sr-watcher" onClick=${() => setShowSetup(true)}
            title="View or configure the Mac watcher connection">
            <span class=${`sr-dot ${watcher?.connected ? 'sr-dot--on' : ''}`} aria-hidden="true" />
            <span>${watcher?.connected
              ? `Watcher live · ${when(watcher.lastPollAt)}`
              : watcher?.lastPollAt
                ? `Watcher idle · ${when(watcher.lastPollAt)}`
                : 'Connect watcher'}</span>
          </button>
          <button type="button" class="btn btn-primary" onClick=${() => setShowNew(true)}>+ New request</button>
        </div>
      </div>

      <div class="sr-bar" style="margin-top:1rem">
        <div class="search-bar">
          <input type="search" value=${search} placeholder="Search requests…" aria-label="Search service requests"
            onInput=${(e) => setSearch(e.target.value)} />
        </div>
        <div class="sr-filters" role="group" aria-label="Filter by status">
          ${FILTERS.map(([key, label]) => {
            const n = countFor(key);
            return html`<button key=${key} type="button" class="sr-filter" aria-pressed=${filter === key}
              onClick=${() => setFilter(key)}>
              ${label}<span>${n}</span>
            </button>`;
          })}
        </div>
      </div>
    </div>

    ${error
      ? html`<div class="card sr-empty" role="alert">
          <h3>Service Requests did not load</h3>
          <p>${error}</p>
          <button type="button" class="btn btn-ghost btn-sm" onClick=${() => load()}>Try again</button>
        </div>`
      : loading && !requests.length
        ? html`<div class="card" style="text-align:center;padding:2rem"><span class="spinner" /></div>`
        : !filtered.length
          ? html`<div class="card sr-empty">
              <h3>${requests.length ? 'No matching requests' : 'No service requests yet'}</h3>
              <p>${requests.length
                ? 'Try switching filters or clearing your search.'
                : 'Submit your first request to have an agent work on a site update and hold it for human review before opening a PR.'}</p>
              ${!requests.length
                ? html`<button type="button" class="btn btn-primary" onClick=${() => setShowNew(true)}>+ New request</button>`
                : html`<button type="button" class="btn btn-ghost btn-sm" onClick=${() => { setFilter('all'); setSearch(''); }}>Show all requests</button>`}
            </div>`
          : html`<div class="card" style="padding:0;overflow:hidden">
              <div class="sr-list">
                ${filtered.map((r) => html`<button key=${r.id} type="button" class="sr-row" onClick=${() => openDetail(r.id)}>
                  <div>
                    <div class="sr-row-title">
                      <span><span class="sr-id">#${r.id}</span> ${r.title}</span>
                      ${r.priority === 'urgent' ? html`<span class="sr-chip sr-chip--urgent">Urgent</span>` : null}
                    </div>
                    <div class="sr-row-meta">
                      <span>${r.submittedName || who(r.submittedBy)} · ${when(r.createdAt)}</span>
                      ${r.pageUrl ? html`<span class="sr-path">${r.pageUrl}</span>` : null}
                      ${r.branch ? html`<span class="sr-path">${r.branch}</span>` : null}
                      ${r.noteCount ? html`<span>${plural(r.noteCount, 'note')}</span>` : null}
                    </div>
                  </div>
                  <div class="sr-row-right">
                    ${r.prNumber ? html`<span class="sr-chip sr-chip--ready">PR #${r.prNumber}</span>` : null}
                    <${StatusChip} status=${r.status} />
                  </div>
                </button>`)}
              </div>
            </div>`}

    ${showNew
      ? html`<${RequestFormDialog}
          addToast=${addToast}
          onClose=${() => setShowNew(false)}
          onSaved=${(res) => { setShowNew(false); load({ silent: true }); openDetail(res.request.id); }} />`
      : null}

    ${showSetup
      ? html`<${WatcherSetupDialog}
          watcher=${watcher}
          addToast=${addToast}
          onConfigured=${() => load({ silent: true })}
          onClose=${() => setShowSetup(false)} />`
      : null}
  </div>`;
}
