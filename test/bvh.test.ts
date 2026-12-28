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

  // Two disks above the origin: the lower shows it its back, the upper its front.
  function stack(clip?: Float32Array, clip2?: Float32Array) {
    const n = 40;
    const centre = new Float32Array(n * 3);
    const normal = new Float32Array(n * 3);
    const radius = new Float32Array(n);
    centre.set([0, 1, 0, 0, 2, 0]);
    normal.set([0, 1, 0, 0, -1, 0]);
    radius[0] = 0.5;
    radius[1] = 0.25;
    for (let i = 2; i < n; i++) {
      centre.set([10 + i, 0, 0], i * 3);
      normal.set([1, 0, 0], i * 3);
      radius[i] = 0.1;
    }
    return new DiskBvh(buildDiskBvh(centre, normal, radius, n, clip, clip2));
  }

  it('finds the nearest disk and which side of it the ray met', () => {
    const bvh = stack();
    expect(bvh.closest(0.1, 0, 0, 0, 1, 0, 0, 5)).toBe(true);
    expect(bvh.t).toBeCloseTo(1, 6);
    expect(bvh.prim).toBe(0);
    expect(bvh.front).toBe(false);
    // Passing through backs, the ray reaches the disk behind.
    bvh.frontOnly = true;
    expect(bvh.closest(0.1, 0, 0, 0, 1, 0, 0, 5)).toBe(true);
    expect(bvh.t).toBeCloseTo(2, 6);
    expect(bvh.prim).toBe(1);
    expect(bvh.front).toBe(true);
    expect(bvh.occluded(0.4, 0, 0, 0, 1, 0, 0, 5)).toBe(false);
    expect(bvh.closest(0.4, 0, 0, 0, 1, 0, 0, 5)).toBe(false);
  });

  it('cuts a disk off along its clip line', () => {
    // The lower disk ends at x = 0.1.
    const clip = new Float32Array(40 * 4).fill(Infinity);
    clip.set([1, 0, 0, 0.1]);
    const bvh = stack(clip);
    expect(bvh.closest(0.05, 0, 0, 0, 1, 0, 0, 5)).toBe(true);
    expect(bvh.prim).toBe(0);
    expect(bvh.closest(0.2, 0, 0, 0, 1, 0, 0, 5)).toBe(true);
    expect(bvh.prim).toBe(1);
    expect(bvh.closest(-0.4, 0, 0, 0, 1, 0, 0, 5)).toBe(true);
    expect(bvh.prim).toBe(0);
  });

  it('cuts a disk off along two lines at once', () => {
    // The lower disk ends at x = 0.1 and at z = 0.2: a corner.
    const clip = new Float32Array(40 * 4).fill(Infinity);
    const clip2 = new Float32Array(40 * 4).fill(Infinity);
    clip.set([1, 0, 0, 0.1]);
    clip2.set([0, 0, 1, 0.2]);
    const bvh = stack(clip, clip2);
    expect(bvh.closest(0.05, 0, 0.1, 0, 1, 0, 0, 5)).toBe(true);
    expect(bvh.prim).toBe(0);
    expect(bvh.closest(0.05, 0, 0.22, 0, 1, 0, 0, 5)).toBe(true);
    expect(bvh.prim).toBe(1);
    expect(bvh.closest(0.2, 0, 0.1, 0, 1, 0, 0, 5)).toBe(true);
    expect(bvh.prim).toBe(1);
    expect(bvh.occluded(0.05, 0, 0.22, 0, 1, 0, 0, 1.5)).toBe(false);
    expect(bvh.occluded(0.05, 0, 0.1, 0, 1, 0, 0, 1.5)).toBe(true);
  });

  it('gives the density of directions aimed at disks: chance · t² / (area · cos)', () => {
    const bvh = stack();
    const chance = new Float32Array(40);
    chance[0] = 0.25;
    chance[1] = 0.75;
    // Straight up from the origin: only the upper disk shows its front.
    const up = bvh.directionDensity(0, 0, 0, 0, 1, 0, 0, chance);
    expect(up).toBeCloseTo((0.75 * 4) / (Math.PI * 0.25 ** 2), 3);
    // Straight down from above both: only the lower one does, however far behind the
    // upper one's back it lies.
    const down = bvh.directionDensity(0, 3, 0, 0, -1, 0, 0, chance);
    expect(down).toBeCloseTo((0.25 * 4) / (Math.PI * 0.5 ** 2), 3);
    // At a slant the disk looks smaller, so its directions are denser.
    const d = Math.hypot(0.2, 2);
    const slant = bvh.directionDensity(-0.2, 0, 0, 0.2 / d, 2 / d, 0, 0, chance);
    expect(slant).toBeCloseTo((0.75 * d * d) / (Math.PI * 0.25 ** 2 * (2 / d)), 2);
    // Past both rims there is nothing to aim at.
    expect(bvh.directionDensity(0.7, 0, 0, 0, 1, 0, 0, chance)).toBe(0);
  });
});
