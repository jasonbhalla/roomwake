import { describe, expect, it } from 'vitest';
import { traceScene } from '../src/scene/build.ts';
import { glow, solid } from '../src/scene/material.ts';
import { box, plane } from '../src/scene/mesh.ts';
import { RADIUS_PER_SPACING, sampleSurfaces } from '../src/scene/sample.ts';
import { flatten, Scene } from '../src/scene/scene.ts';
import { Tracer } from '../src/trace/irradiance.ts';

describe('path tracer', () => {
  it('gives intensity / distance² under a bare bulb', () => {
    const scene = new Scene('bulb');
    scene.room.part(plane(10, 10), solid('floor', [0, 0, 0]));
    const lamp = scene.object('lamp', { at: [0, 2, 0] });
    scene.bulb(scene.emitter('lamp', lamp), [0, 0, 0], [8, 4, 2], 0.01);
    const tracer = new Tracer(traceScene(scene, flatten(scene)));
    tracer.direct(0, 0, 0, 0, 1, 0, 16, 0);
    expect(tracer.dr).toBeCloseTo(8 / 4, 2);
    expect(tracer.dg).toBeCloseTo(4 / 4, 2);
    // Off to the side: farther away and tilted.
    tracer.direct(2, 0, 0, 0, 1, 0, 16, 0);
    const d2 = 8;
    expect(tracer.dr).toBeCloseTo((8 / d2) * (2 / Math.sqrt(d2)), 2);
  });

  it('passes the furnace test: a glowing closed box has irradiance π·L / (1 − albedo)', () => {
    const scene = new Scene('furnace');
    const albedo = 0.5;
    // A box seen from inside: flip it so the faces point inward.
    const walls = box(2, 2, 2).transformed([0, 0, 0, 1], [0, 0, 0]);
    const P = walls.positions;
    const N = walls.normals;
    for (let i = 0; i < P.length; i += 9) {
      for (let k = 0; k < 3; k++) {
        const t = P[i + 3 + k];
        P[i + 3 + k] = P[i + 6 + k];
        P[i + 6 + k] = t;
        const m = N[i + 3 + k];
        N[i + 3 + k] = N[i + 6 + k];
        N[i + 6 + k] = m;
      }
    }
    for (let i = 0; i < N.length; i++) N[i] = -N[i];
    scene.room.part(walls, glow('wall', [albedo, albedo, albedo], [1, 1, 1]));
    const tracer = new Tracer(traceScene(scene, flatten(scene)), 3);
    // A point on the floor, facing up.
    tracer.direct(0.2, -1, -0.3, 0, 1, 0, 0, 4000);
    expect(tracer.dr).toBeGreaterThan(Math.PI * 0.95);
    expect(tracer.dr).toBeLessThan(Math.PI * 1.05);
    tracer.indirect(0.2, -1, -0.3, 0, 1, 0, 3000, 24);
    const expected = (Math.PI * albedo) / (1 - albedo);
    expect(tracer.ir).toBeGreaterThan(expected * 0.93);
    expect(tracer.ir).toBeLessThan(expected * 1.07);
  });
});

describe('surfel sampling', () => {
  it('covers a surface evenly: no two surfels closer than the spacing', () => {
    const scene = new Scene('plate');
    scene.room.part(plane(1, 1), solid('plate', [0.5, 0.5, 0.5]));
    const spacing = 0.05;
    const s = sampleSurfaces(flatten(scene), { spacing, seed: 2 });
    // An even covering of 1 m² by dart throwing holds roughly 0.5 to 1.2 points per spacing².
    expect(s.count).toBeGreaterThan(0.5 / spacing ** 2);
    expect(s.count).toBeLessThan(1.2 / spacing ** 2);
    let closest = Number.POSITIVE_INFINITY;
    for (let i = 0; i < s.count; i++) {
      for (let j = i + 1; j < s.count; j++) {
        const d = Math.hypot(
          s.position[i * 3] - s.position[j * 3],
          s.position[i * 3 + 1] - s.position[j * 3 + 1],
          s.position[i * 3 + 2] - s.position[j * 3 + 2],
        );
        closest = Math.min(closest, d);
      }
    }
    expect(closest).toBeGreaterThan(spacing * 0.99);
    expect(s.radius[0]).toBeCloseTo(spacing * RADIUS_PER_SPACING, 5);
  });
});
