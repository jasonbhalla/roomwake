/**
 * The light that was arriving at every surface when the room was captured.
 *
 * A scan records the radiance L leaving each surfel. For a matte surface that radiance is
 * the same in every direction, so the scan has already measured what every surface sent
 * into the room. The irradiance at a surfel is then an integral over what it sees,
 *
 *   S(i) = ∫ L(what i sees in direction ω) · cos θ dω,
 *
 * with every bounce included, and without knowing a single surface colour: the light a
 * wall bounced onto the floor is in the wall's captured colour. What S cannot include is
 * light from sources the scan did not record: a bulb hidden in a shade. Those are found in
 * `lamps.ts`.
 *
 * The surfels are the only geometry there is, so the rays here are cast against their
 * disks. They start a little above the surfel and pass through the backs of disks
 * (`DiskBvh.frontOnly`), and disks are cut off at the rims of their surfaces
 * (`surfelRims`).
 */
import type { Surfels } from '../scan/room.ts';
import { buildDiskBvh, type DiskBvh, type DiskBvhData } from '../trace/bvh.ts';

/** How far above a surfel its rays start, in metres. */
export const LIFT = 0.002;

/** Points spread evenly over a unit sphere. */
function spherePoints(count: number): Float32Array {
  const out = new Float32Array(count * 3);
  for (let k = 0; k < count; k++) {
    const y = 1 - (2 * (k + 0.5)) / count;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const a = k * 2.399963229728653;
    out[k * 3] = r * Math.cos(a);
    out[k * 3 + 1] = y;
    out[k * 3 + 2] = r * Math.sin(a);
  }
  return out;
}

const SPHERE = spherePoints(12);

export interface Lamp {
  position: [number, number, number];
  /** Radius of the glowing sphere, metres. Larger lamps cast softer shadows. */
  radius: number;
}

/**
 * How strongly a lamp of unit intensity lights surfel i:
 *
 *   G(i) = mean over the lamp's surface of  visible · cos θ / d²
 *
 * so that the irradiance from a lamp of intensity I is I · G(i).
 */
export function lampLight(s: Surfels, bvh: DiskBvh, lamp: Lamp, i: number): number {
  const [lx, ly, lz] = lamp.position;
  const R = lamp.radius;
  // Disks this close to the lamp are the lamp itself (its glass, its socket).
  const skip = R + 0.012;
  const nx = s.normal[i * 3];
  const ny = s.normal[i * 3 + 1];
  const nz = s.normal[i * 3 + 2];
  const ox = s.position[i * 3] + nx * LIFT;
  const oy = s.position[i * 3 + 1] + ny * LIFT;
  const oz = s.position[i * 3 + 2] + nz * LIFT;
  // Cheap rejection: the lamp's centre is behind the surface by more than its radius.
  const cx = lx - ox;
  const cy = ly - oy;
  const cz = lz - oz;
  if (cx * nx + cy * ny + cz * nz < -R) return 0;
  let sum = 0;
  for (let k = 0; k < SPHERE.length; k += 3) {
    const dx = cx + SPHERE[k] * R;
    const dy = cy + SPHERE[k + 1] * R;
    const dz = cz + SPHERE[k + 2] * R;
    const d2 = dx * dx + dy * dy + dz * dz;
    const d = Math.sqrt(d2);
    const cos = (dx * nx + dy * ny + dz * nz) / d;
    if (cos <= 0 || d <= skip) continue;
    if (bvh.occluded(ox, oy, oz, dx / d, dy / d, dz / d, 0, d - skip)) continue;
    sum += cos / d2;
  }
  return sum / (SPHERE.length / 3);
}

export interface GatherSettings {
  /** Rays per surfel, spread over the hemisphere above it. */
  rays: number;
  /** Samples of the bright surfels per surfel. */
  brightSamples: number;
  seed?: number;
}

/** The surfels bright enough to be aimed at one by one, with a table for picking them. */
export interface BrightSet {
  /** 1 for bright surfels. */
  mask: Uint8Array;
  index: Uint32Array;
  /** Running sum over `index` of the chance of picking each. */
  cdf: Float64Array;
  /** Chance of picking each surfel of `index`: in proportion to its disk's power. */
  chance: Float32Array;
  /** The bright surfels alone as disks, numbered as in `index`. */
  bvh: DiskBvhData;
  /**
   * Where the disks are cut off at the rims of their surfaces, when they are: per surfel
   * of `index`, twice, a vector in the disk's plane and a distance (see `surfelRims`).
   */
  clip?: Float32Array;
}

export const luminance = (a: ArrayLike<number>, i: number): number =>
  0.2126 * a[i * 3] + 0.7152 * a[i * 3 + 1] + 0.0722 * a[i * 3 + 2];

export function brightSet(
  s: Surfels,
  mask: Uint8Array,
  rims?: Float32Array,
  rims2?: Float32Array,
): BrightSet {
  const list: number[] = [];
  for (let i = 0; i < s.count; i++) if (mask[i]) list.push(i);
  const index = Uint32Array.from(list);
  const m = index.length;
  const chance = new Float32Array(m);
  const cdf = new Float64Array(m);
  const position = new Float32Array(m * 3);
  const normal = new Float32Array(m * 3);
  const radius = new Float32Array(m);
  const clip = rims ? new Float32Array(m * 4) : undefined;
  const clip2 = rims2 ? new Float32Array(m * 4) : undefined;
  const both = rims ? new Float32Array(m * 8).fill(Infinity) : undefined;
  let total = 0;
  for (let k = 0; k < m; k++) {
    const i = index[k];
    total += s.radius[i] * s.radius[i] * luminance(s.color, i);
    position.set(s.position.subarray(i * 3, i * 3 + 3), k * 3);
    normal.set(s.normal.subarray(i * 3, i * 3 + 3), k * 3);
    radius[k] = s.radius[i];
    if (clip && rims) clip.set(rims.subarray(i * 4, i * 4 + 4), k * 4);
    if (clip2 && rims2) clip2.set(rims2.subarray(i * 4, i * 4 + 4), k * 4);
    if (both && rims) both.set(rims.subarray(i * 4, i * 4 + 4), k * 8);
    if (both && rims2) both.set(rims2.subarray(i * 4, i * 4 + 4), k * 8 + 4);
  }
  let run = 0;
  for (let k = 0; k < m; k++) {
    const i = index[k];
    chance[k] = (s.radius[i] * s.radius[i] * luminance(s.color, i)) / total;
    run += chance[k];
    cdf[k] = run;
  }
  return {
    mask,
    index,
    cdf,
    chance,
    bvh: buildDiskBvh(position, normal, radius, m, clip, clip2),
    clip: both,
  };
}

/**
 * Gathers the captured light at surfels [first, last).
 *
 * `dim` receives the irradiance from everything that is not in the bright set: rays are
 * sent over the hemisphere, cosine-weighted, and each brings back the captured radiance of
 * the surfel it meets, so E = π · mean(L).
 *
 * `lit` receives the irradiance from the bright set, whose surfels are too small and too
 * strong to be found by chance. Rays are aimed at them: a bright surfel is picked in
 * proportion to its power, then a point on its disk (a point on a part that is cut off at
 * a rim is no aim at all, and nothing is sent), and a ray is sent that way. If the
 * first thing it meets is bright (the surfel aimed at or another), its radiance L counts
 * with the weight cos θ / p, where p is how likely that direction was to be picked
 * (`DiskBvh.directionDensity`). Disks overlap, and scans have surfaces in layers; because
 * p adds up every bright disk the ray passes through, each piece of surface counts once,
 * and no estimate of the area a surfel stands for is needed.
 *
 * A ray over the hemisphere can meet a bright surfel too, and an aimed ray goes a way that
 * a ray over the hemisphere could have gone. Each such ray is weighted by the density of
 * both kinds together (the balance heuristic), which leaves the sum right and bounds what
 * any one ray can add: aiming alone fails next to a bright surface, where the few rays
 * aimed at the nearest disks weigh thousands of times more than the rest.
 *
 * Both are rgb per surfel. `reach` receives the harmonic mean of the distances to what the
 * surfel sees: the scale over which its light changes.
 */
export function gatherCaptured(
  s: Surfels,
  bvh: DiskBvh,
  bright: BrightSet,
  brightBvh: DiskBvh,
  settings: GatherSettings,
  first: number,
  last: number,
  dim: Float32Array,
  lit: Float32Array,
  reach?: Float32Array,
): void {
  const P = s.position;
  const N = s.normal;
  const C = s.color;
  const R = settings.rays;
  const M = bright.index.length > 0 ? settings.brightSamples : 0;
  const total = M > 0 ? bright.cdf[bright.cdf.length - 1] : 0;
  const chance = bright.chance;
  const cut = bright.clip;
  // A generator per call, seeded from the range, so that results do not depend on how the
  // work is split between threads.
  let state = ((settings.seed ?? 1) * 0x9e3779b1 + first * 0x85ebca6b) | 0;
  const rand = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  for (let i = first; i < last; i++) {
    const nx = N[i * 3];
    const ny = N[i * 3 + 1];
    const nz = N[i * 3 + 2];
    const lift = LIFT;
    const ox = P[i * 3] + nx * lift;
    const oy = P[i * 3 + 1] + ny * lift;
    const oz = P[i * 3 + 2] + nz * lift;
    // Orthonormal basis around the normal.
    const sign = nz >= 0 ? 1 : -1;
    const a = -1 / (sign + nz);
    const bb = nx * ny * a;
    const t1x = 1 + sign * nx * nx * a;
    const t1y = sign * bb;
    const t1z = -sign * nx;
    const t2x = bb;
    const t2y = sign + ny * ny * a;
    const t2z = -ny;

    let r = 0;
    let g = 0;
    let b = 0;
    // Light from bright surfels.
    let br = 0;
    let bg = 0;
    let bl = 0;
    let near = 0;
    for (let k = 0; k < R; k++) {
      const u1 = (k + rand()) / R;
      const phi = 2 * Math.PI * rand();
      const rad = Math.sqrt(u1);
      const lx = rad * Math.cos(phi);
      const ly = rad * Math.sin(phi);
      const lz = Math.sqrt(Math.max(0, 1 - u1));
      const dx = lx * t1x + ly * t2x + lz * nx;
      const dy = lx * t1y + ly * t2y + lz * ny;
      const dz = lx * t1z + ly * t2z + lz * nz;
      if (!bvh.closest(ox, oy, oz, dx, dy, dz, 0, Infinity)) continue;
      near += 1 / Math.max(bvh.t, 1e-3);
      const j = bvh.prim;
      // The back of a surfel has no captured colour.
      if (!bvh.front) continue;
      if (bright.mask[j]) {
        // A bright surfel met by chance. An aimed ray could have come this way too, so the
        // two kinds of ray share it (see below).
        if (M === 0) continue;
        const density = brightBvh.directionDensity(ox, oy, oz, dx, dy, dz, 0, chance);
        const w = lz / ((R * lz) / Math.PI + M * density);
        br += C[j * 3] * w;
        bg += C[j * 3 + 1] * w;
        bl += C[j * 3 + 2] * w;
        continue;
      }
      r += C[j * 3];
      g += C[j * 3 + 1];
      b += C[j * 3 + 2];
    }
    const k1 = Math.PI / R;
    dim[i * 3] = r * k1;
    dim[i * 3 + 1] = g * k1;
    dim[i * 3 + 2] = b * k1;
    if (reach) reach[i] = near > 0 ? R / near : Infinity;

    for (let k = 0; k < M; k++) {
      const target = ((k + rand()) / M) * total;
      let lo = 0;
      let hi = bright.cdf.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (bright.cdf[mid] < target) lo = mid + 1;
        else hi = mid;
      }
      const j = bright.index[lo];
      // A point on the disk of j.
      const jx = N[j * 3];
      const jy = N[j * 3 + 1];
      const jz = N[j * 3 + 2];
      const js = jz >= 0 ? 1 : -1;
      const ja = -1 / (js + jz);
      const jb = jx * jy * ja;
      const rr = s.radius[j] * Math.sqrt(rand());
      const angle = 2 * Math.PI * rand();
      const u = rr * Math.cos(angle);
      const v = rr * Math.sin(angle);
      // From the centre of j to the point.
      const hx = u * (1 + js * jx * jx * ja) + v * jb;
      const hy = u * js * jb + v * (js + jy * jy * ja);
      const hz = -u * js * jx - v * jy;
      // The density below counts only what is left of each disk, so aims at what is cut
      // off must not be sent: the ray would be counted as if aimed at what it meets.
      if (
        cut &&
        (hx * cut[lo * 8] + hy * cut[lo * 8 + 1] + hz * cut[lo * 8 + 2] > cut[lo * 8 + 3] ||
          hx * cut[lo * 8 + 4] + hy * cut[lo * 8 + 5] + hz * cut[lo * 8 + 6] > cut[lo * 8 + 7])
      )
        continue;
      let dx = P[j * 3] + hx - ox;
      let dy = P[j * 3 + 1] + hy - oy;
      let dz = P[j * 3 + 2] + hz - oz;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (d < 1e-6) continue;
      dx /= d;
      dy /= d;
      dz /= d;
      const ci = dx * nx + dy * ny + dz * nz;
      // Directions that reach the back of j are never used, so they are not counted in
      // the density either.
      if (ci <= 1e-4 || dx * jx + dy * jy + dz * jz >= -1e-9) continue;
      if (!bvh.closest(ox, oy, oz, dx, dy, dz, 0, Infinity)) continue;
      const h = bvh.prim;
      if (!bvh.front || !bright.mask[h]) continue;
      const density = brightBvh.directionDensity(ox, oy, oz, dx, dy, dz, 0, chance);
      if (density <= 0) continue;
      // This direction could also have come up among the R rays over the hemisphere, with
      // density cos θ / π. Dividing by the density of both kinds together keeps any one ray
      // from counting for much: without it, a bright surface a few millimetres away (the
      // inside of a shade seen from the inside of the shade) gives a few rays an enormous
      // weight and all others next to none.
      const w = ci / ((R * ci) / Math.PI + M * density);
      br += C[h * 3] * w;
      bg += C[h * 3 + 1] * w;
      bl += C[h * 3 + 2] * w;
    }
    lit[i * 3] = br;
    lit[i * 3 + 1] = bg;
    lit[i * 3 + 2] = bl;
  }
}
