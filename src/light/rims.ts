/**
 * Where surfaces end.
 *
 * A disk is wider than the piece of surface it stands for, so at a rim (the edge of a
 * table, the lip of a lampshade) it reaches past the surface by up to its radius. In the
 * picture that makes edges ragged. For light that squeezes past an edge it is worse: every
 * opening is narrower than it should be, and the cone of light from a lampshade with it.
 *
 * The rim is read from the neighbours. Take the surfels of the same surface around a
 * surfel, laid out in its plane, and the smallest convex outline around them (their
 * convex hull). In the middle of a surface the outline lies far out on every side. At a
 * rim one side of it runs right past the surfel, along the outermost row of surfels: no
 * surface was seen beyond that line, so the surfel's disk is cut off there, a little
 * further out (the surface goes on past the centres of its outermost surfels, by about a
 * fifth of their spacing). At a corner, or on a strip narrower than a disk, two sides of
 * the outline pass close by, and the disk is cut along both.
 *
 * It errs towards leaving too much: where a surface bends inward (the inner corner of an
 * L) the outline bridges the bend and nothing is cut.
 *
 * Measured on a flat plate with known edges: the rim lands 0.07 radii past the true edge
 * on average, between 0.17 radii short and 0.2 radii past.
 */
import type { Surfels } from '../scan/room.ts';
import { neighbourhoods } from './area.ts';

export interface RimOptions {
  /** Search radius as a multiple of the surfel's radius. */
  reach?: number;
  /**
   * How far past the outermost surfel centres the rim is put, as a share of the local
   * spacing between surfels.
   */
  margin?: number;
  /** Receives a second rim per surfel (corners, narrow strips), laid out like the first. */
  second?: Float32Array;
  /**
   * A label per surfel. Surfels with a label other than 0 are a surface of their own,
   * which ends where the label does; surfels with label 0 take no notice of labels. With
   * covered surfaces labelled, the dark patch of wall behind a picture ends at the
   * picture's outline and does not show around it.
   */
  group?: Uint8Array;
}

/** Most neighbours looked at per surfel. */
const MOST = 192;
/** Most sides of the outline weighed against each other per surfel. */
const SIDES = 16;
/** 64 points spread evenly over the unit disk (a sunflower), x and y. */
const SPREAD = new Float64Array(128);
for (let t = 0; t < 64; t++) {
  const radius = Math.sqrt((t + 0.5) / 64);
  const angle = t * Math.PI * (3 - Math.sqrt(5));
  SPREAD[t * 2] = radius * Math.cos(angle);
  SPREAD[t * 2 + 1] = radius * Math.sin(angle);
}

/** Number of bits set in a 32-bit integer. */
function bits(v: number): number {
  let x = v - ((v >>> 1) & 0x55555555);
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

/**
 * Finds the rims of the surfaces in a run of surfels that are in one frame (one object).
 *
 * Returns four numbers per surfel: a unit vector in the surfel's plane that points out
 * over the rim, and the distance from the surfel's centre to the rim along it. Points p of
 * the disk with (p − centre) · vector > distance are past the rim. Surfels with no rim
 * inside their disk get distance = Infinity.
 */
export function surfelRims(
  s: Surfels,
  first = 0,
  count = s.count,
  opts: RimOptions = {},
  out: Float32Array = new Float32Array(s.count * 4).fill(Infinity),
): Float32Array {
  const reach = opts.reach ?? 3;
  const margin = opts.margin ?? 0.2;
  const second = opts.second;
  const near = { index: new Int32Array(MOST), n: 0 };
  // The neighbours in the surfel's plane, then their order by x, then the outline.
  const qa = new Float64Array(MOST);
  const qb = new Float64Array(MOST);
  const order = new Int32Array(MOST);
  const hull = new Int32Array(2 * MOST);
  // The sides of the outline that pass through the disk: direction, distance, and which of
  // the spread points each cuts off (two words of 32 bits).
  const sideA = new Float64Array(SIDES);
  const sideB = new Float64Array(SIDES);
  const sideD = new Float64Array(SIDES);
  const sideLow = new Int32Array(SIDES);
  const sideHigh = new Int32Array(SIDES);
  const P = s.position;
  const N = s.normal;

  const group = opts.group;
  neighbourhoods(s, first, count, reach, { near }, (i) => {
    out[i * 4 + 3] = Infinity;
    if (second) second[i * 4 + 3] = Infinity;
    const label = group ? group[i] : 0;
    const r = s.radius[i];
    const nx = N[i * 3];
    const ny = N[i * 3 + 1];
    const nz = N[i * 3 + 2];
    // Two directions in the surfel's plane.
    let tx: number;
    let ty: number;
    let tz: number;
    if (Math.abs(ny) < 0.9) {
      tx = -nz;
      ty = 0;
      tz = nx;
    } else {
      tx = 0;
      ty = nz;
      tz = -ny;
    }
    const tl = Math.hypot(tx, ty, tz);
    tx /= tl;
    ty /= tl;
    tz /= tl;
    const bx = ny * tz - nz * ty;
    const by = nz * tx - nx * tz;
    const bz = nx * ty - ny * tx;

    // A rim inside the disk needs a line closer than r with every neighbour on one side.
    // If each eighth of a turn holds a neighbour further than √2 r, there is none.
    const far = 2 * r * r;
    let around = 0;
    let m = 0;
    /** Distance to the nearest neighbour, squared. */
    let nearest = Infinity;
    for (let k = 0; k < near.n; k++) {
      const j = near.index[k];
      if (label !== 0 && group && group[j] !== label) continue;
      const ex = P[j * 3] - P[i * 3];
      const ey = P[j * 3 + 1] - P[i * 3 + 1];
      const ez = P[j * 3 + 2] - P[i * 3 + 2];
      const a = ex * tx + ey * ty + ez * tz;
      const b = ex * bx + ey * by + ez * bz;
      qa[m] = a;
      qb[m] = b;
      m++;
      const d2 = a * a + b * b;
      if (j !== i && d2 < nearest) nearest = d2;
      if (d2 >= far) {
        const octant = (a >= 0 ? 0 : 4) | (b >= 0 ? 0 : 2) | (Math.abs(a) >= Math.abs(b) ? 0 : 1);
        around |= 1 << octant;
      }
    }
    // Too few neighbours say nothing about where the surface ends. (A labelled surface is
    // cut all the same: it is often a sliver, and what lies around it is known to be else.)
    if (m < (label === 0 ? 6 : 3) || around === 255) return;

    // The convex outline of the neighbours, counter-clockwise (monotone chain).
    for (let k = 0; k < m; k++) order[k] = k;
    const sorted = order.subarray(0, m).sort((p, q) => qa[p] - qa[q] || qb[p] - qb[q]);
    let h = 0;
    for (let k = 0; k < m; k++) {
      const c = sorted[k];
      while (h >= 2 && turn(qa, qb, hull[h - 2], hull[h - 1], c) <= 0) h--;
      hull[h++] = c;
    }
    const lower = h + 1;
    for (let k = m - 2; k >= 0; k--) {
      const c = sorted[k];
      while (h >= lower && turn(qa, qb, hull[h - 2], hull[h - 1], c) <= 0) h--;
      hull[h++] = c;
    }
    h--; // The last point repeats the first.
    if (h < 3) return;

    // The spacing of the surfels here, from the area inside the outline: surfels on the
    // outline stand for half as much of it as those inside.
    let area = 0;
    for (let k = 0; k < h; k++) {
      const p = hull[k];
      const q = hull[(k + 1) % h];
      area += qa[p] * qb[q] - qa[q] * qb[p];
    }
    area *= 0.5;
    const spacing = Math.sqrt(area / Math.max(1, m - h / 2 - 1));
    const beyond = margin * spacing;

    // Every side of the outline that passes through the disk could cut it. One or two are
    // kept: those that together cut the most off (at a corner the two edges, not the short
    // side that joins them). What a side cuts off is counted on points spread over the disk.
    let sides = 0;
    for (let k = 0; k < h && sides < SIDES; k++) {
      const p = hull[k];
      const q = hull[(k + 1) % h];
      const ea = qa[q] - qa[p];
      const eb = qb[q] - qb[p];
      const length = Math.hypot(ea, eb);
      if (length < 1e-9) continue;
      const ua = eb / length;
      const ub = -ea / length;
      const d = Math.max(0, qa[p] * ua + qb[p] * ub) + beyond;
      if (d >= r) continue;
      let low = 0;
      let high = 0;
      for (let t = 0; t < 32; t++) {
        if (SPREAD[t * 2] * ua + SPREAD[t * 2 + 1] * ub > d / r) low |= 1 << t;
        if (SPREAD[t * 2 + 64] * ua + SPREAD[t * 2 + 65] * ub > d / r) high |= 1 << t;
      }
      sideA[sides] = ua;
      sideB[sides] = ub;
      sideD[sides] = d;
      sideLow[sides] = low;
      sideHigh[sides] = high;
      sides++;
    }
    if (sides === 0) return;
    let one = 0;
    let two = -1;
    let most = -1;
    for (let k = 0; k < sides; k++) {
      const cut = bits(sideLow[k]) + bits(sideHigh[k]);
      // Of equals, the nearer side.
      if (cut > most || (cut === most && sideD[k] < sideD[one])) {
        most = cut;
        one = k;
      }
    }
    if (second) {
      let both = most;
      for (let k = 0; k < sides; k++) {
        for (let l = k + 1; l < sides; l++) {
          const cut = bits(sideLow[k] | sideLow[l]) + bits(sideHigh[k] | sideHigh[l]);
          if (cut > both) {
            both = cut;
            one = sideD[k] <= sideD[l] ? k : l;
            two = sideD[k] <= sideD[l] ? l : k;
          }
        }
      }
    }
    let d1 = sideD[one];
    let d2 = two < 0 ? Infinity : sideD[two];
    // A strip sampled by a single row of surfels: the row tells its direction, not its
    // width. It is taken to be about as wide as its surfels are apart.
    const width = 0.8 * Math.sqrt(nearest);
    if (two >= 0 && sideA[one] * sideA[two] + sideB[one] * sideB[two] < -0.5 && d1 + d2 < width) {
      const widen = 0.5 * (width - d1 - d2);
      d1 += widen;
      d2 += widen;
    }
    if (d1 < r) write(out, i, sideA[one], sideB[one], d1);
    if (second && two >= 0 && d2 < r) write(second, i, sideA[two], sideB[two], d2);

    function write(to: Float32Array, at: number, ua: number, ub: number, d: number): void {
      to[at * 4] = ua * tx + ub * bx;
      to[at * 4 + 1] = ua * ty + ub * by;
      to[at * 4 + 2] = ua * tz + ub * bz;
      to[at * 4 + 3] = d;
    }
  });
  return out;
}

/** Positive where the way from p over q to c turns left. */
function turn(a: Float64Array, b: Float64Array, p: number, q: number, c: number): number {
  return (a[q] - a[p]) * (b[c] - b[p]) - (b[q] - b[p]) * (a[c] - a[p]);
}

/**
 * Rims as eight signed bytes per surfel, for the GPU: for the first rim and then the
 * second, the unit vector times 127 and the distance to the rim over the surfel's radius
 * times 127 (127: no rim inside the disk).
 */
export function packRims(
  rims: Float32Array,
  second: Float32Array | null,
  radius: Float32Array,
): Int8Array {
  const n = radius.length;
  const out = new Int8Array(n * 8);
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 2; k++) {
      const from = k === 0 ? rims : second;
      const at = i * 8 + k * 4;
      const share = from ? from[i * 4 + 3] / radius[i] : 1;
      if (from && share < 1) {
        out[at] = Math.round(from[i * 4] * 127);
        out[at + 1] = Math.round(from[i * 4 + 1] * 127);
        out[at + 2] = Math.round(from[i * 4 + 2] * 127);
        out[at + 3] = Math.round(Math.max(0, share) * 127);
      } else {
        out[at + 3] = 127;
      }
    }
  }
  return out;
}
