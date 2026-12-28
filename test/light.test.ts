import { describe, expect, it } from 'vitest';
import { surfelAreas } from '../src/light/area.ts';
import { surfelRims } from '../src/light/rims.ts';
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
  // A square plate of side 1, as surfels.
  function plate(spacing: number) {
    const scene = new Scene('plate');
    scene.room.part(plane(1, 1), solid('plate', [0.5, 0.5, 0.5]));
    const samples = sampleSurfaces(flatten(scene), { spacing, seed: 3 });
    const s = createSurfels(samples.count);
    s.position.set(samples.position);
    s.normal.set(samples.normal);
    s.radius.set(samples.radius);
    return s;
  }

  it('finds where a surface ends under the disks that hang over its edge', () => {
    const s = plate(0.03);
    const second = new Float32Array(s.count * 4).fill(Infinity);
    const rims = surfelRims(s, 0, s.count, { second });
    const r = s.radius[0];
    let inside = 0;
    let atEdge = 0;
    let beyond = 0;
    let corners = 0;
    for (let i = 0; i < s.count; i++) {
      const x = s.position[i * 3];
      const z = s.position[i * 3 + 2];
      const toEdge = 0.5 - Math.max(Math.abs(x), Math.abs(z));
      const toOther = 0.5 - Math.min(Math.abs(x), Math.abs(z));
      if (toEdge > 1.3 * r) {
        // Further from every edge than a disk reaches: nothing to cut.
        inside++;
        expect(rims[i * 4 + 3]).toBe(Infinity);
        expect(second[i * 4 + 3]).toBe(Infinity);
      } else if (toEdge < 0.8 * r && toOther > 3 * r) {
        // The disk hangs over one edge, away from the corners.
        atEdge++;
        expect(rims[i * 4 + 3]).toBeLessThan(r);
        // The vector points out over the nearest edge.
        const out = Math.abs(x) > Math.abs(z) ? [Math.sign(x), 0, 0] : [0, 0, Math.sign(z)];
        const dot = rims[i * 4] * out[0] + rims[i * 4 + 1] * out[1] + rims[i * 4 + 2] * out[2];
        expect(dot).toBeGreaterThan(0.95);
        // The rim lies within a quarter of a radius of the true edge.
        const past = (rims[i * 4 + 3] - toEdge) / r;
        expect(Math.abs(past)).toBeLessThan(0.25);
        beyond += past;
        // A second cut, if there is one, is along the same edge.
        if (second[i * 4 + 3] !== Infinity) {
          const same =
            second[i * 4] * out[0] + second[i * 4 + 1] * out[1] + second[i * 4 + 2] * out[2];
          expect(same).toBeGreaterThan(0.8);
        }
      } else if (toEdge < 0.8 * r && toOther < 0.8 * r) {
        // At a corner the disk is cut along both edges.
        corners++;
        expect(rims[i * 4 + 3]).toBeLessThan(r);
        expect(second[i * 4 + 3]).toBeLessThan(r);
        const across =
          rims[i * 4] * second[i * 4] +
          rims[i * 4 + 1] * second[i * 4 + 1] +
          rims[i * 4 + 2] * second[i * 4 + 2];
        // The two cuts run along the two edges: well apart, if not exactly square.
        expect(Math.abs(across)).toBeLessThan(0.5);
      }
    }
    expect(inside).toBeGreaterThan(400);
    expect(atEdge).toBeGreaterThan(50);
    expect(corners).toBeGreaterThan(2);
    // On average it lies a little past the true edge, so that no surface is cut away.
    expect(beyond / atEdge).toBeGreaterThan(0);
    expect(beyond / atEdge).toBeLessThan(0.15);
  });

  it('ends a labelled surface where its label ends, and leaves the rest whole', () => {
    // The middle of the plate is labelled, as the floor under a chest would be.
    const s = plate(0.012);
    const r = s.radius[0];
    const group = new Uint8Array(s.count);
    const within = (i: number) =>
      0.2 - Math.max(Math.abs(s.position[i * 3]), Math.abs(s.position[i * 3 + 2]));
    for (let i = 0; i < s.count; i++) if (within(i) > 0) group[i] = 2;
    const rims = surfelRims(s, 0, s.count, { group });
    let labelled = 0;
    let open = 0;
    for (let i = 0; i < s.count; i++) {
      const x = s.position[i * 3];
      const z = s.position[i * 3 + 2];
      const inner = within(i);
      const toCorner = 0.2 - Math.min(Math.abs(x), Math.abs(z));
      if (inner > 0 && inner < 0.6 * r && toCorner > 3 * r) {
        labelled++;
        // (Where a label ends is known only to within the spacing of the surfels.)
        expect(Math.abs(rims[i * 4 + 3] - inner)).toBeLessThan(0.5 * r);
      } else if (inner < 0 && 0.5 - Math.max(Math.abs(x), Math.abs(z)) > 1.3 * r) {
        // Unlabelled surfels just outside take no notice.
        open++;
        expect(rims[i * 4 + 3]).toBe(Infinity);
      }
    }
    expect(labelled).toBeGreaterThan(30);
    expect(open).toBeGreaterThan(1000);
  });

  it('takes a single row of surfels for a strip about as wide as they are apart', () => {
    // Ten surfels in a line, 1 cm apart, with disks of 3 cm: an edge seen as one row.
    const n = 10;
    const s = createSurfels(n);
    for (let i = 0; i < n; i++) {
      s.position.set([i * 0.01, 0, 0.0004 * (i % 3)], i * 3);
      s.normal.set([0, 1, 0], i * 3);
      s.radius[i] = 0.03;
    }
    const second = new Float32Array(n * 4).fill(Infinity);
    const rims = surfelRims(s, 0, n, { second });
    for (let i = 2; i < n - 2; i++) {
      // Cut on both sides, across the row, and never down to nothing.
      expect(Math.abs(rims[i * 4 + 2])).toBeGreaterThan(0.9);
      expect(Math.abs(second[i * 4 + 2])).toBeGreaterThan(0.9);
      expect(rims[i * 4 + 2] * second[i * 4 + 2]).toBeLessThan(0);
      const width = rims[i * 4 + 3] + second[i * 4 + 3];
      expect(width).toBeGreaterThan(0.0079);
      expect(width).toBeLessThan(0.012);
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
