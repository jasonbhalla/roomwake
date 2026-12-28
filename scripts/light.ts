/**
 * Measures how close the live light is to the captured light, with everything where it was
 * captured: the renderer's patch light is redone on the CPU (`src/light/reference.ts`) and
 * compared, surfel by surfel, with what the room file says.
 *
 *   node scripts/light.ts [room.rwk] [--size 0.3]
 *
 * Needs a room that says how much of its light came straight from bulbs (`bulbShare`), as
 * the rooms made by `npm run room` and `npm run wake` do. Surfaces that something lies on
 * (the floor under a rug) are left out: they cannot be seen, and live they get no light.
 */
import { readFileSync } from 'node:fs';
import { buildPatches } from '../src/light/patches.ts';
import { atSurfels, referenceLight } from '../src/light/reference.ts';
import { decodeRoom } from '../src/scan/file.ts';

const args = process.argv.slice(2);
let file = 'demo/public/rooms/study.rwk';
let size = 0.3;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--size') size = Number(args[++i]);
  else file = args[i];
}
const room = decodeRoom(new Uint8Array(readFileSync(file)));
const s = room.surfels;
const n = s.count;
const share = s.bulbShare;
if (!share) throw new Error(`${file} does not say how much of its light came from bulbs.`);

const patches = buildPatches(room, { size });
const areas = patches.areas;
console.log(`${file}: ${n.toLocaleString('en')} surfels, ${patches.count} patches of ${size} m`);

/** Kinds of surfel to report on: object 0 is the room itself. */
const up = (i: number) => s.normal[i * 3 + 1];
const open = (i: number) => patches.covered[patches.member[i]] === 0;
const regions: [string, (i: number) => boolean][] = [
  ['everything', open],
  ['floors', (i) => open(i) && s.object[i] === 0 && up(i) > 0.9],
  ['ceilings', (i) => open(i) && s.object[i] === 0 && up(i) < -0.9],
  ['walls', (i) => open(i) && s.object[i] === 0 && Math.abs(up(i)) < 0.2],
  ['things', (i) => open(i) && s.object[i] > 0],
];

for (const calibrate of [false, true]) {
  const t0 = Date.now();
  const light = referenceLight(room, patches, { calibrate });
  const live = atSurfels(patches, light.gathered, n);
  console.log(
    `\n${calibrate ? 'Matched to the capture' : 'As computed'} (${((Date.now() - t0) / 1000).toFixed(0)} s)`,
  );
  for (const [name, pick] of regions) {
    // Reflected bounced light: albedo × gathered light, live and as captured.
    let liveSum = 0;
    let capturedSum = 0;
    // Colour sent out, live against captured: mean difference over mean colour.
    let difference = 0;
    let colour = 0;
    for (let i = 0; i < n; i++) {
      if (!pick(i)) continue;
      for (let c = 0; c < 3; c++) {
        const reflected = Math.max(0, s.color[i * 3 + c] - s.emission[i * 3 + c]);
        const bounced = reflected * (1 - share[i * 3 + c] / 255);
        const now = (s.albedo[i * 3 + c] * live[i * 3 + c]) / Math.PI;
        liveSum += now * areas[i];
        capturedSum += bounced * areas[i];
        difference += Math.abs(now - bounced) * areas[i];
        colour += s.color[i * 3 + c] * areas[i];
      }
    }
    // A room woken from a scan is one piece so far: it has no separate things.
    if (colour === 0) continue;
    console.log(
      `  ${name.padEnd(11)} bounced light, live / captured: ${(liveSum / capturedSum).toFixed(3)}` +
        `   colour off by ${((100 * difference) / colour).toFixed(1)}% on average`,
    );
  }
  if (calibrate) {
    const sorted: number[] = [];
    for (let p = 0; p < patches.count; p++) {
      if (patches.covered[p] === 0) sorted.push(light.gain[p * 3 + 1]);
    }
    sorted.sort((a, b) => a - b);
    const at = (q: number) => sorted[Math.floor(q * (sorted.length - 1))].toFixed(2);
    console.log(
      `  gain of open patches (green): 5% ${at(0.05)}, 25% ${at(0.25)}, median ${at(0.5)}, 75% ${at(0.75)}, 95% ${at(0.95)}`,
    );
  }
}
