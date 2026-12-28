/**
 * Which surfels lie next to which, whatever surface they are on.
 *
 * Two surfels are neighbours when their centres are closer than `reach` times the radius
 * of the larger of the two. The larger one decides, so that the list is the same from both
 * sides and a finely sampled thing still finds the coarse surface it stands on.
 *
 * The default reach is for surfels whose radius is 1.3 times their spacing, as in the test
 * rooms: on an evenly covered surface the nearest neighbours of a point lie between one
 * and two spacings away, and 1.7 radii are 2.2 spacings.
 */
import type { Surfels } from '../scan/room.ts';

export interface Near {
  /** Neighbours of surfel i are `to[start[i]]` up to `to[start[i + 1]]`, i not included. */
  start: Uint32Array;
  to: Uint32Array;
}

export function nearSurfels(s: Surfels, reach = 1.7): Near {
  const n = s.count;
  const P = s.position;
  const R = s.radius;
  // A few huge surfels must not set the size of the grid for all: cap at the 99th percentile.
  const sorted = Float32Array.from(R.subarray(0, n)).sort();
  const cap = n > 0 ? sorted[Math.min(n - 1, Math.floor(n * 0.99))] : 1;
  const cell = Math.max(1e-4, reach * cap);
  const inv = 1 / cell;

  const keyOf = (x: number, y: number, z: number) =>
    (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) >>> 0;
  const size = 1 << Math.max(4, Math.ceil(Math.log2(Math.max(1, n) * 2)));
  const mask = size - 1;
  const first = new Uint32Array(size + 1);
  const slot = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    const h =
      keyOf(
        Math.floor(P[i * 3] * inv),
        Math.floor(P[i * 3 + 1] * inv),
        Math.floor(P[i * 3 + 2] * inv),
      ) & mask;
    slot[i] = h;
    first[h + 1]++;
  }
  for (let h = 0; h < size; h++) first[h + 1] += first[h];
  const fill = first.slice(0, size);
  const items = new Uint32Array(n);
  for (let i = 0; i < n; i++) items[fill[slot[i]]++] = i;

  const start = new Uint32Array(n + 1);
  let to = new Uint32Array(0);
  // Two rounds: count, then fill.
  for (let round = 0; round < 2; round++) {
    let at = 0;
    for (let i = 0; i < n; i++) {
      const px = P[i * 3];
      const py = P[i * 3 + 1];
      const pz = P[i * 3 + 2];
      const ri = Math.min(R[i], cap);
      const cx = Math.floor(px * inv);
      const cy = Math.floor(py * inv);
      const cz = Math.floor(pz * inv);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          for (let dz = -1; dz <= 1; dz++) {
            const h = keyOf(cx + dx, cy + dy, cz + dz) & mask;
            for (let k = first[h]; k < first[h + 1]; k++) {
              const j = items[k];
              if (j === i) continue;
              const x = P[j * 3] - px;
              const y = P[j * 3 + 1] - py;
              const z = P[j * 3 + 2] - pz;
              const limit = reach * Math.max(ri, Math.min(R[j], cap));
              // Cells that share a hash are visited more than once only if they are also
              // neighbours, which the distance rules out: a surfel is in one cell.
              if (x * x + y * y + z * z >= limit * limit) continue;
              if (
                Math.floor(P[j * 3] * inv) !== cx + dx ||
                Math.floor(P[j * 3 + 1] * inv) !== cy + dy ||
                Math.floor(P[j * 3 + 2] * inv) !== cz + dz
              )
                continue;
              if (round === 1) to[at] = j;
              at++;
            }
          }
        }
      }
      if (round === 0) start[i + 1] = at;
    }
    if (round === 0) to = new Uint32Array(at);
  }
  return { start, to };
}
