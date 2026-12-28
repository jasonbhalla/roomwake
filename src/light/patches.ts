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
import { coveringDisk } from './cover.ts';
import { type PatchSamples, SAMPLES } from './transport.ts';

export interface PatchOptions {
  /** Edge of the grid cells that bound a patch, in metres. */
  size?: number;
  /** Surface area each surfel stands for, m². Estimated from the surfel density when absent. */
  areas?: Float32Array;
  /** Surfaces closer than this along their normal (metres) may share a patch. */
  slab?: number;
  /**
   * Patches smaller than this (m²) join a neighbour on the same surface. Default: 6% of a
   * grid cell's face. 0 keeps every patch.
   */
  least?: number;
}

/**
 * Marks surfels that have something resting right on top of them, or that are inside
 * something solid: the floor under a rug or a chest, the wall behind a picture, the table
 * under a mug (`cover.ts` says how that is told). They receive no light until whatever
 * covers them is moved, so they must not be averaged with their lit neighbours.
 *
 * 0 for open surfels, `COVERED_BY_OWN` where another part of the surfel's own object
 * covers it (for good: the two move together), `COVERED_BY_OTHER` where another object
 * does (until one of them is moved). `coverer`, if given, receives the object that covers
 * each covered surfel.
 */
export const COVERED_BY_OWN = 1;
export const COVERED_BY_OTHER = 2;
/**
 * For patches: covered by its own object and without light in the capture (the floor under
 * a fitted carpet, the inside of a closed box). Such surfels never take part in the light;
 * they all share one patch of no size.
 */
export const SEALED = 3;
/** Sealed surfels reflected less than this share of the room's average. */
const SEALED_BELOW = 0.02;

export function coveredSurfels(room: Room, reach = 0.05, coverer?: Uint16Array): Uint8Array {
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
    const by = coveringDisk(
      bvh,
      position[i * 3],
      position[i * 3 + 1],
      position[i * 3 + 2],
      normal[i * 3],
      normal[i * 3 + 1],
      normal[i * 3 + 2],
      reach,
    );
    if (by < 0) continue;
    covered[i] = s.object[by] === s.object[i] ? COVERED_BY_OWN : COVERED_BY_OTHER;
    if (coverer) coverer[i] = s.object[by];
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

/** Patches, plus which patch every surfel is a member of and what the capture says of them. */
export interface Patches extends PatchData {
  member: Int32Array;
  /** Surface area each surfel stands for, m². */
  areas: Float32Array;
  /** Per patch: 0, `COVERED_BY_OWN`, `COVERED_BY_OTHER` or `SEALED`, as its surfels were captured. */
  covered: Uint8Array;
  /** Per patch: the other object that lay on it when captured, or -1. */
  coveredBy: Int32Array;
  /** Surfels standing for each patch between near patches, in the patch's object's frame. */
  samples: PatchSamples;
  /** Radiosity of every patch when the room was captured (π × its mean captured colour). */
  captured: Float32Array;
  /**
   * Irradiance every patch received from other surfaces when the room was captured, rgb,
   * averaged over the patch with the surfels' albedo as weight. Absent when the room does
   * not say how much of its light came straight from bulbs (`Surfels.bulbShare`).
   */
  gathered?: Float32Array;
  /** The same for the light straight from the bulbs. */
  direct?: Float32Array;
}

export function buildPatches(room: Room, opts: PatchOptions = {}): Patches {
  const s = room.surfels;
  const size = opts.size ?? 0.3;
  const slab = opts.slab ?? 0.04;
  const coverer = new Uint16Array(s.count);
  const covered = coveredSurfels(room, undefined, coverer);
  /** The other object that lies on surfel i, or -1. */
  const under = (i: number) => (covered[i] === COVERED_BY_OTHER ? coverer[i] : -1);
  let areas = opts.areas;
  if (!areas) {
    // A covered surface and what lies on it are two surfaces, however close.
    areas = new Float32Array(s.count);
    for (const o of room.objects) surfelAreas(s, o.first, o.count, { group: covered }, areas);
  }
  {
    const reflected = (i: number) =>
      0.2126 * Math.max(0, s.color[i * 3] - s.emission[i * 3]) +
      0.7152 * Math.max(0, s.color[i * 3 + 1] - s.emission[i * 3 + 1]) +
      0.0722 * Math.max(0, s.color[i * 3 + 2] - s.emission[i * 3 + 2]);
    let mean = 0;
    let area = 0;
    for (let i = 0; i < s.count; i++) {
      mean += reflected(i) * areas[i];
      area += areas[i];
    }
    mean /= area || 1;
    for (let i = 0; i < s.count; i++) {
      if (covered[i] === COVERED_BY_OWN && reflected(i) < SEALED_BELOW * mean) covered[i] = SEALED;
    }
  }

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
  // emission (3), then object, emitter, cell (3) and the covered flag, then area-weighted
  // sums of the captured colour (3) and of the part of it that is reflected bulb light (3).
  const acc: number[][] = [];
  // Without bulbs, all light comes from surfaces and the room need not say so.
  const share = s.bulbShare;
  const split = share !== undefined || room.emitters.every((e) => !e.bulb);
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
    const key =
      covered[i] === SEALED
        ? 'sealed'
        : `${s.object[i]}|${ix}|${iy}|${iz}|${face}|${depth}|${s.emitter[i]}|${covered[i]}|${under(i)}`;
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
        0,
        0,
        0,
        0,
        0,
        0,
        under(i),
        face,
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
    for (let k = 0; k < 3; k++) {
      const colour = s.color[i * 3 + k];
      c[19 + k] += colour * a;
      const reflected = Math.max(0, colour - s.emission[i * 3 + k]);
      if (share) c[22 + k] += (reflected * a * share[i * 3 + k]) / 255;
    }
  }

  // Slivers. Where the grid cuts a corner off a surface, a patch of a few square
  // centimetres is left over. Each costs a row and a column of the matrix and tells nothing
  // its neighbour does not, so it joins the nearest patch of the same surface: same object,
  // facing, emitter and kind of cover, close by, and in the same sheet.
  const least = opts.least ?? 0.06 * size * size;
  if (least > 0) {
    /** The patch each patch has joined, or itself. */
    const into = Int32Array.from(acc.keys());
    const reach2 = (1.5 * size) ** 2;
    const summed = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 19, 20, 21, 22, 23, 24];
    const mergeSmall = (list: number[]): void => {
      // Smallest first, so that slivers gather before they are looked at again.
      const small = list.filter((p) => acc[p][0] < least).sort((a, b) => acc[a][0] - acc[b][0]);
      for (const p of small) {
        const c = acc[p];
        if (c[0] >= least) continue;
        const nl = Math.hypot(c[4], c[5], c[6]) || 1;
        let best = -1;
        let bestD = reach2;
        for (const q of list) {
          if (q === p || into[q] !== q) continue;
          const d = acc[q];
          const ex = d[1] / d[0] - c[1] / c[0];
          const ey = d[2] / d[0] - c[2] / c[0];
          const ez = d[3] / d[0] - c[3] / c[0];
          const d2 = ex * ex + ey * ey + ez * ez;
          if (d2 >= bestD) continue;
          const off = (ex * c[4] + ey * c[5] + ez * c[6]) / nl;
          if (Math.abs(off) > slab) continue;
          best = q;
          bestD = d2;
        }
        if (best < 0) continue;
        const d = acc[best];
        for (const k of summed) d[k] += c[k];
        into[p] = best;
      }
    };
    // Twice: first among patches under the same thing, then, for the slivers still left
    // (the strip of a book's side that a second neighbour touches), under any thing.
    for (const sameCover of [true, false]) {
      const groups = new Map<string, number[]>();
      for (const [p, c] of acc.entries()) {
        if (c[18] === SEALED || into[p] !== p) continue;
        const key = `${c[13]}|${c[26]}|${c[14]}|${c[18]}|${sameCover ? c[25] : ''}`;
        const list = groups.get(key);
        if (list) list.push(p);
        else groups.set(key, [p]);
      }
      for (const list of groups.values()) if (list.length > 1) mergeSmall(list);
    }
    // Close the gaps in the numbering.
    const renumber = new Int32Array(acc.length).fill(-1);
    let kept = 0;
    for (let p = 0; p < acc.length; p++) {
      if (into[p] !== p) continue;
      renumber[p] = kept;
      acc[kept++] = acc[p];
    }
    acc.length = kept;
    for (let i = 0; i < s.count; i++) {
      let p = surfelPatch[i];
      while (into[p] !== p) p = into[p];
      surfelPatch[i] = renumber[p];
    }
  }

  const count = acc.length;
  if (count > 65535) throw new Error(`Too many patches (${count}); use a larger patch size.`);
  const data: Patches = {
    count,
    member: surfelPatch,
    areas,
    covered: new Uint8Array(count),
    coveredBy: new Int32Array(count).fill(-1),
    position: new Float32Array(count * 3),
    normal: new Float32Array(count * 3),
    radius: new Float32Array(count),
    object: new Uint16Array(count),
    albedo: new Float32Array(count * 3),
    emission: new Float32Array(count * 3),
    emitter: new Uint8Array(count),
    surfelPatches: new Uint16Array(s.count * 3),
    surfelWeights: new Uint8Array(s.count * 2),
    captured: new Float32Array(count * 3),
    samples: {
      count: new Uint8Array(count),
      position: new Float32Array(count * SAMPLES * 3),
      normal: new Float32Array(count * SAMPLES * 3),
    },
  };
  if (split) {
    data.gathered = new Float32Array(count * 3);
    data.direct = new Float32Array(count * 3);
  }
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
    if (c[18] === SEALED) {
      // No size, no colour, no light: it only gives sealed surfels something to name.
      data.radius[p] = 0;
      data.albedo.fill(0, p * 3, p * 3 + 3);
      data.emission.fill(0, p * 3, p * 3 + 3);
      data.emitter[p] = 0;
      continue;
    }
    for (let k = 0; k < 3; k++) {
      data.captured[p * 3 + k] = (Math.PI * c[19 + k]) / a;
      // What a surfel reflects is its albedo times what it receives, so the light received,
      // averaged with the albedo as weight, is the reflected light over the summed albedo.
      if (data.gathered && data.direct && c[7 + k] > 1e-6 * a) {
        const reflected = c[19 + k] - c[10 + k];
        data.direct[p * 3 + k] = (Math.PI * c[22 + k]) / c[7 + k];
        data.gathered[p * 3 + k] = (Math.PI * Math.max(0, reflected - c[22 + k])) / c[7 + k];
      }
    }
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
  // Samples: the surfels at which the patch's area, summed in surfel order, passes the
  // middle of each of `SAMPLES` equal shares. Surfels are stored along a space-filling curve
  // within each object, so these are spread over the patch.
  {
    const passed = new Float64Array(count);
    const { samples } = data;
    for (let i = 0; i < s.count; i++) {
      const p = surfelPatch[i];
      const total = acc[p][0];
      if (!(total > 0) || acc[p][18] === SEALED) continue;
      const before = passed[p];
      passed[p] += areas[i];
      // Shares whose middle lies in (before, passed].
      const first = Math.ceil((before / total) * SAMPLES - 0.5);
      const last = Math.min(SAMPLES - 1, Math.ceil((passed[p] / total) * SAMPLES - 0.5) - 1);
      if (last < first || samples.count[p] >= SAMPLES) continue;
      const at = (p * SAMPLES + samples.count[p]++) * 3;
      samples.position.set(s.position.subarray(i * 3, i * 3 + 3), at);
      samples.normal.set(s.normal.subarray(i * 3, i * 3 + 3), at);
    }
  }
  const patchCovered = data.covered;
  for (let p = 0; p < count; p++) {
    patchCovered[p] = acc[p][18];
    data.coveredBy[p] = acc[p][25];
  }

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
    if (covered[i] === SEALED) {
      data.surfelPatches.fill(surfelPatch[i], i * 3, i * 3 + 3);
      data.surfelWeights[i * 2] = 255;
      continue;
    }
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
            // and open ones, nor what lies under one thing and what lies under another.
            if (
              data.emitter[p] > 0 !== s.emitter[i] > 0 ||
              patchCovered[p] !== covered[i] ||
              data.coveredBy[p] !== under(i)
            )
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
