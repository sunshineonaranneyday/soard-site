/**
 * Board QA round 16, the polish before Peter sees it (Nov 29 2026)
 *   1  JobTread's projects not read: where the families are drawn at their application's step (Makeovers, Home's card),
 *      only Makeovers' JobTread sentence is said, the projects part's words in its place, never "The makeovers couldn't
 *      load" over the families drawn just below it (../public/admin/board/lifecycle.js JobsNote); a family's page keeps
 *      its reveal day, found by its own page; Home's notes stand as far from the board as Makeovers'
 *   2  Home's Makeovers underway tile: a note saying a part couldn't load comes after the tile's counts
 *   3  Beside Try again the words end at what happened, the button doing the rest (../public/admin/board/unread.js
 *      beforeTryAgain): Makeovers, a family's page, Home's card, the page that didn't open, a note or motion not saved
 *   4  Board's Every file: the Board sees it switch's label never wraps while there's room (its CSS)
 *   5  Run it's Waiting on you: notes stacked in a list are apart by the card's rhythm (its CSS)
 * The geometry of 1, 2, 4 and 5 in the browser: scripts/test-board-round16-member.mjs M10, test-board-round16-admin.mjs
 * and test-advisory-round28.mjs. Made-up people only. Run: node --test tests/board-round16-polish.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const { El, settle, words, all, unreadSaid } = await import('./lib/mini-dom.mjs');
const { render, h } = await import('../public/admin/vendor.js');
const unread = await import('../public/admin/board/unread.js');
const familyParts = await import('../public/admin/board/family-parts.js');
const lifecycle = await import('../public/admin/board/lifecycle.js');
const { FamiliesPage, FamilyPage } = await import('../public/admin/board/families.js');

const ROOT = new URL('..', import.meta.url).pathname;
const src = (f) => readFileSync(`${ROOT}${f}`, 'utf8');
async function draw(vnode, root = new El('div')) { render(vnode, root); await settle(); return root; }
const realFetch = globalThis.fetch;
/** The families' answers as the server gives them (made up): JobTread read or not (`jobs`) */
const FAMILIES = (jobs) => ({ ok: true, jobs, at: new Date().toISOString(), application: { open: false, year: '2027' }, makeovers: [],
  families: [{ id: 'acctIris01', name: 'Iris Example', kind: 'family', status: 'Approved', stage: 'approved', jobId: 'jIris', season: '2027', types: ['Bedroom'], city: 'Roswell', page: '/kids/iris-2026/', score: null }] });
const FAMILY = (jobs) => ({ ok: true, family: { ...FAMILIES(jobs).families[0], facts: {}, cards: [], media: { application: null, video: null, photos: [], unavailable: false }, jobs } });
const REVEALS = [{ slug: 'iris-2026', name: 'Iris', confirmed: true, date: '2026-12-08' }];
function answer(map) {
  globalThis.fetch = async (input) => {
    const url = String(input?.url || input);
    for (const [re, a] of map) if (re.test(url)) return Response.json(a.body, { status: a.status || 200 });
    return Response.json({ ok: false }, { status: 404 });
  };
}
const JOBTREAD = 'JobTread can’t be reached right now, so each family’s step is their application’s.';

test('r16 polish 1: JobTread’s projects not read: where the families are drawn, only Makeovers’ JobTread sentence, never “The makeovers couldn’t load”', async () => {
  try {
    for (const jobs of [false, true]) {
      answer([[/\?families/, { body: FAMILIES(jobs) }]]);
      familyParts.cache.list = null;
      const home = await draw(h(lifecycle.MakeoversCard, { n: { projects: null, reveals: [] }, lost: true, again: 1 }));
      const page = await draw(h(FamiliesPage, { view: 'board', again: 1, projects: null, reveals: [], lost: true }));
      for (const [name, root] of [['Home', home], ['Makeovers', page]]) {
        const t = words(root);
        const said = unreadSaid(root);
        assert.match(t, /Iris Example/, `${name}: the families drawn`);
        assert.ok(!said.some(([, x]) => x === unread.UNREAD_WORDS.projects) && !t.includes(unread.UNREAD_WORDS.projects), `${name}, JobTread ${jobs ? 'read' : 'not read'} by the families: never “The makeovers couldn’t load” over them: ${JSON.stringify(said)}`);
        const notes = all(root, (e) => /\blc-note\b/.test(e.getAttribute('class') || ''));
        assert.equal(notes.length, 1, `${name}: one note (${notes.map(words).join(' | ')})`);
        assert.equal(words(notes[0]), jobs ? unread.unreadWords('projects', 'cards') : JOBTREAD, name);
        assert.equal(notes[0].getAttribute('data-unread'), 'projects', `${name}: the projects part’s words in its place`);
        render(null, root);
      }
    }
    // Nothing drawn (the families not read either): there, the makeovers couldn't load is said
    answer([[/\?families/, { status: 503, body: { ok: false, error: 'The makeovers couldn’t load just now. Reload in a moment.' } }]]);
    familyParts.cache.list = null;
    const none = await draw(h(lifecycle.MakeoversCard, { n: { projects: null, reveals: [] }, lost: true, again: 1 }));
    assert.ok(unreadSaid(none).some(([p, x]) => p === 'projects' && x === unread.UNREAD_WORDS.projects), JSON.stringify(unreadSaid(none)));
    render(null, none);
    // A family's page: their reveal day is their own page's, said with JobTread's projects not read; their step said in
    // Makeovers' words only when it's their application's
    for (const jobs of [true, false]) {
      answer([[/\?family=/, { body: FAMILY(jobs) }]]);
      familyParts.cache.one.clear();
      const one = await draw(h(FamilyPage, { id: 'acctIris01', again: 1, reveals: REVEALS, lost: true }));
      const t = words(one);
      assert.ok(!t.includes(unread.UNREAD_WORDS.projects), t.slice(0, 300));
      assert.match(t, /Dec 8/, 'their reveal day, from their own page');
      assert.equal(t.includes('JobTread can’t be reached right now, so their step is their application’s.'), !jobs);
      render(null, one);
    }
    // Home's notes stand off the board as Makeovers' do (its grid gap): measured in the browser too (M10)
    assert.match(src('public/admin/board/portal.css'), /\.lc > \.lc-note \+ :not\(\.lc-note\) \{ margin-top: 1rem; \}/);
    assert.match(src('public/admin/board/portal.css'), /\.bf \{ display: grid; gap: 1rem; \}/);
  } finally { globalThis.fetch = realFetch; }
});

test('r16 polish 2: Home’s tile draws a note saying a part couldn’t load after its counts, never between them', () => {
  const page = src('public/admin/board/portal.js');
  const at = page.indexOf('function Figures(');
  const body = page.slice(at, page.indexOf('\n}\n', at));
  const order = ['${t.noteUnread ? null : tileNote(t)}', '${t.aside ?', '${t.noteUnread ? tileNote(t) : null}'].map((x) => body.indexOf(x));
  assert.ok(order.every((i) => i > 0) && order[0] < order[1] && order[1] < order[2], `the unread note after the aside: ${order}`);
});

test('r16 polish 3: beside Try again the words end at what happened, the button doing the rest; without one they stay whole', async () => {
  const b = unread.beforeTryAgain;
  assert.equal(b('The makeovers couldn’t load just now. Reload in a moment.'), 'The makeovers couldn’t load just now.');
  assert.equal(b('The board page couldn’t load just now. Please try again in a moment.'), 'The board page couldn’t load just now.');
  assert.equal(b('We couldn’t save that just now, so nothing was changed. Please try again in a moment.'), 'We couldn’t save that just now, so nothing was changed.');
  assert.equal(b('We couldn’t check your sign-in just now. Please try again in a moment.'), 'We couldn’t check your sign-in just now.');
  assert.equal(b('The site didn’t answer, so we can’t tell yet whether that was saved. Reload the page in a moment to see.'), 'The site didn’t answer, so we can’t tell yet whether that was saved. Reload the page in a moment to see.', 'a reload to see what happened is said');
  assert.equal(b('That family isn’t on the board page'), 'That family isn’t on the board page');
  try {
    answer([[/\?families/, { status: 503, body: { ok: false, error: 'The makeovers couldn’t load just now. Reload in a moment.' } }], [/\?family=/, { status: 503, body: { ok: false, error: 'The makeovers couldn’t load just now. Reload in a moment.' } }]]);
    familyParts.cache.list = null; familyParts.cache.one.clear();
    const list = await draw(h(FamiliesPage, { view: 'board', again: 1, projects: null }));
    const one = await draw(h(FamilyPage, { id: 'acctIris01', again: 1 }));
    const home = await draw(h(lifecycle.MakeoversCard, { n: { projects: { building: [], waiting: [] }, reveals: [] }, again: 1 }));
    for (const [name, root] of [['Makeovers', list], ['a family’s page', one], ['Home’s card', home]]) {
      const t = words(root);
      assert.ok(all(root, (e) => e.localName === 'button' && words(e) === 'Try again').length === 1, `${name}: Try again`);
      assert.ok(t.includes('The makeovers couldn’t load just now.') && !/Reload in a moment|try again in a moment/i.test(t), `${name}: ${t.slice(0, 300)}`);
      render(null, root);
    }
  } finally { globalThis.fetch = realFetch; }
  // Every Try again on the board page goes by it: the page that didn't open, a chair's note, a motion, a review note
  assert.match(src('public/admin/board/portal.js'), /: beforeTryAgain\(fail\.error\)\}<\/p>\s*<p class="bp-btns bp-btns--center">/);
  assert.match(src('public/admin/board/portal.js'), /The motion isn’t saved: \$\{beforeTryAgain\(st\)\} <button/);
  assert.match(src('public/admin/board/chair.js'), /Not saved: \$\{beforeTryAgain\(st\)\} <button/);
  assert.match(src('public/admin/board/review.js'), /Not saved: \$\{beforeTryAgain\(st\)\} <button/);
});

test('r16 polish 4 and 5: the Board sees it switch sizes to its label, which never wraps; Waiting on you’s notes stand apart', () => {
  const ui = src('public/admin/board-ui.js');
  const seen = ui.match(/\.bf-seen \{[^}]*\}/)[0];
  assert.ok(!/\bwidth:/.test(seen), `no fixed width that wraps its label: ${seen}`);
  assert.match(ui, /\.bf-seen__t \{ display: inline-grid; white-space: nowrap; \}/);
  assert.match(ui, /\.bf-seen__t::after \{ content: 'Board sees it';/, 'as wide as its longer label, so switching never moves what’s beside it');
  assert.ok(!/\.agx-more \.bf-seen \{ width/.test(ui), 'no width of its own for the agenda’s files: the one rule');
  const adv = src('public/admin/advisory-admin.js');
  assert.match(adv, /\.ar-unsure, \.ar-sendlist \{ gap: 8px; \}/);
  assert.match(adv, /\.ar-unsure > li \+ li, \.ar-sendlist > li \+ li \{ border-top: none; \}/);
});
