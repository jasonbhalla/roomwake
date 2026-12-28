import { describe, expect, it } from 'vitest';
import { Physics, simplifyHull } from '../src/physics/physics.ts';
import { createSurfels, type Room, type RoomObject } from '../src/scan/room.ts';
import { settleScene } from '../src/scene/build.ts';
import { study } from '../src/scene/rooms/study.ts';

function boxHull(w: number, h: number, d: number): Float32Array {
  const pts: number[] = [];
  for (const x of [-w / 2, w / 2]) {
    for (const y of [0, h]) for (const z of [-d / 2, d / 2]) pts.push(x, y, z);
  }
  return Float32Array.from(pts);
}

const thing = (name: string, position: [number, number, number], hulls: Float32Array[]) =>
  ({
    name,
    dynamic: true,
    density: 500,
    position,
    rotation: [0, 0, 0, 1],
    first: 0,
    count: 0,
    hulls,
  }) satisfies RoomObject;

/** A 10 m floor at y = 0 and the given things. */
function roomWith(...things: RoomObject[]): Room {
  const shell = new Float32Array([-5, 0, -5, -5, 0, 5, 5, 0, 5, -5, 0, -5, 5, 0, 5, 5, 0, -5]);
  const floor: RoomObject = { ...thing('room', [0, 0, 0], []), dynamic: false };
  return {
    name: 'test',
    surfels: createSurfels(0),
    objects: [floor, ...things],
    emitters: [],
    shell,
    meta: {},
  };
}

const run = (physics: Physics, seconds: number) => {
  for (let i = 0; i < seconds * 60; i++) physics.advance(1 / 60);
};

describe('physics', () => {
  it('lets a box fall, land and go to sleep', async () => {
    const physics = await Physics.create(
      roomWith(thing('box', [0, 1, 0], [boxHull(0.2, 0.2, 0.2)])),
    );
    expect(physics.mass(1)).toBeCloseTo(500 * 0.008, 1);
    expect(physics.resting(1)).toBe(true);
    physics.wake(1);
    run(physics, 3);
    expect(physics.position(1)[1]).toBeGreaterThan(-0.002);
    expect(physics.position(1)[1]).toBeLessThan(0.002);
    expect(physics.moving).toBe(false);
    physics.dispose();
  });

  it('keeps a tall thin thing standing on another, however many corners its base has', async () => {
    const disc = (r: number, h: number) => {
      const pts: number[] = [];
      for (let i = 0; i < 32; i++) {
        const a = (i / 32) * Math.PI * 2;
        pts.push(Math.cos(a) * r, 0, Math.sin(a) * r, Math.cos(a) * r, h, Math.sin(a) * r);
      }
      return Float32Array.from(pts);
    };
    const physics = await Physics.create(
      roomWith(
        thing('table', [0, 0, 0], [disc(0.24, 0.55)]),
        thing('lamp', [0, 0.55, 0], [disc(0.07, 0.36)]),
      ),
    );
    physics.wake(1);
    physics.wake(2);
    run(physics, 5);
    const p = physics.position(2);
    expect(Math.hypot(p[0], p[2])).toBeLessThan(0.002);
    expect(Math.abs(p[1] - 0.55)).toBeLessThan(0.003);
    expect(physics.moving).toBe(false);
    physics.dispose();
  });

  it('finds things with a ray', async () => {
    const physics = await Physics.create(
      roomWith(thing('box', [1, 0, 0], [boxHull(0.2, 0.2, 0.2)])),
    );
    const hit = physics.castRay([1, 2, 0], [0, -1, 0]);
    expect(hit?.object).toBe(1);
    expect(hit?.distance).toBeCloseTo(1.8, 2);
    expect(hit?.normal[1]).toBeCloseTo(1, 2);
    const floor = physics.castRay([3, 2, 0], [0, -1, 0]);
    expect(floor?.object).toBe(0);
    expect(floor?.distance).toBeCloseTo(2, 3);
    expect(physics.castRay([3, 2, 0], [0, 1, 0])).toBeNull();
    physics.dispose();
  });

  it('carries a held thing to where the hand goes, and drops it on release', async () => {
    const physics = await Physics.create(
      roomWith(thing('box', [0, 0, 0], [boxHull(0.2, 0.2, 0.2)])),
    );
    expect(physics.hold(1, [0, 0.1, 0])).toBe(true);
    physics.moveHold([1.5, 0.6, -1]);
    run(physics, 2);
    const p = physics.position(1);
    expect(p[0]).toBeCloseTo(1.5, 2);
    expect(p[1]).toBeCloseTo(0.5, 2);
    expect(p[2]).toBeCloseTo(-1, 2);
    physics.release();
    run(physics, 2);
    expect(physics.position(1)[1]).toBeLessThan(0.01);
    expect(physics.holding).toBe(-1);
    physics.dispose();
  });

  it('puts everything back on reset', async () => {
    const physics = await Physics.create(
      roomWith(thing('box', [0, 0, 0], [boxHull(0.2, 0.2, 0.2)])),
    );
    physics.setVelocity(1, [3, 2, 0]);
    run(physics, 1);
    expect(physics.position(1)[0]).toBeGreaterThan(0.3);
    physics.reset();
    physics.advance(1 / 60);
    expect(physics.position(1)[0]).toBeCloseTo(0, 5);
    expect(physics.moving).toBe(false);
    physics.dispose();
  });
});

describe('hull simplification', () => {
  it('keeps a hull small without losing its extent', () => {
    const pts: number[] = [];
    for (let i = 0; i < 2000; i++) {
      const y = 1 - (2 * (i + 0.5)) / 2000;
      const r = Math.sqrt(1 - y * y);
      const a = i * 2.399963;
      pts.push(r * Math.cos(a) * 0.5, y * 0.2, r * Math.sin(a) * 0.3);
    }
    const out = simplifyHull(Float32Array.from(pts), 64);
    expect(out.length / 3).toBeLessThanOrEqual(64);
    let x = 0;
    let y = 0;
    let z = 0;
    for (let i = 0; i < out.length; i += 3) {
      x = Math.max(x, Math.abs(out[i]));
      y = Math.max(y, Math.abs(out[i + 1]));
      z = Math.max(z, Math.abs(out[i + 2]));
    }
    expect(x).toBeGreaterThan(0.49);
    expect(y).toBeGreaterThan(0.195);
    expect(z).toBeGreaterThan(0.29);
  });

  it('leaves small hulls alone', () => {
    const hull = boxHull(1, 1, 1);
    expect(simplifyHull(hull)).toBe(hull);
  });
});

describe('the study', () => {
  it('is at rest once settled: waking everything again moves nothing far', async () => {
    const scene = study();
    await settleScene(scene);
    const again = await settleScene(scene);
    expect(again).toBeLessThan(0.008);
  });
});
