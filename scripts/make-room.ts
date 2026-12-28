/**
 * Builds a synthetic demo room and writes it as a room file.
 *
 *   node scripts/make-room.ts [--room study] [--quality draft|good|final] [--out path]
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { encodeRoom } from '../src/scan/file.ts';
import { buildRoom, QUALITY } from '../src/scene/build.ts';
import { study } from '../src/scene/rooms/study.ts';

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 2)
  args.set(process.argv[i].replace(/^--/, ''), process.argv[i + 1] ?? '');

const rooms = { study };
const name = (args.get('room') ?? 'study') as keyof typeof rooms;
const quality = (args.get('quality') ?? 'draft') as keyof typeof QUALITY;
if (!rooms[name])
  throw new Error(`Unknown room "${name}". Known rooms: ${Object.keys(rooms).join(', ')}`);
if (!QUALITY[quality]) throw new Error(`Unknown quality "${quality}". Use draft, good or final.`);
const out = args.get('out') ?? `demo/public/rooms/${name}.rwk`;

const started = Date.now();
let lastShown = 0;
const room = await buildRoom(rooms[name](), {
  ...QUALITY[quality],
  seed: 1,
  onProgress: (stage, done, total) => {
    const now = Date.now();
    if (now - lastShown < 2000 && done < total) return;
    lastShown = now;
    process.stdout.write(`\r${stage}: ${((100 * done) / total).toFixed(0)}%   `);
  },
});
const bytes = encodeRoom(room);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, bytes);
const dynamic = room.objects.filter((o) => o.dynamic).length;
console.log(
  `\r${out}: ${room.surfels.count.toLocaleString('en')} surfels, ${room.objects.length} objects (${dynamic} movable), ` +
    `${room.emitters.length} light sources, ${(bytes.length / 1e6).toFixed(1)} MB, ${((Date.now() - started) / 1000).toFixed(0)} s`,
);
