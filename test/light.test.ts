import { describe, expect, it } from 'vitest';
import { surfelAreas } from '../src/light/area.ts';
import { smoothOverSurface } from '../src/light/smooth.ts';
import { createSurfels } from '../src/scan/room.ts';
import { solid } from '../src/scene/material.ts';
import { plane } from '../src/scene/mesh.ts';
import { RADIUS_PER_SPACING, sampleSurfaces } from '../src/scene/sample.ts';
import { flatten, Scene } from '../src/scene/scene.ts';

describe('surfel areas', () => {
  it('add up to the area of the surface, whatever the overlap of the disks', () => {
    const scene = new Scene('plate');
    scene.room.part(plane(2, 1.5), solid('plate', [0.5, 0.5, 0.5]));
    const samples = sampleSurfaces(flatten(scene), { spacing: 0.03, seed: 5 });
    for (const overlap of [1, 2]) {
      const s = createSurfels(samples.count);
      s.position.set(samples.position);
      s.normal.set(samples.normal);
      for (let i = 0; i < s.count; i++) s.radius[i] = 0.03 * RADIUS_PER_SPACING * overlap;
      const areas = surfelAreas(s, 0, s.count, { cap: 100 });
      let total = 0;
      for (let i = 0; i < s.count; i++) total += areas[i];
      expect(total).toBeGreaterThan(3 * 0.97);
      expect(total).toBeLessThan(3 * 1.06);
    }
  });
});

describe('smoothing over a surface', () => {
  // Points in a row on a plane, 1 cm apart, with a step in value in the middle.
  const n = 40;
  const position = new Float32Array(n * 3);
  const normal = new Float32Array(n * 3);
  const values = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    position[i * 3] = i * 0.01;
    normal[i * 3 + 1] = 1;
    values.fill(i < n / 2 ? 1 : 3, i * 3, i * 3 + 3);
  }

  it('averages neighbours within the radius and keeps a constant constant', () => {
    const surface = new Uint32Array(n);
    const radius = new Float32Array(n).fill(0.05);
    const out = smoothOverSurface(position, normal, surface, values, radius);
    expect(out[0]).toBeCloseTo(1, 5);
    expect(out[(n - 1) * 3]).toBeCloseTo(3, 5);
    // At the step, values mix.
    expect(out[(n / 2 - 1) * 3]).toBeGreaterThan(1.3);
    expect(out[(n / 2) * 3]).toBeLessThan(2.7);
  });

  it('does not mix surfaces, nor points that are outside each other\u2019s radius', () => {
    const radius = new Float32Array(n).fill(0.05);
    // Two surfaces meeting at the step: nothing crosses.
    const surface = Uint32Array.from({ length: n }, (_, i) => (i < n / 2 ? 0 : 1));
    let out = smoothOverSurface(position, normal, surface, values, radius);
    for (let i = 0; i < n; i++) expect(out[i * 3]).toBeCloseTo(i < n / 2 ? 1 : 3, 5);
    // One surface, but the points on the right allow no averaging: they keep their value
    // and are not blended into the others either.
    for (let i = n / 2; i < n; i++) radius[i] = 0;
    out = smoothOverSurface(position, normal, new Uint32Array(n), values, radius);
    for (let i = 0; i < n; i++) expect(out[i * 3]).toBeCloseTo(i < n / 2 ? 1 : 3, 5);
  });
});
