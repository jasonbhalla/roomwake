import { describe, expect, it } from 'vitest';
import { surfelAreas, surfelRims } from '../src/light/area.ts';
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

describe('surfel areas of mixed and stacked surfaces', () => {
  /** A grid of disks over a rectangle in a plane of constant y, facing up. */
  const sheet = (x0: number, x1: number, z0: number, z1: number, y: number, spacing: number) => {
    const out: number[][] = [];
    for (let x = x0 + spacing / 2; x < x1; x += spacing) {
      for (let z = z0 + spacing / 2; z < z1; z += spacing) {
        // A little disorder, as in a scan.
        const j = Math.sin(x * 91.7 + z * 37.3) * 0.2 * spacing;
        out.push([x + j, y, z - j, RADIUS_PER_SPACING * spacing]);
      }
    }
    return out;
  };
  const surfelsOf = (disks: number[][]) => {
    const s = createSurfels(disks.length);
    for (const [i, d] of disks.entries()) {
      s.position.set(d.slice(0, 3), i * 3);
      s.normal.set([0, 1, 0], i * 3);
      s.radius[i] = d[3];
    }
    return s;
  };
  const total = (areas: Float32Array, from = 0, to = areas.length) => {
    let sum = 0;
    for (let i = from; i < to; i++) sum += areas[i];
    return sum;
  };

  it('are right where finely and coarsely sampled parts of one surface meet', () => {
    // 2 m × 1 m, the left half sampled three times as densely as the right.
    const fine = sheet(0, 1, 0, 1, 0, 0.012);
    const coarse = sheet(1, 2, 0, 1, 0, 0.036);
    const areas = surfelAreas(surfelsOf([...fine, ...coarse]));
    expect(Math.abs(total(areas) - 2)).toBeLessThan(0.1);
    expect(Math.abs(total(areas, 0, fine.length) - 1)).toBeLessThan(0.08);
    expect(Math.abs(total(areas, fine.length) - 1)).toBeLessThan(0.08);
  });

  it('count two sheets a centimetre apart as two surfaces', () => {
    const under = sheet(0, 1, 0, 1, 0, 0.02);
    const over = sheet(0, 1, 0, 1, 0.01, 0.02);
    const areas = surfelAreas(surfelsOf([...under, ...over]));
    expect(Math.abs(total(areas, 0, under.length) - 1)).toBeLessThan(0.08);
    expect(Math.abs(total(areas, under.length) - 1)).toBeLessThan(0.08);
  });

  it('keep groups apart when told which surfel is in which', () => {
    // The same sheet twice in the same place, as two groups: each is counted in full.
    const one = sheet(0, 1, 0, 1, 0, 0.02);
    const s = surfelsOf([...one, ...one]);
    const group = new Uint8Array(s.count).fill(1, one.length);
    const areas = surfelAreas(s, 0, s.count, { group });
    expect(Math.abs(total(areas, 0, one.length) - 1)).toBeLessThan(0.08);
    expect(Math.abs(total(areas, one.length) - 1)).toBeLessThan(0.08);
  });
});

describe('surfel rims', () => {
  it('finds where a surface ends under the disks that hang over its edge', () => {
    const scene = new Scene('plate');
    scene.room.part(plane(1, 1), solid('plate', [0.5, 0.5, 0.5]));
    const spacing = 0.03;
    const samples = sampleSurfaces(flatten(scene), { spacing, seed: 3 });
    const s = createSurfels(samples.count);
    s.position.set(samples.position);
    s.normal.set(samples.normal);
    s.radius.set(samples.radius);
    const rims = surfelRims(s);
    const r = s.radius[0];
    let inside = 0;
    let atEdge = 0;
    let found = 0;
    let beyond = 0;
    for (let i = 0; i < s.count; i++) {
      const x = s.position[i * 3];
      const z = s.position[i * 3 + 2];
      const toEdge = 0.5 - Math.max(Math.abs(x), Math.abs(z));
      if (toEdge > 2.5 * r) {
        // Well inside the plate: no rim.
        inside++;
        expect(rims[i * 4 + 3]).toBe(Infinity);
      } else if (toEdge < 0.4 * r && 0.5 - Math.min(Math.abs(x), Math.abs(z)) > 3 * r) {
        // Close to one edge, away from the corners.
        atEdge++;
        if (rims[i * 4 + 3] === Infinity) continue;
        found++;
        // The vector points out over the nearest edge.
        const out = Math.abs(x) > Math.abs(z) ? [Math.sign(x), 0, 0] : [0, 0, Math.sign(z)];
        const dot = rims[i * 4] * out[0] + rims[i * 4 + 1] * out[1] + rims[i * 4 + 2] * out[2];
        expect(dot).toBeGreaterThan(0.8);
        // The rim is never put inside the plate: no real surface is cut away.
        const past = (rims[i * 4 + 3] - toEdge) / r;
        expect(past).toBeGreaterThan(-0.1);
        beyond += past;
      }
    }
    expect(inside).toBeGreaterThan(100);
    expect(atEdge).toBeGreaterThan(20);
    expect(found).toBeGreaterThan(0.7 * atEdge);
    // It errs on the side of leaving too much: on average the rim lies about half a
    // radius past the true edge, where the disks reach a whole radius past it.
    expect(beyond / found).toBeLessThan(0.7);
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
