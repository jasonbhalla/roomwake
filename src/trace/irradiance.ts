/**
 * Light simulation for synthetic scenes: the light arriving at points on surfaces.
 *
 * This is the reference: slow, careful, and used offline. It bakes the light into synthetic
 * scans, and so produces the ground truth that the live renderer and the wake pipeline are
 * measured against. Surfaces are diffuse.
 *
 * The light is worked out at a set of points that covers every surface (the surfels of the
 * scan to be), in three passes (`bakeIrradiance` in bake.ts runs them):
 *
 *  1. Direct light at every point, from the bulbs and from every glowing piece of surface.
 *  2. A first estimate of the bounced light, by random walks. A walk does not sample the
 *     lights where it lands: it reads the direct light of the nearest point, which pass 1
 *     already worked out. Walks go on until they are absorbed, so no bounce is cut off.
 *  3. A final gathering: rays from every point read the direct and the bounced light of
 *     the point nearest to where they land.
 *
 * The result is a converged solution: the light leaving every point is the light that the
 * other points receive from it. That matters for a scan, where the same holds by physics.
 *
 * Units: a bulb has radiant intensity I per colour channel, so the irradiance at distance d
 * on a surface facing it is I / d². A glowing surface has radiance Le. A diffuse surface with
 * albedo ρ receiving irradiance E sends out radiance ρ E / π.
 */
import { Rng } from '../math/random.ts';
import { TriangleBvh, type TriangleBvhData } from './bvh.ts';

/** Plain-array description of a scene for tracing; safe to share between threads. */
export interface TraceScene {
  bvh: TriangleBvhData;
  /** World-space corners, 9 floats per triangle, in original triangle order. */
  positions: Float32Array;
  /** Per-corner normals, 9 floats per triangle. */
  normals: Float32Array;
  /** Average diffuse albedo per triangle. */
  albedo: Float32Array;
  /** Emitted radiance per triangle. */
  emission: Float32Array;
  /**
   * The pieces of surface that light the scene, as triangles of their own: corners (9
   * floats each), a normal, an area and a radiance (rgb). Large glowing surfaces are cut
   * into small pieces so that each can be judged by its centre.
   */
  lightPos: Float32Array;
  lightNormal: Float32Array;
  lightArea: Float32Array;
  lightRadiance: Float32Array;
  /**
   * How many leading lights glow by themselves. The rest are "promoted": small surfaces
   * lit so strongly by a bulb (the inside of a lampshade) that they act as lights for
   * everything else. Sampling them as lights, instead of waiting for a random bounce to
   * land on them, removes most of the noise.
   */
  emissiveLights: number;
  /** 1 for promoted triangles, per triangle. */
  promoted: Uint8Array;
  /** Per bulb: centre xyz, radius, intensity rgb. */
  bulbs: Float32Array;
}

export interface BakeSettings {
  /** Shadow rays per bulb at each point. */
  bulbSamples: number;
  /** Random walks per point for the first estimate of the bounced light. */
  paths: number;
  /** Rays per point for the final gathering of the bounced light. */
  rays: number;
}

/** Floats per bulb in `TraceScene.bulbs`. */
export const BULB_STRIDE = 7;

const EPS = 1e-4;

export interface LightList {
  lightPos: Float32Array;
  lightNormal: Float32Array;
  lightArea: Float32Array;
  lightRadiance: Float32Array;
  emissiveLights: number;
  promoted: Uint8Array;
}

/** Light-giving surfaces are cut into pieces no larger than this, m². */
const LIGHT_MAX_AREA = 0.02;

/**
 * Builds the list of light-giving pieces of surface: first the glowing triangles, then the
 * promoted ones with the radiance given in `promotedRadiance` (rgb per triangle, zero
 * where not promoted).
 */
export function buildLights(
  positions: Float32Array,
  normals: Float32Array,
  emission: Float32Array,
  count: number,
  promotedRadiance?: Float32Array,
): LightList {
  const pos: number[] = [];
  const nor: number[] = [];
  const area: number[] = [];
  const radiance: number[] = [];
  const promoted = new Uint8Array(count);
  const add = (c: number[], n: number[], r: number, g: number, b: number) => {
    const e = [
      Math.hypot(c[3] - c[0], c[4] - c[1], c[5] - c[2]),
      Math.hypot(c[6] - c[3], c[7] - c[4], c[8] - c[5]),
      Math.hypot(c[0] - c[6], c[1] - c[7], c[2] - c[8]),
    ];
    const ux = c[3] - c[0];
    const uy = c[4] - c[1];
    const uz = c[5] - c[2];
    const vx = c[6] - c[0];
    const vy = c[7] - c[1];
    const vz = c[8] - c[2];
    const a = 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
    if (a > LIGHT_MAX_AREA) {
      // Cut the longest edge in half.
      const k = e[0] >= e[1] && e[0] >= e[2] ? 0 : e[1] >= e[2] ? 1 : 2;
      const i0 = k * 3;
      const i1 = ((k + 1) % 3) * 3;
      const i2 = ((k + 2) % 3) * 3;
      const m = [(c[i0] + c[i1]) / 2, (c[i0 + 1] + c[i1 + 1]) / 2, (c[i0 + 2] + c[i1 + 2]) / 2];
      add([c[i0], c[i0 + 1], c[i0 + 2], m[0], m[1], m[2], c[i2], c[i2 + 1], c[i2 + 2]], n, r, g, b);
      add([m[0], m[1], m[2], c[i1], c[i1 + 1], c[i1 + 2], c[i2], c[i2 + 1], c[i2 + 2]], n, r, g, b);
      return;
    }
    if (a <= 0) return;
    pos.push(...c);
    nor.push(...n);
    area.push(a);
    radiance.push(r, g, b);
  };
  const push = (t: number, source: Float32Array) => {
    const r = source[t * 3];
    const g = source[t * 3 + 1];
    const b = source[t * 3 + 2];
    if (r + g + b <= 0) return false;
    const i = t * 9;
    // One normal for the piece: the mean of its corners' normals.
    let nx = normals[i] + normals[i + 3] + normals[i + 6];
    let ny = normals[i + 1] + normals[i + 4] + normals[i + 7];
    let nz = normals[i + 2] + normals[i + 5] + normals[i + 8];
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl;
    ny /= nl;
    nz /= nl;
    add(Array.from(positions.subarray(i, i + 9)), [nx, ny, nz], r, g, b);
    return true;
  };
  for (let t = 0; t < count; t++) push(t, emission);
  const emissiveLights = area.length;
  if (promotedRadiance) {
    for (let t = 0; t < count; t++) {
      if (emission[t * 3] + emission[t * 3 + 1] + emission[t * 3 + 2] > 0) continue;
      if (push(t, promotedRadiance)) promoted[t] = 1;
    }
  }
  return {
    lightPos: Float32Array.from(pos),
    lightNormal: Float32Array.from(nor),
    lightArea: Float32Array.from(area),
    lightRadiance: Float32Array.from(radiance),
    emissiveLights,
    promoted,
  };
}

/**
 * The points at which light is worked out, with a grid for finding the point nearest to
 * any place on a surface.
 */
export interface PointGrid {
  cell: number;
  mask: number;
  head: Int32Array;
  next: Int32Array;
  count: number;
  position: Float32Array;
  normal: Float32Array;
  albedo: Float32Array;
  /** Which surface each point lies on. A point is only ever read from its own surface. */
  surface: Uint32Array;
}

const bucketOf = (ix: number, iy: number, iz: number, mask: number) =>
  (Math.imul(ix, 73856093) ^ Math.imul(iy, 19349663) ^ Math.imul(iz, 83492791)) & mask;

/**
 * `cell` must be at least twice the largest distance between neighbouring points of one
 * surface. `alloc` makes the index arrays (pass one that returns shared memory to use the
 * grid across threads).
 */
export function buildPointGrid(
  points: {
    count: number;
    position: Float32Array;
    normal: Float32Array;
    albedo: Float32Array;
    surface: Uint32Array;
  },
  cell: number,
  alloc: (length: number) => Int32Array = (length) => new Int32Array(length),
): PointGrid {
  const { count, position } = points;
  const bits = Math.max(10, Math.min(24, Math.ceil(Math.log2(Math.max(2, count))) + 1));
  const mask = (1 << bits) - 1;
  const head = alloc(1 << bits).fill(-1);
  const next = alloc(Math.max(1, count));
  const inv = 1 / cell;
  for (let i = 0; i < count; i++) {
    const b = bucketOf(
      Math.floor(position[i * 3] * inv),
      Math.floor(position[i * 3 + 1] * inv),
      Math.floor(position[i * 3 + 2] * inv),
      mask,
    );
    next[i] = head[b];
    head[b] = i;
  }
  return {
    cell,
    mask,
    head,
    next,
    count,
    position: points.position,
    normal: points.normal,
    albedo: points.albedo,
    surface: points.surface,
  };
}

/**
 * The point of `surface` nearest to (x, y, z) that faces the way n does, or -1. Looks half
 * a cell around the place, which is enough when the place is on the surface.
 */
export function nearestPoint(
  g: PointGrid,
  x: number,
  y: number,
  z: number,
  nx: number,
  ny: number,
  nz: number,
  surface: number,
): number {
  const { head, next, position, normal, mask } = g;
  const inv = 1 / g.cell;
  const fx = x * inv;
  const fy = y * inv;
  const fz = z * inv;
  const ix = Math.floor(fx);
  const iy = Math.floor(fy);
  const iz = Math.floor(fz);
  // The eight cells nearest to the place hold every point within half a cell of it.
  const sx = fx - ix < 0.5 ? -1 : 1;
  const sy = fy - iy < 0.5 ? -1 : 1;
  const sz = fz - iz < 0.5 ? -1 : 1;
  let best = -1;
  let bestD = g.cell * g.cell;
  for (let k = 0; k < 8; k++) {
    const b = bucketOf(ix + (k & 1 ? sx : 0), iy + (k & 2 ? sy : 0), iz + (k & 4 ? sz : 0), mask);
    for (let j = head[b]; j >= 0; j = next[j]) {
      if (g.surface[j] !== surface) continue;
      const ex = position[j * 3] - x;
      const ey = position[j * 3 + 1] - y;
      const ez = position[j * 3 + 2] - z;
      const d2 = ex * ex + ey * ey + ez * ez;
      if (d2 >= bestD) continue;
      if (normal[j * 3] * nx + normal[j * 3 + 1] * ny + normal[j * 3 + 2] * nz < 0.5) continue;
      best = j;
      bestD = d2;
    }
  }
  return best;
}

export function triangleArea(P: Float32Array, t: number): number {
  const i = t * 9;
  const ax = P[i + 3] - P[i];
  const ay = P[i + 4] - P[i + 1];
  const az = P[i + 5] - P[i + 2];
  const bx = P[i + 6] - P[i];
  const by = P[i + 7] - P[i + 1];
  const bz = P[i + 8] - P[i + 2];
  return 0.5 * Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx);
}

/**
 * Light estimator bound to one scene. Not thread-safe: make one per thread.
 * Results are left in fields to avoid allocation in the inner loops.
 */
export class Tracer {
  readonly scene: TraceScene;
  private readonly bvh: TriangleBvh;
  private rng: Rng;
  /** Result of the last `direct` call: light straight from bulbs and glowing surfaces. */
  dr = 0;
  dg = 0;
  db = 0;
  /** Result of the last `direct` call: the part of that light that came from the bulbs. */
  br = 0;
  bg = 0;
  bb = 0;
  /** Result of the last `direct` call: light from promoted surfaces (one bounce). */
  pr = 0;
  pg = 0;
  pb = 0;
  /** Result of the last `walk` or `gather` call: bounced light. */
  ir = 0;
  ig = 0;
  ib = 0;
  /**
   * Result of the last `walk` or `gather` call: the harmonic mean of the distances to what
   * the point sees. Bounced light changes over about this distance.
   */
  reach = 0;
  /** Rays of `walk` and `gather` that landed where no point could be read, since creation. */
  lost = 0;
  /** All rays of `walk` and `gather` that landed on a surface, since creation. */
  landed = 0;

  // Scratch for cutting light pieces: up to 16 triangles and their levels.
  private readonly pieces = new Float64Array(16 * 9);
  private readonly levels = new Uint8Array(16);
  // Scratch for `lambert`: a triangle cut by the horizon has up to four corners.
  private readonly poly = new Float64Array(12);
  // Direction chosen by `aim`.
  private ax = 0;
  private ay = 0;
  private az = 0;
  // Where the last ray of `land` came down: the surface normal, facing the ray, and how far
  // the ray went (Infinity if it left the scene).
  private hx = 0;
  private hy = 0;
  private hz = 0;
  private far = Infinity;

  constructor(scene: TraceScene, seed = 1) {
    this.scene = scene;
    this.bvh = new TriangleBvh(scene.bvh);
    this.rng = new Rng(seed);
  }

  reseed(seed: number): void {
    this.rng = new Rng(seed);
  }

  /**
   * Irradiance arriving at point p with normal n from the bulbs and the glowing surfaces
   * (into dr/dg/db) and from the promoted surfaces (into pr/pg/pb).
   *
   * Bulbs are sampled with `bulbSamples` shadow rays each. Every light-giving piece of
   * surface is visited: one shadow ray to a random place on it decides whether it is seen,
   * and if so it gives exactly what a triangle of its shape gives. A piece that is close
   * compared with its size is cut into four first, up to three times, so that a piece that
   * is half hidden gives about half.
   */
  direct(
    px: number,
    py: number,
    pz: number,
    nx: number,
    ny: number,
    nz: number,
    bulbSamples: number,
  ): void {
    const { bulbs, lightArea, lightRadiance, emissiveLights } = this.scene;
    const rng = this.rng;
    const bvh = this.bvh;
    let r = 0;
    let g = 0;
    let b = 0;
    const ox = px + nx * EPS;
    const oy = py + ny * EPS;
    const oz = pz + nz * EPS;

    for (let i = 0; i < bulbs.length; i += BULB_STRIDE) {
      const radius = bulbs[i + 3];
      let seen = 0;
      for (let s = 0; s < bulbSamples; s++) {
        // Uniform point on the bulb's sphere.
        const z = 1 - 2 * rng.next();
        const rad = Math.sqrt(Math.max(0, 1 - z * z));
        const phi = 2 * Math.PI * rng.next();
        const lx = bulbs[i] + radius * rad * Math.cos(phi) - ox;
        const ly = bulbs[i + 1] + radius * z - oy;
        const lz = bulbs[i + 2] + radius * rad * Math.sin(phi) - oz;
        const d2 = lx * lx + ly * ly + lz * lz;
        const d = Math.sqrt(d2);
        const cos = (lx * nx + ly * ny + lz * nz) / d;
        if (cos <= 0) continue;
        if (bvh.occluded(ox, oy, oz, lx / d, ly / d, lz / d, 0, d - EPS)) continue;
        seen += cos / d2;
      }
      const w = bulbSamples > 0 ? seen / bulbSamples : 0;
      r += bulbs[i + 4] * w;
      g += bulbs[i + 5] * w;
      b += bulbs[i + 6] * w;
    }
    this.br = r;
    this.bg = g;
    this.bb = b;

    let qr = 0;
    let qg = 0;
    let qb = 0;
    const nLights = lightArea.length;
    for (let l = 0; l < nLights; l++) {
      const w = this.see(l, ox, oy, oz, nx, ny, nz);
      if (w === 0) continue;
      if (l < emissiveLights) {
        r += lightRadiance[l * 3] * w;
        g += lightRadiance[l * 3 + 1] * w;
        b += lightRadiance[l * 3 + 2] * w;
      } else {
        qr += lightRadiance[l * 3] * w;
        qg += lightRadiance[l * 3 + 1] * w;
        qb += lightRadiance[l * 3 + 2] * w;
      }
    }
    this.dr = r;
    this.dg = g;
    this.db = b;
    this.pr = qr;
    this.pg = qg;
    this.pb = qb;
  }

  /**
   * How much light piece `l` gives the point p with normal n, per unit of the piece's
   * radiance: the irradiance is this number times the radiance.
   */
  lightFactor(
    l: number,
    px: number,
    py: number,
    pz: number,
    nx: number,
    ny: number,
    nz: number,
  ): number {
    return this.see(l, px + nx * EPS, py + ny * EPS, pz + nz * EPS, nx, ny, nz);
  }

  private see(
    l: number,
    ox: number,
    oy: number,
    oz: number,
    nx: number,
    ny: number,
    nz: number,
  ): number {
    const { lightPos, lightNormal, lightArea } = this.scene;
    const rng = this.rng;
    const bvh = this.bvh;
    const stack = this.pieces;
    const levels = this.levels;
    const o = l * 9;
    const lnx = lightNormal[l * 3];
    const lny = lightNormal[l * 3 + 1];
    const lnz = lightNormal[l * 3 + 2];
    // Surfaces shine from their front side only.
    if (
      (ox - lightPos[o]) * lnx + (oy - lightPos[o + 1]) * lny + (oz - lightPos[o + 2]) * lnz <=
      1e-7
    )
      return 0;
    // Skip pieces that are wholly below the point's horizon.
    if (
      (lightPos[o] - ox) * nx + (lightPos[o + 1] - oy) * ny + (lightPos[o + 2] - oz) * nz <= 0 &&
      (lightPos[o + 3] - ox) * nx + (lightPos[o + 4] - oy) * ny + (lightPos[o + 5] - oz) * nz <=
        0 &&
      (lightPos[o + 6] - ox) * nx + (lightPos[o + 7] - oy) * ny + (lightPos[o + 8] - oz) * nz <= 0
    )
      return 0;
    for (let k = 0; k < 9; k++) stack[k] = lightPos[o + k];
    levels[0] = 0;
    let top = 1;
    let w = 0;
    while (top > 0) {
      top--;
      const q = top * 9;
      const level = levels[top];
      const area = lightArea[l] / (1 << (2 * level));
      const x0 = stack[q];
      const y0 = stack[q + 1];
      const z0 = stack[q + 2];
      const x1 = stack[q + 3];
      const y1 = stack[q + 4];
      const z1 = stack[q + 5];
      const x2 = stack[q + 6];
      const y2 = stack[q + 7];
      const z2 = stack[q + 8];
      const cx = (x0 + x1 + x2) / 3 - ox;
      const cy = (y0 + y1 + y2) / 3 - oy;
      const cz = (z0 + z1 + z2) / 3 - oz;
      const d2 = cx * cx + cy * cy + cz * cz;
      if (level < 3 && d2 < 4 * area) {
        // Too close to count as one disk: cut into four at the middles of the edges.
        const ax = (x0 + x1) / 2;
        const ay = (y0 + y1) / 2;
        const az = (z0 + z1) / 2;
        const bx = (x1 + x2) / 2;
        const by = (y1 + y2) / 2;
        const bz = (z1 + z2) / 2;
        const ex = (x2 + x0) / 2;
        const ey = (y2 + y0) / 2;
        const ez = (z2 + z0) / 2;
        stack[q + 3] = ax;
        stack[q + 4] = ay;
        stack[q + 5] = az;
        stack[q + 6] = ex;
        stack[q + 7] = ey;
        stack[q + 8] = ez;
        stack[q + 9] = ax;
        stack[q + 10] = ay;
        stack[q + 11] = az;
        stack[q + 12] = x1;
        stack[q + 13] = y1;
        stack[q + 14] = z1;
        stack[q + 15] = bx;
        stack[q + 16] = by;
        stack[q + 17] = bz;
        stack[q + 18] = ex;
        stack[q + 19] = ey;
        stack[q + 20] = ez;
        stack[q + 21] = bx;
        stack[q + 22] = by;
        stack[q + 23] = bz;
        stack[q + 24] = x2;
        stack[q + 25] = y2;
        stack[q + 26] = z2;
        stack[q + 27] = ax;
        stack[q + 28] = ay;
        stack[q + 29] = az;
        stack[q + 30] = bx;
        stack[q + 31] = by;
        stack[q + 32] = bz;
        stack[q + 33] = ex;
        stack[q + 34] = ey;
        stack[q + 35] = ez;
        levels[top] = levels[top + 1] = levels[top + 2] = levels[top + 3] = level + 1;
        top += 4;
        continue;
      }
      let u = rng.next();
      let v = rng.next();
      if (u + v > 1) {
        u = 1 - u;
        v = 1 - v;
      }
      const tx = x0 + (x1 - x0) * u + (x2 - x0) * v - ox;
      const ty = y0 + (y1 - y0) * u + (y2 - y0) * v - oy;
      const tz = z0 + (z1 - z0) * u + (z2 - z0) * v - oz;
      if (tx * nx + ty * ny + tz * nz <= 0) {
        // The place picked is below the horizon. Judge by the centre instead, if that is up.
        if (cx * nx + cy * ny + cz * nz <= 0) continue;
        const cd = Math.sqrt(d2);
        if (cd > 4 * EPS && bvh.occluded(ox, oy, oz, cx / cd, cy / cd, cz / cd, 0, cd - 2 * EPS))
          continue;
      } else {
        const td = Math.hypot(tx, ty, tz);
        if (td > 4 * EPS && bvh.occluded(ox, oy, oz, tx / td, ty / td, tz / td, 0, td - 2 * EPS))
          continue;
      }
      w += this.lambert(
        x0 - ox,
        y0 - oy,
        z0 - oz,
        x1 - ox,
        y1 - oy,
        z1 - oz,
        x2 - ox,
        y2 - oy,
        z2 - oz,
        nx,
        ny,
        nz,
      );
    }
    return w;
  }

  /**
   * The irradiance that a triangle of unit radiance gives a surface at the origin with
   * normal n, with nothing in the way. Exact (Lambert's formula): the part of the triangle
   * above the horizon is cut out first, then each edge adds the angle it spans, weighted
   * by how much its plane leans towards the normal.
   */
  private lambert(
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    x2: number,
    y2: number,
    z2: number,
    nx: number,
    ny: number,
    nz: number,
  ): number {
    const h0 = x0 * nx + y0 * ny + z0 * nz;
    const h1 = x1 * nx + y1 * ny + z1 * nz;
    const h2 = x2 * nx + y2 * ny + z2 * nz;
    if (h0 <= 0 && h1 <= 0 && h2 <= 0) return 0;
    const poly = this.poly;
    let count = 0;
    // Keep the part above the horizon: walk the edges, keeping corners that are up and
    // adding the place where an edge crosses.
    if (h0 > 0) {
      poly[0] = x0;
      poly[1] = y0;
      poly[2] = z0;
      count = 1;
    }
    if (h0 > 0 !== h1 > 0) {
      const t = h0 / (h0 - h1);
      poly[count * 3] = x0 + (x1 - x0) * t;
      poly[count * 3 + 1] = y0 + (y1 - y0) * t;
      poly[count * 3 + 2] = z0 + (z1 - z0) * t;
      count++;
    }
    if (h1 > 0) {
      poly[count * 3] = x1;
      poly[count * 3 + 1] = y1;
      poly[count * 3 + 2] = z1;
      count++;
    }
    if (h1 > 0 !== h2 > 0) {
      const t = h1 / (h1 - h2);
      poly[count * 3] = x1 + (x2 - x1) * t;
      poly[count * 3 + 1] = y1 + (y2 - y1) * t;
      poly[count * 3 + 2] = z1 + (z2 - z1) * t;
      count++;
    }
    if (h2 > 0) {
      poly[count * 3] = x2;
      poly[count * 3 + 1] = y2;
      poly[count * 3 + 2] = z2;
      count++;
    }
    if (h2 > 0 !== h0 > 0) {
      const t = h2 / (h2 - h0);
      poly[count * 3] = x2 + (x0 - x2) * t;
      poly[count * 3 + 1] = y2 + (y0 - y2) * t;
      poly[count * 3 + 2] = z2 + (z0 - z2) * t;
      count++;
    }
    for (let i = 0; i < count; i++) {
      const l = Math.hypot(poly[i * 3], poly[i * 3 + 1], poly[i * 3 + 2]);
      if (l < 1e-12) return 0;
      poly[i * 3] /= l;
      poly[i * 3 + 1] /= l;
      poly[i * 3 + 2] /= l;
    }
    let sum = 0;
    for (let i = 0; i < count; i++) {
      const a = i * 3;
      const b = ((i + 1) % count) * 3;
      const cx = poly[a + 1] * poly[b + 2] - poly[a + 2] * poly[b + 1];
      const cy = poly[a + 2] * poly[b] - poly[a] * poly[b + 2];
      const cz = poly[a] * poly[b + 1] - poly[a + 1] * poly[b];
      const len = Math.hypot(cx, cy, cz);
      if (len < 1e-14) continue;
      const dot = poly[a] * poly[b] + poly[a + 1] * poly[b + 1] + poly[a + 2] * poly[b + 2];
      sum += (Math.atan2(len, dot) * (cx * nx + cy * ny + cz * nz)) / len;
    }
    return Math.abs(sum) / 2;
  }

  /** Picks a direction around normal m with density cos / π, into ax/ay/az. */
  private aim(mx: number, my: number, mz: number, u1: number, u2: number): void {
    const rad = Math.sqrt(u1);
    const phi = 2 * Math.PI * u2;
    const lx = rad * Math.cos(phi);
    const ly = rad * Math.sin(phi);
    const lz = Math.sqrt(Math.max(0, 1 - u1));
    // Orthonormal basis around m.
    const sign = mz >= 0 ? 1 : -1;
    const a = -1 / (sign + mz);
    const bb = mx * my * a;
    this.ax = lx * (1 + sign * mx * mx * a) + ly * bb + lz * mx;
    this.ay = lx * sign * bb + ly * (sign + my * my * a) + lz * my;
    this.az = lx * -sign * mx + ly * -my + lz * mz;
  }

  /**
   * Follows a ray from o along the aimed direction to the surface it meets and returns the
   * point of the grid nearest to that place, or -1 when the ray leaves the scene, meets
   * the back of a surface (backs are black) or finds no point. Leaves the surface normal
   * in hx/hy/hz, the ray's length in `far`, and the triangle in the bvh.
   */
  private land(ox: number, oy: number, oz: number, grid: PointGrid, surface: Uint32Array): number {
    const bvh = this.bvh;
    const dx = this.ax;
    const dy = this.ay;
    const dz = this.az;
    this.far = Infinity;
    if (!bvh.closest(ox, oy, oz, dx, dy, dz, 0, Infinity)) return -1;
    this.far = bvh.t;
    const { normals, positions } = this.scene;
    const t = bvh.prim;
    const i = t * 9;
    const w = 1 - bvh.u - bvh.v;
    let hx = normals[i] * w + normals[i + 3] * bvh.u + normals[i + 6] * bvh.v;
    let hy = normals[i + 1] * w + normals[i + 4] * bvh.u + normals[i + 7] * bvh.v;
    let hz = normals[i + 2] * w + normals[i + 5] * bvh.u + normals[i + 8] * bvh.v;
    const hl = Math.hypot(hx, hy, hz) || 1;
    hx /= hl;
    hy /= hl;
    hz /= hl;
    if (hx * dx + hy * dy + hz * dz > 0) {
      // The smoothed normal faces away. Near the outline of a round thing that happens on
      // the front too, so ask the flat triangle, turned the way its corners' normals face.
      const e1x = positions[i + 3] - positions[i];
      const e1y = positions[i + 4] - positions[i + 1];
      const e1z = positions[i + 5] - positions[i + 2];
      const e2x = positions[i + 6] - positions[i];
      const e2y = positions[i + 7] - positions[i + 1];
      const e2z = positions[i + 8] - positions[i + 2];
      let gx = e1y * e2z - e1z * e2y;
      let gy = e1z * e2x - e1x * e2z;
      let gz = e1x * e2y - e1y * e2x;
      const gl = Math.hypot(gx, gy, gz) || 1;
      gx /= gl;
      gy /= gl;
      gz /= gl;
      if (gx * hx + gy * hy + gz * hz < 0) {
        gx = -gx;
        gy = -gy;
        gz = -gz;
      }
      if (gx * dx + gy * dy + gz * dz > 0) return -1;
      hx = gx;
      hy = gy;
      hz = gz;
    }
    this.hx = hx;
    this.hy = hy;
    this.hz = hz;
    this.landed++;
    const j = nearestPoint(
      grid,
      ox + dx * bvh.t,
      oy + dy * bvh.t,
      oz + dz * bvh.t,
      hx,
      hy,
      hz,
      surface[t],
    );
    if (j < 0) this.lost++;
    return j;
  }

  /**
   * A first estimate of the irradiance arriving at point p after at least one bounce, into
   * ir/ig/ib, by `paths` random walks. At each landing a walk reads `lit` (albedo × direct
   * light, rgb per grid point) of the nearest point, then carries on, until it is absorbed.
   *
   * Light that bulbs throw on promoted surfaces is not read there: it is part of the
   * direct light of every point already.
   */
  walk(
    px: number,
    py: number,
    pz: number,
    nx: number,
    ny: number,
    nz: number,
    paths: number,
    grid: PointGrid,
    surface: Uint32Array,
    lit: Float32Array,
  ): void {
    const { promoted } = this.scene;
    const { albedo } = grid;
    const rng = this.rng;
    const bvh = this.bvh;
    let sr = 0;
    let sg = 0;
    let sb = 0;
    let near = 0;
    for (let s = 0; s < paths; s++) {
      let ox = px + nx * EPS;
      let oy = py + ny * EPS;
      let oz = pz + nz * EPS;
      let mx = nx;
      let my = ny;
      let mz = nz;
      let tr = 1;
      let tg = 1;
      let tb = 1;
      for (let depth = 0; depth < 200; depth++) {
        this.aim(mx, my, mz, depth === 0 ? (s + rng.next()) / paths : rng.next(), rng.next());
        const j = this.land(ox, oy, oz, grid, surface);
        if (depth === 0 && this.far < Infinity) near += 1 / Math.max(this.far, 1e-3);
        if (j < 0) break;
        if (!promoted[bvh.prim]) {
          sr += tr * lit[j * 3];
          sg += tg * lit[j * 3 + 1];
          sb += tb * lit[j * 3 + 2];
        }
        tr *= albedo[j * 3];
        tg *= albedo[j * 3 + 1];
        tb *= albedo[j * 3 + 2];
        // Absorption: the walk goes on with the probability that light does.
        const keep = Math.max(tr, tg, tb);
        if (keep < 1) {
          if (rng.next() >= keep) break;
          tr /= keep;
          tg /= keep;
          tb /= keep;
        }
        ox += this.ax * bvh.t + this.hx * EPS;
        oy += this.ay * bvh.t + this.hy * EPS;
        oz += this.az * bvh.t + this.hz * EPS;
        mx = this.hx;
        my = this.hy;
        mz = this.hz;
      }
    }
    this.ir = sr / paths;
    this.ig = sg / paths;
    this.ib = sb / paths;
    this.reach = near > 0 ? paths / near : Infinity;
  }

  /**
   * The irradiance arriving at point p after at least one bounce, into ir/ig/ib, by one
   * round of `rays` rays that read `lit` + `bounced` (albedo × direct light and albedo ×
   * bounced light, rgb per grid point) of the point nearest to where they land.
   */
  gather(
    px: number,
    py: number,
    pz: number,
    nx: number,
    ny: number,
    nz: number,
    rays: number,
    grid: PointGrid,
    surface: Uint32Array,
    lit: Float32Array,
    bounced: Float32Array,
  ): void {
    const { promoted } = this.scene;
    const rng = this.rng;
    const bvh = this.bvh;
    const ox = px + nx * EPS;
    const oy = py + ny * EPS;
    const oz = pz + nz * EPS;
    // Spread the rays evenly: one in each cell of a grid over the two sampling numbers.
    const across = Math.max(1, Math.round(Math.sqrt(rays)));
    const down = Math.max(1, Math.ceil(rays / across));
    let sr = 0;
    let sg = 0;
    let sb = 0;
    let near = 0;
    for (let a = 0; a < across; a++) {
      for (let b = 0; b < down; b++) {
        this.aim(nx, ny, nz, (a + rng.next()) / across, (b + rng.next()) / down);
        const j = this.land(ox, oy, oz, grid, surface);
        if (this.far < Infinity) near += 1 / Math.max(this.far, 1e-3);
        if (j < 0) continue;
        sr += bounced[j * 3];
        sg += bounced[j * 3 + 1];
        sb += bounced[j * 3 + 2];
        if (!promoted[bvh.prim]) {
          sr += lit[j * 3];
          sg += lit[j * 3 + 1];
          sb += lit[j * 3 + 2];
        }
      }
    }
    const n = across * down;
    this.ir = sr / n;
    this.ig = sg / n;
    this.ib = sb / n;
    this.reach = near > 0 ? n / near : Infinity;
  }
}
