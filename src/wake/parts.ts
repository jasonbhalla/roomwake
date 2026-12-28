/**
 * A scan cut into parts: pieces of surface that belong to one solid thing.
 *
 * A scan says where surfaces are, not where one thing ends and the next begins. Geometry
 * says a good deal of it, though. Follow a surface from surfel to surfel: where it runs on
 * smoothly, or bends away from itself as around the edge of a box, it is still the same
 * solid. Where it bends towards itself, as where a mug meets the table, two things may be
 * touching. Solid things are mostly convex, and they meet their neighbours in creases that
 * are not (the observation behind locally convex connected patches: Stein et al., "Object
 * Partitioning using Local Convexity", CVPR 2014).
 *
 * Every pair of neighbouring surfels is one of:
 *
 *   SAME      one smooth surface of one colour;
 *   PAINT     one smooth surface, two colours (a pattern, or two things that lie flush);
 *   EDGE      an outward edge: the surface around each lies wholly behind the other's plane;
 *   CREASE    an inward edge: in front of each other's planes, and both next to the line
 *             in which the planes meet, so the two surfaces touch there;
 *   TOUCHING  face on face: opposite normals in one plane;
 *   BACK      back to back: opposite normals, each behind the other (a thin plate);
 *   STEP      a ledge: parallel, one in front of the other by less than a radius;
 *   APART     near each other and nothing more: behind each other's planes as at an
 *             outward edge, but not next to the line where an edge would be, or to one
 *             side of each other along it;
 *   FACING    in front of each other's planes without meeting: two surfaces that look at
 *             each other across a gap, such as a lampshade and the wall behind it.
 *
 * For EDGE, comparing the two surfels alone is not enough. The floor under a table leg and
 * the lowest surfel of the leg's side look like the bottom edge of a box: each lies behind
 * the other's plane, or in it. What tells them apart is where the surfaces go from there:
 * the side of a box runs down from its top, away behind the top's plane, while the leg runs
 * up from the floor, in front of the floor's plane. So the test is made with each surfel's
 * piece of surface, its neighbours of the same smooth surface, not with its centre.
 *
 * Parts are the groups of surfels that SAME and EDGE pairs hold together (`findParts`). The
 * other kinds are contacts between parts, which `objects.ts` weighs.
 */
import type { Surfels } from '../scan/room.ts';
import type { Near } from './near.ts';

export const SAME = 1;
export const PAINT = 2;
export const EDGE = 3;
export const CREASE = 4;
export const TOUCHING = 5;
export const BACK = 6;
export const STEP = 7;
export const APART = 8;
export const FACING = 9;
export const KINDS = 10;
/** Used while classifying only: a smooth pair with a crease between the two. */
const GROOVE = 10;

export interface PartOptions {
  /** Normals closer than this, in degrees, are one smooth surface. */
  smooth?: number;
  /** How far off a plane still counts as on it, as a share of the surfel spacing. */
  flat?: number;
  /** The same in metres, added to it: the noise of the positions. */
  noise?: number;
  /**
   * Two neighbours have different colours when a channel differs by more than this share,
   * both in the surface colour and in the colour as captured. The first alone is noisy;
   * the second alone would take the edge of a shadow for the edge of a thing.
   */
  colour?: number;
}

export interface Parts {
  /** Part of every surfel. */
  part: Uint32Array;
  count: number;
  /** Surfels per part. */
  size: Uint32Array;
}

/** A surfel stands for a square of this side, as a share of its radius. */
const SPACING = 1 / 1.3;

/** The kind of every pair of neighbours, in the order of `near.to`. */
export function classifyPairs(s: Surfels, near: Near, opts: PartOptions = {}): Uint8Array {
  const n = s.count;
  const P = s.position;
  const N = s.normal;
  const R = s.radius;
  const flat = opts.flat ?? 0.25;
  const noise = opts.noise ?? 0.0005;
  const smooth = Math.cos(((opts.smooth ?? 20) * Math.PI) / 180);
  const limit = opts.colour ?? 0.2;
  let mean = 0;
  for (let i = 0; i < n * 3; i++) mean += s.color[i];
  mean /= n * 3 || 1;
  const differs = (A: Float32Array, i: number, j: number, floor: number) => {
    for (let c = 0; c < 3; c++) {
      const u = A[i * 3 + c];
      const v = A[j * 3 + c];
      if (Math.abs(u - v) > limit * ((u > v ? u : v) + floor)) return true;
    }
    return false;
  };

  const kind = new Uint8Array(near.to.length);
  // First what the two surfels alone can tell.
  for (let i = 0; i < n; i++) {
    for (let k = near.start[i]; k < near.start[i + 1]; k++) {
      const j = near.to[k];
      const dx = P[j * 3] - P[i * 3];
      const dy = P[j * 3 + 1] - P[i * 3 + 1];
      const dz = P[j * 3 + 2] - P[i * 3 + 2];
      const cos = N[i * 3] * N[j * 3] + N[i * 3 + 1] * N[j * 3 + 1] + N[i * 3 + 2] * N[j * 3 + 2];
      // How far j lies in front of the plane of i, and i in front of the plane of j.
      const a = N[i * 3] * dx + N[i * 3 + 1] * dy + N[i * 3 + 2] * dz;
      const b = -(N[j * 3] * dx + N[j * 3 + 1] * dy + N[j * 3 + 2] * dz);
      const tol = flat * Math.min(R[i], R[j]) * SPACING + noise;
      if (cos > smooth) {
        // On a curved surface the two lie off each other's plane by about d · sin(angle / 2).
        const d = Math.hypot(dx, dy, dz);
        const bend = d * Math.sqrt(Math.max(0, (1 - cos) / 2)) * 1.5;
        if ((Math.abs(a) <= tol + bend && Math.abs(b) <= tol + bend) || (a <= tol && b <= tol)) {
          kind[k] =
            differs(s.albedo, i, j, 0.03) && differs(s.color, i, j, 0.05 * mean) ? PAINT : SAME;
        } else {
          kind[k] = Math.max(Math.abs(a), Math.abs(b)) <= Math.max(R[i], R[j]) ? STEP : APART;
        }
      } else if (cos < -0.5) {
        if (Math.abs(a) <= tol && Math.abs(b) <= tol) kind[k] = TOUCHING;
        else if (a <= tol && b <= tol) kind[k] = BACK;
        else if (a >= -tol && b >= -tol) {
          const gap = Math.min(R[i], R[j]);
          kind[k] = a <= gap && b <= gap ? CREASE : FACING;
        } else kind[k] = Math.max(Math.abs(a), Math.abs(b)) <= Math.max(R[i], R[j]) ? STEP : APART;
      }
    }
  }
  // Then edges and creases, by the piece of surface around each of the two.
  // Pairs still at 0 are the ones whose normals neither agree nor oppose.
  const turned = new Uint8Array(kind.length);
  for (let k = 0; k < kind.length; k++) if (kind[k] === 0) turned[k] = 1;
  edges();
  // A groove between two things that lie flush (two blocks with rounded edges, side by
  // side) leaves their faces in one plane: smooth, by the two surfels alone. But between
  // them lies a surfel that is creased against one of them. Such pairs are no longer one
  // surface, and with them gone the edges are judged again.
  let grooves = 0;
  for (let i = 0; i < n; i++) {
    for (let k = near.start[i]; k < near.start[i + 1]; k++) {
      if (kind[k] !== SAME && kind[k] !== PAINT) continue;
      const j = near.to[k];
      if (j < i || !(creaseBetween(i, j) || creaseBetween(j, i))) continue;
      kind[k] = GROOVE;
      mirror(i, j, k);
      grooves++;
    }
  }
  if (grooves > 0) edges();
  for (let k = 0; k < kind.length; k++) if (kind[k] === GROOVE) kind[k] = CREASE;
  return kind;

  function edges(): void {
    for (let i = 0; i < n; i++) {
      for (let k = near.start[i]; k < near.start[i + 1]; k++) {
        if (!turned[k]) continue;
        const j = near.to[k];
        if (j < i) continue;
        const tol = flat * Math.min(R[i], R[j]) * SPACING + noise;
        if (!behind(i, j, tol) || !behind(j, i, tol)) kind[k] = atEdge(i, j) ? CREASE : FACING;
        else if (atEdge(i, j) && across(i, j) && across(j, i)) kind[k] = EDGE;
        else kind[k] = APART;
        mirror(i, j, k);
      }
    }
  }

  /** Gives the pair (j, i) the kind of the pair (i, j), which is entry k. */
  function mirror(i: number, j: number, k: number): void {
    for (let q = near.start[j]; q < near.start[j + 1]; q++) {
      if (near.to[q] === i) {
        kind[q] = kind[k];
        return;
      }
    }
  }

  /**
   * Whether a surfel that is creased against i, and is the rim of the surface of j, lies
   * between i and j: over the middle of the line from one to the other, and near enough
   * for its disk to reach that line.
   */
  function creaseBetween(i: number, j: number): boolean {
    const dx = P[j * 3] - P[i * 3];
    const dy = P[j * 3 + 1] - P[i * 3 + 1];
    const dz = P[j * 3 + 2] - P[i * 3 + 2];
    const d2 = dx * dx + dy * dy + dz * dz;
    for (let k = near.start[i]; k < near.start[i + 1]; k++) {
      if (kind[k] !== CREASE || !turned[k]) continue;
      const m = near.to[k];
      const x = P[m * 3] - P[i * 3];
      const y = P[m * 3 + 1] - P[i * 3 + 1];
      const z = P[m * 3 + 2] - P[i * 3 + 2];
      const t = (x * dx + y * dy + z * dz) / d2;
      if (t < 0.1 || t > 0.9) continue;
      const off = x * x + y * y + z * z - t * t * d2;
      if (off >= R[m] * R[m]) continue;
      // And j is on the far side of it: m is the rim of j's surface, turned towards i. A
      // floor is creased against the lowest surfels of a box as well, but both of two
      // such surfels are above the floor.
      const far =
        (P[j * 3] - P[m * 3]) * N[m * 3] +
        (P[j * 3 + 1] - P[m * 3 + 1]) * N[m * 3 + 1] +
        (P[j * 3 + 2] - P[m * 3 + 2]) * N[m * 3 + 2];
      if (far <= noise) return true;
    }
    return false;
  }

  /**
   * Whether both surfels lie next to the line in which their planes meet: within a radius
   * of it, each by its own radius. The underside of a shelf and a book standing on the
   * shelf pass the other test, but the line their planes meet in is the shelf's thickness
   * away from the book.
   */
  function atEdge(i: number, j: number): boolean {
    const dx = P[j * 3] - P[i * 3];
    const dy = P[j * 3 + 1] - P[i * 3 + 1];
    const dz = P[j * 3 + 2] - P[i * 3 + 2];
    const cos = N[i * 3] * N[j * 3] + N[i * 3 + 1] * N[j * 3 + 1] + N[i * 3 + 2] * N[j * 3 + 2];
    const sin = Math.sqrt(Math.max(1e-6, 1 - cos * cos));
    const a = N[i * 3] * dx + N[i * 3 + 1] * dy + N[i * 3 + 2] * dz;
    const b = -(N[j * 3] * dx + N[j * 3 + 1] * dy + N[j * 3 + 2] * dz);
    // j lies |a| off the plane of i, measured across j's own plane that is |a| / sin.
    return Math.abs(a) <= R[j] * sin && Math.abs(b) <= R[i] * sin;
  }

  /**
   * Whether the surface around surfel j runs past surfel i on both sides, measured along
   * the line in which the two planes meet. Where four faces meet in a point, as the tops
   * and the spines of two books side by side, the faces that only meet corner to corner
   * fail this: each lies wholly to one side of the other.
   */
  function across(i: number, j: number): boolean {
    let ex = N[i * 3 + 1] * N[j * 3 + 2] - N[i * 3 + 2] * N[j * 3 + 1];
    let ey = N[i * 3 + 2] * N[j * 3] - N[i * 3] * N[j * 3 + 2];
    let ez = N[i * 3] * N[j * 3 + 1] - N[i * 3 + 1] * N[j * 3];
    const l = Math.hypot(ex, ey, ez) || 1;
    ex /= l;
    ey /= l;
    ez /= l;
    const at = ex * P[i * 3] + ey * P[i * 3 + 1] + ez * P[i * 3 + 2];
    let lo = ex * P[j * 3] + ey * P[j * 3 + 1] + ez * P[j * 3 + 2];
    let hi = lo;
    for (let k = near.start[j]; k < near.start[j + 1]; k++) {
      if (kind[k] !== SAME && kind[k] !== PAINT) continue;
      const m = near.to[k];
      const t = ex * P[m * 3] + ey * P[m * 3 + 1] + ez * P[m * 3 + 2];
      if (t < lo) lo = t;
      if (t > hi) hi = t;
    }
    // On a tightly curved surface (a rounded edge, a pencil) a surfel has no smooth
    // surface around it to measure against: nothing can be told, and the pair passes.
    return hi - lo < R[j] || (at >= lo && at <= hi);
  }

  /** Whether surfel i and the surface around it lie behind the plane of surfel j. */
  function behind(i: number, j: number, tol: number): boolean {
    const nx = N[j * 3];
    const ny = N[j * 3 + 1];
    const nz = N[j * 3 + 2];
    const off = nx * P[j * 3] + ny * P[j * 3 + 1] + nz * P[j * 3 + 2] + tol;
    if (nx * P[i * 3] + ny * P[i * 3 + 1] + nz * P[i * 3 + 2] > off) return false;
    // Neighbours of the same colour are the same surface, and all of them count. Those of
    // another colour may be the next thing along, standing flush (the spine of a taller
    // book), so a minority of them may stick out.
    let around = 0;
    let out = 0;
    for (let k = near.start[i]; k < near.start[i + 1]; k++) {
      if (kind[k] !== SAME && kind[k] !== PAINT) continue;
      const m = near.to[k];
      around++;
      if (nx * P[m * 3] + ny * P[m * 3 + 1] + nz * P[m * 3 + 2] <= off) continue;
      if (kind[k] === SAME) return false;
      out++;
    }
    return out * 3 <= around;
  }
}

/**
 * Groups the surfels into parts.
 *
 * First into faces: surfels held together by SAME pairs. Then faces into parts, where they
 * meet in an outward edge. That is decided for two faces as a whole, by all the pairs
 * between them: they are joined when more of those pairs are edges than creases. Joining
 * on any single EDGE pair would let one misjudged pair in a hundred thousand make one
 * thing of a desk and the laptop on it.
 */
export function findParts(s: Surfels, near: Near, kind: Uint8Array): Parts {
  const n = s.count;
  const faces = groups(n, (join) => {
    for (let i = 0; i < n; i++) {
      for (let k = near.start[i]; k < near.start[i + 1]; k++) {
        if (near.to[k] > i && kind[k] === SAME) join(i, near.to[k]);
      }
    }
  });
  // Edge and crease pairs between every two faces that have any.
  const tally = new Map<number, [number, number]>();
  const F = faces.count;
  for (let i = 0; i < n; i++) {
    for (let k = near.start[i]; k < near.start[i + 1]; k++) {
      const j = near.to[k];
      if (j <= i || (kind[k] !== EDGE && kind[k] !== CREASE && kind[k] !== FACING)) continue;
      const a = faces.of[i];
      const b = faces.of[j];
      if (a === b) continue;
      const key = a < b ? a * F + b : b * F + a;
      let t = tally.get(key);
      if (!t) tally.set(key, (t = [0, 0]));
      t[kind[k] === EDGE ? 0 : 1]++;
    }
  }
  const parts = groups(F, (join) => {
    for (const [key, [edges, creases]] of tally) {
      if (edges > creases) join(Math.floor(key / F), key % F);
    }
  });
  const part = new Uint32Array(n);
  const size = new Uint32Array(parts.count);
  for (let i = 0; i < n; i++) {
    part[i] = parts.of[faces.of[i]];
    size[part[i]]++;
  }
  return { part, count: parts.count, size };
}

/** Union-find: numbers 0 to n − 1 in groups, after `link` has joined the ones it wants. */
function groups(
  n: number,
  link: (join: (a: number, b: number) => void) => void,
): { of: Uint32Array; count: number } {
  const parent = new Uint32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const find = (i: number): number => {
    let r = i;
    while (parent[r] !== r) r = parent[r];
    while (parent[i] !== r) {
      const next = parent[i];
      parent[i] = r;
      i = next;
    }
    return r;
  };
  link((a, b) => {
    const x = find(a);
    const y = find(b);
    if (x !== y) parent[x] = y;
  });
  const of = new Uint32Array(n);
  const index = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    let g = index.get(r);
    if (g === undefined) {
      g = index.size;
      index.set(r, g);
    }
    of[i] = g;
  }
  return { of, count: index.size };
}
