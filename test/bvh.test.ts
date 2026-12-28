import { describe, expect, it } from 'vitest';
import { Rng } from '../src/math/random.ts';
import { buildDiskBvh, buildTriangleBvh, DiskBvh, TriangleBvh } from '../src/trace/bvh.ts';

/** Möller–Trumbore, the slow obvious way. */
function bruteForce(P: Float32Array, n: number, o: number[], d: number[]): number {
  let best = Number.POSITIVE_INFINITY;
  for (let t = 0; t < n; t++) {
    const i = t * 9;
    const e1 = [P[i + 3] - P[i], P[i + 4] - P[i + 1], P[i + 5] - P[i + 2]];
    const e2 = [P[i + 6] - P[i], P[i + 7] - P[i + 1], P[i + 8] - P[i + 2]];
    const p = [
      d[1] * e2[2] - d[2] * e2[1],
      d[2] * e2[0] - d[0] * e2[2],
      d[0] * e2[1] - d[1] * e2[0],
    ];
    const det = e1[0] * p[0] + e1[1] * p[1] + e1[2] * p[2];
    if (Math.abs(det) < 1e-12) continue;
    const s = [o[0] - P[i], o[1] - P[i + 1], o[2] - P[i + 2]];
    const u = (s[0] * p[0] + s[1] * p[1] + s[2] * p[2]) / det;
    if (u < 0 || u > 1) continue;
    const q = [
      s[1] * e1[2] - s[2] * e1[1],
      s[2] * e1[0] - s[0] * e1[2],
      s[0] * e1[1] - s[1] * e1[0],
    ];
    const v = (d[0] * q[0] + d[1] * q[1] + d[2] * q[2]) / det;
    if (v < 0 || u + v > 1) continue;
    const dist = (e2[0] * q[0] + e2[1] * q[1] + e2[2] * q[2]) / det;
    if (dist > 1e-6 && dist < best) best = dist;
  }
  return best;
}

describe('triangle BVH', () => {
  it('finds the same nearest hit as testing every triangle', () => {
    const rng = new Rng(7);
    const n = 600;
    const P = new Float32Array(n * 9);
    for (let t = 0; t < n; t++) {
      const c = [rng.next() * 4 - 2, rng.next() * 4 - 2, rng.next() * 4 - 2];
      for (let k = 0; k < 9; k++) P[t * 9 + k] = c[k % 3] + (rng.next() - 0.5) * 0.6;
    }
    const bvh = new TriangleBvh(buildTriangleBvh(P, n));
    let hits = 0;
    for (let r = 0; r < 500; r++) {
      const o = [rng.next() * 6 - 3, rng.next() * 6 - 3, rng.next() * 6 - 3];
      let d = [rng.next() - 0.5, rng.next() - 0.5, rng.next() - 0.5];
      const len = Math.hypot(d[0], d[1], d[2]);
      d = d.map((x) => x / len);
      const expected = bruteForce(P, n, o, d);
      const hit = bvh.closest(o[0], o[1], o[2], d[0], d[1], d[2], 1e-6, 1e9);
      expect(hit).toBe(Number.isFinite(expected));
      if (hit) {
        hits++;
        expect(bvh.t).toBeCloseTo(expected, 4);
        expect(bvh.occluded(o[0], o[1], o[2], d[0], d[1], d[2], 1e-6, expected + 1e-3)).toBe(true);
        expect(bvh.occluded(o[0], o[1], o[2], d[0], d[1], d[2], 1e-6, expected - 1e-3)).toBe(false);
      }
    }
    expect(hits).toBeGreaterThan(50);
  });
});

describe('disk BVH', () => {
  it('blocks rays through a disk and lets rays past its rim through', () => {
    // One disk of radius 0.5 in the plane y = 1, plus far-away filler so there is a tree.
    const n = 50;
    const centre = new Float32Array(n * 3);
    const normal = new Float32Array(n * 3);
    const radius = new Float32Array(n);
    centre.set([0, 1, 0]);
    normal.set([0, 1, 0]);
    radius[0] = 0.5;
    for (let i = 1; i < n; i++) {
      centre.set([10 + i, 0, 0], i * 3);
      normal.set([1, 0, 0], i * 3);
      radius[i] = 0.1;
    }
    const bvh = new DiskBvh(buildDiskBvh(centre, normal, radius, n));
    expect(bvh.occluded(0.2, 0, 0.2, 0, 1, 0, 0, 5)).toBe(true);
    expect(bvh.occluded(0.6, 0, 0, 0, 1, 0, 0, 5)).toBe(false);
    expect(bvh.occluded(0.2, 0, 0.2, 0, 1, 0, 0, 0.9)).toBe(false);
    expect(bvh.occluded(0.2, 2, 0.2, 0, -1, 0, 0, 5)).toBe(true);
  });
});
