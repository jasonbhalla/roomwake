/**
 * Records a short clip of the demo page as an animated GIF, in headless Chrome with the
 * real GPU. The page's own clock is stopped and every frame is stepped by hand, so a clip
 * comes out the same on a fast machine and a slow one.
 *
 *   node scripts/clip.ts --url "http://localhost:4100/?ui=0" --out out/clip.gif
 *        [--width 640] [--height 400] [--seconds 5] [--fps 15] [--colors 256] [--hold 1]
 *        [--dither 6]
 *        [--before "js run once, before the first frame"]
 *        [--each "js run before every frame; t is the time in seconds, T the length"]
 *
 * The page is drawn at twice the size and scaled down. `--hold` repeats the last frame for
 * that many seconds before the clip loops. A GIF has 256 colours, which shows as bands on
 * evenly lit walls; `--dither` breaks the bands up with a fixed pattern of that strength
 * (0 for none; more hides bands better and makes the file larger).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
// @ts-expect-error gifenc ships no types.
import gifenc from 'gifenc';
import { chromium } from 'playwright-core';

const { applyPalette, GIFEncoder, quantize } = gifenc;

/** What this script uses of the page's globals. */
interface PageGlobals {
  roomwake: { live: { stop(): void; update(dt: number): void; canvas: HTMLCanvasElement } };
  clipFrame: (t: number, T: number, dt: number) => string;
}

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 2)
  args.set(process.argv[i].replace(/^--/, ''), process.argv[i + 1] ?? '');
const url = args.get('url') ?? 'http://localhost:4100/?ui=0';
const out = args.get('out') ?? 'out/clip.gif';
const width = Number(args.get('width') ?? 640);
const height = Number(args.get('height') ?? 400);
const seconds = Number(args.get('seconds') ?? 5);
const fps = Number(args.get('fps') ?? 15);
const colors = Number(args.get('colors') ?? 256);
const hold = Number(args.get('hold') ?? 1);
const dither = Number(args.get('dither') ?? 6);

const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({
  viewport: { width: width * 2, height: height * 2 },
  deviceScaleFactor: 1,
});
page.on('pageerror', (e) => console.log(`error: ${e.message}`));
await page.goto(url, { waitUntil: 'load' });
await page.waitForFunction('globalThis.roomwake', null, { timeout: 120_000 });
// Wait until the room knows how its light travels, so that bounced light is in the clip.
await page.waitForFunction('roomwake.live.transport.progress >= 1', null, { timeout: 600_000 });

await page.evaluate(
  ({ width, height, before, each }) => {
    const globals = globalThis as unknown as PageGlobals;
    const { live } = globals.roomwake;
    live.stop();
    const copy = document.createElement('canvas');
    copy.width = width;
    copy.height = height;
    const ctx = copy.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D;
    ctx.imageSmoothingQuality = 'high';
    const step = each ? new Function('t', 'T', 'dt', each) : undefined;
    if (before) new Function(before)();
    globals.clipFrame = (t: number, T: number, dt: number): string => {
      step?.(t, T, dt);
      live.update(dt);
      // The picture just drawn is still in the canvas until this task ends.
      ctx.drawImage(live.canvas, 0, 0, width, height);
      const data = ctx.getImageData(0, 0, width, height).data;
      let text = '';
      for (let i = 0; i < data.length; i += 0x8000) {
        text += String.fromCharCode(...data.subarray(i, i + 0x8000));
      }
      return btoa(text);
    };
  },
  { width, height, before: args.get('before') ?? '', each: args.get('each') ?? '' },
);

const count = Math.round(seconds * fps);
const frames: Uint8Array[] = [];
for (let f = 0; f < count; f++) {
  const text = (await page.evaluate(
    ([t, T, dt]) => (globalThis as unknown as PageGlobals).clipFrame(t, T, dt),
    [f / fps, seconds, 1 / fps],
  )) as string;
  frames.push(new Uint8Array(Buffer.from(text, 'base64')));
  process.stdout.write(`\rframe ${f + 1} of ${count}   `);
}
await browser.close();

// One palette for the whole clip, from every fourth pixel of eight frames spread over it.
const picks = Math.min(8, count);
const sample = new Uint8Array(picks * Math.ceil((width * height) / 4) * 4);
let at = 0;
for (let k = 0; k < picks; k++) {
  const frame = frames[Math.floor(((k + 0.5) * count) / picks)];
  for (let p = k % 4; p < width * height; p += 4) {
    sample.set(frame.subarray(p * 4, p * 4 + 4), at);
    at += 4;
  }
}
// The last palette entry is kept free: it stands for "same as the frame before".
const palette: number[][] = quantize(sample.subarray(0, at), Math.min(255, colors));
const same = palette.length;
palette.push([0, 0, 0]);
// Ordered dithering: the same 4 x 4 pattern in every frame, so that it does not flicker.
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const gif = GIFEncoder();
let shown: Uint8Array | undefined;
frames.forEach((frame, f) => {
  const last = f === count - 1;
  if (dither > 0) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const shift = ((BAYER[(y & 3) * 4 + (x & 3)] - 7.5) / 16) * dither;
        const p = (y * width + x) * 4;
        for (let c = 0; c < 3; c++) {
          frame[p + c] = Math.max(0, Math.min(255, Math.round(frame[p + c] + shift)));
        }
      }
    }
  }
  const index: Uint8Array = applyPalette(frame, palette.slice(0, same));
  // Pixels that did not change since the frame before are left out, which is most of the
  // picture while nothing moves.
  const delta = new Uint8Array(index);
  if (shown) for (let p = 0; p < delta.length; p++) if (index[p] === shown[p]) delta[p] = same;
  shown = index;
  gif.writeFrame(delta, width, height, {
    palette: f === 0 ? palette : undefined,
    delay: 1000 / fps + (last ? hold * 1000 : 0),
    transparent: f > 0,
    transparentIndex: same,
    dispose: 1,
  });
});
gif.finish();
mkdirSync(dirname(out), { recursive: true });
const bytes = gif.bytes();
writeFileSync(out, bytes);
console.log(`\r${out}: ${count} frames, ${width}x${height}, ${(bytes.length / 1e6).toFixed(1)} MB`);
