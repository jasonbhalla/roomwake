/**
 * Makes the pictures in the README from the running demo, in headless Chrome with the
 * real GPU. Needs `npm run dev` (or a built demo) at --url, and these room files in
 * demo/public/rooms/: study-good.rwk (`npm run room -- --quality good --out
 * demo/public/rooms/study-good.rwk`) and study-good-woken.rwk (`npm run wake -- --in
 * demo/public/rooms/study-good.rwk`).
 *
 *   node scripts/media.ts [--url http://localhost:4100/] [--out docs/media]
 *
 * The clip is made with scripts/clip.ts; the command is printed at the end.
 */
import { mkdirSync } from 'node:fs';
import { type Browser, chromium } from 'playwright-core';

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 2)
  args.set(process.argv[i].replace(/^--/, ''), process.argv[i + 1] ?? '');
const base = args.get('url') ?? 'http://localhost:4100/';
const out = args.get('out') ?? 'docs/media';
const WIDTH = 800;
const HEIGHT = 500;

/** The viewpoint of all pictures: the whole room, seen from a corner of the ceiling. */
export const CAMERA =
  'const c = roomwake.live.camera; c.yaw = 0.35; c.pitch = 0.42; c.distance = 5.0; c.target = [-0.15, 0.75, 0.1];';

/** The floor lamp, carried across the room and put down. */
const MOVE_LAMP =
  "const lamp = roomwake.room.objects.findIndex((o) => o.name === 'floor lamp'); roomwake.live.place(lamp, [0.75, 0, 1.15]);";

const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'],
});

/** Pictures of one room after each of the steps, as PNG data. */
async function pictures(b: Browser, room: string, steps: string[]): Promise<string[]> {
  const page = await b.newPage({
    viewport: { width: WIDTH, height: HEIGHT },
    deviceScaleFactor: 2,
  });
  page.on('pageerror', (e) => console.log(`error: ${e.message}`));
  await page.goto(`${base}?ui=0&room=./rooms/${room}`, { waitUntil: 'load' });
  await page.waitForFunction('globalThis.roomwake', null, { timeout: 120_000 });
  await page.waitForFunction('roomwake.live.transport.progress >= 1', null, { timeout: 600_000 });
  await page.evaluate(`${CAMERA} roomwake.live.fade = 0;`);
  const shots: string[] = [];
  for (const step of steps) {
    await page.evaluate(step);
    // Things settle, and the bounced light catches up.
    await page.waitForTimeout(3000);
    shots.push((await page.screenshot({ type: 'png' })).toString('base64'));
  }
  await page.close();
  return shots;
}

/** Two pictures side by side with a caption under each, as one JPEG. */
async function pair(b: Browser, file: string, shots: string[], captions: string[]): Promise<void> {
  const page = await b.newPage({
    viewport: { width: WIDTH * 2 + 12, height: HEIGHT + 44 },
    deviceScaleFactor: 1,
  });
  const cell = (k: number) =>
    `<figure><img src="data:image/png;base64,${shots[k]}"><figcaption>${captions[k]}</figcaption></figure>`;
  await page.setContent(
    `<style>
      body { margin: 0; background: #1f2023; display: flex; gap: 12px;
             font: 500 17px system-ui, sans-serif; color: #e8e6e1; }
      figure { margin: 0; }
      img { display: block; width: ${WIDTH}px; height: ${HEIGHT}px; }
      figcaption { height: 44px; line-height: 42px; text-align: center; }
    </style>${cell(0)}${cell(1)}`,
  );
  await page.screenshot({ path: `${out}/${file}`, type: 'jpeg', quality: 88 });
  await page.close();
  console.log(`${out}/${file}`);
}

mkdirSync(out, { recursive: true });

// The same room with the lamp carried across it: as scanned, and woken.
const moved = await pictures(browser, 'study-good.rwk', [
  `${MOVE_LAMP} roomwake.live.wake = 0;`,
  'roomwake.live.wake = 1;',
]);
await pair(browser, 'scan-and-woken.jpg', moved, [
  'A scan: carry the lamp, and its light stays where it was captured',
  'Woken: the light, the shadows and the glow on the ceiling go with it',
]);

// The room woken from its captured colours alone: the scan, and two found lamps switched off.
const found = await pictures(browser, 'study-good-woken.rwk', [
  'roomwake.live.wake = 0;',
  'roomwake.live.wake = 1; roomwake.live.toggleLight(0); roomwake.live.toggleLight(1);',
]);
await pair(browser, 'lamps-found.jpg', found, [
  'What a scan holds: positions and the colours as captured',
  'Two of the lamps found from that alone, switched off',
]);

await browser.close();
console.log(
  `For the clip: node scripts/clip.ts --url "${base}?ui=0&room=./rooms/study-good.rwk" --out ${out}/carry.gif --seconds 5.6 --fps 12 --before "${CAMERA}" --each "$(cat scripts/carry-lamp.js)"`,
);
