/**
 * One photo at one width has one URL (src/utils/cf-image.ts): without a height
 * nothing is cropped, so fit=cover and gravity are left off, and a kid's hero
 * and the same photo in their gallery are the same download.
 * Run: node --test tests/cf-image-urls.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';

const code = buildSync({ entryPoints: ['src/utils/cf-image.ts'], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent' }).outputFiles[0].text;
const { cfSrcset, cfUrl, cfRaw, resizeOnly, CF_BASE } = await import(`data:text/javascript,${encodeURIComponent(code)}`);

const id = 'kids/example/hero-photo';

test('a width-only resize has one URL, whatever crop options came with it', () => {
  const hero = cfSrcset(id, [600, 1200], { fit: 'cover', gravity: 'face' });
  const gallery = cfSrcset(id, [600, 1200]);
  assert.equal(hero, gallery);
  assert.equal(hero, `${CF_BASE}/${id}/w=600,q=85,metadata=none 600w, ${CF_BASE}/${id}/w=1200,q=85,metadata=none 1200w`);
  assert.equal(cfRaw(id, 'w=1200,fit=cover,gravity=face,q=85,metadata=none'), `${CF_BASE}/${id}/w=1200,q=85,metadata=none`);
  assert.equal(cfUrl(id, { w: 900, fit: 'cover', gravity: 'face' }), `${CF_BASE}/${id}/w=900,q=85,metadata=none`);
});

test('a crop keeps its fit and gravity', () => {
  assert.equal(cfUrl(id, { w: 400, h: 460, fit: 'cover', gravity: 'face' }), `${CF_BASE}/${id}/w=400,h=460,fit=cover,gravity=face,q=85,metadata=none`);
  assert.match(cfSrcset(id, [180], { fit: 'cover', gravity: 'face', aspectRatio: 1.15 }), /w=180,h=207,fit=cover,gravity=face,q=85/);
  assert.equal(resizeOnly('w=260,h=347,fit=cover,gravity=face,q=70'), 'w=260,h=347,fit=cover,gravity=face,q=70');
});

test('other fits are not touched', () => {
  assert.equal(resizeOnly('w=600,fit=contain,q=80'), 'w=600,fit=contain,q=80');
  assert.equal(cfUrl(id, { w: 600, fit: 'scale-down' }), `${CF_BASE}/${id}/w=600,fit=scale-down,q=85,metadata=none`);
});

// Since Cloudflare's Nov 18 2026 Images update, a trim it can't read fails the whole image with a 400 instead of
// being skipped: the home page's partner logos asked for trim=20 and every one showed as a broken image (Dec 9 2026).
test('every trim the site asks Cloudflare for is one it accepts', async () => {
  const { readFileSync, readdirSync } = await import('node:fs');
  const { join } = await import('node:path');
  const files = ['src', 'functions', 'public/admin'].flatMap((dir) =>
    readdirSync(dir, { recursive: true }).filter((f) => /\.(astro|ts|js|mjs)$/.test(f)).map((f) => join(dir, f)));
  // border or color trims the white edges; four sides top;right;bottom;left in pixels (or 0-1, or 0p-100p); (…) the structured form
  const side = String.raw`(?:\d+(?:\.\d+)?p?)`;
  const accepted = new RegExp(String.raw`^(?:border|color|\(.+\)|${side};${side};${side};${side})$`);
  const found = [];
  for (const file of files) {
    readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      if (/^\s*(\/\/|\/\*|\*|<!--|\{\/\*)/.test(line)) return; // a comment that mentions trim=
      const code = line.replace(/\$\{[^}]*\}/g, '0'); // a crop worked out at run time counts as a number
      for (const [, value] of code.matchAll(/(?<![\w.])trim=(\([^)]*\)|[^,'"`\s&)]+)/g)) {
        found.push(value);
        assert.match(value, accepted, `${file}:${i + 1} asks for trim=${value}, which Cloudflare refuses with a 400`);
      }
    });
  }
  assert.ok(found.includes('border') && found.length > 5, 'the scan found the site’s trims');
});
