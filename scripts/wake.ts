/**
 * Wakes a scan: takes the light of the capture out of the colours, finds the lamps and the
 * surfaces that glow, finds the things in the room and gives them shapes, and writes a
 * room that can be lit anew and whose things can be picked up.
 *
 *   node scripts/wake.ts [--in room.rwk] [--out woken.rwk] [--threads n] [--things no]
 *
 * `--things no` stops after the light and writes the room in one piece.
 *
 * The input is read as a scan: only where its surfels are and what colour they had when
 * captured is used. If the input is a test room, which also holds the true answers, the
 * result is scored against them.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { decodeRoom, encodeRoom } from '../src/scan/file.ts';
import { scoreThings, scoreWake } from '../src/wake/measure.ts';
import { stir } from '../src/wake/rest.ts';
import { toScan } from '../src/wake/scan.ts';
import { wakeThings } from '../src/wake/things.ts';
import { threadRunner } from '../src/wake/threads.ts';
import { wake } from '../src/wake/wake.ts';

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 2)
  args.set(process.argv[i].replace(/^--/, ''), process.argv[i + 1] ?? '');
const input = args.get('in') ?? 'demo/public/rooms/study.rwk';
const output = args.get('out') ?? input.replace(/\.rwk$/, '') + '-woken.rwk';
const threads = args.has('threads') ? Number(args.get('threads')) : undefined;

const source = decodeRoom(new Uint8Array(readFileSync(input)));
const hasTruth = source.meta.source !== 'scan' && source.objects.length > 1;
const scan = toScan(source);

const started = Date.now();
let lastShown = 0;
const result = await wake(scan, {
  runner: threadRunner(threads),
  onProgress: (stage, done, total) => {
    const now = Date.now();
    if (now - lastShown < 2000 && done < total) return;
    lastShown = now;
    process.stdout.write(`\r${stage}: ${((100 * done) / total).toFixed(0)}%   `);
  },
});
const glowing = result.room.emitters.filter((e) => !e.bulb).length;
console.log(
  `\r${scan.surfels.count.toLocaleString('en')} surfels, ` +
    `${result.lamps.length} hidden lamps found, ${glowing} more lights that glow, ` +
    `${((Date.now() - started) / 1000).toFixed(0)} s`,
);
for (const lamp of result.lamps) {
  console.log(
    `  lamp at ${lamp.position.map((v) => v.toFixed(2)).join(', ')} m, ` +
      `intensity ${lamp.intensity.map((v) => v.toFixed(2)).join(', ')}`,
  );
}

if (hasTruth) {
  const score = scoreWake(result.room, source);
  const pct = (v: number) => `${(v * 100).toFixed(0)}%`;
  const line = (label: string, a: typeof score.lit) =>
    console.log(
      `  ${label.padEnd(34)} mean error ${a.meanError.toFixed(3)}   median ${pct(a.medianRelative).padStart(4)}   ` +
        `within 10%: ${pct(a.within10).padStart(4)}   within 20%: ${pct(a.within20).padStart(4)}`,
    );
  console.log(`\nAgainst the true answers in ${input}:`);
  console.log(`Surface colour (albedo), ${(score.lit.count / 3).toLocaleString('en')} lit surfels`);
  line('woken', score.lit);
  line('captured colour, best single scale', score.capturedAsAlbedo);
  console.log(
    `Surface colour of the ${(score.unlit.count / 3).toLocaleString('en')} surfels with next to no light (filled in)`,
  );
  line('woken', score.unlit);
  console.log('Hidden lamps');
  for (const lamp of score.lamps) {
    console.log(
      Number.isFinite(lamp.distance) && lamp.ratio[1] > 0
        ? `  ${lamp.name.padEnd(12)} found ${(lamp.distance * 100).toFixed(1)} cm off, ` +
            `intensity ${lamp.ratio.map(pct).join(' / ')} of the true (r / g / b)`
        : `  ${lamp.name.padEnd(12)} not found`,
    );
  }
  if (score.falseLamps > 0) console.log(`  ${score.falseLamps} lamps found where there is none`);
  console.log(
    `Glowing surfaces: ${pct(score.glowFound)} of the true ones found, ${pct(score.glowRight)} of those marked are true`,
  );
}

let room = result.room;
if (args.get('things') !== 'no') {
  // The things in the room: which surfels move together, their shapes, and whether they
  // stay where they are when let go.
  const before = Date.now();
  const things = await wakeThings(result.room, {
    onStage: (stage) => process.stdout.write(`\r${stage}...   `),
  });
  room = things.room;
  const seg = things.segmentation;
  let seen = 0;
  for (let i = 0; i < seg.hidden.length; i++) if (!seg.hidden[i]) seen++;
  console.log(
    `\rThings: ${seg.count - 1} found beside the room itself, from the ` +
      `${seen.toLocaleString('en')} surfels a camera can have seen, ` +
      `in ${((Date.now() - before) / 1000).toFixed(0)} s`,
  );
  if (hasTruth) {
    const score = scoreThings(seg.thing, source, 0.75, seg.hidden);
    const pct = (v: number) => `${(v * 100).toFixed(0)}%`;
    console.log(
      `  ${score.whole} of the ${score.objects} movable objects came out whole (one thing, overlap 75% or more); ` +
        `${pct(score.room)} of what does not move came out as the room`,
    );
    console.log(
      `  with the surfels no camera saw counted too: ${scoreThings(seg.thing, source).whole} of ${score.objects}`,
    );
    // By kind of object: "book 12" counts under "book".
    const kinds = new Map<string, [number, number]>();
    for (const o of score.overlaps) {
      const kind = o.name.replace(/ \d+$/, '');
      const k = kinds.get(kind) ?? [0, 0];
      k[0] += o.overlap >= 0.75 ? 1 : 0;
      k[1]++;
      kinds.set(kind, k);
    }
    const some = [...kinds].filter(([, [whole, all]]) => whole < all);
    console.log(
      some.length === 0
        ? '  all of them'
        : `  not whole: ${some.map(([kind, [whole, all]]) => `${kind} (${all - whole} of ${all})`).join(', ')}`,
    );
  }
  console.log(
    `Shapes: ${things.pieces} convex pieces for the things, ${things.roomPieces} pieces and ` +
      `${things.triangles} triangles for the room`,
  );
  const joined = new Set(things.fastened.map((f) => `${f.round}:${f.object}`)).size;
  console.log(
    `At rest: ${joined} things did not stay put when let go and were fastened to what they touch, ` +
      `${things.weighted} stand with a heavy foot; ${room.objects.length - 1} things are left` +
      (things.left.length > 0 ? `, ${things.left.length} of them still do not stay` : ''),
  );
  // The measure of a room that holds together: let go of everything at once.
  const still = { seconds: 3, far: 0.02, turn: 5, speed: Infinity };
  const moved = await stir(room, still);
  const fell = await stir(room, { ...still, far: 0.2, turn: 45 });
  console.log(
    `  with all of them let go at once, ${room.objects.length - 1 - moved.length} stay within 2 cm and 5 degrees ` +
      `for 3 s; ${fell.length} move further than 20 cm or turn over`,
  );
}

const bytes = encodeRoom(room);
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, bytes);
console.log(`\n${output}: ${(bytes.length / 1e6).toFixed(1)} MB`);
