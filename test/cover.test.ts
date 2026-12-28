import { describe, expect, it } from 'vitest';
import { coveringDisk } from '../src/light/cover.ts';
import { buildDiskBvh, DiskBvh } from '../src/trace/bvh.ts';

/** Disks over an axis-aligned rectangle: centre, normal, and its two half sizes. */
function sheet(centre: number[], normal: number[], halfA: number, halfB: number): number[][] {
  const axis = normal.findIndex((v) => Math.abs(v) > 0.5);
  const out: number[][] = [];
  const step = 0.02;
  for (let a = -halfA + step / 2; a < halfA; a += step) {
    for (let b = -halfB + step / 2; b < halfB; b += step) {
      const p = [...centre];
      p[(axis + 1) % 3] += a;
      p[(axis + 2) % 3] += b;
      out.push([...p, ...normal]);
    }
  }
  return out;
}

function hierarchy(disks: number[][]): DiskBvh {
  const n = disks.length;
  const position = new Float32Array(n * 3);
  const normal = new Float32Array(n * 3);
  for (const [i, d] of disks.entries()) {
    position.set(d.slice(0, 3), i * 3);
    normal.set(d.slice(3, 6), i * 3);
  }
  return new DiskBvh(buildDiskBvh(position, normal, new Float32Array(n).fill(0.016), n));
}

const floor = sheet([0, 0, 0], [0, 1, 0], 1, 1);
const ceiling = sheet([0, 2.4, 0], [0, -1, 0], 1, 1);
/** The six faces of a closed box standing on the floor, seen from outside. */
const box = (h: number) => [
  ...sheet([0, 0, 0], [0, -1, 0], 0.3, 0.3),
  ...sheet([0, h, 0], [0, 1, 0], 0.3, 0.3),
  ...sheet([0.3, h / 2, 0], [1, 0, 0], h / 2, 0.3),
  ...sheet([-0.3, h / 2, 0], [-1, 0, 0], h / 2, 0.3),
  ...sheet([0, h / 2, 0.3], [0, 0, 1], 0.3, h / 2),
  ...sheet([0, h / 2, -0.3], [0, 0, -1], 0.3, h / 2),
];
const covered = (bvh: DiskBvh, x: number, z: number) => coveringDisk(bvh, x, 0, z, 0, 1, 0) >= 0;

describe('what covers a surface', () => {
  it('is nothing for an open floor under a ceiling', () => {
    expect(covered(hierarchy([...floor, ...ceiling]), 0.1, 0.1)).toBe(false);
  });

  it('is a rug lying on it', () => {
    const rug = sheet([0, 0.01, 0], [0, 1, 0], 0.5, 0.5);
    const bvh = hierarchy([...floor, ...ceiling, ...rug]);
    expect(covered(bvh, 0.1, 0.1)).toBe(true);
    expect(covered(bvh, 0.8, 0.8)).toBe(false);
  });

  it('is a solid thing standing on it, however tall', () => {
    const bvh = hierarchy([...floor, ...ceiling, ...box(0.9)]);
    expect(covered(bvh, 0.05, -0.1)).toBe(true);
    expect(covered(bvh, 0.6, 0.6)).toBe(false);
  });

  it('is not a table top whose underside was never seen', () => {
    // Only the top of the table is in the scan: from below, its back.
    const top = sheet([0, 0.7, 0], [0, 1, 0], 0.4, 0.4);
    const bvh = hierarchy([...floor, ...ceiling, ...top]);
    expect(covered(bvh, 0.05, -0.1)).toBe(false);
  });
});
