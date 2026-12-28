/**
 * Takes screenshots of a page in headless Chrome with the real GPU, for checking the
 * renderer without a window. Uses the Chrome installed on the machine.
 *
 *   node scripts/shot.ts --url http://localhost:4100/ --out out/shot.png
 *        [--width 1280] [--height 800] [--wait 1500] [--eval "js to run in the page"]
 *        [--frames 3 --every 500]   several screenshots, numbered
 */
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { chromium } from 'playwright-core';

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 2)
  args.set(process.argv[i].replace(/^--/, ''), process.argv[i + 1] ?? '');
const url = args.get('url') ?? 'http://localhost:4100/';
const out = args.get('out') ?? 'out/shot.png';
const width = Number(args.get('width') ?? 1280);
const height = Number(args.get('height') ?? 800);
const wait = Number(args.get('wait') ?? 1500);
const frames = Number(args.get('frames') ?? 1);
const every = Number(args.get('every') ?? 500);

const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'],
});
const page = await browser.newPage({
  viewport: { width, height },
  deviceScaleFactor: Number(args.get('dpr') ?? 1),
});
const problems: string[] = [];
page.on('console', (m) => {
  if (m.type() === 'error' || m.type() === 'warning') problems.push(`${m.type()}: ${m.text()}`);
});
page.on('pageerror', (e) => problems.push(`error: ${e.message}`));
await page.goto(url, { waitUntil: 'load' });
await page.waitForTimeout(wait);
const script = args.get('eval');
if (script) {
  const result = await page.evaluate(script);
  if (result !== undefined) console.log(JSON.stringify(result));
  await page.waitForTimeout(Number(args.get('after') ?? 300));
}
mkdirSync(dirname(out), { recursive: true });
for (let i = 0; i < frames; i++) {
  const path = frames === 1 ? out : out.replace(/(\.\w+)$/, `-${i}$1`);
  await page.screenshot({ path });
  if (i + 1 < frames) await page.waitForTimeout(every);
}
for (const p of problems.slice(0, 20)) console.log(p);
await browser.close();
