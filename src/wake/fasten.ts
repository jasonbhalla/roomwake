/**
 * Makes one object of several: a lampshade and its pole, a window and the room.
 *
 * `into[i]` names the object that object `i` becomes part of (itself, if it stays as it
 * is). What is joined to the room becomes part of the room and no longer moves. Surfels
 * are put in a new order, since every object owns one run of them: `order[k]` is the old
 * index of new surfel `k`.
 */
import { quatRotate, type Vec3 } from '../math/vec.ts';
import { createSurfels, type Room, type RoomObject } from '../scan/room.ts';

export function fasten(room: Room, into: ArrayLike<number>): { room: Room; order: Uint32Array } {
  const count = room.objects.length;
  if (into.length !== count) throw new Error('One entry per object of the room.');
  // Chains are followed to their end; the lowest index stands for the group, so that a
  // group with the room in it is the room.
  const parent = Int32Array.from({ length: count }, (_, i) => i);
  const find = (i: number): number => {
    let r = i;
    while (parent[r] !== r) r = parent[r];
    while (parent[i] !== r) {
      const next = parent[i];
      parent[i] = r;
      i = next;
    }
    return r;
  };
  for (let i = 0; i < count; i++) {
    const a = find(i);
    const b = find(into[i]);
    if (a !== b) parent[Math.max(a, b)] = Math.min(a, b);
  }
  const groups = new Map<number, number[]>();
  for (let i = 0; i < count; i++) {
    const g = groups.get(find(i));
    if (g) g.push(i);
    else groups.set(find(i), [i]);
  }

  const from = room.surfels;
  const n = from.count;
  const s = createSurfels(n);
  if (from.bulbShare) s.bulbShare = new Uint8Array(n * 3);
  const order = new Uint32Array(n);
  const objects: RoomObject[] = [];
  const index = new Int32Array(count);
  let at = 0;
  for (const [lead, members] of groups) {
    const first = at;
    index.fill(objects.length, lead, lead + 1);
    for (const m of members) index[m] = objects.length;
    // Everything in the frame of the room first.
    const lo: Vec3 = [Infinity, Infinity, Infinity];
    const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (const m of members) {
      const o = room.objects[m];
      for (let i = o.first; i < o.first + o.count; i++, at++) {
        order[at] = i;
        const p = quatRotate(o.rotation, [
          from.position[i * 3],
          from.position[i * 3 + 1],
          from.position[i * 3 + 2],
        ]);
        const normal = quatRotate(o.rotation, [
          from.normal[i * 3],
          from.normal[i * 3 + 1],
          from.normal[i * 3 + 2],
        ]);
        for (let c = 0; c < 3; c++) {
          p[c] += o.position[c];
          s.position[at * 3 + c] = p[c];
          s.normal[at * 3 + c] = normal[c];
          s.color[at * 3 + c] = from.color[i * 3 + c];
          s.albedo[at * 3 + c] = from.albedo[i * 3 + c];
          s.emission[at * 3 + c] = from.emission[i * 3 + c];
          if (s.bulbShare && from.bulbShare) s.bulbShare[at * 3 + c] = from.bulbShare[i * 3 + c];
          if (p[c] < lo[c]) lo[c] = p[c];
          if (p[c] > hi[c]) hi[c] = p[c];
        }
        s.radius[at] = from.radius[i];
        s.emitter[at] = from.emitter[i];
        s.object[at] = objects.length;
      }
    }
    const old = room.objects[lead];
    if (members.length === 1) {
      // Untouched: its own frame stays.
      for (let k = first; k < at; k++) {
        const i = order[k];
        for (let c = 0; c < 3; c++) {
          s.position[k * 3 + c] = from.position[i * 3 + c];
          s.normal[k * 3 + c] = from.normal[i * 3 + c];
        }
      }
      objects.push({ ...old, first, count: at - first });
      continue;
    }
    const some = at > first;
    const centre: Vec3 =
      lead === 0 || !some
        ? [0, 0, 0]
        : [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
    for (let k = first; k < at; k++) {
      for (let c = 0; c < 3; c++) s.position[k * 3 + c] -= centre[c];
    }
    const hulls: Float32Array[] = [];
    const hullDensity: number[] = [];
    const spheres: NonNullable<RoomObject['spheres']> = [];
    for (const m of members) {
      const o = room.objects[m];
      const place = (p: Vec3): Vec3 => {
        const w = quatRotate(o.rotation, p);
        return [
          w[0] + o.position[0] - centre[0],
          w[1] + o.position[1] - centre[1],
          w[2] + o.position[2] - centre[2],
        ];
      };
      const before = hulls.length;
      for (const hull of o.hulls) {
        const moved = new Float32Array(hull.length);
        for (let k = 0; k < hull.length; k += 3) {
          moved.set(place([hull[k], hull[k + 1], hull[k + 2]]), k);
        }
        hulls.push(moved);
        // Every piece weighs what it weighed.
        hullDensity.push(o.hullDensity?.[hulls.length - 1 - before] ?? o.density);
      }
      for (const ball of o.spheres ?? []) {
        spheres.push({ ...ball, centre: place(ball.centre), density: ball.density ?? o.density });
      }
    }
    const object: RoomObject = {
      name: old.name,
      dynamic: old.dynamic,
      density: old.density,
      position: centre,
      rotation: [0, 0, 0, 1],
      first,
      count: at - first,
      hulls,
    };
    if (old.friction !== undefined) object.friction = old.friction;
    if (old.restitution !== undefined) object.restitution = old.restitution;
    if (old.dynamic) object.hullDensity = hullDensity;
    if (spheres.length > 0) object.spheres = spheres;
    objects.push(object);
  }

  const emitters = room.emitters.map((e) => {
    const moved = { ...e, object: index[e.object] };
    if (e.bulb && groups.get(find(e.object))?.length !== 1) {
      const o = room.objects[e.object];
      const w = quatRotate(o.rotation, e.bulb.position);
      const c = objects[index[e.object]].position;
      moved.bulb = {
        ...e.bulb,
        position: [
          w[0] + o.position[0] - c[0],
          w[1] + o.position[1] - c[1],
          w[2] + o.position[2] - c[2],
        ],
      };
    }
    return moved;
  });
  return { room: { ...room, surfels: s, objects, emitters }, order };
}
