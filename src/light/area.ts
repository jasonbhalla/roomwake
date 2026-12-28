/**
 * How much surface each surfel stands for.
 *
 * Surfels overlap, by an amount that differs from scan to scan and from place to place, so
 * a surfel's own disk says little about the area it represents. The local density does:
 * take the surfels of the same surface within a distance R. Together they stand for the
 * π R² of surface around the surfel, and each for a share of it in proportion to its
 * radius squared: where small and large surfels meet (a finely sampled door in a coarsely
 * sampled wall), the large ones stand for more. With equal radii that is π R² divided by
 * the number of surfels.
 *
 * "The same surface" means facing the same way and lying in the same sheet: the line
 * between two surfels of one smooth surface is square to the mean of their normals, flat
 * or curved, so a rug is told from the floor a centimetre under it.
 *
 * Near the rim of a surface part of that disk of radius R hangs over the edge and holds no
 * surfels. How much is read from where the neighbours lie: in the middle of a surface they
 * are spread evenly around the surfel, at a rim they are all to one side. The distance from
 * the surfel to the centre of its neighbours tells what share of the disk is on the surface.
 */
import type { Surfels } from '../scan/room.ts';

export interface AreaOptions {
  /** Search radius as a multiple of the surfel's radius. */
  reach?: number;
  /** A surfel never stands for more than this many times its radius squared. */
  cap?: number;
  /**
   * How far off the sheet of a surfel another may lie and still count as the same surface,
   * as a share of the search radius. Default 0.08; scans with noisy positions need more.
   */
  sheet?: number;
  /**
   * A label per surfel; only surfels with the same label count as each other's
   * neighbours. For keeping apart what is known to be apart, such as covered surfaces.
   */
  group?: Uint8Array;
}

/**
 * Area per surfel, m². `first` and `count` select a run of surfels that are in one frame
 * (one object); neighbours are looked for only inside the run.
 */
export function surfelAreas(
  s: Surfels,
  first = 0,
  count = s.count,
  opts: AreaOptions = {},
  out: Float32Array = new Float32Array(s.count),
): Float32Array {
  const cap = opts.cap ?? 1.5;
  neighbourhoods(s, first, count, opts.reach ?? 3, opts, (i, _n, shift, R, _x, _y, _z, sizes) => {
    const r2 = s.radius[i] * s.radius[i];
    out[i] = Math.min((lookup(SHARE, shift) * Math.PI * R * R * r2) / sizes, cap * r2);
  });
  return out;
}

/**
 * Where each surfel's disk hangs over the rim of its surface.
 *
 * A disk is wider than the piece of surface it stands for, so at a rim (the edge of a
 * table, the lip of a lampshade) it reaches past the surface by up to its radius. Seen
 * from across the room that is harmless. For light that squeezes past an edge it is not:
 * every opening looks narrower than it is. This finds, for surfels near a rim, the straight
 * line along which the surface ends, so that the overhang can be cut off.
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
  opts: { reach?: number; margin?: number } = {},
  out: Float32Array = new Float32Array(s.count * 4).fill(Infinity),
): Float32Array {
  const reach = opts.reach ?? 3;
  // The rim is put a little further out than estimated, so that chance does not open gaps.
  const margin = opts.margin ?? 0.15;
  neighbourhoods(s, first, count, reach, {}, (i, n, shift, R, ox, oy, oz) => {
    const r = s.radius[i];
    const edge = lookup(EDGE, shift) * R + margin * r;
    const length = Math.hypot(ox, oy, oz);
    if (n < 6 || edge >= r || length === 0) {
      out[i * 4 + 3] = Infinity;
      return;
    }
    // The neighbours' centre lies inward; the rim is the other way.
    out[i * 4] = -ox / length;
    out[i * 4 + 1] = -oy / length;
    out[i * 4 + 2] = -oz / length;
    out[i * 4 + 3] = Math.max(0, edge);
  });
  return out;
}

/**
 * Visits every surfel of the run with what its neighbours of the same surface within
 * `reach` radii say: how many there are (itself included), how far their centre lies from
 * the surfel within the surface as a share of the search radius R (with what chance alone
 * gives taken off), R, and the offset to that centre.
 */
function neighbourhoods(
  s: Surfels,
  first: number,
  count: number,
  reach: number,
  opts: { sheet?: number; group?: Uint8Array },
  visit: (
    i: number,
    n: number,
    shift: number,
    R: number,
    ox: number,
    oy: number,
    oz: number,
    /** Sum of the neighbours' radii squared, the surfel's own included. */
    sizes: number,
  ) => void,
): void {
  if (count === 0) return;
  let rMean = 0;
  for (let i = first; i < first + count; i++) rMean += s.radius[i];
  rMean /= count;
  const cell = Math.max(1e-4, reach * rMean);
  const inv = 1 / cell;
  const P = s.position;
  const N = s.normal;
  const sheet = opts.sheet ?? 0.08;
  const group = opts.group;

  // Hash grid: surfels of the run sorted by cell.
  const keyOf = (x: number, y: number, z: number) =>
    (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) >>> 0;
  const size = 1 << Math.max(4, Math.ceil(Math.log2(count * 2)));
  const mask = size - 1;
  const start = new Int32Array(size + 1);
  const slot = new Int32Array(count);
  for (let k = 0; k < count; k++) {
    const i = first + k;
    const h =
      keyOf(
        Math.floor(P[i * 3] * inv),
        Math.floor(P[i * 3 + 1] * inv),
        Math.floor(P[i * 3 + 2] * inv),
      ) & mask;
    slot[k] = h;
    start[h + 1]++;
  }
  for (let h = 0; h < size; h++) start[h + 1] += start[h];
  const fill = start.slice(0, size);
  const items = new Int32Array(count);
  for (let k = 0; k < count; k++) items[fill[slot[k]]++] = first + k;

  for (let i = first; i < first + count; i++) {
    const R = reach * s.radius[i];
    const R2 = R * R;
    const px = P[i * 3];
    const py = P[i * 3 + 1];
    const pz = P[i * 3 + 2];
    const nx = N[i * 3];
    const ny = N[i * 3 + 1];
    const nz = N[i * 3 + 2];
    const span = Math.ceil(R * inv);
    const cx = Math.floor(px * inv);
    const cy = Math.floor(py * inv);
    const cz = Math.floor(pz * inv);
    let n = 0;
    let sizes = 0;
    let sx = 0;
    let sy = 0;
    let sz = 0;
    for (let dx = -span; dx <= span; dx++) {
      for (let dy = -span; dy <= span; dy++) {
        for (let dz = -span; dz <= span; dz++) {
          const h = keyOf(cx + dx, cy + dy, cz + dz) & mask;
          for (let k = start[h]; k < start[h + 1]; k++) {
            const j = items[k];
            const ex = P[j * 3] - px;
            const ey = P[j * 3 + 1] - py;
            const ez = P[j * 3 + 2] - pz;
            if (ex * ex + ey * ey + ez * ez > R2) continue;
            if (group && group[j] !== group[i]) continue;
            // The same surface: facing the same way, and in the same sheet (the line
            // between the two is square to the mean of their normals).
            if (N[j * 3] * nx + N[j * 3 + 1] * ny + N[j * 3 + 2] * nz < 0.7) continue;
            const off =
              0.5 * (ex * (nx + N[j * 3]) + ey * (ny + N[j * 3 + 1]) + ez * (nz + N[j * 3 + 2]));
            if (off * off > sheet * sheet * R2) continue;
            // Guard against two cells sharing a hash slot being visited twice.
            if (
              Math.floor(P[j * 3] * inv) !== cx + dx ||
              Math.floor(P[j * 3 + 1] * inv) !== cy + dy ||
              Math.floor(P[j * 3 + 2] * inv) !== cz + dz
            )
              continue;
            n++;
            sizes += s.radius[j] * s.radius[j];
            sx += ex;
            sy += ey;
            sz += ez;
          }
        }
      }
    }
    // Distance to the centre of the neighbours, within the surface, as a share of R. Even
    // in the middle of a surface it is not zero, because the neighbours are few: take off
    // what chance alone gives (1 / 2n in the square).
    n = Math.max(1, n);
    sizes = Math.max(sizes, s.radius[i] * s.radius[i]);
    const along = (sx * nx + sy * ny + sz * nz) / n;
    const ox = sx / n - along * nx;
    const oy = sy / n - along * ny;
    const oz = sz / n - along * nz;
    const shift = Math.sqrt(Math.max(0, (ox * ox + oy * oy + oz * oz) / R2 - 1 / (2 * n)));
    visit(i, n, shift, R, ox, oy, oz, sizes);
  }
}

/**
 * A unit disk cut by a straight edge at distance h from its centre keeps the share
 * 1 − (acos h − h √(1 − h²)) / π of its area, and the centre of what is kept lies
 * (2/3) (1 − h²)^1.5 / area from the disk's centre. These tables turn that shift back into
 * the share (SHARE) and into h (EDGE), in steps of 1/64 of the shift.
 */
const STEPS = 64;
const SHARE = new Float32Array(STEPS + 1);
const EDGE = new Float32Array(STEPS + 1);
{
  let h = 1;
  for (let k = 0; k <= STEPS; k++) {
    const want = k / STEPS;
    // The shift grows as h falls from 1 (whole disk) to -1 (nothing left): walk h down.
    for (; h > -1; h -= 1e-4) {
      const area = Math.PI - (Math.acos(h) - h * Math.sqrt(1 - h * h));
      if ((2 / 3) * (1 - h * h) ** 1.5 >= want * area) break;
    }
    SHARE[k] = Math.max(0.05, 1 - (Math.acos(h) - h * Math.sqrt(1 - h * h)) / Math.PI);
    EDGE[k] = h;
  }
}

function lookup(table: Float32Array, shift: number): number {
  const x = Math.min(1, shift) * STEPS;
  const k = Math.min(STEPS - 1, Math.floor(x));
  return table[k] + (table[k + 1] - table[k]) * (x - k);
}
