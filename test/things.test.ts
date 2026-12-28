import { describe, expect, it } from 'vitest';
import type { Vec3 } from '../src/math/vec.ts';
import { encodeRoom } from '../src/scan/file.ts';
import type { Room, RoomObject } from '../src/scan/room.ts';
import { apart, type Solid, thickness } from '../src/wake/apart.ts';
import { assemble } from '../src/wake/assemble.ts';
import { fasten } from '../src/wake/fasten.ts';
import { settle, stir, unrest } from '../src/wake/rest.ts';
import { segment } from '../src/wake/segment.ts';
import { wakeThings } from '../src/wake/things.ts';
import { Boxes } from './helpers/boxes.ts';

const GREY: Vec3 = [0.6, 0.6, 0.6];
const WOOD: Vec3 = [0.5, 0.35, 0.2];
const RED: Vec3 = [0.7, 0.1, 0.1];
const BLUE: Vec3 = [0.1, 0.2, 0.7];
const AXES = [1, 0, 0, 0, 1, 0, 0, 0, 1];

function corners(lo: Vec3, hi: Vec3): Float32Array {
  const p: number[] = [];
  for (const x of [lo[0], hi[0]])
    for (const y of [lo[1], hi[1]]) for (const z of [lo[2], hi[2]]) p.push(x, y, z);
  return new Float32Array(p);
}

function extent(points: ArrayLike<number>, axis: number): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (let k = axis; k < points.length; k += 3) {
    lo = Math.min(lo, points[k]);
    hi = Math.max(hi, points[k]);
  }
  return [lo, hi];
}

describe('taking overlapping solids apart', () => {
  it('cuts both back to the plane halfway through the overlap, and no further', () => {
    const a: Solid = { owner: 1, points: corners([0, 0, 0], [1, 1, 1]), axes: AXES };
    const b: Solid = { owner: 2, points: corners([0.2, 0.9, 0.2], [0.8, 1.5, 0.8]), axes: AXES };
    const found = apart([a, b]);
    expect(found.pairs).toBe(1);
    expect(found.deepest).toBeCloseTo(0.1, 5);
    expect(extent(a.points, 1)[1]).toBeCloseTo(0.95, 5);
    expect(extent(b.points, 1)[0]).toBeCloseTo(0.95, 5);
    // Sideways they are as they were.
    expect(extent(a.points, 0)).toEqual([0, 1]);
    expect(extent(b.points, 2)[0]).toBeCloseTo(0.2, 5);
    expect(extent(b.points, 1)[1]).toBeCloseTo(1.5, 5);
    // Once apart, always apart.
    expect(apart([a, b]).pairs).toBe(0);
  });

  it('cuts a solid to what lies on the near side of the plane, exactly', () => {
    // A wedge that leans out over x = 10 as it rises, cut off at half its height by a
    // slab that does not give way. Where it is cut it reaches x = 11, not x = 12.
    const wedge: Solid = {
      owner: 1,
      points: new Float32Array([0, 0, 0, 10, 0, 0, 12, 4, 0, 0, 0, 1, 10, 0, 1, 12, 4, 1]),
      axes: AXES,
    };
    const slab: Solid = {
      owner: 0,
      points: corners([-20, 2, -5], [20, 10, 5]),
      axes: AXES,
      fixed: true,
    };
    apart([wedge, slab]);
    expect(extent(wedge.points, 1)[1]).toBeCloseTo(2, 5);
    expect(extent(wedge.points, 0)[1]).toBeCloseTo(11, 4);
    expect(extent(slab.points, 1)[0]).toBe(2);
  });

  it('leaves alone what only touches, and the pieces of one thing', () => {
    const a: Solid = { owner: 1, points: corners([0, 0, 0], [1, 1, 1]), axes: AXES };
    const b: Solid = { owner: 2, points: corners([1, 0, 0], [2, 1, 1]), axes: AXES };
    const c: Solid = { owner: 1, points: corners([0.5, 0.5, 0.5], [0.9, 2, 0.9]), axes: AXES };
    expect(apart([a, b, c]).pairs).toBe(0);
    expect(extent(c.points, 1)).toEqual([0.5, 2]);
  });

  it('keeps a ball round and cuts the other solid back from it', () => {
    const ball: Solid = {
      owner: 1,
      points: new Float32Array(0),
      axes: [],
      ball: { centre: [0.5, 1.08, 0.5], radius: 0.1 },
    };
    const table: Solid = { owner: 2, points: corners([0, 0, 0], [1, 1, 1]), axes: AXES };
    apart([ball, table]);
    expect(ball.ball?.radius).toBe(0.1);
    expect(extent(table.points, 1)[1]).toBeCloseTo(0.98, 5);
  });

  it('knows how thin a solid is', () => {
    expect(
      thickness({ owner: 1, points: corners([0, 0, 0], [1, 0.004, 2]), axes: AXES }),
    ).toBeCloseTo(0.004, 5);
  });
});

/** A scan in one piece, as the light stage of the wake leaves it. */
function onePiece(boxes: Boxes): Room {
  const surfels = boxes.surfels();
  const room: RoomObject = {
    name: 'room',
    dynamic: false,
    density: 0,
    position: [0, 0, 0],
    rotation: [0, 0, 0, 1],
    first: 0,
    count: surfels.count,
    hulls: [],
  };
  surfels.object.fill(0);
  return {
    name: 'test',
    surfels,
    objects: [room],
    emitters: [],
    shell: new Float32Array(0),
    meta: {},
  };
}

/** The floor of the room at a point: the height of a triangle of the shell over it, if any. */
function floorAt(room: Room, x: number, z: number): number | undefined {
  const t = room.shell;
  for (let k = 0; k < t.length; k += 9) {
    const d = (t[k + 3] - t[k]) * (t[k + 8] - t[k + 2]) - (t[k + 6] - t[k]) * (t[k + 5] - t[k + 2]);
    if (Math.abs(d) < 1e-9) continue;
    const u = ((x - t[k]) * (t[k + 8] - t[k + 2]) - (t[k + 6] - t[k]) * (z - t[k + 2])) / d;
    const v = ((t[k + 3] - t[k]) * (z - t[k + 2]) - (x - t[k]) * (t[k + 5] - t[k + 2])) / d;
    if (u < 0 || v < 0 || u + v > 1) continue;
    return t[k + 1] + u * (t[k + 4] - t[k + 1]) + v * (t[k + 7] - t[k + 1]);
  }
  return undefined;
}

/** The box around a hull, in the frame of the room. */
function hullBox(o: RoomObject, hull: Float32Array): [Vec3, Vec3] {
  const lo: Vec3 = [0, 0, 0];
  const hi: Vec3 = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    const [a, b] = extent(hull, c);
    lo[c] = a + o.position[c];
    hi[c] = b + o.position[c];
  }
  return [lo, hi];
}

describe('a room from the things found', () => {
  const floor = () => new Boxes().rect([-1.5, 0, -1.5], [0, 0, 3], [3, 0, 0], GREY, 0, 0.05);

  it('gives a box one convex piece of its size, and the room a floor that goes on under it', () => {
    const scan = onePiece(floor().box([-0.2, 0, -0.2], [0.2, 0.3, 0.2], WOOD, 1, 0.02));
    const built = assemble(scan, segment(scan.surfels));
    expect(built.room.objects.map((o) => o.dynamic)).toEqual([false, true]);
    const box = built.room.objects[1];
    expect(box.hulls.length).toBe(1);
    const [lo, hi] = hullBox(box, box.hulls[0]);
    for (let c = 0; c < 3; c++) {
      expect(lo[c]).toBeCloseTo([-0.2, 0, -0.2][c], 1);
      expect(hi[c]).toBeCloseTo([0.2, 0.3, 0.2][c], 1);
    }
    // It does not reach into the floor.
    expect(lo[1]).toBeGreaterThanOrEqual(-1e-6);
    expect(floorAt(built.room, 1, 1)).toBeCloseTo(0, 5);
    expect(floorAt(built.room, 0, 0)).toBeCloseTo(0, 5);
    // Every surfel is still there, each in the run of its object, and the file can be written.
    expect([...built.order].sort((a, b) => a - b)).toEqual([...built.order.keys()]);
    expect(box.first).toBe(built.room.objects[0].count);
    expect(box.first + box.count).toBe(scan.surfels.count);
    expect(() => encodeRoom(built.room)).not.toThrow();
  });

  it('cuts a table into pieces that leave the space under it free', () => {
    const table = floor()
      .box([-0.4, 0.4, -0.3], [0.4, 0.45, 0.3], WOOD, 1, 0.02)
      .box([-0.4, 0, -0.3], [-0.35, 0.4, -0.25], WOOD, 1, 0.02, '+y-y')
      .box([0.35, 0, -0.3], [0.4, 0.4, -0.25], WOOD, 1, 0.02, '+y-y')
      .box([-0.4, 0, 0.25], [-0.35, 0.4, 0.3], WOOD, 1, 0.02, '+y-y')
      .box([0.35, 0, 0.25], [0.4, 0.4, 0.3], WOOD, 1, 0.02, '+y-y');
    const scan = onePiece(table);
    const built = assemble(scan, segment(scan.surfels));
    expect(built.room.objects.length).toBe(2);
    const o = built.room.objects[1];
    expect(o.hulls.length).toBeGreaterThanOrEqual(5);
    expect(o.hulls.length).toBeLessThanOrEqual(8);
    // Nothing fills the middle under the top, where a box could be pushed.
    for (const hull of o.hulls) {
      const [lo, hi] = hullBox(o, hull);
      const holds = [0, 0.2, 0].every((v, c) => v > lo[c] + 0.01 && v < hi[c] - 0.01);
      expect(holds).toBe(false);
    }
  });

  it('makes a ball of a ball', () => {
    const scan = onePiece(floor().ball([0, 0.1, 0], 0.1, RED, 1, 0.01));
    const built = assemble(scan, segment(scan.surfels));
    const ball = built.room.objects[1];
    expect(ball.hulls.length).toBe(0);
    expect(ball.spheres?.length).toBe(1);
    expect(ball.spheres?.[0].radius).toBeCloseTo(0.1, 2);
    expect(ball.position[1] + (ball.spheres?.[0].centre[1] ?? 0)).toBeCloseTo(0.1, 2);
  });
});

/** A room of boxes with their true shapes: owner 0 is the floor, the others move. */
function roomOfBoxes(boxes: { lo: Vec3; hi: Vec3; owner: number; density?: number }[]): Room {
  const built = new Boxes().rect([-1.5, 0, -1.5], [0, 0, 3], [3, 0, 0], GREY, 0, 0.05);
  const owners = Math.max(...boxes.map((b) => b.owner));
  const objects: RoomObject[] = [];
  for (let owner = 0; owner <= owners; owner++) {
    const first = built.surfels().count;
    const mine = boxes.filter((b) => b.owner === owner);
    for (const b of mine) built.box(b.lo, b.hi, owner === 1 ? WOOD : BLUE, owner, 0.02);
    objects.push({
      name: owner === 0 ? 'room' : `thing ${owner}`,
      dynamic: owner > 0,
      density: mine[0]?.density ?? 300,
      position: [0, 0, 0],
      rotation: [0, 0, 0, 1],
      first: owner === 0 ? 0 : first,
      count: built.surfels().count - (owner === 0 ? 0 : first),
      hulls: mine.map((b) => corners(b.lo, b.hi)),
    });
  }
  const shell = new Float32Array([
    -1.5, 0, -1.5, -1.5, 0, 1.5, 1.5, 0, 1.5, -1.5, 0, -1.5, 1.5, 0, 1.5, 1.5, 0, -1.5,
  ]);
  return { name: 'boxes', surfels: built.surfels(), objects, emitters: [], shell, meta: {} };
}

describe('making one object of several', () => {
  it('joins two things, and a thing to the room, keeping every surfel where it is', () => {
    const room = roomOfBoxes([
      { lo: [-0.5, 0, -0.1], hi: [-0.3, 0.2, 0.1], owner: 1 },
      { lo: [-0.5, 0.2, -0.1], hi: [-0.3, 0.3, 0.1], owner: 2 },
      { lo: [0.5, 1, 0], hi: [0.7, 1.2, 0.2], owner: 3 },
    ]);
    const joined = fasten(room, [0, 1, 1, 0]);
    expect(joined.room.objects.map((o) => o.name)).toEqual(['room', 'thing 1']);
    const [shellAndBox, pair] = joined.room.objects;
    expect(shellAndBox.dynamic).toBe(false);
    expect(shellAndBox.count).toBe(room.objects[0].count + room.objects[3].count);
    expect(shellAndBox.hulls.length).toBe(1);
    expect(pair.count).toBe(room.objects[1].count + room.objects[2].count);
    expect(pair.hulls.length).toBe(2);
    // The pair has a frame of its own, at its middle.
    expect(pair.position[0]).toBeCloseTo(-0.4, 2);
    expect(pair.position[1]).toBeCloseTo(0.15, 2);
    const s = joined.room.surfels;
    for (let k = 0; k < s.count; k += 97) {
      const i = joined.order[k];
      const o = joined.room.objects[s.object[k]];
      for (let c = 0; c < 3; c++) {
        expect(s.position[k * 3 + c] + o.position[c]).toBeCloseTo(
          room.surfels.position[i * 3 + c],
          5,
        );
      }
    }
    expect(() => encodeRoom(joined.room)).not.toThrow();
  });
});

describe('what was at rest stays at rest', () => {
  it('leaves a box on the floor alone and fastens one that hangs in the air to the room', async () => {
    const room = roomOfBoxes([
      { lo: [-0.5, 0, -0.1], hi: [-0.3, 0.2, 0.1], owner: 1 },
      { lo: [0.5, 1, 0], hi: [0.7, 1.2, 0.2], owner: 2 },
    ]);
    expect((await unrest(room)).map((u) => u.object)).toEqual([2]);
    const settled = await settle(room);
    expect(settled.fastened).toEqual([{ object: 2, to: 0, round: 0 }]);
    expect(settled.left).toEqual([]);
    expect(settled.room.objects.map((o) => o.name)).toEqual(['room', 'thing 1']);
    expect(await stir(settled.room)).toEqual([]);
  });

  it('gives a lamp that would tip over a heavy foot', async () => {
    // A foot, a pole and a shade that hangs out to one side.
    const room = roomOfBoxes([
      { lo: [-0.15, 0, -0.15], hi: [0.15, 0.02, 0.15], owner: 1 },
      { lo: [-0.01, 0.02, -0.01], hi: [0.01, 1.2, 0.01], owner: 1 },
      { lo: [0.05, 1.2, -0.15], hi: [0.35, 1.5, 0.15], owner: 1 },
    ]);
    expect((await unrest(room)).map((u) => u.object)).toEqual([1]);
    const settled = await settle(room);
    expect(settled.weighted).toBe(1);
    expect(settled.fastened).toEqual([]);
    expect(settled.room.objects[1].hullDensity?.[0]).toBeGreaterThan(1000);
    expect(await unrest(settled.room)).toEqual([]);
  });

  it('fastens a table top to its foot when it cannot carry what stands on it', async () => {
    const room = roomOfBoxes([
      // The foot; the top on its stem; a weight near the edge of the top.
      { lo: [-0.15, 0, -0.15], hi: [0.15, 0.03, 0.15], owner: 1 },
      { lo: [-0.02, 0.03, -0.02], hi: [0.02, 0.5, 0.02], owner: 2 },
      { lo: [-0.25, 0.5, -0.25], hi: [0.25, 0.54, 0.25], owner: 2 },
      { lo: [0.13, 0.54, -0.05], hi: [0.23, 0.64, 0.05], owner: 3, density: 800 },
    ]);
    // Each by itself stays.
    expect(await unrest(room)).toEqual([]);
    const settled = await settle(room);
    expect(settled.fastened).toEqual([{ object: 2, to: 1, round: 0 }]);
    expect(settled.room.objects.length).toBe(3);
    expect(settled.room.objects[1].hulls.length).toBe(3);
    expect(await stir(settled.room)).toEqual([]);
  });
});

describe('from a scan in one piece to a room of things', () => {
  it('finds a box and a table, shapes them and leaves them standing', async () => {
    const scan = onePiece(
      new Boxes()
        .rect([-1.5, 0, -1.5], [0, 0, 3], [3, 0, 0], GREY, 0, 0.05)
        .box([-1, 0, -0.2], [-0.6, 0.3, 0.2], RED, 1, 0.02)
        .box([0.1, 0.4, -0.3], [0.9, 0.45, 0.3], WOOD, 2, 0.02)
        .box([0.1, 0, -0.3], [0.15, 0.4, -0.25], WOOD, 2, 0.02, '+y-y')
        .box([0.85, 0, -0.3], [0.9, 0.4, -0.25], WOOD, 2, 0.02, '+y-y')
        .box([0.1, 0, 0.25], [0.15, 0.4, 0.3], WOOD, 2, 0.02, '+y-y')
        .box([0.85, 0, 0.25], [0.9, 0.4, 0.3], WOOD, 2, 0.02, '+y-y'),
    );
    const stages: string[] = [];
    const things = await wakeThings(scan, { onStage: (stage) => stages.push(stage) });
    expect(stages).toEqual(['things', 'shapes', 'rest']);
    expect(things.room.objects.map((o) => o.name)).toEqual(['room', 'thing 1', 'thing 2']);
    expect(things.room.meta.things).toBe(2);
    expect(things.fastened).toEqual([]);
    expect(things.left).toEqual([]);
    expect(things.order.length).toBe(scan.surfels.count);
    expect(await stir(things.room, { far: 0.02, turn: 5 })).toEqual([]);
  });
});
