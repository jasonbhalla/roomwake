/**
 * Form factors: how much of the light leaving one patch arrives at another.
 *
 * For a receiving patch i and a sending patch j,
 *
 *   F(i, j) = A_j · cos θ_i · cos θ_j / (π r² + A_j) · V(i, j)
 *
 * where r is the distance between the patch centres, the angles are measured from the two
 * normals to the line between them, A_j is the sender's area and V is 1 when the centres see
 * each other, else 0. The A_j in the denominator keeps the value finite for patches that
 * almost touch (the disk-to-point form of the formula). The irradiance at patch i is then
 * the sum over j of F(i, j) times the radiosity of j.
 */
import { buildDiskBvh, DiskBvh } from '../trace/bvh.ts';

export interface WorldPatches {
  count: number;
  /** World-space centres and normals, xyz per patch. */
  position: Float32Array;
  normal: Float32Array;
  area: Float32Array;
}

/** Disks that block light: a thinned-out copy of the room's surfels, in world space. */
export interface Occluders {
  count: number;
  position: Float32Array;
  normal: Float32Array;
  radius: Float32Array;
}

/** How far visibility rays start and end above the surfaces, in metres. */
const LIFT = 0.025;
/** Pairs exchanging less than this are treated as not seeing each other. */
const NEGLIGIBLE = 2e-7;

export function buildOccluderBvh(o: Occluders): DiskBvh {
  return new DiskBvh(buildDiskBvh(o.position, o.normal, o.radius, o.count));
}

/** F(i, j) without visibility; 0 when the patches face away from each other. */
export function unoccludedFactor(p: WorldPatches, i: number, j: number): number {
  const P = p.position;
  const N = p.normal;
  const dx = P[j * 3] - P[i * 3];
  const dy = P[j * 3 + 1] - P[i * 3 + 1];
  const dz = P[j * 3 + 2] - P[i * 3 + 2];
  const ci = N[i * 3] * dx + N[i * 3 + 1] * dy + N[i * 3 + 2] * dz;
  if (ci <= 0) return 0;
  const cj = -(N[j * 3] * dx + N[j * 3 + 1] * dy + N[j * 3 + 2] * dz);
  if (cj <= 0) return 0;
  const r2 = dx * dx + dy * dy + dz * dz;
  return (p.area[j] * ci * cj) / (r2 * (Math.PI * r2 + p.area[j]));
}

/** Whether the centres of patches i and j see each other. */
export function visible(p: WorldPatches, bvh: DiskBvh, i: number, j: number): boolean {
  const P = p.position;
  const N = p.normal;
  const ox = P[i * 3] + N[i * 3] * LIFT;
  const oy = P[i * 3 + 1] + N[i * 3 + 1] * LIFT;
  const oz = P[i * 3 + 2] + N[i * 3 + 2] * LIFT;
  let dx = P[j * 3] + N[j * 3] * LIFT - ox;
  let dy = P[j * 3 + 1] + N[j * 3 + 1] * LIFT - oy;
  let dz = P[j * 3 + 2] + N[j * 3 + 2] * LIFT - oz;
  const d = Math.hypot(dx, dy, dz);
  if (d < 1e-6) return true;
  dx /= d;
  dy /= d;
  dz /= d;
  return !bvh.occluded(ox, oy, oz, dx, dy, dz, 0, d);
}

/** Row i of the matrix: what patch i receives from every patch, into out[0..count). */
export function formFactorRow(p: WorldPatches, bvh: DiskBvh, i: number, out: Float32Array): void {
  for (let j = 0; j < p.count; j++) {
    let f = 0;
    if (j !== i) {
      f = unoccludedFactor(p, i, j);
      if (f < NEGLIGIBLE || !visible(p, bvh, i, j)) f = 0;
    }
    out[j] = f;
  }
}

/** Column j of the matrix: what every patch receives from patch j, into out[0..count). */
export function formFactorColumn(
  p: WorldPatches,
  bvh: DiskBvh,
  j: number,
  out: Float32Array,
): void {
  for (let i = 0; i < p.count; i++) {
    let f = 0;
    if (j !== i) {
      f = unoccludedFactor(p, i, j);
      if (f < NEGLIGIBLE || !visible(p, bvh, i, j)) f = 0;
    }
    out[i] = f;
  }
}

/**
 * Applies object poses (rows of 3x4 matrices, 16 floats per object as the renderer keeps
 * them) to points and directions given in object frames.
 */
export function toWorld(
  poses: Float32Array,
  object: Uint16Array,
  localPosition: Float32Array,
  localNormal: Float32Array,
  count: number,
): { position: Float32Array; normal: Float32Array } {
  const position = new Float32Array(count * 3);
  const normal = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const m = object[i] * 16;
    const x = localPosition[i * 3];
    const y = localPosition[i * 3 + 1];
    const z = localPosition[i * 3 + 2];
    position[i * 3] = poses[m] * x + poses[m + 1] * y + poses[m + 2] * z + poses[m + 3];
    position[i * 3 + 1] = poses[m + 4] * x + poses[m + 5] * y + poses[m + 6] * z + poses[m + 7];
    position[i * 3 + 2] = poses[m + 8] * x + poses[m + 9] * y + poses[m + 10] * z + poses[m + 11];
    const nx = localNormal[i * 3];
    const ny = localNormal[i * 3 + 1];
    const nz = localNormal[i * 3 + 2];
    normal[i * 3] = poses[m] * nx + poses[m + 1] * ny + poses[m + 2] * nz;
    normal[i * 3 + 1] = poses[m + 4] * nx + poses[m + 5] * ny + poses[m + 6] * nz;
    normal[i * 3 + 2] = poses[m + 8] * nx + poses[m + 9] * ny + poses[m + 10] * nz;
  }
  return { position, normal };
}
