/**
 * Finding what lies on a surface.
 *
 * A point of a surface is covered when something is right in front of it (a rug on the
 * floor, a picture on the wall) or when it is inside something solid (the floor under a
 * chest, whose bottom lies in the floor's plane). Covered surfaces neither receive light nor
 * send it until what covers them is moved.
 *
 * "Inside something solid" is told from the backs of surfaces: looking out of a solid, in
 * whatever direction, the first thing met is the back of its skin. One back is not enough:
 * the floor under a table whose underside the scan never saw looks up at the back of the
 * table top, and is not covered. So several directions must agree.
 */
import type { DiskBvh } from '../trace/bvh.ts';

/** How far above the surface the rays start, so that the surface's own disks do not count. */
const START = 0.003;
/** Tilt of the extra rays away from the normal: sixty degrees. */
const TILT_COS = 0.5;
const TILT_SIN = Math.sqrt(1 - TILT_COS * TILT_COS);

/**
 * The disk that covers the point p of a surface facing n, or -1 when the point is open.
 * `reach` is how close a cover has to be to count as lying on the surface, `depth` how far
 * the skin of a solid may be from a point inside it. Positions, normals and the hierarchy
 * are in the same frame.
 */
export function coveringDisk(
  bvh: DiskBvh,
  px: number,
  py: number,
  pz: number,
  nx: number,
  ny: number,
  nz: number,
  reach = 0.05,
  depth = 2,
): number {
  const was = bvh.frontOnly;
  bvh.frontOnly = false;
  const ox = px + nx * START;
  const oy = py + ny * START;
  const oz = pz + nz * START;
  let cover = -1;
  if (bvh.closest(ox, oy, oz, nx, ny, nz, 0, depth)) {
    const first = bvh.prim;
    if (bvh.t < reach) {
      cover = first;
    } else if (!bvh.front) {
      // The back of something further off: inside a solid only if that is what the point
      // sees to the sides as well.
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
      let backs = 0;
      for (let k = 0; k < 4; k++) {
        const c = k === 0 ? 1 : k === 2 ? -1 : 0;
        const s = k === 1 ? 1 : k === 3 ? -1 : 0;
        const dx = nx * TILT_COS + (tx * c + bx * s) * TILT_SIN;
        const dy = ny * TILT_COS + (ty * c + by * s) * TILT_SIN;
        const dz = nz * TILT_COS + (tz * c + bz * s) * TILT_SIN;
        if (bvh.closest(ox, oy, oz, dx, dy, dz, 0, depth) && !bvh.front) backs++;
      }
      if (backs === 4) cover = first;
    }
  }
  bvh.frontOnly = was;
  return cover;
}
