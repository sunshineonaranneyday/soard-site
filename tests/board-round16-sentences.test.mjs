/**
 * Board QA round 16 (Nov 29 2026), found in the full check after the fixes were joined: the site's own words may end in
 * a full stop or not ("That meeting was deleted a moment ago." beside "That meeting isn’t on the board page"), and the
 * board page put one after them anyway: "This can’t be saved now. That meeting was deleted a moment ago.. Copy what
 * you wrote so it isn’t lost". One rule, `sentence` in board-shared.js, for Board and the board page alike: words said
 * and then gone on from end their sentence once, an ending already there kept as it is.
 *   S1  `sentence` adds a full stop only where none is, and Board's own copy is the same one
 *   S2  no place on Board or the board page puts a full stop straight after the site's words (an error, a why, a
 *       refusal kept to say): each goes through `sentence`
 * Run: node --test tests/board-round16-sentences.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { sentence } from '../public/admin/board-shared.js';

const ROOT = new URL('..', import.meta.url).pathname;

test('r16 S1: sentence ends the words once: a full stop added only where no ending is', () => {
  const cases = [
    ['That meeting was deleted a moment ago.', 'That meeting was deleted a moment ago.'],
    ['That meeting isn’t on the board page', 'That meeting isn’t on the board page.'],
    ['  That meeting isn’t on the board page  ', 'That meeting isn’t on the board page.'],
    ['Do they sign the new version?', 'Do they sign the new version?'],
    ['Not again!', 'Not again!'],
    ['Still reading…', 'Still reading…'],
    ['It said “Read it again, then sign.”', 'It said “Read it again, then sign.”'],
    ['Google didn’t take the change (it said "quota.")', 'Google didn’t take the change (it said "quota.")'],
    ['Google didn’t take the change (quota)', 'Google didn’t take the change (quota).'],
    ['', ''],
    [null, ''],
    [undefined, ''],
  ];
  for (const [t, want] of cases) assert.equal(sentence(t), want, `sentence(${JSON.stringify(t)})`);
});

test('r16 S1: Board’s own sentence is the board page’s one, so the two never say a refusal differently', () => {
  const ui = readFileSync(join(ROOT, 'public/admin/board-ui.js'), 'utf8');
  assert.match(ui, /export \{ sentence \} from '\.\/board-shared\.js';/, 'board-ui.js passes on board-shared’s sentence');
  assert.doesNotMatch(ui, /export const sentence\b/, 'board-ui.js keeps no copy of its own');
  const admin = readFileSync(join(ROOT, 'public/admin/board-admin.js'), 'utf8');
  assert.doesNotMatch(admin, /const ended = \(t\)/, 'board-admin.js keeps no copy of its own');
});

test('r16 S2: no place puts a full stop straight after the site’s words: each goes through sentence', () => {
  const files = [
    ...readdirSync(join(ROOT, 'public/admin')).filter((f) => /^board-.*\.js$/.test(f)).map((f) => `public/admin/${f}`),
    ...readdirSync(join(ROOT, 'public/admin/board')).filter((f) => f.endsWith('.js')).map((f) => `public/admin/board/${f}`),
  ];
  assert.ok(files.length > 20, `the board’s files found (${files.length})`);
  // (an interpolation holding the site's words, an error, a why or a stuck refusal, then a full stop: "${j.error}.")
  const SITE_WORDS = /\$\{[^{}`]*(?:\.error\b|\bwhy\b|\bstuck\b|\.message\b)[^{}`]*\}\.(?!\.)/g;
  const found = [];
  for (const f of files) {
    const lines = readFileSync(join(ROOT, f), 'utf8').split('\n');
    lines.forEach((l, i) => { for (const m of l.matchAll(SITE_WORDS)) found.push(`${f}:${i + 1}: ${m[0]}`); });
  }
  assert.deepEqual(found, [], 'every one says them through sentence()');
});

test('r16 S2: the board page’s report says a refusal and a failed save each with one full stop', () => {
  const portal = readFileSync(join(ROOT, 'public/admin/board/portal.js'), 'utf8');
  assert.match(portal, /This can’t be saved now\.<\/strong> \$\{sentence\(stuck\)\} Copy what you wrote/);
  assert.match(portal, /Not saved: \$\{sentence\(st\.why\)\} It tries again by itself\./);
  const said = (stuck) => `This can’t be saved now. ${sentence(stuck)} Copy what you wrote so it isn’t lost; this device keeps it too.`;
  assert.equal(said('That meeting was deleted a moment ago.'), 'This can’t be saved now. That meeting was deleted a moment ago. Copy what you wrote so it isn’t lost; this device keeps it too.');
  assert.equal(said('That meeting isn’t on the board page'), 'This can’t be saved now. That meeting isn’t on the board page. Copy what you wrote so it isn’t lost; this device keeps it too.');
});
