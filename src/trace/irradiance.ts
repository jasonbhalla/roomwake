/**
 * Path tracer that computes the light arriving at points on surfaces.
 *
 * This is the reference light simulation: slow, unbiased, and used offline. It bakes the
 * light into synthetic scans and produces the ground truth that the live renderer and the
 * wake pipeline are measured against. Surfaces are diffuse.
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
  /** Triangles that light the scene, and the running sum of their sampling weights. */
  lightTris: Uint32Array;
  lightCdf: Float32Array;
  /** Radiance of each entry of `lightTris`, rgb. */
  lightRadiance: Float32Array;
  /**
   * How many leading entries of `lightTris` glow by themselves. The rest are "promoted":
   * small surfaces lit so strongly by a bulb (the inside of a lampshade) that they act as
   * lights for everything else. Sampling them as lights, instead of waiting for a random
   * bounce to land on them, removes most of the noise.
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
  /** Samples of the glowing surfaces at each point. */
  areaSamples: number;
  /** Bounce paths per point. */
  paths: number;
  /** Longest path, in bounces. */
  maxDepth: number;
}

export const BULB_STRIDE = 7;
const EPS = 1e-4;

export interface LightList {
  lightTris: Uint32Array;
  lightCdf: Float32Array;
  lightRadiance: Float32Array;
  emissiveLights: number;
  promoted: Uint8Array;
}

/**
 * Builds the list of light-giving triangles and their sampling weights: first the glowing
 * surfaces, then the promoted ones with the radiance given in `promotedRadiance` (rgb per
 * triangle, zero where not promoted).
 */
export function buildLights(
  positions: Float32Array,
  emission: Float32Array,
  count: number,
  promotedRadiance?: Float32Array,
): LightList {
  const tris: number[] = [];
  const cdf: number[] = [];
  const radiance: number[] = [];
  const promoted = new Uint8Array(count);
  let sum = 0;
  const push = (t: number, source: Float32Array) => {
    const lum = source[t * 3] + source[t * 3 + 1] + source[t * 3 + 2];
    if (lum <= 0) return false;
    sum += triangleArea(positions, t) * lum;
    tris.push(t);
    cdf.push(sum);
    radiance.push(source[t * 3], source[t * 3 + 1], source[t * 3 + 2]);
    return true;
  };
  for (let t = 0; t < count; t++) push(t, emission);
  const emissiveLights = tris.length;
  if (promotedRadiance) {
    for (let t = 0; t < count; t++) {
      if (emission[t * 3] + emission[t * 3 + 1] + emission[t * 3 + 2] > 0) continue;
      if (push(t, promotedRadiance)) promoted[t] = 1;
    }
  }
  return {
    lightTris: Uint32Array.from(tris),
    lightCdf: Float32Array.from(cdf),
    lightRadiance: Float32Array.from(radiance),
    emissiveLights,
    promoted,
  };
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
 * Results are written to the `out*` fields to avoid allocation in the inner loop.
 */
export class Tracer {
  readonly scene: TraceScene;
  private readonly bvh: TriangleBvh;
  private rng: Rng;
  /** Result of the last `direct` call: light straight from bulbs and glowing surfaces. */
  dr = 0;
  dg = 0;
  db = 0;
  /** Result of the last `direct` call: light from promoted surfaces (one bounce). */
  pr = 0;
  pg = 0;
  pb = 0;

  constructor(scene: TraceScene, seed = 1) {
    this.scene = scene;
    this.bvh = new TriangleBvh(scene.bvh);
    this.rng = new Rng(seed);
  }

  reseed(seed: number): void {
    this.rng = new Rng(seed);
  }

  /**
   * Irradiance arriving at point p with normal n from the lights (into dr/dg/db) and from
   * the promoted surfaces (into pr/pg/pb).
   */
  direct(
    px: number,
    py: number,
    pz: number,
    nx: number,
    ny: number,
    nz: number,
    bulbSamples: number,
    areaSamples: number,
  ): void {
    const { bulbs, lightTris, lightCdf, lightRadiance, emissiveLights, positions, normals } =
      this.scene;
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
      const w = seen / bulbSamples;
      r += bulbs[i + 4] * w;
      g += bulbs[i + 5] * w;
      b += bulbs[i + 6] * w;
    }

    const nLights = lightTris.length;
    if (nLights > 0 && areaSamples > 0) {
      const total = lightCdf[nLights - 1];
      let qr = 0;
      let qg = 0;
      let qb = 0;
      let ar = 0;
      let ag = 0;
      let ab = 0;
      for (let s = 0; s < areaSamples; s++) {
        // Pick a light triangle in proportion to its weight, then a point on it.
        const target = ((s + rng.next()) / areaSamples) * total;
        let lo = 0;
        let hi = nLights - 1;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (lightCdf[mid] < target) lo = mid + 1;
          else hi = mid;
        }
        const t = lightTris[lo];
        const i = t * 9;
        let u = rng.next();
        let v = rng.next();
        if (u + v > 1) {
          u = 1 - u;
          v = 1 - v;
        }
        const w = 1 - u - v;
        const lx = positions[i] * w + positions[i + 3] * u + positions[i + 6] * v - ox;
        const ly = positions[i + 1] * w + positions[i + 4] * u + positions[i + 7] * v - oy;
        const lz = positions[i + 2] * w + positions[i + 5] * u + positions[i + 8] * v - oz;
        const d2 = lx * lx + ly * ly + lz * lz;
        if (d2 < 1e-10) continue;
        const d = Math.sqrt(d2);
        const cos = (lx * nx + ly * ny + lz * nz) / d;
        if (cos <= 0) continue;
        // Surfaces shine from their front side only.
        const cosL = -(lx * normals[i] + ly * normals[i + 1] + lz * normals[i + 2]) / d;
        if (cosL <= 0) continue;
        if (bvh.occluded(ox, oy, oz, lx / d, ly / d, lz / d, 0, d - 2 * EPS)) continue;
        // Estimator: L cos cosL / d² / pdf. The triangle is picked with probability
        // weight / total where weight = area × luminance, and the point with density
        // 1 / area, so the area cancels: 1 / pdf = total / luminance.
        const lr = lightRadiance[lo * 3];
        const lg = lightRadiance[lo * 3 + 1];
        const lb = lightRadiance[lo * 3 + 2];
        const k = (cos * cosL * total) / (d2 * (lr + lg + lb));
        if (lo < emissiveLights) {
          ar += lr * k;
          ag += lg * k;
          ab += lb * k;
        } else {
          qr += lr * k;
          qg += lg * k;
          qb += lb * k;
        }
      }
      r += ar / areaSamples;
      g += ag / areaSamples;
      b += ab / areaSamples;
      this.pr = qr / areaSamples;
      this.pg = qg / areaSamples;
      this.pb = qb / areaSamples;
    } else {
      this.pr = this.pg = this.pb = 0;
    }
    this.dr = r;
    this.dg = g;
    this.db = b;
  }

  /** Result of the last `indirect` call. */
  ir = 0;
  ig = 0;
  ib = 0;

  /**
   * Irradiance arriving at point p after at least one bounce off another surface, into
   * ir/ig/ib. Uses `paths` random walks; each walk gathers direct light at every surface it
   * lands on.
   */
  indirect(
    px: number,
    py: number,
    pz: number,
    nx: number,
    ny: number,
    nz: number,
    paths: number,
    maxDepth: number,
  ): void {
    const { normals, albedo, promoted } = this.scene;
    const rng = this.rng;
    const bvh = this.bvh;
    let sr = 0;
    let sg = 0;
    let sb = 0;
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
      for (let depth = 0; depth < maxDepth; depth++) {
        // Cosine-weighted direction around the current normal.
        const u1 = depth === 0 ? (s + rng.next()) / paths : rng.next();
        const u2 = rng.next();
        const rad = Math.sqrt(u1);
        const phi = 2 * Math.PI * u2;
        const lx = rad * Math.cos(phi);
        const ly = rad * Math.sin(phi);
        const lz = Math.sqrt(Math.max(0, 1 - u1));
        // Orthonormal basis around (mx, my, mz).
        const sign = mz >= 0 ? 1 : -1;
        const a = -1 / (sign + mz);
        const bb = mx * my * a;
        const dx = lx * (1 + sign * mx * mx * a) + ly * bb + lz * mx;
        const dy = lx * sign * bb + ly * (sign + my * my * a) + lz * my;
        const dz = lx * -sign * mx + ly * -my + lz * mz;
        if (!bvh.closest(ox, oy, oz, dx, dy, dz, 0, Infinity)) break;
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
        // Thin sheets are seen from both sides: face the normal towards the ray.
        if (hx * dx + hy * dy + hz * dz > 0) {
          hx = -hx;
          hy = -hy;
          hz = -hz;
        }
        const qx = ox + dx * bvh.t;
        const qy = oy + dy * bvh.t;
        const qz = oz + dz * bvh.t;
        // With cosine sampling, the irradiance estimate from this direction is π times the
        // radiance coming back, and that radiance is albedo × irradiance / π at the hit.
        tr *= albedo[t * 3];
        tg *= albedo[t * 3 + 1];
        tb *= albedo[t * 3 + 2];
        // Light reaching the hit point. A promoted surface's bulb light is already counted
        // where it was sampled as a light, so only its other light is added here.
        this.direct(qx, qy, qz, hx, hy, hz, 1, 1);
        if (promoted[t]) {
          sr += tr * this.pr;
          sg += tg * this.pg;
          sb += tb * this.pb;
        } else {
          sr += tr * (this.dr + this.pr);
          sg += tg * (this.dg + this.pg);
          sb += tb * (this.db + this.pb);
        }
        // Russian roulette after the second bounce.
        if (depth >= 2) {
          const keep = Math.max(tr, tg, tb);
          if (rng.next() >= keep) break;
          tr /= keep;
          tg /= keep;
          tb /= keep;
        }
        ox = qx + hx * EPS;
        oy = qy + hy * EPS;
        oz = qz + hz * EPS;
        mx = hx;
        my = hy;
        mz = hz;
      }
    }
    this.ir = sr / paths;
    this.ig = sg / paths;
    this.ib = sb / paths;
  }
}
