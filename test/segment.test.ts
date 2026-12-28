import { describe, expect, it } from 'vitest';
import type { Vec3 } from '../src/math/vec.ts';
import type { Room, RoomObject } from '../src/scan/room.ts';
import { hiddenSurfels } from '../src/wake/hidden.ts';
import { scoreThings } from '../src/wake/measure.ts';
import { nearSurfels } from '../src/wake/near.ts';
import { convexHull } from '../src/wake/objects.ts';
import { CREASE, classifyPairs, EDGE, findParts, PAINT, SAME } from '../src/wake/parts.ts';
import { segment } from '../src/wake/segment.ts';
import { Boxes, thingsOf } from './helpers/boxes.ts';

const WOOD: Vec3 = [0.5, 0.35, 0.2];
const GREY: Vec3 = [0.6, 0.6, 0.6];
const RED: Vec3 = [0.7, 0.1, 0.1];
const BLUE: Vec3 = [0.1, 0.2, 0.7];

/** A floor of 3 by 3 metres, as owner 0. */
function floor(): Boxes {
  return new Boxes().rect([-1.5, 0, -1.5], [0, 0, 3], [3, 0, 0], GREY, 0, 0.05);
}

describe('pairs of neighbouring surfels', () => {
  it('tells one surface, an outward edge, an inward edge and a change of colour', () => {
    const s = new Boxes()
      // A floor in two colours, and a box standing on it.
      .rect([-0.5, 0, -0.5], [0, 0, 1], [0.5, 0, 0], GREY, 0, 0.02)
      .rect([0, 0, -0.5], [0, 0, 1], [0.5, 0, 0], RED, 0, 0.02)
      .box([-0.3, 0, -0.1], [-0.1, 0.2, 0.1], WOOD, 1, 0.02, '-y')
      .surfels();
    const near = nearSurfels(s);
    const kind = classifyPairs(s, near);
    const seen = new Map<string, Set<number>>();
    for (let i = 0; i < s.count; i++) {
      for (let k = near.start[i]; k < near.start[i + 1]; k++) {
        const j = near.to[k];
        const up = (q: number) => s.normal[q * 3 + 1] > 0.9;
        let what = 'other';
        if (s.object[i] === 1 && s.object[j] === 1) what = up(i) === up(j) && up(i) ? 'top' : 'box';
        else if (s.object[i] !== s.object[j]) what = up(i) || up(j) ? 'box on floor' : 'other';
        else if (s.albedo[i * 3 + 2] !== s.albedo[j * 3 + 2]) what = 'two colours';
        else what = 'floor';
        let set = seen.get(what);
        if (!set) seen.set(what, (set = new Set()));
        set.add(kind[k]);
      }
    }
    expect([...(seen.get('top') as Set<number>)]).toEqual([SAME]);
    expect([...(seen.get('two colours') as Set<number>)]).toEqual([PAINT]);
    expect(seen.get('box')?.has(EDGE)).toBe(true);
    expect(seen.get('box')?.has(CREASE)).toBe(false);
    // Where the box meets the floor there is no outward edge, whatever else there is.
    expect(seen.get('box on floor')?.has(CREASE)).toBe(true);
    expect(seen.get('box on floor')?.has(EDGE)).toBe(false);
    expect(seen.get('box on floor')?.has(SAME)).toBe(false);
  });

  it('makes one part of a box and another of the floor', () => {
    const s = floor().box([-0.2, 0, -0.2], [0.2, 0.3, 0.2], WOOD, 1, 0.02, '-y').surfels();
    const near = nearSurfels(s);
    const parts = findParts(s, near, classifyPairs(s, near));
    const box = new Set<number>();
    const ground = new Set<number>();
    for (let i = 0; i < s.count; i++) (s.object[i] === 1 ? box : ground).add(parts.part[i]);
    expect(box.size).toBe(1);
    for (const p of box) expect(ground.has(p)).toBe(false);
  });
});

describe('surfels no camera can have seen', () => {
  it('finds the floor under a box and the underside of the box, and nothing else', () => {
    const s = floor().box([-0.2, 0, -0.2], [0.2, 0.3, 0.2], WOOD, 1, 0.02).surfels();
    const hidden = hiddenSurfels(s, nearSurfels(s));
    let wrong = 0;
    for (let i = 0; i < s.count; i++) {
      const [x, y, z] = [s.position[i * 3], s.position[i * 3 + 1], s.position[i * 3 + 2]];
      const under = Math.abs(x) < 0.2 && Math.abs(z) < 0.2 && y < 0.001;
      if ((hidden[i] === 1) !== under) wrong++;
    }
    expect(wrong).toBe(0);
  });
});

describe('things', () => {
  const things = (b: Boxes) => {
    const s = b.surfels();
    return { s, seg: segment(s, { structure: 2.5 }) };
  };

  it('finds a box on the floor as one thing, and gives it its hidden underside', () => {
    const { s, seg } = things(floor().box([-0.2, 0, -0.2], [0.2, 0.3, 0.2], WOOD, 1, 0.02));
    expect(seg.count).toBe(2);
    expect(thingsOf(seg.thing, s, 0)).toEqual([0]);
    expect(thingsOf(seg.thing, s, 1)).toEqual([1]);
  });

  it('makes one thing of a table: a top on four legs', () => {
    const b = floor().box([-0.4, 0.4, -0.3], [0.4, 0.44, 0.3], WOOD, 1, 0.02);
    for (const [x, z] of [
      [-0.38, -0.28],
      [0.34, -0.28],
      [-0.38, 0.24],
      [0.34, 0.24],
    ]) {
      b.box([x, 0, z], [x + 0.04, 0.4, z + 0.04], WOOD, 1, 0.02, '+y -y');
    }
    const { s, seg } = things(b);
    expect(thingsOf(seg.thing, s, 1)).toEqual([1]);
    expect(seg.count).toBe(2);
    expect(seg.joined.pillars).toBe(4);
  });

  it('keeps two boxes of different height apart, though they stand flush', () => {
    const { s, seg } = things(
      floor()
        .box([-0.2, 0, -0.1], [0, 0.3, 0.1], RED, 1, 0.02)
        .box([0, 0, -0.1], [0.2, 0.2, 0.1], BLUE, 2, 0.02),
    );
    const a = thingsOf(seg.thing, s, 1);
    const b = thingsOf(seg.thing, s, 2);
    expect(a.length).toBe(1);
    expect(b.length).toBe(1);
    expect(a[0]).not.toBe(b[0]);
    expect(a[0]).not.toBe(0);
    expect(b[0]).not.toBe(0);
  });

  it('takes a patch of another colour within a surface for paint', () => {
    const b = floor().box([-0.3, 0, -0.3], [0.3, 0.3, 0.3], WOOD, 1, 0.02, '+y');
    // The top of the box, with a red square in the middle of it.
    for (let x = -0.3; x < 0.29; x += 0.1) {
      for (let z = -0.3; z < 0.29; z += 0.1) {
        const inner = Math.abs(x + 0.05) < 0.1 && Math.abs(z + 0.05) < 0.1;
        b.rect([x, 0.3, z], [0, 0, 0.1], [0.1, 0, 0], inner ? RED : WOOD, 1, 0.02);
      }
    }
    const { s, seg } = things(b);
    expect(thingsOf(seg.thing, s, 1)).toEqual([1]);
    expect(seg.joined.paint).toBeGreaterThan(0);
  });

  it('fastens what cannot stand: a picture to its wall, a shade to its lamp', () => {
    const b = floor()
      // A wall, and a picture on it.
      .rect([-1.5, 0, -1.5], [3, 0, 0], [0, 2.6, 0], GREY, 0, 0.05)
      .box([-0.3, 1.2, -1.5], [0.3, 1.6, -1.47], BLUE, 0, 0.02, '-z')
      // A lamp: a foot, a pole, and a shade that hangs around the top of the pole.
      .box([0.4, 0, 0.4], [0.7, 0.03, 0.7], WOOD, 1, 0.02, '-y')
      .box([0.54, 0.03, 0.54], [0.56, 1.2, 0.56], WOOD, 1, 0.01, '-y')
      .box([0.4, 1.0, 0.4], [0.7, 1.3, 0.7], RED, 1, 0.02, '+y -y');
    const { s, seg } = things(b);
    expect(thingsOf(seg.thing, s, 0)).toEqual([0]);
    expect(thingsOf(seg.thing, s, 1)).toEqual([1]);
    expect(seg.count).toBe(2);
  });
});

describe('the score of the things found', () => {
  it('counts the objects that came out whole, and the room that came out as room', () => {
    const s = floor()
      .box([-0.6, 0, -0.1], [-0.4, 0.2, 0.1], RED, 1, 0.02)
      .box([0.4, 0, -0.1], [0.6, 0.2, 0.1], BLUE, 2, 0.02)
      .surfels();
    const object = (name: string, dynamic: boolean) => ({ name, dynamic }) as RoomObject;
    const truth = {
      surfels: s,
      objects: [object('room', false), object('red box', true), object('blue box', true)],
    } as Room;
    const seg = segment(s, { structure: 2.5 });
    const right = scoreThings(seg.thing, truth);
    expect(right.whole).toBe(2);
    expect(right.objects).toBe(2);
    expect(right.things).toBe(2);
    expect(right.room).toBe(1);
    // The same with the two boxes taken for one thing, and half the floor for a thing.
    const wrong = seg.thing.map((t, i) => (t > 0 ? 1 : s.position[i * 3] < 0 ? 0 : 2));
    const score = scoreThings(wrong, truth);
    expect(score.whole).toBe(0);
    expect(score.overlaps[0].overlap).toBeCloseTo(0.5, 1);
    expect(score.room).toBeCloseTo(0.5, 1);
  });
});

describe('convex hull in the plane', () => {
  it('runs anticlockwise around the outermost points', () => {
    const hull = convexHull([
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
      [0.5, 0.5],
      [0.5, 0],
    ]);
    expect(hull).toEqual([
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ]);
  });
});
