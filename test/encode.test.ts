import { describe, expect, it } from 'vitest';
import {
  fromHalf,
  packNormals,
  packUnit,
  toHalf,
  unpackNormals,
  unpackUnit,
} from '../src/scan/encode.ts';

describe('half floats', () => {
  it('round-trips representable values exactly', () => {
    for (const v of [0, 1, -1, 0.5, 2, 1024, -0.25, 65504]) expect(fromHalf(toHalf(v))).toBe(v);
  });

  it('keeps about three significant digits elsewhere', () => {
    for (const v of [0.1, 2.71, 123.456, 1e-3, 5000]) {
      expect(Math.abs(fromHalf(toHalf(v)) - v) / v).toBeLessThan(1e-3);
    }
  });

  it('clamps instead of overflowing', () => {
    expect(fromHalf(toHalf(1e9))).toBe(65504);
    expect(fromHalf(toHalf(-1e9))).toBe(-65504);
    expect(fromHalf(toHalf(65519))).toBe(65504);
  });
});

describe('normals', () => {
  it('survive packing to within a hundredth of a degree', () => {
    const n = 2000;
    const normals = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      // Spiral over the sphere, including the poles and the seams.
      const y = 1 - (2 * i) / (n - 1);
      const r = Math.sqrt(Math.max(0, 1 - y * y));
      const a = i * 2.399963;
      normals.set([r * Math.cos(a), y, r * Math.sin(a)], i * 3);
    }
    const back = unpackNormals(packNormals(normals));
    // For small angles the angle between unit vectors is the length of their difference.
    let worst = 0;
    for (let i = 0; i < n * 3; i += 3) {
      const d = Math.hypot(
        normals[i] - back[i],
        normals[i + 1] - back[i + 1],
        normals[i + 2] - back[i + 2],
      );
      worst = Math.max(worst, d);
    }
    expect((worst * 180) / Math.PI).toBeLessThan(0.01);
  });
});

describe('unit values', () => {
  it('round-trip within the step of the square-root curve', () => {
    const values = new Float32Array(101);
    for (let i = 0; i <= 100; i++) values[i] = i / 100;
    const back = unpackUnit(packUnit(values));
    for (let i = 0; i <= 100; i++) expect(Math.abs(back[i] - values[i])).toBeLessThan(0.005);
    expect(back[0]).toBe(0);
    expect(back[100]).toBe(1);
  });
});
