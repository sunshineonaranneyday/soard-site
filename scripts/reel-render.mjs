#!/usr/bin/env node
/**
 * A reveal's Reel with its words on it: the title the whole way and what's said, drawn by Chrome in the
 * site's own look (functions/api/_reel-look.js) and laid over the clip by ffmpeg.
 *
 * The site sends each reveal's cut here through GitHub Actions (.github/workflows/reel-render.yml, started by
 * functions/api/_reel-render.js with a repository_dispatch), because a Worker can't run ffmpeg. The runner
 * holds no keys: the spec carries the clip's public address and a one-time Stream upload address, and the
 * site watches Stream for the finished video.
 *
 *   node scripts/reel-render.mjs --spec spec.json --out dir [--upload [<one-time Stream URL>]] [--stills]
 *
 * spec: { clipUrl, title, label?, said: [{ start, end, text }], upload?, cover?: { frames | frameUrl, name, room,
 *         label }, thumbs?: [{ photoUrl, name, room, label }] }
 * --upload alone sends reel.mp4 to the spec's `upload` (what the site dispatches); its address is never printed.
 * --stills also draws cover.jpg and thumb-N.jpg (previews on a Mac; the site draws its own with Browser Rendering).
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { coverHtml, thumbHtml, overlayHtml, facesHtml, saidPlace } from '../functions/api/_reel-look.js';

const args = process.argv.slice(2);
const flag = (n) => { const i = args.indexOf(`--${n}`); return i < 0 ? null : (args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : true); };

const FFMPEG = process.env.FFMPEG || 'ffmpeg';
const FFPROBE = process.env.FFPROBE || 'ffprobe';

async function browser() {
  const chrome = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium-browser'].find((p) => existsSync(p));
  let pp;
  try { pp = (await import('puppeteer')).default; } catch { pp = (await import('puppeteer-core')).default; }
  return pp.launch({ headless: true, args: ['--no-sandbox', '--font-render-hinting=none', '--force-color-profile=srgb'], ...(chrome ? { executablePath: chrome } : {}) });
}

async function draw(b, html, { width, height, file, type = 'png', transparent = false }) {
  const page = await b.newPage();
  await page.setViewport({ width, height, deviceScaleFactor: 1 });
  await page.setContent(html, { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction('window.__ready === true', { timeout: 60000 });
  const placed = await page.evaluate(() => ({ placed: window.__placed || null, error: window.__placeError || null }));
  await page.screenshot({ path: file, type, ...(type === 'jpeg' ? { quality: 92 } : {}), omitBackground: transparent, clip: { x: 0, y: 0, width, height } });
  await page.close();
  return placed;
}

/** Where what's said goes: frames from across the clip, their faces found, the band that covers fewest */
async function saidY(b, clip, total, dir) {
  const srcs = [];
  for (let i = 0; i < 6; i++) {
    const t = (total * (i + 0.5)) / 6;
    const f = join(dir, `look-${i}.jpg`);
    execFileSync(FFMPEG, ['-y', '-loglevel', 'error', '-ss', t.toFixed(2), '-i', clip, '-frames:v', '1', '-vf', 'scale=540:-2', '-q:v', '4', f]);
    srcs.push(`data:image/jpeg;base64,${readFileSync(f).toString('base64')}`);
  }
  const page = await b.newPage();
  try {
    await page.setContent(facesHtml(), { waitUntil: 'load', timeout: 60000 });
    await page.waitForFunction('window.__ready === true', { timeout: 30000 });
    const frames = await page.evaluate((s) => window.facesIn(s), srcs);
    const y = saidPlace(frames);
    console.log(`faces in the clip: ${frames.map((f) => f.faces.length).join(', ')}; what's said at y ${y}`);
    return y;
  } catch (e) {
    console.log(`no faces looked for (${e.message}); what's said at the usual place`);
    return undefined;
  } finally {
    await page.close();
  }
}

async function download(url, file) {
  const res = await fetch(url, { signal: AbortSignal.timeout(180000) });
  if (!res.ok) throw new Error(`the clip answered ${res.status}`);
  writeFileSync(file, Buffer.from(await res.arrayBuffer()));
}

const duration = (file) => Number(execFileSync(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]).toString().trim());

/** The stretches of the clip and what's said in each ('' for none) */
export function stretches(said, total) {
  const cuts = new Set([0, total]);
  for (const l of said || []) { if (l.start > 0 && l.start < total) cuts.add(l.start); if (l.end > 0 && l.end < total) cuts.add(l.end); }
  const at = [...cuts].sort((a, b) => a - b);
  const list = [];
  for (let i = 0; i < at.length - 1; i++) {
    const mid = (at[i] + at[i + 1]) / 2;
    const line = (said || []).find((l) => l.start <= mid && l.end > mid);
    const text = line ? line.text : '';
    const last = list[list.length - 1];
    if (last && last.text === text) last.end = at[i + 1]; else list.push({ start: at[i], end: at[i + 1], text });
  }
  return list;
}

async function main() {
  const t0 = Date.now();
  const specPath = flag('spec');
  const out = resolve(flag('out') || 'reel-out');
  if (!specPath) { console.error('usage: node scripts/reel-render.mjs --spec spec.json --out dir [--upload url] [--stills]'); process.exit(2); }
  const spec = JSON.parse(specPath === '-' ? readFileSync(0, 'utf8') : readFileSync(specPath, 'utf8'));
  mkdirSync(out, { recursive: true });
  const clip = join(out, 'clip.mp4');
  if (spec.clipUrl) await download(spec.clipUrl, clip);
  else if (spec.clipFile) writeFileSync(clip, readFileSync(spec.clipFile));
  const total = duration(clip);
  const b = await browser();
  try {
    if (flag('stills')) {
      if (spec.cover) console.log('cover', JSON.stringify(await draw(b, coverHtml(spec.cover), { width: 1080, height: 1920, file: join(out, 'cover.jpg'), type: 'jpeg' })));
      if (spec.thumb) console.log('thumb', JSON.stringify(await draw(b, thumbHtml(spec.thumb), { width: 1280, height: 720, file: join(out, 'thumb.jpg'), type: 'jpeg' })));
      for (const [i, t] of (spec.thumbs || []).entries()) console.log(`thumb-${i + 1}`, JSON.stringify(await draw(b, thumbHtml(t), { width: 1280, height: 720, file: join(out, `thumb-${i + 1}.jpg`), type: 'jpeg' })));
    }
    const y = spec.saidY ?? await saidY(b, clip, total, out);
    // One picture per thing said (and one with only the title), each drawn once
    const parts = stretches(spec.said, total);
    const files = new Map();
    for (const p of parts) {
      if (files.has(p.text)) continue;
      const file = join(out, `words-${files.size}.png`);
      await draw(b, overlayHtml({ title: spec.title, label: spec.label ?? 'Reveal day', caption: p.text, saidY: y }), { width: 1080, height: 1920, file, transparent: true });
      files.set(p.text, file);
    }
    // ffmpeg's concat list: each picture for its stretch (the last named twice, as concat wants)
    const list = parts.map((p) => `file '${files.get(p.text)}'\nduration ${(p.end - p.start).toFixed(3)}`);
    list.push(`file '${files.get(parts[parts.length - 1].text)}'`);
    writeFileSync(join(out, 'words.txt'), list.join('\n') + '\n');
  } finally {
    await b.close();
  }
  const video = join(out, 'reel.mp4');
  execFileSync(FFMPEG, ['-y', '-loglevel', 'error',
    '-i', clip,
    '-f', 'concat', '-safe', '0', '-i', join(out, 'words.txt'),
    '-filter_complex', '[0:v]scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30[bg];[1:v]format=rgba,fps=30[w];[bg][w]overlay=0:0:eof_action=repeat:format=auto,format=yuv420p[v]',
    '-map', '[v]', '-map', '0:a?',
    '-c:v', 'libx264', '-preset', 'slow', '-crf', '18', '-profile:v', 'high', '-level', '4.1', '-r', '30', '-g', '60',
    '-c:a', 'aac', '-b:a', '192k', '-ar', '48000',
    '-t', String(total), '-movflags', '+faststart', video], { stdio: 'inherit' });
  console.log(`reel.mp4: ${total.toFixed(1)} s in ${((Date.now() - t0) / 1000).toFixed(1)} s`);

  const upload = flag('upload') === true ? spec.upload : flag('upload');
  if (upload) {
    const form = new FormData();
    form.append('file', new Blob([readFileSync(video)], { type: 'video/mp4' }), 'reel.mp4');
    const res = await fetch(upload, { method: 'POST', body: form, signal: AbortSignal.timeout(300000) });
    if (!res.ok) throw new Error(`Stream refused the upload: ${res.status} ${(await res.text()).slice(0, 300)}`);
    console.log('uploaded to Stream');
  }
}

if (process.argv[1] && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])) main().catch((e) => { console.error(e.stack || e.message); process.exit(1); });
