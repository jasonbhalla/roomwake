import { describe, expect, it } from 'vitest';
import {
  buildOccluderBvh,
  formFactor,
  formFactorColumn,
  formFactorColumns,
  formFactorRow,
  SAMPLES,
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

/**
 * Gives square, axis-aligned patches their surfaces: g × g disks each, sixteen of them as
 * the patch's samples, all of them as occluders that know their patch. `object` says which
 * object each patch belongs to (all the same one when left out).
 */
function withSurfels(p: WorldPatches, g = 8, object?: number[]) {
  const disks = p.count * g * g;
  const position = new Float32Array(disks * 3);
  const normal = new Float32Array(disks * 3);
  const radius = new Float32Array(disks);
  const owner = new Int32Array(disks);
  const occluderObject = new Uint16Array(disks);
  const samples = {
    count: new Uint8Array(p.count).fill(SAMPLES),
    position: new Float32Array(p.count * SAMPLES * 3),
    normal: new Float32Array(p.count * SAMPLES * 3),
  };
  let d = 0;
  for (let i = 0; i < p.count; i++) {
    const side = Math.sqrt(p.area[i]);
    const n = [p.normal[i * 3], p.normal[i * 3 + 1], p.normal[i * 3 + 2]];
    const axis = n.findIndex((v) => Math.abs(v) > 0.5);
    let taken = 0;
    for (let a = 0; a < g; a++) {
      for (let b = 0; b < g; b++) {
        const c = [p.position[i * 3], p.position[i * 3 + 1], p.position[i * 3 + 2]];
        c[(axis + 1) % 3] += ((a + 0.5) / g - 0.5) * side;
        c[(axis + 2) % 3] += ((b + 0.5) / g - 0.5) * side;
        position.set(c, d * 3);
        normal.set(n, d * 3);
        radius[d] = (0.8 * side) / g;
        owner[d] = i;
        occluderObject[d] = object?.[i] ?? 0;
        // Sixteen of them, spread evenly, stand for the patch.
        const every = g / 4;
        if (a % every === Math.floor(every / 2) && b % every === Math.floor(every / 2)) {
          samples.position.set(c, (i * SAMPLES + taken) * 3);
          samples.normal.set(n, (i * SAMPLES + taken) * 3);
          taken++;
        }
        d++;
      }
    }
  }
  const patches: WorldPatches = {
    ...p,
    samples,
    owner,
    object: Uint16Array.from(object ?? new Array(p.count).fill(0)),
    occluderObject,
  };
  return { patches, bvh: buildOccluderBvh({ count: disks, position, normal, radius }) };
}

/** Square patches given as [centre, normal, side]. */
function squares(list: [number[], number[], number][]): WorldPatches {
  return {
    count: list.length,
    position: Float32Array.from(list.flatMap((s) => s[0])),
    normal: Float32Array.from(list.flatMap((s) => s[1])),
    area: Float32Array.from(list.map((s) => s[2] * s[2])),
  };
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

  it('between neighbours come from rays: a floor and a wall that meet', () => {
    // Two unit squares at right angles with a shared edge exchange 0.2000 of their light.
    const { patches, bvh } = withSurfels(
      squares([
        [[0.5, 0, 0.5], [0, 1, 0], 1],
        [[0, 0.5, 0.5], [1, 0, 0], 1],
      ]),
      16,
    );
    expect(Math.abs(formFactor(patches, bvh, 0, 1) - 0.2)).toBeLessThan(0.03);
    expect(Math.abs(formFactor(patches, bvh, 1, 0) - 0.2)).toBeLessThan(0.03);
  });

  it('still sum to one in a closed box when neighbours use rays', () => {
    const { patches, bvh } = withSurfels(cube(2, 6));
    const row = new Float32Array(patches.count);
    let mean = 0;
    let worst = 0;
    for (let i = 0; i < patches.count; i++) {
      formFactorRow(patches, bvh, i, row);
      let sum = 0;
      for (let j = 0; j < patches.count; j++) sum += row[j];
      mean += sum / patches.count;
      worst = Math.max(worst, Math.abs(sum - 1));
    }
    expect(mean).toBeGreaterThan(0.97);
    expect(mean).toBeLessThan(1.03);
    expect(worst).toBeLessThan(0.12);
  });

  it('give the same numbers by row, by column, and by several columns at once', () => {
    const { patches, bvh } = withSurfels(cube(2, 4));
    const n = patches.count;
    const columns = [3, 17, 18, 40];
    const together = new Float32Array(columns.length * n);
    formFactorColumns(patches, bvh, columns, together);
    const one = new Float32Array(n);
    for (const [c, j] of columns.entries()) {
      formFactorColumn(patches, bvh, j, one);
      expect(Array.from(together.subarray(c * n, (c + 1) * n))).toEqual(Array.from(one));
    }
    for (const i of [0, 5, 19, 33, 95]) {
      formFactorRow(patches, bvh, i, one);
      for (const [c, j] of columns.entries()) expect(together[c * n + i]).toBe(one[j]);
    }
  });

  it('give nothing to, and take nothing from, a surface that another object lies on', () => {
    for (const height of [1, 3, 6]) {
      // A floor, a sheet of another object lying on it, and a ceiling at some height: near
      // enough for rays, a few sizes away, and far away.
      const list: [number[], number[], number][] = [
        [[0, 0, 0], [0, 1, 0], 1],
        [[0, height, 0], [0, -1, 0], 1],
        [[0, 0.01, 0], [0, 1, 0], 1],
      ];
      const { patches, bvh } = withSurfels(squares(list), 8, [0, 0, 1]);
      const row = new Float32Array(3);
      formFactorRow(patches, bvh, 0, row);
      expect(Array.from(row)).toEqual([0, 0, 0]);
      formFactorRow(patches, bvh, 1, row);
      expect(row[0]).toBe(0);
      expect(row[2]).toBeGreaterThan(0);
      // The same floor with nothing on it gives the ceiling what the sheet gave.
      const bare = withSurfels(squares(list.slice(0, 2)), 8);
      const open = new Float32Array(2);
      formFactorRow(bare.patches, bare.bvh, 1, open);
      expect(Math.abs(open[0] - row[2]) / open[0]).toBeLessThan(0.1);
    }
  });
});
