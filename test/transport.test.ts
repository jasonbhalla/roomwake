import { describe, expect, it } from 'vitest';
import {
  buildOccluderBvh,
  formFactorColumn,
  formFactorRow,
  unoccludedFactor,
  type WorldPatches,
} from '../src/light/transport.ts';

/** The inside of a cube of side `size`, each face cut into k × k square patches. */
function cube(size: number, k: number): WorldPatches {
  const count = 6 * k * k;
  const p: WorldPatches = {
    count,
    position: new Float32Array(count * 3),
    normal: new Float32Array(count * 3),
    area: new Float32Array(count).fill((size / k) ** 2),
  };
  let i = 0;
  const h = size / 2;
  for (let axis = 0; axis < 3; axis++) {
    for (const side of [-1, 1]) {
      for (let a = 0; a < k; a++) {
        for (let b = 0; b < k; b++) {
          const c = [0, 0, 0];
          c[axis] = side * h;
          c[(axis + 1) % 3] = -h + ((a + 0.5) * size) / k;
          c[(axis + 2) % 3] = -h + ((b + 0.5) * size) / k;
          p.position.set(c, i * 3);
          p.normal[i * 3 + axis] = -side;
          i++;
        }
      }
    }
  }
  return p;
}

/** A single far-away disk, so that nothing is ever blocked. */
const nothing = () =>
  buildOccluderBvh({
    count: 1,
    position: new Float32Array([100, 100, 100]),
    normal: new Float32Array([0, 1, 0]),
    radius: new Float32Array([0.01]),
  });

describe('form factors', () => {
  it('sum to one inside a closed box: no light is lost or made', () => {
    const p = cube(2, 12);
    const bvh = nothing();
    const row = new Float32Array(p.count);
    let worst = 0;
    let mean = 0;
    for (let i = 0; i < p.count; i++) {
      formFactorRow(p, bvh, i, row);
      let sum = 0;
      for (let j = 0; j < p.count; j++) sum += row[j];
      worst = Math.max(worst, Math.abs(sum - 1));
      mean += sum / p.count;
    }
    expect(mean).toBeGreaterThan(0.97);
    expect(mean).toBeLessThan(1.03);
    expect(worst).toBeLessThan(0.12);
  });

  it('are zero between patches that face away from each other', () => {
    const p = cube(2, 2);
    // Two patches on the same face see nothing of each other.
    expect(unoccludedFactor(p, 0, 1)).toBe(0);
    expect(unoccludedFactor(p, 0, 4)).toBeGreaterThan(0);
  });

  it('obey reciprocity: area_i · F(i, j) = area_j · F(j, i) for far-apart patches', () => {
    const p = cube(4, 4);
    p.area[5] *= 0.5;
    const i = 5;
    const j = 5 + 16;
    const a = p.area[i] * unoccludedFactor(p, i, j);
    const b = p.area[j] * unoccludedFactor(p, j, i);
    expect(Math.abs(a - b) / a).toBeLessThan(0.02);
  });

  it('are cut off by an occluder between two patches', () => {
    const p: WorldPatches = {
      count: 2,
      position: new Float32Array([0, 0, 0, 0, 2, 0]),
      normal: new Float32Array([0, 1, 0, 0, -1, 0]),
      area: new Float32Array([0.04, 0.04]),
    };
    const out = new Float32Array(2);
    formFactorRow(p, nothing(), 0, out);
    expect(out[1]).toBeGreaterThan(0);
    const blocked = buildOccluderBvh({
      count: 1,
      position: new Float32Array([0, 1, 0]),
      normal: new Float32Array([0, 1, 0]),
      radius: new Float32Array([0.3]),
    });
    formFactorRow(p, blocked, 0, out);
    expect(out[1]).toBe(0);
    formFactorColumn(p, blocked, 0, out);
    expect(out[1]).toBe(0);
  });
});
