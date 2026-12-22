/**
 * live-preshow.ts — Radiant SOARD Sunshine Waiting Room inside LiveStage
 * ======================================================================
 * Turns the wait before a live makeover reveal into an unmistakable, joyful SOARD moment:
 * - Volumetric golden morning sunbeams & multi-depth luminous bokeh framing the child's portrait
 *   (keeping their eyes and smile completely clear and bright).
 * - Seamless warm cinema vignette (zero boxy dark slabs) with mechanical rolling editorial
 *   countdown numerals and a liquid-gold horizon progress beam with a glowing sun-spark tip.
 * - Interactive "Send sunshine" button (and tap-anywhere burst): erupts radiant golden sun-sparks,
 *   expanding light ripples, and warm sunbeam surges rising gracefully around the child's portrait.
 * - Celebratory golden sunrise bloom & radial spark burst the instant the live reveal begins,
 *   leaving zero overlay pixels, listeners, or GPU loops once live video is playing.
 */

export interface PreShowView {
  /** 'hidden' (idle/replay/ended), 'waiting' (reveal day waiting room), 'connecting' (live camera connecting), 'open' (live playing -> sunrise reveal!) */
  phase: 'hidden' | 'waiting' | 'connecting' | 'open';
  /** ISO timestamp of scheduled reveal start (for rolling countdown & liquid-gold beam) */
  scheduledAt?: string | null;
  /** Primary waiting copy ("Today at 4:00 PM EST", "Any moment now", "Running a little late") */
  when?: string;
  /** Optional delay / time-update notice */
  update?: string;
}

export interface PreShowOptions {
  /** Called when the viewer sends sunshine (taps Send sunshine or taps the waiting portrait) */
  onSun?: () => void;
}

export interface PreShowHandle {
  update(view: PreShowView): void;
  /** Celebrate sunshine sent by other viewers waiting on /live/ together */
  receiveSun(count: number): void;
  destroy(): void;
}

interface AmbientMote {
  x: number;
  y: number;
  r: number;
  vy: number;
  phase: number;
  alpha: number;
  kind: 'orb' | 'spark' | 'star';
}

interface BurstSpark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  life: number;
  maxLife: number;
  kind: 'star' | 'orb' | 'glint';
  spin: number;
  hue: number;
}

interface LightRipple {
  x: number;
  y: number;
  life: number;
  maxLife: number;
  maxR: number;
}

export function createPreShow(root: HTMLElement, opts: PreShowOptions = {}): PreShowHandle {
  const $ = <T extends HTMLElement = HTMLElement>(k: string) => root.querySelector(`[data-p="${k}"]`) as T | null;
  const canvas = $<HTMLCanvasElement>('motes');
  const ctx = canvas?.getContext('2d') ?? null;
  const sunBtn = $<HTMLButtonElement>('sun-btn');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

  let phase: PreShowView['phase'] = 'hidden';
  let scheduledMs = NaN;
  let whenText = '';
  let raf = 0;
  let tickTimer: ReturnType<typeof setInterval> | undefined;
  let hideTimer: ReturnType<typeof setTimeout> | undefined;
  let bloomTimer: ReturnType<typeof setTimeout> | undefined;
  let surgeTimer: ReturnType<typeof setTimeout> | undefined;
  const sunTimers = new Set<ReturnType<typeof setTimeout>>();
  function clearSunTimers() {
    for (const id of sunTimers) clearTimeout(id);
    sunTimers.clear();
  }
  let t0 = 0;
  let pointerX = 0.72;
  let pointerY = 0.25;
  let smoothX = 0.72;
  let smoothY = 0.25;
  let glowSurge = 0;
  let sunSpin = 0;

  // Multi-depth ambient golden bokeh orbs, warm dust glints, and delicate 4-point starlight motes
  const motes: AmbientMote[] = Array.from({ length: 34 }, (_, i) => {
    const kind: AmbientMote['kind'] = i < 9 ? 'orb' : i < 16 ? 'star' : 'spark';
    return {
      x: Math.random(),
      y: Math.random(),
      r: kind === 'orb' ? 8 + Math.random() * 16 : kind === 'star' ? 3.2 + Math.random() * 3.4 : 1.4 + Math.random() * 2.6,
      vy: kind === 'orb' ? 0.00010 + Math.random() * 0.00014 : 0.00018 + Math.random() * 0.00028,
      phase: Math.random() * Math.PI * 2,
      alpha: kind === 'orb' ? 0.18 + Math.random() * 0.22 : kind === 'star' ? 0.42 + Math.random() * 0.44 : 0.28 + Math.random() * 0.42,
      kind,
    };
  });

  const bursts: BurstSpark[] = [];
  const ripples: LightRipple[] = [];

  // Track previous digit characters for smooth mechanical rolling slots
  const prevDigits = new Map<string, string>();
  function setRollDigit(slotKey: string, nextChar: string) {
    const slot = $(slotKey);
    if (!slot) return;
    const prev = prevDigits.get(slotKey);
    if (prev === nextChar) return;
    prevDigits.set(slotKey, nextChar);
    const cur = slot.querySelector<HTMLElement>('.preshow__d-cur');
    const old = slot.querySelector<HTMLElement>('.preshow__d-old');
    if (!cur || !old || reduced || prev === undefined) {
      if (cur) cur.textContent = nextChar;
      if (old) old.textContent = '';
      slot.removeAttribute('data-roll');
      return;
    }
    old.textContent = prev;
    cur.textContent = nextChar;
    slot.removeAttribute('data-roll');
    void slot.offsetWidth;
    slot.setAttribute('data-roll', '');
  }

  function drawFourPointStar(c: CanvasRenderingContext2D, x: number, y: number, r: number, rot: number, alpha: number) {
    c.save();
    c.translate(x, y);
    c.rotate(rot);
    // Warm golden halo
    const g = c.createRadialGradient(0, 0, 0, 0, 0, r * 2.4);
    g.addColorStop(0, `rgba(255, 252, 224, ${(alpha * 0.92).toFixed(3)})`);
    g.addColorStop(0.35, `rgba(255, 218, 36, ${(alpha * 0.48).toFixed(3)})`);
    g.addColorStop(1, 'rgba(255, 218, 36, 0)');
    c.fillStyle = g;
    c.beginPath();
    c.arc(0, 0, r * 2.4, 0, Math.PI * 2);
    c.fill();

    // Crisp 4-point star flare
    c.fillStyle = `rgba(255, 253, 236, ${(alpha * 0.98).toFixed(3)})`;
    c.beginPath();
    const inner = r * 0.22;
    for (let i = 0; i < 8; i++) {
      const ang = (i * Math.PI) / 4;
      const rad = i % 2 === 0 ? r * 1.45 : inner;
      const px = Math.cos(ang) * rad;
      const py = Math.sin(ang) * rad;
      if (i === 0) c.moveTo(px, py); else c.lineTo(px, py);
    }
    c.closePath();
    c.fill();
    c.restore();
  }

  function spawnSunshine(nx: number, ny: number, count = 26, spread = 1) {
    if (reduced) return;
    glowSurge = Math.min(1, glowSurge + 0.55);
    root.setAttribute('data-surge', '');
    clearTimeout(surgeTimer);
    surgeTimer = setTimeout(() => root.removeAttribute('data-surge'), 680);

    ripples.push({ x: nx, y: ny, life: 0, maxLife: 0.78, maxR: 0.24 * spread });
    for (let i = 0; i < count; i++) {
      const kind: BurstSpark['kind'] = i % 4 === 0 ? 'star' : i % 3 === 0 ? 'orb' : 'glint';
      const angle = -Math.PI / 2 + (Math.random() - 0.5) * (1.85 * spread);
      const speed = (0.18 + Math.random() * 0.42) * spread;
      bursts.push({
        x: nx + (Math.random() - 0.5) * 0.08,
        y: ny + (Math.random() - 0.5) * 0.03,
        vx: Math.cos(angle) * speed * 0.55,
        vy: Math.sin(angle) * speed - 0.10,
        r: kind === 'orb' ? 6 + Math.random() * 11 : kind === 'star' ? 3.5 + Math.random() * 4.5 : 1.6 + Math.random() * 2.8,
        life: 0,
        maxLife: 1.05 + Math.random() * 0.95,
        kind,
        spin: (Math.random() - 0.5) * 2.8,
        hue: Math.random(),
      });
    }
    if (bursts.length > 160) bursts.splice(0, bursts.length - 160);
    startMotes();
  }

  function spawnRevealCelebration() {
    if (reduced) return;
    // Celebratory radial golden burst from center-low outward as the makeover reveal begins
    ripples.push({ x: 0.5, y: 0.52, life: 0, maxLife: 0.92, maxR: 0.72 });
    for (let i = 0; i < 46; i++) {
      const ang = (i / 46) * Math.PI * 2 + (Math.random() - 0.5) * 0.14;
      const spd = 0.28 + Math.random() * 0.56;
      const kind: BurstSpark['kind'] = i % 3 === 0 ? 'star' : i % 3 === 1 ? 'orb' : 'glint';
      bursts.push({
        x: 0.5 + Math.cos(ang) * 0.05,
        y: 0.50 + Math.sin(ang) * 0.05,
        vx: Math.cos(ang) * spd * 0.78,
        vy: Math.sin(ang) * spd - 0.12,
        r: kind === 'orb' ? 7 + Math.random() * 12 : kind === 'star' ? 4 + Math.random() * 5 : 2 + Math.random() * 3,
        life: 0,
        maxLife: 0.85 + Math.random() * 0.45,
        kind,
        spin: (Math.random() - 0.5) * 3.5,
        hue: Math.random(),
      });
    }
    startMotes();
  }

  function startMotes() {
    if (raf || reduced || !canvas || !ctx) return;
    t0 = performance.now();
    raf = requestAnimationFrame(drawMotes);
  }
  function stopMotes() {
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
  }

  function releaseFocusIfInside() {
    const active = document.activeElement;
    if (active && root.contains(active)) {
      root.closest?.<HTMLElement>('[data-stage]')?.focus({ preventScroll: true });
    }
  }

  function hideRoot() {
    releaseFocusIfInside();
    root.hidden = true;
  }

  function drawMotes(now: number) {
    raf = 0;
    if (root.hidden || !canvas || !ctx) return;
    const dt = Math.min(34, Math.max(4, now - t0)) / 1000;
    t0 = now;
    const rect = root.getBoundingClientRect();
    // Skip GPU work while pinned/docked (CSS display:none collapses rect to 0x0)
    if (rect.width < 2 || rect.height < 2) {
      if (document.visibilityState === 'visible') {
        const id = setTimeout(() => { sunTimers.delete(id); startMotes(); }, 400);
        sunTimers.add(id);
      }
      return;
    }
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cw = Math.max(2, Math.round(rect.width * dpr));
    const ch = Math.max(2, Math.round(rect.height * dpr));
    if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
    ctx.clearRect(0, 0, cw, ch);

    // Smooth pointer parallax for the sunbeam sheen
    smoothX += (pointerX - smoothX) * Math.min(1, dt * 4);
    smoothY += (pointerY - smoothY) * Math.min(1, dt * 4);
    glowSurge = Math.max(0, glowSurge - dt * 1.15);

    const tSec = now * 0.001;
    const speed = phase === 'connecting' ? 1.85 : 1.0 + glowSurge * 0.8;
    const opening = phase === 'open';

    // 1. Soft gradient-feathered morning sunbeams from top-right (GPU-friendly, zero ctx.filter required on Safari <18)
    if (!opening) {
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      const originX = cw * (0.88 + (smoothX - 0.5) * 0.12);
      const originY = -ch * 0.04;
      const beamBoost = (phase === 'connecting' ? 1.25 : 1.0) + glowSurge * 0.42;
      const beams = [
        { ang: 2.12, width: 0.28, len: 0.82, a: 0.14, ph: 0.0 },
        { ang: 2.34, width: 0.22, len: 0.72, a: 0.12, ph: 1.7 },
        { ang: 2.56, width: 0.30, len: 0.64, a: 0.09, ph: 3.1 },
      ];
      for (const beam of beams) {
        const sway = Math.sin(tSec * 0.42 + beam.ph) * 0.04;
        const a = beam.a * (0.78 + 0.22 * Math.sin(tSec * 0.75 + beam.ph)) * beamBoost;
        const reach = ch * beam.len;
        ctx.save();
        ctx.translate(originX, originY);
        ctx.rotate(beam.ang + sway);
        ctx.scale(1, beam.width);
        const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, reach);
        grad.addColorStop(0, `rgba(255, 240, 148, ${(a * 1.15).toFixed(3)})`);
        grad.addColorStop(0.38, `rgba(255, 218, 36, ${(a * 0.48).toFixed(3)})`);
        grad.addColorStop(1, 'rgba(255, 218, 36, 0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(0, 0, reach, -Math.PI * 0.5, Math.PI * 0.5);
        ctx.fill();
        ctx.restore();
      }
      ctx.restore();
    }

    // 2. Ambient luminous golden bokeh orbs & twinkling starlight motes (curving clear of the child's face)
    if (!opening) {
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      for (const m of motes) {
        m.y -= m.vy * speed * (dt * 60);
        m.x += Math.sin(tSec * 0.5 + m.phase) * 0.00034;
        if (m.y < -0.08) { m.y = 1.08; m.x = 0.04 + Math.random() * 0.92; }
        // Keep the child's face zone (upper-center) super crisp and clear
        const faceDist = Math.hypot((m.x - 0.52) * 1.15, (m.y - 0.38) * 1.25);
        const faceClear = Math.min(1, Math.max(0.14, (faceDist - 0.18) * 2.4));
        const twinkle = 0.58 + 0.42 * Math.sin(tSec * 1.9 + m.phase);
        const a = m.alpha * twinkle * faceClear * (1 + glowSurge * 0.45);
        if (a <= 0.02) continue;
        const px = m.x * cw;
        const py = m.y * ch;
        const rad = m.r * dpr;

        if (m.kind === 'orb') {
          const g = ctx.createRadialGradient(px, py, 0, px, py, rad);
          g.addColorStop(0, `rgba(255, 248, 200, ${(a * 0.72).toFixed(3)})`);
          g.addColorStop(0.5, `rgba(255, 218, 36, ${(a * 0.34).toFixed(3)})`);
          g.addColorStop(1, 'rgba(255, 218, 36, 0)');
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(px, py, rad, 0, Math.PI * 2);
          ctx.fill();
        } else if (m.kind === 'star') {
          drawFourPointStar(ctx, px, py, rad, tSec * 0.25 + m.phase, a);
        } else {
          ctx.fillStyle = `rgba(255, 250, 216, ${(a * 0.95).toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(px, py, rad * 0.75, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();
    }

    // 3. Expanding golden light ripples from "Send sunshine" taps or reveal burst
    if (ripples.length) {
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      for (let i = ripples.length - 1; i >= 0; i--) {
        const rp = ripples[i];
        rp.life += dt;
        if (rp.life >= rp.maxLife) { ripples.splice(i, 1); continue; }
        const p = rp.life / rp.maxLife;
        const ease = 1 - Math.pow(1 - p, 3);
        const rad = Math.max(4, ease * rp.maxR * Math.max(cw, ch));
        const a = (1 - p) * (1 - p) * 0.58;
        ctx.strokeStyle = `rgba(255, 228, 96, ${a.toFixed(3)})`;
        ctx.lineWidth = Math.max(1.2, (1 - p) * 3.2 * dpr);
        ctx.beginPath();
        ctx.arc(rp.x * cw, rp.y * ch, rad, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }

    // 4. Interactive "Send sunshine" & reveal celebration bursts
    if (bursts.length) {
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      for (let i = bursts.length - 1; i >= 0; i--) {
        const b = bursts[i];
        b.life += dt;
        if (b.life >= b.maxLife) { bursts.splice(i, 1); continue; }
        const p = b.life / b.maxLife;
        // Organic gentle buoyancy & soft drag
        b.vx *= Math.pow(0.28, dt);
        b.vy = b.vy * Math.pow(0.45, dt) - 0.08 * dt;
        b.x += b.vx * dt;
        b.y += b.vy * dt;

        // Softly curve around the face center on waiting bursts so the child's smile stays radiant and clear
        if (!opening) {
          const dx = b.x - 0.5;
          const dy = b.y - 0.36;
          const d = Math.hypot(dx, dy);
          if (d < 0.24 && d > 0.001) {
            b.x += (dx / d) * 0.14 * dt;
          }
        }

        const fadeIn = Math.min(1, p * 6);
        const fadeOut = Math.pow(1 - p, 1.55);
        const a = fadeIn * fadeOut * 0.96;
        if (a <= 0.01) continue;
        const px = b.x * cw;
        const py = b.y * ch;
        const rad = b.r * dpr * (0.7 + 0.45 * (1 - p));

        if (b.kind === 'star') {
          drawFourPointStar(ctx, px, py, rad, b.life * b.spin, a);
        } else if (b.kind === 'orb') {
          const g = ctx.createRadialGradient(px, py, 0, px, py, rad * 1.45);
          g.addColorStop(0, `rgba(255, 250, 214, ${(a * 0.82).toFixed(3)})`);
          g.addColorStop(0.45, `rgba(255, 218, 36, ${(a * 0.42).toFixed(3)})`);
          g.addColorStop(1, 'rgba(255, 218, 36, 0)');
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(px, py, rad * 1.45, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.fillStyle = b.hue > 0.4 ? `rgba(255, 252, 224, ${a.toFixed(3)})` : `rgba(255, 218, 36, ${a.toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(px, py, rad * 0.8, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();
    }

    if (document.visibilityState === 'visible' && (!opening || bursts.length > 0 || ripples.length > 0)) {
      raf = requestAnimationFrame(drawMotes);
    }
  }

  let lastFinalSec = -1;

  function paintClock() {
    const kicker = $('kicker');
    const hint = $('hint');
    const digits = $('digits');
    const finalEl = $('final');
    const msg = $('msg');
    const fill = $('fill');
    const hCell = $('h-cell');
    const hSep = $('h-sep');

    if (phase === 'connecting') {
      lastFinalSec = -1;
      root.dataset.pstate = 'connecting';
      if (kicker) kicker.textContent = 'Going live';
      if (hint) hint.textContent = 'Camera connecting';
      if (digits) digits.hidden = true;
      if (finalEl) finalEl.hidden = true;
      if (msg) { msg.hidden = false; msg.textContent = 'The reveal is starting any second'; }
      if (fill) fill.style.setProperty('--prog', '0.94');
      return;
    }

    const leftMs = Number.isFinite(scheduledMs) ? scheduledMs - Date.now() : NaN;
    const hasCountdown = Number.isFinite(leftMs) && leftMs > 1000;

    if (hasCountdown) {
      const totalSec = Math.max(0, Math.floor(leftMs / 1000));
      const hrs = Math.floor(totalSec / 3600);
      const mins = Math.floor((totalSec % 3600) / 60);
      const secs = totalSec % 60;
      const showHours = hrs > 0;
      const isFinal = totalSec <= 10 && totalSec >= 1;
      const soon = totalSec <= 30 * 60;

      if (isFinal) {
        root.dataset.pstate = 'final';
        if (kicker) kicker.textContent = 'Almost time';
        if (hint) hint.textContent = 'Get ready';
        if (digits) digits.hidden = true;
        if (msg) msg.hidden = true;
        if (finalEl) {
          finalEl.hidden = false;
          if (lastFinalSec !== totalSec) {
            lastFinalSec = totalSec;
            finalEl.textContent = String(totalSec);
            if (!reduced) {
              finalEl.removeAttribute('data-beat');
              void finalEl.offsetWidth;
              finalEl.setAttribute('data-beat', '');
              spawnSunshine(0.2 + Math.random() * 0.6, 0.88, 10, 0.72);
            }
          }
        }
        if (fill) fill.style.setProperty('--prog', (0.94 + (10 - totalSec) * 0.006).toFixed(4));
        return;
      }

      lastFinalSec = -1;
      root.dataset.pstate = soon ? 'soon' : 'waiting';
      if (kicker) kicker.textContent = 'Reveal in';
      if (hint) hint.textContent = whenText || 'Stay right here';
      if (digits) {
        digits.hidden = false;
        if (showHours) digits.setAttribute('data-hours', ''); else digits.removeAttribute('data-hours');
      }
      if (finalEl) finalEl.hidden = true;
      if (msg) msg.hidden = true;
      if (hCell) hCell.hidden = !showHours;
      if (hSep) hSep.hidden = !showHours;
      if (showHours) {
        const hStr = String(hrs);
        setRollDigit('h0', hStr.length > 1 ? hStr.slice(0, -1) : '');
        setRollDigit('h1', hStr.slice(-1));
      }
      const mStr = String(mins).padStart(2, '0');
      const sStr = String(secs).padStart(2, '0');
      setRollDigit('m0', mStr[0]);
      setRollDigit('m1', mStr[1]);
      setRollDigit('s0', sStr[0]);
      setRollDigit('s1', sStr[1]);

      // Liquid-gold anticipation beam: fills smoothly over the final 60 minutes (0.14 minimum so the gold beam glows)
      const windowSec = 60 * 60;
      const progress = totalSec >= windowSec ? 0.14 : Math.min(0.94, 0.14 + 0.80 * (1 - totalSec / windowSec));
      if (fill) fill.style.setProperty('--prog', progress.toFixed(4));
    } else {
      lastFinalSec = -1;
      root.dataset.pstate = 'soon';
      if (kicker) kicker.textContent = 'Makeover reveal';
      if (hint) hint.textContent = 'Starts by itself';
      if (digits) digits.hidden = true;
      if (finalEl) finalEl.hidden = true;
      if (msg) {
        msg.hidden = false;
        msg.textContent = /late/i.test(whenText) ? 'Running a little late, stay right here' : 'Any moment now';
      }
      if (fill) fill.style.setProperty('--prog', '0.94');
    }
  }

  function startClock() {
    paintClock();
    if (tickTimer) return;
    // Tick every second even under reduced motion (static text swap, zero motion) so MM:SS and 10..1 stay accurate
    tickTimer = setInterval(paintClock, 1000);
  }
  function stopClock() {
    if (tickTimer) { clearInterval(tickTimer); tickTimer = undefined; }
  }

  // Interactive "Send sunshine" button & tap-anywhere burst while waiting
  function handleSunClick(e: Event) {
    e.stopPropagation();
    if (phase !== 'waiting' && phase !== 'connecting') return;
    if (!reduced) {
      sunSpin += 60;
      sunBtn?.style.setProperty('--sun-rot', `${sunSpin}deg`);
      sunBtn?.classList.remove('is-pop');
      void sunBtn?.offsetWidth;
      sunBtn?.classList.add('is-pop');
    }
    const rect = root.getBoundingClientRect();
    const bRect = sunBtn?.getBoundingClientRect();
    const nx = bRect && rect.width ? (bRect.left + bRect.width * 0.5 - rect.left) / rect.width : 0.5;
    const ny = bRect && rect.height ? (bRect.top + bRect.height * 0.35 - rect.top) / rect.height : 0.88;
    spawnSunshine(nx, ny, 28, 1.05);
    opts.onSun?.();
  }

  // Click (not pointerdown) so mobile scroll gestures and desktop right-clicks never accidentally fire sunshine
  function handleStageClick(e: MouseEvent) {
    if (phase !== 'waiting' && phase !== 'connecting') return;
    if (e.button !== 0) return;
    if (sunBtn && sunBtn.contains(e.target as Node)) return;
    const rect = root.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const nx = Math.max(0.08, Math.min(0.92, (e.clientX - rect.left) / rect.width));
    const ny = Math.max(0.15, Math.min(0.92, (e.clientY - rect.top) / rect.height));
    spawnSunshine(nx, ny, 20, 0.9);
    opts.onSun?.();
  }

  function handlePointerMove(e: PointerEvent) {
    if (reduced || (phase !== 'waiting' && phase !== 'connecting')) return;
    const rect = root.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    pointerX = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    pointerY = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
  }

  sunBtn?.addEventListener('click', handleSunClick);
  root.addEventListener('click', handleStageClick);
  root.addEventListener('pointermove', handlePointerMove, { passive: true });

  const onVis = () => {
    if (document.visibilityState === 'visible' && !root.hidden && (phase === 'waiting' || phase === 'connecting')) {
      paintClock();
      startMotes();
    } else {
      stopMotes();
    }
  };
  document.addEventListener('visibilitychange', onVis);

  function triggerOpen() {
    clearTimeout(hideTimer);
    clearTimeout(bloomTimer);
    clearSunTimers();
    stopClock();
    root.dataset.pstate = 'open';
    releaseFocusIfInside();
    if (reduced) {
      root.hidden = true;
      stopMotes();
      return;
    }
    root.setAttribute('data-bloom', '');
    spawnRevealCelebration();
    bloomTimer = setTimeout(() => root.removeAttribute('data-bloom'), 600);
    hideTimer = setTimeout(() => {
      if (phase === 'open') {
        hideRoot();
        root.removeAttribute('data-bloom');
        bursts.length = 0;
        ripples.length = 0;
        stopMotes();
      }
    }, 1150);
  }

  function update(view: PreShowView) {
    const prev = phase;
    scheduledMs = view.scheduledAt ? Date.parse(view.scheduledAt) : NaN;
    whenText = view.when || '';

    const upd = $('upd');
    if (upd) {
      const txt = (view.update || '').trim();
      upd.textContent = txt;
      upd.hidden = !txt;
    }

    if (view.phase === 'hidden') {
      phase = 'hidden';
      lastFinalSec = -1;
      prevDigits.clear();
      clearTimeout(hideTimer); clearTimeout(bloomTimer); clearSunTimers();
      hideRoot();
      root.removeAttribute('data-bloom');
      root.removeAttribute('data-surge');
      bursts.length = 0;
      ripples.length = 0;
      stopClock();
      stopMotes();
      return;
    }

    if (view.phase === 'open') {
      phase = 'open';
      // Only celebrate when actually transitioning out of the waiting room (never for late arrivals or reconnects)
      if (prev !== 'waiting' && prev !== 'connecting') {
        clearTimeout(hideTimer); clearTimeout(bloomTimer); clearSunTimers();
        hideRoot();
        stopClock();
        stopMotes();
        return;
      }
      root.hidden = false;
      triggerOpen();
      return;
    }

    phase = view.phase;
    clearTimeout(hideTimer); clearTimeout(bloomTimer);
    root.removeAttribute('data-bloom');
    root.hidden = false;
    startClock();
    startMotes();
  }

  return {
    update,
    receiveSun(count: number) {
      if (reduced || root.hidden || (phase !== 'waiting' && phase !== 'connecting')) return;
      const n = Math.min(4, Math.max(1, Math.round(count)));
      for (let i = 0; i < n; i++) {
        const delay = i * 160;
        const id = setTimeout(() => {
          sunTimers.delete(id);
          if (!root.hidden && (phase === 'waiting' || phase === 'connecting')) {
            spawnSunshine(0.18 + Math.random() * 0.64, 0.80 + Math.random() * 0.12, 14, 0.82);
          }
        }, delay);
        sunTimers.add(id);
      }
    },
    destroy() {
      stopClock();
      stopMotes();
      clearTimeout(hideTimer); clearTimeout(bloomTimer); clearTimeout(surgeTimer); clearSunTimers();
      sunBtn?.removeEventListener('click', handleSunClick);
      root.removeEventListener('click', handleStageClick);
      root.removeEventListener('pointermove', handlePointerMove);
      document.removeEventListener('visibilitychange', onVis);
    },
  };
}
