/**
 * Regression test for the Theater plan-compare expand button (.pcmp__enlarge)
 * and carousel arrows (.lrm-nav) on touch screens: global.css sets
 * `button { min-height: 44px }` under `@media (hover: none) and (pointer: coarse)`,
 * which previously stretched the 28x28 rail expand button into a 28x44 vertical egg
 * and ovalled the 42x42 full-size expand button and iPad carousel arrows.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildSync } from 'esbuild';

const load = (entry) =>
  import(
    `data:text/javascript,${encodeURIComponent(
      buildSync({
        entryPoints: [entry],
        bundle: true,
        format: 'esm',
        platform: 'node',
        write: false,
        logLevel: 'silent',
      }).outputFiles[0].text
    )}#${Math.random()}`
  );

test('compareHtml emits the expand button markup and crisp maximize icon', async () => {
  const { compareHtml } = await load('src/utils/live-design-html.ts');
  const pair = {
    existing: { kind: 'as-built', url: 'https://example.com/e.png', badge: 'Existing', alt: 'Existing plan', caption: 'Existing', w: 2400, h: 1600, focus: { x: 0.1, y: 0.1, w: 0.8, h: 0.8 } },
    proposed: { kind: 'proposed', url: 'https://example.com/p.png', badge: 'Proposed', alt: 'Proposed plan', caption: 'Proposed', w: 2400, h: 1600, focus: { x: 0.1, y: 0.1, w: 0.8, h: 0.8 } },
  };
  const html = compareHtml(pair, true, 'pcmp--strip');
  assert.match(html, /class="pcmp pcmp--strip"/);
  assert.match(html, /<button class="pcmp__enlarge" type="button" data-pcmp="enlarge" aria-label="See the plans big">/);
  assert.match(html, /M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7/);
  assert.doesNotMatch(compareHtml(pair, false), /pcmp__enlarge/);
});

test('LiveDesign.astro keeps .pcmp__enlarge perfectly circular across pointer and touch devices', () => {
  const css = readFileSync('src/components/live/LiveDesign.astro', 'utf8');
  const enlargeBlock = css.match(/\.pcmp__enlarge\s*\{[^}]*\}/)?.[0] || '';
  assert.match(enlargeBlock, /width:\s*40px;\s*height:\s*40px;/);
  assert.match(enlargeBlock, /min-width:\s*0;\s*min-height:\s*0;/);
  assert.match(enlargeBlock, /aspect-ratio:\s*1;/);
  assert.match(enlargeBlock, /border-radius:\s*50%;/);
  // Full-size touch cards get a true 44x44 circle without affecting the compact rail strip
  assert.match(css, /\.pcmp:not\(\.pcmp--strip\)\s*>\s*\.pcmp__enlarge\s*\{\s*width:\s*44px;\s*height:\s*44px;\s*\}/);
  // Hover is guarded to hover-capable devices, active has press feedback, dragging fades button out
  assert.match(css, /@media \(hover: hover\)\s*\{\s*\.pcmp__enlarge:hover/);
  assert.match(css, /\.pcmp__enlarge:active\s*\{[^}]*scale\(0\.9\)/);
  assert.match(css, /\.pcmp\.is-dragging\s+\.pcmp__enlarge\s*\{[^}]*opacity:/);
  assert.match(css, /prefers-reduced-motion:\s*reduce\)\s*\{[^}]*\.pcmp__enlarge/);
});

test('LiveDesignRail.astro keeps the mobile and tablet rail expand button square and insulated from global touch min-height', () => {
  const css = readFileSync('src/components/live/LiveDesignRail.astro', 'utf8');
  assert.match(
    css,
    /\.hds-cmp--live\s+\.pcmp__enlarge\s*\{[^}]*width:\s*24px;\s*height:\s*24px;\s*min-width:\s*0;\s*min-height:\s*0;/
  );
  assert.match(css, /\.hds-cmp--live\s+\.pcmp__enlarge::after\s*\{[^}]*inset:\s*-5px;/);
  // Tablet 2-up rail scales up proportionally to 32x32
  assert.match(css, /\.hds-cmp--live\s+\.pcmp__enlarge\s*\{[^}]*width:\s*32px;\s*height:\s*32px;/);
});

test('LiveRoom.astro keeps .lrm-nav circular on touch tablets', () => {
  const css = readFileSync('src/components/live/LiveRoom.astro', 'utf8');
  assert.match(css, /\.lrm-nav\s*\{[^}]*min-width:\s*0;\s*min-height:\s*0;/);
  assert.match(css, /@media \(hover: none\) and \(pointer: coarse\)\s*\{\s*\.lrm-nav\s*\{\s*width:\s*44px;\s*height:\s*44px;/);
});
