/**
 * live-give.ts — behaviour for LiveGive.astro (give without leaving the reveal)
 * ============================================================================
 * Opens the Zeffy form beside or under the video during the watch party.
 * Not a modal: the video's controls stay usable, so there is no focus trap;
 * focus moves into the panel on open and back where it came from on close,
 * and Escape closes it. The form stays loaded after closing, so someone who
 * closes it halfway through doesn't lose what they typed.
 */
import type { LiveClient } from './live-client';
import type { Stage } from './live-stage';
import { PHONE } from './live-media';

interface Options {
  client: LiveClient;
  stage: Stage;
}

export function createGive(root: HTMLElement, opts: Options) {
  const frame = root.querySelector<HTMLIFrameElement>('iframe');
  const close = root.querySelector<HTMLButtonElement>('[data-give-close]');
  const phones = matchMedia(PHONE);
  let previous: HTMLElement | null = null;
  let isOpen = false;
  // The form shows once it has loaded (until then the sheet says it's coming: LiveGive.astro)
  frame?.addEventListener('load', () => { if (frame.getAttribute('src')) root.setAttribute('data-ready', ''); });

  // On a computer it opens down the left side, never over the video: as wide as the room left of the video's frame
  // allows (the Theater layout has the video further left than the two columns did), as the design viewer does
  const fit = () => {
    if (phones.matches) { root.style.removeProperty('--give-max'); return; }
    const left = document.querySelector<HTMLElement>('[data-stage] .stage__picture')?.getBoundingClientRect().left ?? 0;
    if (left > 0) root.style.setProperty('--give-max', `${Math.max(340, Math.floor(left - 36))}px`);
  };
  let wasPhone = phones.matches;
  const onResize = () => {
    if (!isOpen) return;
    fit();
    if (phones.matches !== wasPhone) { wasPhone = phones.matches; setInert(true); }
    opts.stage.pin(phones.matches);
  };
  addEventListener('resize', onResize);

  // On mobile, inert everything outside the bottom sheet and the pinned video stage (mirroring live-design.ts)
  // so header, footer, hero text, design rail, and background dialogs cannot be reached or opened behind the sheet
  let inerted: HTMLElement[] = [];
  const setInert = (on: boolean) => {
    for (const el of inerted) el.inert = false;
    inerted = [];
    if (!on || !phones.matches) return;
    const kept = [root, document.querySelector('[data-stage]')].filter((e): e is Element => !!e);
    const onPath = new Set<Element>();
    for (const k of kept) for (let e: Element | null = k; e && e !== document.body; e = e.parentElement) onPath.add(e);
    for (const e of onPath) {
      for (const sib of e.parentElement ? [...e.parentElement.children] : []) {
        if (onPath.has(sib) || !(sib instanceof HTMLElement) || sib.inert || sib.tagName === 'SCRIPT' || sib.tagName === 'STYLE') continue;
        sib.inert = true;
        inerted.push(sib);
      }
    }
  };

  function open(where: string) {
    if (!frame) return;
    fit();
    if (!frame.getAttribute('src')) frame.src = root.dataset.src || '';
    previous = document.activeElement as HTMLElement | null;
    root.hidden = false;
    isOpen = true;
    wasPhone = phones.matches;
    setInert(true);
    // On a phone the sheet covers the video, so the video moves to a small player above it (held sideways, beside it)
    if (phones.matches) opts.stage.pin(true);
    close?.focus({ preventScroll: true });
    opts.client.beacon('click_donate', { where, how: 'panel' });
  }
  function hide() {
    if (!isOpen) return;
    root.hidden = true;
    isOpen = false;
    setInert(false);
    opts.stage.pin(false);
    previous?.focus({ preventScroll: true });
    previous = null;
  }
  close?.addEventListener('click', hide);
  const onKey = (e: KeyboardEvent) => { if (isOpen && e.key === 'Escape') hide(); };
  document.addEventListener('keydown', onKey);

  return {
    open,
    close: hide,
    get isOpen() { return isOpen; },
    destroy() {
      document.removeEventListener('keydown', onKey);
      removeEventListener('resize', onResize);
      setInert(false);
      opts.stage.pin(false);
    },
  };
}
