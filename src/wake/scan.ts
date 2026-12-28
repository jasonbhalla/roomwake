/**
 * From a woken room back to a raw scan.
 *
 * A scan knows where surfaces are and what colour they had when captured, and nothing
 * else: no surface colours without light, no lamps, no separate objects. `toScan` strips a
 * room down to that. Applied to a test room it gives the input for the wake pipeline, with
 * the original room as the answer key: surfel k of the scan is surfel k of the room.
 */
import { quatRotate } from '../math/vec.ts';
import { createSurfels, type Room } from '../scan/room.ts';

export function toScan(room: Room): Room {
  const s = room.surfels;
  const out = createSurfels(s.count);
  for (const o of room.objects) {
    for (let i = o.first; i < o.first + o.count; i++) {
      const p = quatRotate(o.rotation, [
        s.position[i * 3],
        s.position[i * 3 + 1],
        s.position[i * 3 + 2],
      ]);
      out.position[i * 3] = p[0] + o.position[0];
      out.position[i * 3 + 1] = p[1] + o.position[1];
      out.position[i * 3 + 2] = p[2] + o.position[2];
      out.normal.set(
        quatRotate(o.rotation, [s.normal[i * 3], s.normal[i * 3 + 1], s.normal[i * 3 + 2]]),
        i * 3,
      );
    }
  }
  out.radius.set(s.radius);
  out.color.set(s.color);
  return {
    name: room.name,
    surfels: out,
    objects: [
      {
        name: 'room',
        dynamic: false,
        density: 0,
        position: [0, 0, 0],
        rotation: [0, 0, 0, 1],
        first: 0,
        count: s.count,
        hulls: [],
      },
    ],
    emitters: [],
    shell: new Float32Array(0),
    meta: { source: 'scan', from: room.meta.source ?? 'unknown' },
  };
}
