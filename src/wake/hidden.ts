/**
 * Surfels that no camera can have seen.
 *
 * A real scan holds only what was seen. A test room, or a room exported from a 3D model,
 * also holds what was not: the underside of a book and the shelf under it, the floor under
 * a rug, the backs of the books in a bookcase. Such surfels have no colour that means
 * anything, and they make two things that touch look like one, so the wake sets them aside
 * before it looks for objects.
 *
 * A surfel is hidden when it lies face on face with another surface, or when no line of
 * sight from it reaches open room: of rays spread over the hemisphere it faces, none gets
 * `open` metres away without meeting something. Backs of disks count as something, so
 * a surfel inside a solid thing is hidden too.
 */
import type { Surfels } from '../scan/room.ts';
import { buildDiskBvh, DiskBvh } from '../trace/bvh.ts';
import type { Near } from './near.ts';

/** How far above the surface the rays start, so that the surface's own disks do not count. */
const START = 0.003;
/** Lines of sight tried per surfel. */
const RAYS = 48;

export interface HiddenOptions {
  /** A line of sight this long, in metres, reaches open room. */
  open?: number;
  /** Two faces closer than this, in metres, lie on each other. */
  contact?: number;
}

export function hiddenSurfels(s: Surfels, near: Near, opts: HiddenOptions = {}): Uint8Array {
  const n = s.count;
  const P = s.position;
  const N = s.normal;
  const open = opts.open ?? 0.75;
  const contact = opts.contact ?? 0.0015;
  const hidden = new Uint8Array(n);

  // Face on face: a neighbour that looks the other way, in the same plane, over the surfel.
  for (let i = 0; i < n; i++) {
    for (let k = near.start[i]; k < near.start[i + 1]; k++) {
      const j = near.to[k];
      const cos = N[i * 3] * N[j * 3] + N[i * 3 + 1] * N[j * 3 + 1] + N[i * 3 + 2] * N[j * 3 + 2];
      if (cos > -0.7) continue;
      const dx = P[j * 3] - P[i * 3];
      const dy = P[j * 3 + 1] - P[i * 3 + 1];
      const dz = P[j * 3 + 2] - P[i * 3 + 2];
      const a = N[i * 3] * dx + N[i * 3 + 1] * dy + N[i * 3 + 2] * dz;
      if (Math.abs(a) > contact) continue;
      // The other one's disk lies over this one's middle.
      const r = s.radius[j];
      if (dx * dx + dy * dy + dz * dz - a * a < r * r) {
        hidden[i] = 1;
        break;
      }
    }
  }

  // Lines of sight: the normal first, then directions spread evenly over the hemisphere.
  const local = new Float32Array(RAYS * 3);
  for (let k = 0; k < RAYS; k++) {
    const z = k === 0 ? 1 : 1 - (k - 0.5) / (RAYS - 1);
    const r = Math.sqrt(Math.max(0, 1 - z * z));
    const a = k * 2.399963229728653;
    local[k * 3] = r * Math.cos(a);
    local[k * 3 + 1] = r * Math.sin(a);
    local[k * 3 + 2] = z;
  }
  const bvh = new DiskBvh(buildDiskBvh(P, N, s.radius, n));
  bvh.frontOnly = false;
  for (let i = 0; i < n; i++) {
    if (hidden[i]) continue;
    const nx = N[i * 3];
    const ny = N[i * 3 + 1];
    const nz = N[i * 3 + 2];
    let tx: number;
    let ty: number;
    let tz: number;
    if (Math.abs(ny) < 0.9) {
      const l = Math.hypot(nz, nx);
      tx = nz / l;
      ty = 0;
      tz = -nx / l;
    } else {
      const l = Math.hypot(ny, nz);
      tx = 0;
      ty = nz / l;
      tz = -ny / l;
    }
    const bx = ny * tz - nz * ty;
    const by = nz * tx - nx * tz;
    const bz = nx * ty - ny * tx;
    const ox = P[i * 3] + nx * START;
    const oy = P[i * 3 + 1] + ny * START;
    const oz = P[i * 3 + 2] + nz * START;
    let seen = false;
    for (let k = 0; k < RAYS && !seen; k++) {
      const u = local[k * 3];
      const v = local[k * 3 + 1];
      const w = local[k * 3 + 2];
      const dx = tx * u + bx * v + nx * w;
      const dy = ty * u + by * v + ny * w;
      const dz = tz * u + bz * v + nz * w;
      seen = !bvh.closest(ox, oy, oz, dx, dy, dz, 0, open);
    }
    if (!seen) hidden[i] = 1;
  }
  return hidden;
}
