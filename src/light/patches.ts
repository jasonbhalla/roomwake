/**
 * Patches: the room cut into a few thousand small flat pieces that exchange light.
 *
 * Bounced light changes slowly across a surface, so it does not need to be computed at every
 * surfel. Surfels are grouped into patches (same object, same grid cell, facing the same
 * way), light is exchanged between patches, and every surfel then reads a blend of the
 * patches around it.
 */
import { quatRotate } from '../math/vec.ts';
import type { PatchData } from '../render/renderer.ts';
import type { Room } from '../scan/room.ts';
import { buildDiskBvh, DiskBvh } from '../trace/bvh.ts';
import { surfelAreas } from './area.ts';

export interface PatchOptions {
  /** Edge of the grid cells that bound a patch, in metres. */
  size?: number;
  /** Surface area each surfel stands for, m². Estimated from the surfel density when absent. */
  areas?: Float32Array;
  /** Surfaces closer than this along their normal (metres) may share a patch. */
  slab?: number;
}

/**
 * Marks surfels that have something resting right on top of them: the floor under a rug,
 * the wall behind a picture, the table under a mug. They receive no light until whatever
 * covers them is moved, so they must not be averaged with their lit neighbours.
 */
export function coveredSurfels(room: Room, reach = 0.05): Uint8Array {
  const s = room.surfels;
  const n = s.count;
  const position = new Float32Array(n * 3);
  const normal = new Float32Array(n * 3);
  for (const o of room.objects) {
    for (let i = o.first; i < o.first + o.count; i++) {
      const p = quatRotate(o.rotation, [
        s.position[i * 3],
        s.position[i * 3 + 1],
        s.position[i * 3 + 2],
      ]);
      position[i * 3] = p[0] + o.position[0];
      position[i * 3 + 1] = p[1] + o.position[1];
      position[i * 3 + 2] = p[2] + o.position[2];
      normal.set(
        quatRotate(o.rotation, [s.normal[i * 3], s.normal[i * 3 + 1], s.normal[i * 3 + 2]]),
        i * 3,
      );
    }
  }
  const bvh = new DiskBvh(buildDiskBvh(position, normal, s.radius, n));
  const covered = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const nx = normal[i * 3];
    const ny = normal[i * 3 + 1];
    const nz = normal[i * 3 + 2];
    // Start just above the surfel so that its own neighbours do not count.
    const lift = 0.003;
    if (
      bvh.occluded(
        position[i * 3] + nx * lift,
        position[i * 3 + 1] + ny * lift,
        position[i * 3 + 2] + nz * lift,
        nx,
        ny,
        nz,
        0,
        reach,
      )
    ) {
      covered[i] = 1;
    }
  }
  return covered;
}

/** Six directions that sort normals into groups. */
function facing(nx: number, ny: number, nz: number): number {
  const ax = Math.abs(nx);
  const ay = Math.abs(ny);
  const az = Math.abs(nz);
  if (ax >= ay && ax >= az) return nx >= 0 ? 0 : 1;
  if (ay >= az) return ny >= 0 ? 2 : 3;
  return nz >= 0 ? 4 : 5;
}

/** Patches, plus which patch every surfel is a member of. */
export interface Patches extends PatchData {
  member: Int32Array;
}

export function buildPatches(room: Room, opts: PatchOptions = {}): Patches {
  const s = room.surfels;
  const size = opts.size ?? 0.3;
  let areas = opts.areas;
  if (!areas) {
    areas = new Float32Array(s.count);
    for (const o of room.objects) surfelAreas(s, o.first, o.count, {}, areas);
  }
  const slab = opts.slab ?? 0.04;
  const covered = coveredSurfels(room);

  // Each object gets its own grid, fitted to its bounding box, so that a small object is a
  // single cell (at most six patches, one per facing) wherever it sits in its own frame.
  const grids = room.objects.map((o) => {
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let i = o.first; i < o.first + o.count; i++) {
      for (let a = 0; a < 3; a++) {
        const v = s.position[i * 3 + a];
        if (v < min[a]) min[a] = v;
        if (v > max[a]) max[a] = v;
      }
    }
    const inv = [0, 0, 0];
    for (let a = 0; a < 3; a++) {
      const extent = Math.max(1e-6, max[a] - min[a]);
      const cells = Math.max(1, Math.round(extent / size));
      inv[a] = (cells * (1 - 1e-6)) / extent;
    }
    return { min, inv, sigma: 0.45 * Math.min(size, 1 / Math.max(inv[0], inv[1], inv[2])) };
  });
  const cellOf = (object: number, x: number, y: number, z: number): [number, number, number] => {
    const g = grids[object];
    return [
      Math.floor((x - g.min[0]) * g.inv[0]),
      Math.floor((y - g.min[1]) * g.inv[1]),
      Math.floor((z - g.min[2]) * g.inv[2]),
    ];
  };

  // Group surfels by (object, cell, facing, emitter).
  const index = new Map<string, number>();
  const surfelPatch = new Int32Array(s.count);
  // Per patch: area, then area-weighted sums of position (3), normal (3), albedo (3) and
  // emission (3), then object, emitter, cell (3) and the covered flag.
  const acc: number[][] = [];
  for (let i = 0; i < s.count; i++) {
    const x = s.position[i * 3];
    const y = s.position[i * 3 + 1];
    const z = s.position[i * 3 + 2];
    const nx = s.normal[i * 3];
    const ny = s.normal[i * 3 + 1];
    const nz = s.normal[i * 3 + 2];
    const [ix, iy, iz] = cellOf(s.object[i], x, y, z);
    const face = facing(nx, ny, nz);
    // Along the facing axis the cells are thin slabs, so that parallel surfaces at
    // different depths (a table top and the shelf under it) stay apart.
    const depth = Math.floor((face < 2 ? x : face < 4 ? y : z) / slab);
    const key = `${s.object[i]}|${ix}|${iy}|${iz}|${face}|${depth}|${s.emitter[i]}|${covered[i]}`;
    let p = index.get(key);
    if (p === undefined) {
      p = acc.length;
      index.set(key, p);
      acc.push([
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        s.object[i],
        s.emitter[i],
        ix,
        iy,
        iz,
        covered[i],
      ]);
    }
    surfelPatch[i] = p;
    const a = areas[i];
    const c = acc[p];
    c[0] += a;
    c[1] += x * a;
    c[2] += y * a;
    c[3] += z * a;
    c[4] += nx * a;
    c[5] += ny * a;
    c[6] += nz * a;
    c[7] += s.albedo[i * 3] * a;
    c[8] += s.albedo[i * 3 + 1] * a;
    c[9] += s.albedo[i * 3 + 2] * a;
    c[10] += s.emission[i * 3] * a;
    c[11] += s.emission[i * 3 + 1] * a;
    c[12] += s.emission[i * 3 + 2] * a;
  }

  const count = acc.length;
  if (count > 65535) throw new Error(`Too many patches (${count}); use a larger patch size.`);
  const data: Patches = {
    count,
    member: surfelPatch,
    position: new Float32Array(count * 3),
    normal: new Float32Array(count * 3),
    radius: new Float32Array(count),
    object: new Uint16Array(count),
    albedo: new Float32Array(count * 3),
    emission: new Float32Array(count * 3),
    emitter: new Uint8Array(count),
    surfelPatches: new Uint16Array(s.count * 3),
    surfelWeights: new Uint8Array(s.count * 2),
  };
  // Patches of each object by grid cell, for the neighbour search below.
  const cells = new Map<string, number[]>();
  for (let p = 0; p < count; p++) {
    const c = acc[p];
    const a = c[0];
    data.position[p * 3] = c[1] / a;
    data.position[p * 3 + 1] = c[2] / a;
    data.position[p * 3 + 2] = c[3] / a;
    const nl = Math.hypot(c[4], c[5], c[6]) || 1;
    data.normal[p * 3] = c[4] / nl;
    data.normal[p * 3 + 1] = c[5] / nl;
    data.normal[p * 3 + 2] = c[6] / nl;
    data.radius[p] = Math.sqrt(a / Math.PI);
    data.albedo[p * 3] = c[7] / a;
    data.albedo[p * 3 + 1] = c[8] / a;
    data.albedo[p * 3 + 2] = c[9] / a;
    data.emission[p * 3] = c[10] / a;
    data.emission[p * 3 + 1] = c[11] / a;
    data.emission[p * 3 + 2] = c[12] / a;
    data.object[p] = c[13];
    data.emitter[p] = c[14];
    const key = `${c[13]}|${c[15]}|${c[16]}|${c[17]}`;
    const list = cells.get(key);
    if (list) list.push(p);
    else cells.set(key, [p]);
  }

  // Put each patch's centre on the surface: the member surfel nearest to the centroid.
  // (The centroid of a curved or L-shaped patch floats off the surface, where visibility
  // rays would start inside the object.)
  {
    const nearest = new Float64Array(count).fill(Infinity);
    const pick = new Int32Array(count).fill(-1);
    for (let i = 0; i < s.count; i++) {
      const p = surfelPatch[i];
      const ex = s.position[i * 3] - data.position[p * 3];
      const ey = s.position[i * 3 + 1] - data.position[p * 3 + 1];
      const ez = s.position[i * 3 + 2] - data.position[p * 3 + 2];
      const d2 = ex * ex + ey * ey + ez * ez;
      if (d2 < nearest[p]) {
        nearest[p] = d2;
        pick[p] = i;
      }
    }
    for (let p = 0; p < count; p++) {
      const i = pick[p];
      if (i >= 0) data.position.set(s.position.subarray(i * 3, i * 3 + 3), p * 3);
    }
  }
  const patchCovered = new Uint8Array(count);
  for (let p = 0; p < count; p++) patchCovered[p] = acc[p][18];

  // Every surfel blends the three nearest patches of its object that face its way.
  const best = new Int32Array(3);
  const bestW = new Float64Array(3);
  for (let i = 0; i < s.count; i++) {
    const x = s.position[i * 3];
    const y = s.position[i * 3 + 1];
    const z = s.position[i * 3 + 2];
    const nx = s.normal[i * 3];
    const ny = s.normal[i * 3 + 1];
    const nz = s.normal[i * 3 + 2];
    const [ix, iy, iz] = cellOf(s.object[i], x, y, z);
    const sigma2 = 2 * grids[s.object[i]].sigma ** 2;
    best.fill(-1);
    bestW.fill(0);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const list = cells.get(`${s.object[i]}|${ix + dx}|${iy + dy}|${iz + dz}`);
          if (!list) continue;
          for (const p of list) {
            const cos =
              data.normal[p * 3] * nx + data.normal[p * 3 + 1] * ny + data.normal[p * 3 + 2] * nz;
            if (cos < 0.6) continue;
            // Emitting and non-emitting surfaces do not share light values, nor do covered
            // and open ones.
            if (data.emitter[p] > 0 !== s.emitter[i] > 0 || patchCovered[p] !== covered[i])
              continue;
            const ex = data.position[p * 3] - x;
            const ey = data.position[p * 3 + 1] - y;
            const ez = data.position[p * 3 + 2] - z;
            // Distance off the surfel's plane counts more, so that light does not leak
            // between the two sides of a thin board.
            const off = ex * nx + ey * ny + ez * nz;
            const w = Math.exp(-(ex * ex + ey * ey + ez * ez + 8 * off * off) / sigma2) * cos;
            if (w > bestW[2]) {
              let k = 2;
              while (k > 0 && w > bestW[k - 1]) {
                bestW[k] = bestW[k - 1];
                best[k] = best[k - 1];
                k--;
              }
              bestW[k] = w;
              best[k] = p;
            }
          }
        }
      }
    }
    if (best[0] < 0) {
      best[0] = surfelPatch[i];
      bestW[0] = 1;
    }
    const total = bestW[0] + bestW[1] + bestW[2];
    const w0 = Math.round((bestW[0] / total) * 255);
    const w1 = Math.min(255 - w0, Math.round((bestW[1] / total) * 255));
    data.surfelPatches[i * 3] = best[0];
    data.surfelPatches[i * 3 + 1] = best[1] >= 0 ? best[1] : best[0];
    data.surfelPatches[i * 3 + 2] = best[2] >= 0 ? best[2] : best[0];
    data.surfelWeights[i * 2] = w0;
    data.surfelWeights[i * 2 + 1] = w1;
  }
  return data;
}
