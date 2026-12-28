/**
 * How much surface each surfel stands for.
 *
 * Surfels overlap, by an amount that differs from scan to scan and from place to place, so
 * a surfel's own disk says little about the area it represents. The local density does:
 * count the surfels of the same surface within a distance R, and each of them stands for
 * π R² divided by that count.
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
  const reach = opts.reach ?? 3;
  const cap = opts.cap ?? 1.5;
  if (count === 0) return out;
  let rMean = 0;
  for (let i = first; i < first + count; i++) rMean += s.radius[i];
  rMean /= count;
  const cell = Math.max(1e-4, reach * rMean);
  const inv = 1 / cell;
  const P = s.position;
  const N = s.normal;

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
            // The same surface: facing the same way, and close to this surfel's plane.
            if (N[j * 3] * nx + N[j * 3 + 1] * ny + N[j * 3 + 2] * nz < 0.7) continue;
            const off = ex * nx + ey * ny + ez * nz;
            if (off * off > 0.09 * R2) continue;
            // Guard against two cells sharing a hash slot being visited twice.
            if (
              Math.floor(P[j * 3] * inv) !== cx + dx ||
              Math.floor(P[j * 3 + 1] * inv) !== cy + dy ||
              Math.floor(P[j * 3 + 2] * inv) !== cz + dz
            )
              continue;
            n++;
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
    const along = (sx * nx + sy * ny + sz * nz) / n;
    const ox = sx / n - along * nx;
    const oy = sy / n - along * ny;
    const oz = sz / n - along * nz;
    const shift = Math.sqrt(Math.max(0, (ox * ox + oy * oy + oz * oz) / R2 - 1 / (2 * n)));
    out[i] = Math.min((shareOnSurface(shift) * Math.PI * R2) / n, cap * s.radius[i] * s.radius[i]);
  }
  return out;
}

/**
 * A unit disk cut by a straight edge at distance h from its centre keeps the share
 * 1 − (acos h − h √(1 − h²)) / π of its area, and the centre of what is kept lies
 * (2/3) (1 − h²)^1.5 / area from the disk's centre. This table turns that shift back into
 * the share, in steps of 1/64 of the shift.
 */
const SHARE = (() => {
  const steps = 64;
  const table = new Float32Array(steps + 1);
  let h = 1;
  for (let k = 0; k <= steps; k++) {
    const want = k / steps;
    // The shift grows as h falls from 1 (whole disk) to -1 (nothing left): walk h down.
    for (; h > -1; h -= 1e-4) {
      const area = Math.PI - (Math.acos(h) - h * Math.sqrt(1 - h * h));
      if ((2 / 3) * (1 - h * h) ** 1.5 >= want * area) break;
    }
    table[k] = Math.max(0.05, 1 - (Math.acos(h) - h * Math.sqrt(1 - h * h)) / Math.PI);
  }
  return table;
})();

function shareOnSurface(shift: number): number {
  const x = Math.min(1, shift) * (SHARE.length - 1);
  const k = Math.min(SHARE.length - 2, Math.floor(x));
  return SHARE[k] + (SHARE[k + 1] - SHARE[k]) * (x - k);
}
