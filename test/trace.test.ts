import { describe, expect, it } from 'vitest';
import { traceScene } from '../src/scene/build.ts';
import { glow, solid } from '../src/scene/material.ts';
import { box, cylinder, plane } from '../src/scene/mesh.ts';
import { RADIUS_PER_SPACING, sampleSurfaces } from '../src/scene/sample.ts';
import { flatten, Scene } from '../src/scene/scene.ts';
import { bakeIrradiance } from '../src/trace/bake.ts';
import { Tracer } from '../src/trace/irradiance.ts';

describe('light simulation', () => {
  it('gives intensity / distance² under a bare bulb', () => {
    const scene = new Scene('bulb');
    scene.room.part(plane(10, 10), solid('floor', [0, 0, 0]));
    const lamp = scene.object('lamp', { at: [0, 2, 0] });
    scene.bulb(scene.emitter('lamp', lamp), [0, 0, 0], [8, 4, 2], 0.01);
    const tracer = new Tracer(traceScene(scene, flatten(scene)));
    tracer.direct(0, 0, 0, 0, 1, 0, 16);
    expect(tracer.dr).toBeCloseTo(8 / 4, 2);
    expect(tracer.dg).toBeCloseTo(4 / 4, 2);
    // Off to the side: farther away and tilted.
    tracer.direct(2, 0, 0, 0, 1, 0, 16);
    const d2 = 8;
    expect(tracer.dr).toBeCloseTo((8 / d2) * (2 / Math.sqrt(d2)), 2);
  });

  it('passes the furnace test: a glowing closed box has irradiance π·L / (1 − albedo)', async () => {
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
    const soup = flatten(scene);
    const spacing = 0.1;
    const samples = sampleSurfaces(soup, { spacing, seed: 2 });
    const light = await bakeIrradiance(
      traceScene(scene, soup),
      soup.part,
      { ...samples, spacing, smooth: () => 0.25 },
      { bulbSamples: 0, paths: 16, rays: 64 },
      { threads: 0, seed: 3 },
    );
    expect(light.lost).toBeLessThan(0.01);
    // Every point sees glowing walls all around: π·L straight from them, and the same
    // again and again after each bounce, π·L·albedo / (1 − albedo) in all.
    const bounced = (Math.PI * albedo) / (1 - albedo);
    let direct = 0;
    let indirect = 0;
    for (let i = 0; i < samples.count; i++) {
      direct += light.direct[i * 3] / samples.count;
      indirect += light.indirect[i * 3 + 1] / samples.count;
      // Each point alone is close, too.
      expect(light.direct[i * 3]).toBeGreaterThan(Math.PI * 0.98);
      expect(light.direct[i * 3]).toBeLessThan(Math.PI * 1.02);
      expect(light.indirect[i * 3]).toBeGreaterThan(bounced * 0.85);
      expect(light.indirect[i * 3]).toBeLessThan(bounced * 1.15);
    }
    expect(direct).toBeGreaterThan(Math.PI * 0.999);
    expect(direct).toBeLessThan(Math.PI * 1.001);
    expect(indirect).toBeGreaterThan(bounced * 0.97);
    expect(indirect).toBeLessThan(bounced * 1.03);
  });
});

describe('light bake', () => {
  it('conserves light: a closed room absorbs what its bulb gives off', async () => {
    const scene = new Scene('closed');
    const albedo = 0.6;
    // A room seen from inside, with a bulb off centre.
    const walls = box(3, 2, 2.4).transformed([0, 0, 0, 1], [0, 0, 0]);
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
    scene.room.part(walls, solid('wall', [albedo, albedo, albedo]));
    const lamp = scene.object('lamp', { at: [0.5, 0.2, -0.3] });
    const intensity = 5;
    scene.bulb(scene.emitter('lamp', lamp), [0, 0, 0], [intensity, intensity, intensity], 0.03);
    const soup = flatten(scene);
    const spacing = 0.08;
    const samples = sampleSurfaces(soup, { spacing, seed: 4 });
    const light = await bakeIrradiance(
      traceScene(scene, soup),
      soup.part,
      { ...samples, spacing, smooth: () => 0.2 },
      { bulbSamples: 16, paths: 16, rays: 64 },
      { threads: 0, seed: 5 },
    );
    // The points cover the walls evenly, so each stands for the same area.
    const area = (2 * (3 * 2 + 3 * 2.4 + 2 * 2.4)) / samples.count;
    let direct = 0;
    let bounced = 0;
    for (let i = 0; i < samples.count; i++) {
      direct += light.direct[i * 3] * area;
      bounced += light.indirect[i * 3] * area;
    }
    // The bulb gives off 4π·I. All of it lands on the walls; the part 1 − albedo is
    // absorbed there and the rest lands again, and so on.
    const power = 4 * Math.PI * intensity;
    expect(direct).toBeGreaterThan(power * 0.97);
    expect(direct).toBeLessThan(power * 1.03);
    expect(bounced).toBeGreaterThan(((power * albedo) / (1 - albedo)) * 0.96);
    expect(bounced).toBeLessThan(((power * albedo) / (1 - albedo)) * 1.04);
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

  it('covers thin and tightly curved things with smaller surfels', () => {
    const scene = new Scene('things');
    const grey = solid('grey', [0.5, 0.5, 0.5]);
    const spacing = 0.02;
    // A wide plate, a slat 3 cm wide, a strip 1 cm wide and a pole 2.4 cm thick.
    scene.object('plate').part(plane(1, 1), grey);
    scene.object('slat', { at: [0, 1, 0] }).part(plane(0.03, 1), grey);
    scene.object('strip', { at: [0, 2, 0] }).part(plane(0.01, 1), grey);
    scene.object('pole', { at: [2, 0.5, 0] }).part(cylinder(0.012, 1, 16), grey);
    const s = sampleSurfaces(flatten(scene), { spacing, seed: 2 });
    const widest = [0, 0, 0, 0, 0];
    for (let i = 0; i < s.count; i++) {
      widest[s.object[i]] = Math.max(widest[s.object[i]], s.radius[i]);
    }
    const full = spacing * RADIUS_PER_SPACING;
    // Object 0 is the room itself, which is empty here.
    expect(widest[1]).toBeCloseTo(full, 5);
    expect(widest[2]).toBeCloseTo(full / 2, 5);
    expect(widest[3]).toBeCloseTo(full / 4, 5);
    // No disk on the pole is wider than the pole.
    expect(widest[4]).toBeCloseTo(full / 4, 5);
    expect(widest[4]).toBeLessThan(0.012);
  });
});
