/**
 * Sunshine waiting room (src/utils/live-preshow.ts): countdown rolling digits,
 * hours display, final 10-second heartbeat, Going Live copy, interactive/shared
 * Send sunshine, late-arrival/reconnect safety, and clean tear-down into live.
 * Run: node --test tests/live-preshow.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';

const load = (entry) => import(`data:text/javascript,${encodeURIComponent(buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent', packages: 'external' }).outputFiles[0].text)}`);

function makeEl(tag = 'div', attrs = {}) {
  const listeners = new Map();
  const styles = new Map();
  const classes = new Set();
  const children = [];
  const el = {
    tagName: tag.toUpperCase(),
    hidden: false,
    textContent: '',
    dataset: {},
    attrs: { ...attrs },
    children,
    offsetWidth: 100,
    focused: false,
    focus() { el.focused = true; },
    closest() { return null; },
    style: {
      setProperty(k, v) { styles.set(k, v); },
      getPropertyValue(k) { return styles.get(k) || ''; },
    },
    classList: {
      add(c) { classes.add(c); },
      remove(c) { classes.delete(c); },
      contains(c) { return classes.has(c); },
    },
    getAttribute(k) { return el.attrs[k] ?? null; },
    setAttribute(k, v) { el.attrs[k] = String(v); },
    removeAttribute(k) { delete el.attrs[k]; },
    hasAttribute(k) { return k in el.attrs; },
    addEventListener(t, fn) { if (!listeners.has(t)) listeners.set(t, new Set()); listeners.get(t).add(fn); },
    removeEventListener(t, fn) { listeners.get(t)?.delete(fn); },
    dispatch(t, ev = {}) { for (const fn of listeners.get(t) || []) fn({ stopPropagation() {}, button: 0, target: el, clientX: 100, clientY: 300, ...ev }); },
    contains(node) { return node === el || children.some((c) => c.contains(node)); },
    getBoundingClientRect() { return { left: 0, top: 0, width: 360, height: 640 }; },
    getContext() { return null; },
    querySelector(sel) {
      const m = sel.match(/^\[data-p="([^"]+)"\]$/);
      if (m) return findBy((n) => n.attrs['data-p'] === m[1]);
      if (sel.startsWith('.')) {
        const cls = sel.slice(1);
        return findBy((n) => n.classList.contains(cls));
      }
      return null;
    },
    append(...nodes) { children.push(...nodes); return el; },
  };
  function findBy(pred) {
    for (const c of children) {
      if (pred(c)) return c;
      const deep = c.querySelector ? c._findBy?.(pred) : null;
      if (deep) return deep;
    }
    return null;
  }
  el._findBy = findBy;
  return el;
}

function makeSlot(key) {
  const slot = makeEl('span', { 'data-p': key });
  const old = makeEl('span'); old.classList.add('preshow__d-old');
  const cur = makeEl('span'); cur.classList.add('preshow__d-cur');
  return slot.append(old, cur);
}

function makeRoot() {
  const stage = makeEl('div', { 'data-stage': '' });
  const root = makeEl('div', { 'data-s': 'preshow' });
  root.hidden = true;
  root.closest = (sel) => (sel === '[data-stage]' ? stage : null);
  root.append(
    makeEl('canvas', { 'data-p': 'motes' }),
    makeEl('span', { 'data-p': 'kicker' }),
    makeEl('span', { 'data-p': 'hint' }),
    makeEl('div', { 'data-p': 'digits' }).append(
      makeEl('span', { 'data-p': 'h-cell' }).append(makeSlot('h0'), makeSlot('h1')),
      makeEl('span', { 'data-p': 'h-sep' }),
      makeSlot('m0'), makeSlot('m1'),
      makeSlot('s0'), makeSlot('s1'),
    ),
    makeEl('p', { 'data-p': 'final' }),
    makeEl('p', { 'data-p': 'msg' }),
    makeEl('p', { 'data-p': 'upd' }),
    makeEl('span', { 'data-p': 'fill' }),
    makeEl('button', { 'data-p': 'sun-btn' }),
  );
  return { root, stage };
}

function withDom(reduced, fn) {
  const prev = {
    matchMedia: globalThis.matchMedia,
    document: globalThis.document,
    window: globalThis.window,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
  };
  const docListeners = new Map();
  globalThis.matchMedia = () => ({ matches: reduced });
  globalThis.document = {
    visibilityState: 'visible',
    activeElement: null,
    addEventListener(t, l) { if (!docListeners.has(t)) docListeners.set(t, new Set()); docListeners.get(t).add(l); },
    removeEventListener(t, l) { docListeners.get(t)?.delete(l); },
  };
  globalThis.window = { devicePixelRatio: 1 };
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  try {
    return fn(docListeners);
  } finally {
    Object.assign(globalThis, prev);
  }
}

const { createPreShow } = await load('src/utils/live-preshow.ts');

test('waiting room shows makeover reveal countdown, hours, final 10s heartbeat, connecting copy, and clears on open', () => {
  withDom(true, (docListeners) => {
    const { root, stage } = makeRoot();
    let sunCount = 0;
    const handle = createPreShow(root, { onSun: () => { sunCount++; } });

    // 1. Hours >= 1 shows h-cell, h-sep, and data-hours (including multi-digit hours)
    const threeHrs = new Date(Date.now() + (3 * 3600 + 12 * 60 + 5) * 1000).toISOString();
    handle.update({ phase: 'waiting', scheduledAt: threeHrs, when: 'Today at 7:00 PM EST' });
    assert.equal(root.querySelector('[data-p="h-cell"]').hidden, false);
    assert.equal(root.querySelector('[data-p="h-sep"]').hidden, false);
    assert.equal(root.querySelector('[data-p="digits"]').hasAttribute('data-hours'), true);
    assert.equal(root.querySelector('[data-p="h0"]').querySelector('.preshow__d-cur').textContent, '');
    assert.equal(root.querySelector('[data-p="h1"]').querySelector('.preshow__d-cur').textContent, '3');

    // 2. Waiting ~9m42s out hides hours and triggers Send sunshine on click (never right-click)
    const tenMin = new Date(Date.now() + (9 * 60 + 42) * 1000).toISOString();
    handle.update({ phase: 'waiting', scheduledAt: tenMin, when: 'Today at 4:00 PM EST' });
    assert.equal(root.hidden, false);
    assert.equal(root.dataset.pstate, 'soon');
    assert.equal(root.querySelector('[data-p="h-cell"]').hidden, true);
    assert.equal(root.querySelector('[data-p="digits"]').hasAttribute('data-hours'), false);
    assert.equal(root.querySelector('[data-p="kicker"]').textContent, 'Reveal in');
    assert.equal(root.querySelector('[data-p="hint"]').textContent, 'Today at 4:00 PM EST');
    assert.equal(root.querySelector('[data-p="m0"]').querySelector('.preshow__d-cur').textContent, '0');
    assert.equal(root.querySelector('[data-p="m1"]').querySelector('.preshow__d-cur').textContent, '9');

    root.querySelector('[data-p="sun-btn"]').dispatch('click');
    root.dispatch('click', { button: 2 }); // right-click ignored
    assert.equal(sunCount, 1);

    // 3. Final 10 seconds switches to single-number heartbeat
    const eightSec = new Date(Date.now() + 8_500).toISOString();
    handle.update({ phase: 'waiting', scheduledAt: eightSec, when: 'Today at 4:00 PM EST' });
    assert.equal(root.dataset.pstate, 'final');
    assert.equal(root.querySelector('[data-p="kicker"]').textContent, 'Almost time');
    assert.equal(root.querySelector('[data-p="digits"]').hidden, true);
    assert.equal(root.querySelector('[data-p="final"]').hidden, false);
    assert.equal(root.querySelector('[data-p="final"]').textContent, '8');

    // 4. Going Live / Camera connecting uses makeover reveal wording (never "showtime")
    handle.update({ phase: 'connecting', scheduledAt: eightSec, when: 'Today at 4:00 PM EST' });
    assert.equal(root.dataset.pstate, 'connecting');
    assert.equal(root.querySelector('[data-p="kicker"]').textContent, 'Going live');
    assert.equal(root.querySelector('[data-p="msg"]').textContent, 'The reveal is starting any second');
    assert.doesNotMatch(root.querySelector('[data-p="msg"]').textContent, /showtime|lights up/i);

    // 5. Open hands off keyboard focus cleanly to [data-stage], hides overlay, and never fires onSun once open
    globalThis.document.activeElement = root.querySelector('[data-p="sun-btn"]');
    handle.update({ phase: 'open' });
    assert.equal(root.hidden, true);
    assert.equal(stage.focused, true);
    assert.equal(root.dataset.pstate, 'open');
    root.querySelector('[data-p="sun-btn"]').dispatch('click');
    assert.equal(sunCount, 1);

    // 6. Destroy cleans up visibility listener
    handle.destroy();
    assert.equal(docListeners.get('visibilitychange')?.size || 0, 0);
  });
});

test('late arrivals and reconnect recoveries never bloom over playing live video (non-reduced motion)', () => {
  withDom(false, () => {
    const { root } = makeRoot();
    const handle = createPreShow(root);

    // Late arrival straight to live video: hidden -> open must stay hidden with zero bloom
    handle.update({ phase: 'open' });
    assert.equal(root.hidden, true);
    assert.equal(root.hasAttribute('data-bloom'), false);

    // Normal waiting -> open DOES celebrate with sunrise bloom
    const fiveMin = new Date(Date.now() + 5 * 60 * 1000).toISOString();
    handle.update({ phase: 'waiting', scheduledAt: fiveMin, when: 'Today at 4:00 PM EST' });
    handle.receiveSun(3);
    assert.equal(root.hidden, false);
    handle.update({ phase: 'open' });
    assert.equal(root.hasAttribute('data-bloom'), true);

    // Reconnect recovery: open -> hidden -> open must NOT re-bloom
    handle.update({ phase: 'hidden' });
    assert.equal(root.hidden, true);
    assert.equal(root.hasAttribute('data-bloom'), false);
    handle.update({ phase: 'open' });
    assert.equal(root.hidden, true);
    assert.equal(root.hasAttribute('data-bloom'), false);

    handle.destroy();
  });
});

test('fallback copy when past scheduled time handles normal and delayed wording', () => {
  withDom(true, () => {
    const { root } = makeRoot();
    const handle = createPreShow(root);

    const past = new Date(Date.now() - 30_000).toISOString();
    handle.update({ phase: 'waiting', scheduledAt: past, when: 'Any moment now' });
    assert.equal(root.querySelector('[data-p="kicker"]').textContent, 'Makeover reveal');
    assert.equal(root.querySelector('[data-p="msg"]').textContent, 'Any moment now');

    handle.update({ phase: 'waiting', scheduledAt: past, when: 'Running a little late', update: 'Back in 5 minutes' });
    assert.equal(root.querySelector('[data-p="msg"]').textContent, 'Running a little late, stay right here');
    assert.equal(root.querySelector('[data-p="upd"]').textContent, 'Back in 5 minutes');
    assert.equal(root.querySelector('[data-p="upd"]').hidden, false);

    handle.destroy();
  });
});
