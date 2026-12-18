/**
 * Regression tests for Live Theater commenting UX on desktop and mobile:
 *   1. Mobile docked composer uses bottom: var(--kb) (no transform) so iOS WebKit caret/hit-testing stays aligned.
 *   2. Status/confirmation/held/error notes stay visible after blur on mobile (and landscape SIDE) and docked
 *      resting height releases when a note is showing.
 *   3. Mobile docked composer CSS is scoped to data-place="hero" (never collapses/flips data-place="section").
 *   4. Closed messages on mobile (past reveal archives) render cleanly as the bottom of the messages card.
 *   5. Submitting uses aria-disabled (never drops focus via disabled=true); successful mobile docked post blurs
 *      the keyboard; desktop post from name field moves focus to message body; Enter in name field with empty body
 *      advances to body without an error; Android beforeinput insertLineBreak submits; multiline paste preserves caret.
 *   6. Scroll restoreTimer is cancelled by user touch/scroll/latest-click after blur.
 *   7. Desktop Theater compact empty prompt opens the messages drawer, and data-msgs-open clears below 1200px or !party.
 *
 * Run: node --test tests/live-messages-ui.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const astro = readFileSync('src/components/live/LiveMessages.astro', 'utf8');
const ts = readFileSync('src/utils/live-messages.ts', 'utf8');
const page = readFileSync('src/components/live/LivePage.astro', 'utf8');

test('LiveMessages.astro: mobile docked bar uses bottom: var(--kb) without transform and raises z-index on focus', () => {
  assert.match(astro, /bottom:\s*var\(--kb,\s*0px\);/);
  assert.doesNotMatch(astro, /transform:\s*translateY\(calc\(-1 \* var\(--kb/);
  assert.match(astro, /\.msgs\[data-place='hero'\]\s+\.msgs__compose:has\(\.msg-form:not\(\[hidden\]\)\):focus-within\s*\{\s*z-index:\s*1050;\s*\}/);
});

test('LiveMessages.astro: status/confirmation/error notes remain visible after blur on mobile and landscape', () => {
  // Resting fixed height only applies when no non-empty note is displayed
  assert.match(astro, /\.msgs\[data-place='hero'\]\s+\.msgs__compose:has\(\.msg-form:not\(\[hidden\]\)\):not\(:focus-within\):not\(:has\(\.remind-note:not\(:empty\)\)\)\s*\{\s*height:\s*var\(--live-dock\);\s*\}/);
  // .remind-note is NOT hidden on :not(:focus-within) in mobile portrait or landscape SIDE
  assert.doesNotMatch(astro, /:not\(:focus-within\)\s+\.remind-note\s*\{\s*display:\s*none;/);
});

test('LiveMessages.astro: docked mobile rules are scoped to data-place="hero" so section form stays intact', () => {
  const start = astro.indexOf("/* (PHONE without SIDE: src/utils/live-media.ts, PHONE_UPRIGHT) */");
  const end = astro.indexOf("/* A tablet held upright is a big phone");
  assert.ok(start > 0 && end > start);
  const mobileBlock = astro.slice(start, end);
  // Every .msgs__compose rule in the PHONE_UPRIGHT block must be scoped under .msgs[data-place='hero']
  const bareComposeRules = mobileBlock.match(/^\s*\.msgs__compose/gm) || [];
  assert.deepEqual(bareComposeRules, [], 'no unscoped .msgs__compose rules in PHONE_UPRIGHT media block');
});

test('LiveMessages.astro: closed messages card on mobile has a rounded card bottom instead of detached square box', () => {
  assert.match(astro, /\.msgs\[data-place='hero'\]:has\(\.msg-form\[hidden\]\)\s*>\s*\.msgs__feed\s*\{\s*border-radius:\s*0;\s*border-bottom:\s*0;\s*\}/);
  assert.match(astro, /\.msgs\[data-place='hero'\]\s+\.msgs__compose:has\(\.msg-form\[hidden\]\)\s*\{[^}]*border-radius:\s*0 0 20px 20px;/);
});

test('LiveMessages.astro & LivePage.astro: desktop compact empty state is clickable and data-msgs-open clears cleanly', () => {
  assert.match(astro, /\.msg-empty:not\(\[hidden\]\)\s*\{[^}]*cursor:\s*pointer;/);
  assert.match(page, /\[data-msgs="write"\],\s*\[data-msgs="empty"\]/);
  assert.match(page, /const onTheaterWide\s*=\s*\(\)\s*=>\s*\{[\s\S]*?hero\.removeAttribute\('data-msgs-open'\)/);
  assert.match(page, /if \(!party\) \{ give\?\.close\(\); closeSponsors\(\); hero\.removeAttribute\('data-msgs-open'\); \}/);
  // Fixed compose bar is excluded from resize scrollIntoView
  assert.match(page, /getComputedStyle\(fixedCompose\)\.position === 'fixed'/);
});

test('live-messages.ts: keyboard positioning, aria-disabled submit, name-to-body Enter, Android beforeinput, and restoreTimer guard', () => {
  // Layout viewport measured from compose rect + kbNow, with clamped negative offsetTop
  assert.match(ts, /const layoutBottom = rect\.height > 0 \? rect\.bottom \+ kbNow : innerHeight;/);
  assert.match(ts, /const visualBottom = Math\.max\(0, vv\.offsetTop\) \+ vv\.height;/);
  // aria-disabled instead of btn.disabled (which would drop focus on submit)
  assert.match(ts, /btn\.setAttribute\('aria-disabled', 'true'\)/);
  assert.match(ts, /btn\.removeAttribute\('aria-disabled'\)/);
  assert.doesNotMatch(ts, /btn\.disabled\s*=\s*true/);
  // Enter in name field advances to body when empty; Android beforeinput insertLineBreak submits
  assert.match(ts, /nameInput\?\.addEventListener\('keydown'/);
  assert.match(ts, /bodyInput\?\.addEventListener\('beforeinput'/);
  assert.match(ts, /e\.inputType === 'insertLineBreak'/);
  // Docked mobile post blurs keyboard; desktop post from name field moves focus to body
  assert.match(ts, /if \(docked\(\)\) \{[\s\S]*?act\.blur\(\);/);
  assert.match(ts, /else if \(document\.activeElement === nameInput\) \{\s*bodyInput\?\.focus\(/);
  // restoreTimer cancelled on touchstart / latest click
  assert.match(ts, /addEventListener\('touchstart', cancelRestore/);
  assert.match(ts, /latest\?\.addEventListener\('click',\s*\(\)\s*=>\s*\{\s*cancelRestore\(\);/);
});
