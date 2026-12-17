/**
 * live-partners-spotlight.ts — mobile tiered vendor spotlight above the fold (LivePartners.astro)
 * ===============================================================================================
 * On phones (<= 768px), a continuous horizontal marquee slices wide wordmarks in half at both edges
 * and gives Room Sponsors the same tiny weight as every other partner. Instead, when the build has
 * tiered sponsors (#live-sponsors), the above-the-fold band becomes a unified, tier-labeled spotlight
 * card matching Desktop Theater's LiveSponsors visual language:
 *
 *   ● ROOM SPONSORS                         ━━  [ All 20 › ]
 *   ┌───────────────────────────────────────────────────────┐
 *   │              Detwiler Family Foundation               │   (whole, unclipped, 42-46px tall)
 *   └───────────────────────────────────────────────────────┘
 *
 *   - Every Room Sponsor gets its own solo full-width slide with extra dwell time (ROOM_HOLD_MS).
 *   - Partner tiers show 1 wide wordmark full-width or 2 compact/square marks side-by-side, never
 *     clipped at an edge, with the active tier name in the top bar and a filling progress bar.
 *   - Horizontal swipe steps prev/next; tapping anywhere on the card (or "All N ›") opens the
 *     full tiered sponsor bottom sheet below the pinned live video.
 *   - Reduced motion keeps the first slide still (or lets the viewer open the full sheet).
 *
 * Pure slide packing (buildSpotlightSlides) is exported for unit tests.
 */

export interface SpotLogo {
  name: string;
  url: string;
  /** width / height once loaded; 0 when unknown (treated as wide so nothing is ever squished) */
  ratio: number;
}

export interface SpotTier {
  tier: string;
  label: string;
  logos: SpotLogo[];
}

export interface SpotSlide {
  tier: string;
  label: string;
  logos: SpotLogo[];
  dwellMs: number;
}

export const ROOM_HOLD_MS = 5200;
export const PARTNER_HOLD_MS = 4200;
export const MOBILE_WIDE_RATIO = 2.8;

/**
 * Packs tiered logos into crisp mobile spotlight slides:
 * - Room sponsors: 1 per slide, full width, extra dwell time.
 * - Partner tiers: wide wordmarks (>= wideAt or unknown ratio) get a solo full-width slide;
 *   compact/square marks pair 2-up within the same tier (greedy, preserving tier order).
 */
export function buildSpotlightSlides(tiers: readonly SpotTier[], wideAt = MOBILE_WIDE_RATIO): SpotSlide[] {
  const slides: SpotSlide[] = [];
  for (const t of tiers) {
    if (!t.logos.length) continue;
    if (t.tier === 'room') {
      for (const logo of t.logos) {
        slides.push({ tier: t.tier, label: t.label, logos: [logo], dwellMs: ROOM_HOLD_MS });
      }
      continue;
    }
    let pending: SpotLogo | null = null;
    for (const logo of t.logos) {
      const wide = !logo.ratio || logo.ratio >= wideAt;
      if (wide) {
        slides.push({ tier: t.tier, label: t.label, logos: [logo], dwellMs: PARTNER_HOLD_MS });
      } else if (pending) {
        slides.push({ tier: t.tier, label: t.label, logos: [pending, logo], dwellMs: PARTNER_HOLD_MS });
        pending = null;
      } else {
        pending = logo;
      }
    }
    if (pending) {
      slides.push({ tier: t.tier, label: t.label, logos: [pending], dwellMs: PARTNER_HOLD_MS });
    }
  }
  return slides;
}

/** Reads tiered logos from a LiveSponsors <aside> (merging any tiers split across desktop pages). */
function readTiers(sponsorsEl: HTMLElement): { tiers: SpotTier[]; total: number } {
  const byKey = new Map<string, SpotTier>();
  const seenUrls = new Set<string>();
  let total = 0;
  sponsorsEl.querySelectorAll<HTMLElement>('.lsp-tier').forEach((sec) => {
    const tier = sec.dataset.tier || 'friend';
    const label = sec.querySelector('.lsp-label')?.textContent?.trim() || 'Partners';
    let entry = byKey.get(tier);
    if (!entry) {
      entry = { tier, label, logos: [] };
      byKey.set(tier, entry);
    }
    sec.querySelectorAll<HTMLImageElement>('.lsp-card img').forEach((img) => {
      const url = img.getAttribute('src') || '';
      if (!url || seenUrls.has(url)) return;
      seenUrls.add(url);
      const rAttr = parseFloat(img.style.getPropertyValue('--r') || '');
      const ratio = Number.isFinite(rAttr) && rAttr > 0
        ? rAttr
        : (img.naturalWidth && img.naturalHeight ? img.naturalWidth / img.naturalHeight : 0);
      entry!.logos.push({ name: img.alt || '', url, ratio });
      total++;
    });
  });
  return { tiers: [...byKey.values()].filter((t) => t.logos.length > 0), total };
}

export function partnerSpotlight(
  band: HTMLElement,
  sponsorsEl: HTMLElement | null,
  opts: { onOpen: () => void },
): { refresh: () => void; setPaused: (on: boolean) => void; destroy: () => void } {
  const mobile = matchMedia('(max-width: 768px)');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let alive = true;
  let paused = false;
  let slides: SpotSlide[] = [];
  let cur = 0;
  let sig = '';
  let outTimer = 0;
  let stage: HTMLElement | null = null;
  let tierEl: HTMLElement | null = null;
  let progWrap: HTMLElement | null = null;
  let progFill: HTMLElement | null = null;
  let activeSlideEl: HTMLElement | null = null;
  let prevSlideEl: HTMLElement | null = null;

  const ensureDom = () => {
    if (stage) return;
    const head = band.querySelector<HTMLElement>('.lpb-head');
    if (head) {
      tierEl = document.createElement('p');
      tierEl.className = 'lpb-tier';
      tierEl.setAttribute('aria-live', 'off');
      const dot = document.createElement('span');
      dot.className = 'lpb-tier-dot';
      dot.setAttribute('aria-hidden', 'true');
      const txt = document.createElement('span');
      txt.className = 'lpb-tier-txt';
      tierEl.append(dot, txt);

      const right = document.createElement('div');
      right.className = 'lpb-right';
      progWrap = document.createElement('span');
      progWrap.className = 'lpb-prog';
      progWrap.setAttribute('aria-hidden', 'true');
      progFill = document.createElement('i');
      progWrap.append(progFill);
      const allLink = head.querySelector<HTMLElement>('[data-lpb-all]');
      if (allLink) {
        right.append(progWrap, allLink);
      } else {
        right.append(progWrap);
      }
      head.append(tierEl, right);
    }
    stage = document.createElement('div');
    stage.className = 'lpb-spot';
    stage.setAttribute('aria-label', 'Sponsors and partners who built this room');
    band.append(stage);
  };

  const updateCount = (total: number) => {
    const label = band.querySelector<HTMLElement>('[data-lpb-all-text]');
    if (label && total > 0) label.textContent = `All ${total}`;
  };

  const makeSlideEl = (s: SpotSlide) => {
    const el = document.createElement('div');
    el.className = 'lpb-slide';
    el.dataset.n = String(s.logos.length);
    for (const logo of s.logos) {
      const cell = document.createElement('span');
      cell.className = 'lpb-cell';
      const img = document.createElement('img');
      img.src = logo.url;
      img.alt = logo.name;
      img.decoding = 'async';
      if (logo.ratio > 0) img.style.setProperty('--r', logo.ratio.toFixed(3));
      img.addEventListener('load', () => {
        if (img.naturalWidth && img.naturalHeight) {
          img.style.setProperty('--r', (img.naturalWidth / img.naturalHeight).toFixed(3));
        }
      }, { once: true });
      cell.append(img);
      el.append(cell);
    }
    return el;
  };

  const restartProgress = (dwellMs: number) => {
    if (!progWrap || !progFill) return;
    const hide = slides.length <= 1 || reduced.matches;
    progWrap.hidden = hide;
    if (hide) return;
    progFill.style.setProperty('--spot-ms', `${dwellMs}ms`);
    progFill.removeAttribute('data-run');
    void progFill.offsetWidth;
    progFill.setAttribute('data-run', '');
  };

  const showSlide = (index: number, calm = false) => {
    if (!stage || !slides.length) return;
    const next = ((index % slides.length) + slides.length) % slides.length;
    const s = slides[next];
    if (tierEl) {
      tierEl.dataset.tier = s.tier;
      const txt = tierEl.querySelector('.lpb-tier-txt');
      if (txt && txt.textContent !== s.label) txt.textContent = s.label;
    }
    clearTimeout(outTimer);
    if (prevSlideEl) { prevSlideEl.remove(); prevSlideEl = null; }
    const old = activeSlideEl;
    const el = makeSlideEl(s);
    if (calm || !old || reduced.matches) {
      old?.remove();
      el.setAttribute('data-on', '');
      el.setAttribute('data-calm', '');
      stage.replaceChildren(el);
    } else {
      old.removeAttribute('data-on');
      old.setAttribute('data-out', '');
      prevSlideEl = old;
      outTimer = window.setTimeout(() => { old.remove(); if (prevSlideEl === old) prevSlideEl = null; }, 260);
      stage.append(el);
      void el.offsetWidth;
      el.setAttribute('data-on', '');
    }
    activeSlideEl = el;
    cur = next;
    restartProgress(s.dwellMs);
  };

  const refresh = () => {
    if (!alive || !sponsorsEl || sponsorsEl.hidden) {
      band.removeAttribute('data-spot');
      return;
    }
    const { tiers, total } = readTiers(sponsorsEl);
    updateCount(total);
    if (!mobile.matches || !tiers.length) {
      band.removeAttribute('data-spot');
      return;
    }
    ensureDom();
    const nextSlides = buildSpotlightSlides(tiers);
    const nextSig = nextSlides.map((s) => `${s.tier}:${s.logos.map((l) => `${l.url}@${l.ratio >= MOBILE_WIDE_RATIO || !l.ratio ? 'W' : 'N'}`).join(',')}`).join('|');
    const wasActive = band.hasAttribute('data-spot');
    band.setAttribute('data-spot', '');
    if (nextSig === sig && wasActive) return;
    sig = nextSig;
    slides = nextSlides;
    if (cur >= slides.length) cur = 0;
    showSlide(cur, true);
  };

  // Advance when the progress bar finishes filling
  const onAnimEnd = (e: AnimationEvent) => {
    if (!alive || paused || !band.hasAttribute('data-spot')) return;
    if (e.target === progFill && e.animationName === 'lpbFill') showSlide(cur + 1);
  };
  band.addEventListener('animationend', onAnimEnd);

  // Horizontal swipe to browse slides manually; tap opens the full tiered sponsor sheet
  let down: { x: number; y: number } | null = null;
  let swiped = false;
  const onPointerDown = (e: PointerEvent) => {
    swiped = false;
    down = { x: e.clientX, y: e.clientY };
  };
  const onPointerUp = (e: PointerEvent) => {
    if (!down || !band.hasAttribute('data-spot') || slides.length <= 1) { down = null; return; }
    const dx = e.clientX - down.x;
    const dy = e.clientY - down.y;
    down = null;
    if (Math.abs(dx) >= 36 && Math.abs(dx) > Math.abs(dy) * 1.3) {
      swiped = true;
      showSlide(dx < 0 ? cur + 1 : cur - 1);
    }
  };
  const onClick = (e: MouseEvent) => {
    if (!band.hasAttribute('data-spot')) return;
    if (swiped) { swiped = false; e.preventDefault(); return; }
    const t = e.target as Element;
    if (t.closest?.('[data-lpb-all], .lpb-spot, .lpb-head')) {
      e.preventDefault();
      opts.onOpen();
    }
  };
  band.addEventListener('pointerdown', onPointerDown, { passive: true });
  band.addEventListener('pointerup', onPointerUp, { passive: true });
  band.addEventListener('click', onClick);

  // Watch sponsor logo loads so ratios sharpen slide packing automatically
  const onSponsorLoad = () => { if (alive) refresh(); };
  sponsorsEl?.querySelectorAll<HTMLImageElement>('img[data-lsp-logo]').forEach((img) => {
    if (!img.complete) img.addEventListener('load', onSponsorLoad, { once: true });
  });

  const onMedia = () => { if (alive) refresh(); };
  mobile.addEventListener?.('change', onMedia);
  reduced.addEventListener?.('change', onMedia);
  const settleTimer = window.setTimeout(() => { if (alive) refresh(); }, 600);
  refresh();

  return {
    refresh,
    setPaused(on: boolean) {
      paused = on;
      band.toggleAttribute('data-spot-paused', on);
    },
    destroy() {
      alive = false;
      clearTimeout(outTimer);
      clearTimeout(settleTimer);
      band.removeEventListener('animationend', onAnimEnd);
      band.removeEventListener('pointerdown', onPointerDown);
      band.removeEventListener('pointerup', onPointerUp);
      band.removeEventListener('click', onClick);
      mobile.removeEventListener?.('change', onMedia);
      reduced.removeEventListener?.('change', onMedia);
    },
  };
}
