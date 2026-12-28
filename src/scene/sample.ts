/**
 * Turns a synthetic scene into surfels: evenly spread points on every surface, each knowing
 * its true colour, object and emitter.
 *
 * Points are placed by dart throwing: many random candidates are drawn on the triangles and
 * a candidate is kept only if no kept point of the same surface is closer than the spacing.
 * This gives an even, hole-free covering (a Poisson-disk distribution). Narrow faces are
 * covered more finely than wide ones (see `narrowLevels`).
 */
import { Rng } from '../math/random.ts';
import type { Vec3 } from '../math/vec.ts';
import type { TriangleSoup } from './scene.ts';

export interface SurfaceSamples {
  count: number;
  /** World space, at the scene's initial pose. */
  position: Float32Array;
  normal: Float32Array;
  radius: Float32Array;
  albedo: Float32Array;
  /** Emitted radiance. */
  emission: Float32Array;
  object: Uint16Array;
  /** Emitter index plus one, or 0. */
  emitter: Uint8Array;
  /** Triangle each sample lies on (index into the soup). */
  triangle: Uint32Array;
}

export interface SampleOptions {
  /** Base distance between neighbouring surfels, in metres. Materials scale it. */
  spacing: number;
  seed?: number;
  /** Candidates drawn per kept sample. More gives a more even covering. */
  oversample?: number;
}

/** Disk radius relative to the spacing: large enough that neighbouring disks overlap. */
export const RADIUS_PER_SPACING = 1.3;

/** Narrow faces are sampled at the spacing halved this many times at most. */
const FINEST_LEVEL = 2;

/**
 * How much finer than the part's spacing each of its triangles [t0, t1) is to be sampled:
 * 0 (as is), 1 (half the spacing) or 2 (a quarter).
 *
 * A disk is flat and round, and the surface it stands for may be neither. On a narrow face
 * it reaches past the edges by up to its radius: nothing on the top of a table, but it
 * doubles the thickness of a shelf. On a tightly curved surface its rim stands off the
 * surface: a lamp's pole turns into a fat prism. Both make things block more light than
 * they should. So such places get smaller disks: a face under 2.5 spacings wide half the
 * spacing, under 1.25 a quarter, and a surface curved with radius R counts as 0.6 R wide.
 *
 * The width of the face a triangle belongs to is taken from the part's bounding box in the
 * part's own frame (the smallest extent among the axes that lie in the triangle's plane),
 * the curvature from how fast the corner normals turn along the edges.
 */
function narrowLevels(soup: TriangleSoup, t0: number, t1: number, spacing: number): Uint8Array {
  const T = soup.texture;
  const P = soup.positions;
  const N = soup.normals;
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let k = t0 * 9; k < t1 * 9; k++) {
    const a = k % 3;
    if (T[k] < lo[a]) lo[a] = T[k];
    if (T[k] > hi[a]) hi[a] = T[k];
  }
  const levels = new Uint8Array(t1 - t0);
  for (let t = t0; t < t1; t++) {
    const i = t * 9;
    const ax = T[i + 3] - T[i];
    const ay = T[i + 4] - T[i + 1];
    const az = T[i + 5] - T[i + 2];
    const bx = T[i + 6] - T[i];
    const by = T[i + 7] - T[i + 1];
    const bz = T[i + 8] - T[i + 2];
    const n = [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
    const length = Math.hypot(n[0], n[1], n[2]) || 1;
    let narrow = Infinity;
    for (let a = 0; a < 3; a++) {
      // An axis lies in the triangle's plane unless the normal points along it.
      if (Math.abs(n[a]) / length > 0.92) continue;
      narrow = Math.min(narrow, hi[a] - lo[a]);
    }
    // Curvature: the turn of the normal per metre along each edge.
    let bend = 0;
    for (let e = 0; e < 3; e++) {
      const p = i + e * 3;
      const q = i + ((e + 1) % 3) * 3;
      const turn = Math.hypot(N[p] - N[q], N[p + 1] - N[q + 1], N[p + 2] - N[q + 2]);
      const run = Math.hypot(P[p] - P[q], P[p + 1] - P[q + 1], P[p + 2] - P[q + 2]);
      if (run > 1e-9) bend = Math.max(bend, turn / run);
    }
    if (bend > 0) narrow = Math.min(narrow, 0.6 / bend);
    levels[t - t0] = narrow < 1.25 * spacing ? 2 : narrow < 2.5 * spacing ? 1 : 0;
  }
  return levels;
}

export function sampleSurfaces(soup: TriangleSoup, opts: SampleOptions): SurfaceSamples {
  const rng = new Rng(opts.seed ?? 1);
  const oversample = opts.oversample ?? 8;
  const out = {
    position: [] as number[],
    normal: [] as number[],
    radius: [] as number[],
    albedo: [] as number[],
    emission: [] as number[],
    object: [] as number[],
    emitter: [] as number[],
    triangle: [] as number[],
  };
  const P = soup.positions;
  const N = soup.normals;
  const T = soup.texture;

  // Triangles are grouped by part, in order.
  let t0 = 0;
  for (let partIndex = 0; partIndex < soup.parts.length; partIndex++) {
    const { part, object } = soup.parts[partIndex];
    let t1 = t0;
    while (t1 < soup.count && soup.part[t1] === partIndex) t1++;
    const levels = narrowLevels(soup, t0, t1, opts.spacing * (part.material.spacing ?? 1));
    for (let level = 0; level <= FINEST_LEVEL; level++) {
      const tris: number[] = [];
      for (let t = t0; t < t1; t++) if (levels[t - t0] === level) tris.push(t);
      if (tris.length === 0) continue;
      const spacing = (opts.spacing * (part.material.spacing ?? 1)) / (1 << level);

      // Cumulative areas for picking triangles in proportion to their size.
      const cdf = new Float64Array(tris.length);
      let area = 0;
      for (let q = 0; q < tris.length; q++) {
        const i = tris[q] * 9;
        const ax = P[i + 3] - P[i];
        const ay = P[i + 4] - P[i + 1];
        const az = P[i + 5] - P[i + 2];
        const bx = P[i + 6] - P[i];
        const by = P[i + 7] - P[i + 1];
        const bz = P[i + 8] - P[i + 2];
        area += 0.5 * Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx);
        cdf[q] = area;
      }
      if (area <= 0) continue;
      const candidates = Math.ceil((area / (spacing * spacing)) * 0.75 * oversample) + 4;

      // Hash grid over kept samples of this part: buckets of linked lists.
      const bits = Math.max(
        8,
        Math.min(22, Math.ceil(Math.log2(candidates / oversample + 16)) + 1),
      );
      const mask = (1 << bits) - 1;
      const head = new Int32Array(1 << bits).fill(-1);
      const next: number[] = [];
      const kept: number[] = []; // x, y, z, nx, ny, nz per kept sample of this part
      const inv = 1 / spacing;
      const r2 = spacing * spacing;
      const bucket = (ix: number, iy: number, iz: number) =>
        (Math.imul(ix, 73856093) ^ Math.imul(iy, 19349663) ^ Math.imul(iz, 83492791)) & mask;

      for (let c = 0; c < candidates; c++) {
        // Pick a triangle by area, then a uniform point on it.
        const target = rng.next() * area;
        let lo = 0;
        let hi = cdf.length - 1;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (cdf[mid] < target) lo = mid + 1;
          else hi = mid;
        }
        const t = tris[lo];
        const i = t * 9;
        let u = rng.next();
        let v = rng.next();
        if (u + v > 1) {
          u = 1 - u;
          v = 1 - v;
        }
        const w = 1 - u - v;
        const x = P[i] * w + P[i + 3] * u + P[i + 6] * v;
        const y = P[i + 1] * w + P[i + 4] * u + P[i + 7] * v;
        const z = P[i + 2] * w + P[i + 5] * u + P[i + 8] * v;
        let nx = N[i] * w + N[i + 3] * u + N[i + 6] * v;
        let ny = N[i + 1] * w + N[i + 4] * u + N[i + 7] * v;
        let nz = N[i + 2] * w + N[i + 5] * u + N[i + 8] * v;
        const nl = Math.hypot(nx, ny, nz) || 1;
        nx /= nl;
        ny /= nl;
        nz /= nl;

        const ix = Math.floor(x * inv);
        const iy = Math.floor(y * inv);
        const iz = Math.floor(z * inv);
        let free = true;
        for (let dx = -1; dx <= 1 && free; dx++) {
          for (let dy = -1; dy <= 1 && free; dy++) {
            for (let dz = -1; dz <= 1 && free; dz++) {
              for (let s = head[bucket(ix + dx, iy + dy, iz + dz)]; s >= 0; s = next[s]) {
                const k = s * 6;
                const ex = kept[k] - x;
                const ey = kept[k + 1] - y;
                const ez = kept[k + 2] - z;
                if (
                  ex * ex + ey * ey + ez * ez < r2 &&
                  kept[k + 3] * nx + kept[k + 4] * ny + kept[k + 5] * nz > 0.3
                ) {
                  free = false;
                  break;
                }
              }
            }
          }
        }
        if (!free) continue;

        const s = kept.length / 6;
        kept.push(x, y, z, nx, ny, nz);
        const b = bucket(ix, iy, iz);
        next.push(head[b]);
        head[b] = s;

        const tex: Vec3 = [
          T[i] * w + T[i + 3] * u + T[i + 6] * v,
          T[i + 1] * w + T[i + 4] * u + T[i + 7] * v,
          T[i + 2] * w + T[i + 5] * u + T[i + 8] * v,
        ];
        const albedo = part.material.albedo(tex, [nx, ny, nz]);
        const emission = part.material.emission ?? [0, 0, 0];
        out.position.push(x, y, z);
        out.normal.push(nx, ny, nz);
        out.radius.push(spacing * RADIUS_PER_SPACING);
        out.albedo.push(albedo[0], albedo[1], albedo[2]);
        out.emission.push(emission[0], emission[1], emission[2]);
        out.object.push(object.id);
        out.emitter.push(part.emitter + 1);
        out.triangle.push(t);
      }
    }
    t0 = t1;
  }

  return {
    count: out.radius.length,
    position: Float32Array.from(out.position),
    normal: Float32Array.from(out.normal),
    radius: Float32Array.from(out.radius),
    albedo: Float32Array.from(out.albedo),
    emission: Float32Array.from(out.emission),
    object: Uint16Array.from(out.object),
    emitter: Uint8Array.from(out.emitter),
    triangle: Uint32Array.from(out.triangle),
  };
}

/** Average albedo and emission of each triangle, for the light simulation. */
export function triangleMaterials(soup: TriangleSoup): {
  albedo: Float32Array;
  emission: Float32Array;
} {
  const albedo = new Float32Array(soup.count * 3);
  const emission = new Float32Array(soup.count * 3);
  const T = soup.texture;
  const N = soup.normals;
  // Barycentric sample points: the centroid and three points towards the corners.
  const taps: [number, number, number][] = [
    [1 / 3, 1 / 3, 1 / 3],
    [0.6, 0.2, 0.2],
    [0.2, 0.6, 0.2],
    [0.2, 0.2, 0.6],
  ];
  for (let t = 0; t < soup.count; t++) {
    const { part } = soup.parts[soup.part[t]];
    const i = t * 9;
    let r = 0;
    let g = 0;
    let b = 0;
    for (const [w, u, v] of taps) {
      const c = part.material.albedo(
        [
          T[i] * w + T[i + 3] * u + T[i + 6] * v,
          T[i + 1] * w + T[i + 4] * u + T[i + 7] * v,
          T[i + 2] * w + T[i + 5] * u + T[i + 8] * v,
        ],
        [N[i], N[i + 1], N[i + 2]],
      );
      r += c[0];
      g += c[1];
      b += c[2];
    }
    albedo[t * 3] = r / taps.length;
    albedo[t * 3 + 1] = g / taps.length;
    albedo[t * 3 + 2] = b / taps.length;
    const e = part.material.emission;
    if (e) emission.set(e, t * 3);
  }
  return { albedo, emission };
}
