#!/usr/bin/env node
// html2video: renders an HTML page to a video, one frame at a time (up to 4K and beyond).
// Needs Node 18+ and FFmpeg on PATH. Browser: Puppeteer downloads Chrome on npm install.
import puppeteer from 'puppeteer';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const HELP = `Usage: node render.mjs <scene.html | URL> <output.mp4|.mov|.png> [options]

  --4k              render 3840x2160 (1920x1080 layout at 2x pixel density)
  --width N         layout width in CSS pixels      (default 1920)
  --height N        layout height in CSS pixels     (default 1080)
  --scale N         pixel density; 2 => 4K from 1920x1080, 4 => 8K   (default 1)
  --fps N           frames per second               (default 30)
  --duration S      length in seconds               (default 5)
  --codec NAME      h264 (default) | h265 | prores (.mov, for editing)
  --crf N           quality, lower = better (h264 default 16, h265 default 18)
  --preset NAME     x264/x265 speed preset          (default slow)
  --format NAME     png (lossless frames, default) | jpeg (faster)
  --audio FILE      add an audio track
  --still SECONDS   save one PNG frame at that time (preview) instead of a video
`;

function parseArgs(argv) {
  const o = { width: 1920, height: 1080, scale: 1, fps: 30, duration: 5, codec: 'h264',
              crf: null, preset: 'slow', format: 'png', audio: null, still: null };
  const files = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { files.push(a); continue; }
    const k = a.slice(2);
    if (k === '4k') { o.scale = 2; continue; }
    if (k === 'help') { console.log(HELP); process.exit(0); }
    if (!(k in o)) fail(`Unknown option --${k}\n\n${HELP}`);
    const v = argv[++i];
    if (v === undefined) fail(`Missing value for --${k}`);
    o[k] = ['codec', 'preset', 'format', 'audio'].includes(k) ? v : Number(v);
  }
  return { o, files };
}

function fail(msg) { console.error(msg); process.exit(1); }

const { o, files } = parseArgs(process.argv.slice(2));
if (files.length !== 2) fail(HELP);
const [input, output] = files;
const isUrl = /^https?:\/\//.test(input);
if (!isUrl && !existsSync(input)) fail(`Input not found: ${input}`);
if (o.audio && !existsSync(o.audio)) fail(`Audio not found: ${o.audio}`);
for (const k of ['width', 'height', 'scale', 'fps', 'duration']) {
  if (!Number.isFinite(o[k]) || o[k] <= 0) fail(`--${k} must be a positive number`);
}
const outW = Math.round(o.width * o.scale), outH = Math.round(o.height * o.scale);
if (outW % 2 || outH % 2) fail(`Output size ${outW}x${outH} must be even`);
if (!['h264', 'h265', 'prores'].includes(o.codec)) fail('--codec must be h264, h265 or prores');
if (!['png', 'jpeg'].includes(o.format)) fail('--format must be png or jpeg');

const browser = await puppeteer.launch({
  headless: true,
  executablePath: process.env.CHROME_PATH || undefined,
  args: ['--hide-scrollbars', '--force-color-profile=srgb', '--font-render-hinting=none',
         ...(process.env.CHROME_ARGS ? process.env.CHROME_ARGS.split(' ') : [])],
});

try {
  const page = await browser.newPage();
  await page.setViewport({ width: o.width, height: o.height, deviceScaleFactor: o.scale });
  await page.evaluateOnNewDocument(() => { window.__RENDERING__ = true; });
  await page.goto(isUrl ? input : pathToFileURL(resolve(input)).href, { waitUntil: 'networkidle0' });
  await page.evaluate(() => document.fonts.ready);

  // Puts the page at time t: pauses CSS/Web animations there, then calls window.seek(t) if defined.
  const seek = (t) => page.evaluate(async (t) => {
    for (const a of document.getAnimations()) { a.pause(); a.currentTime = t * 1000; }
    if (typeof window.seek === 'function') await window.seek(t);
    await Promise.race([
      new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
      new Promise((r) => setTimeout(r, 300)),
    ]);
  }, t);

  const shot = () => o.format === 'png'
    ? page.screenshot({ type: 'png', optimizeForSpeed: true })
    : page.screenshot({ type: 'jpeg', quality: 100 });

  if (o.still !== null) {
    await seek(o.still);
    writeFileSync(output, await page.screenshot({ type: 'png' }));
    console.log(`Saved frame at ${o.still}s -> ${output} (${outW}x${outH})`);
  } else {
    await renderVideo(seek, shot);
  }
} finally {
  await browser.close();
}

async function renderVideo(seek, shot) {
  const total = Math.round(o.duration * o.fps);
  const bt709 = ['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv'];
  const codecArgs = {
    h264: ['-c:v', 'libx264', '-preset', o.preset, '-crf', String(o.crf ?? 16), '-profile:v', 'high',
           '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p', ...bt709, '-movflags', '+faststart'],
    h265: ['-c:v', 'libx265', '-preset', o.preset, '-crf', String(o.crf ?? 18), '-tag:v', 'hvc1',
           '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p', ...bt709, '-movflags', '+faststart'],
    prores: ['-c:v', 'prores_ks', '-profile:v', '3',
             '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv422p10le', ...bt709],
  }[o.codec];
  const audioArgs = o.audio
    ? ['-i', o.audio, '-af', 'apad', '-c:a', o.codec === 'prores' ? 'pcm_s16le' : 'aac', '-b:a', '320k']
    : [];
  const args = ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(o.fps),
                '-c:v', o.format === 'png' ? 'png' : 'mjpeg', '-i', '-', ...audioArgs,
                ...codecArgs, '-r', String(o.fps), '-t', String(total / o.fps), output];

  const ff = spawn('ffmpeg', args, { stdio: ['pipe', 'inherit', 'inherit'] });
  const closed = new Promise((res) => ff.on('close', res));
  ff.on('error', (e) => fail(`Cannot start ffmpeg (${e.code}). Install FFmpeg and add it to PATH.`));
  ff.stdin.on('error', () => {}); // ffmpeg quit early; its own error is printed

  console.log(`Rendering ${total} frames at ${outW}x${outH}, ${o.fps} fps, ${o.codec}`);
  const t0 = Date.now();
  for (let i = 0; i < total; i++) {
    await seek(i / o.fps);
    const png = await shot();
    if (!ff.stdin.write(png)) await once(ff.stdin, 'drain');
    if (i % 5 === 4 || i === total - 1) {
      const per = (Date.now() - t0) / (i + 1);
      process.stdout.write(`\rframe ${i + 1}/${total}  ETA ${Math.round((total - i - 1) * per / 1000)}s   `);
    }
  }
  ff.stdin.end();
  const code = await closed;
  console.log(code === 0 ? `\nDone: ${output} (${((Date.now() - t0) / 1000).toFixed(1)}s)` : '\nffmpeg failed');
  if (code !== 0) process.exit(1);
}
