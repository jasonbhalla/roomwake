/**
 * Form factors: how much of the light leaving one patch arrives at another.
 *
 * For a receiving point p and a small sending piece q of area A,
 *
 *   f(p, q) = A · cos θ_p · cos θ_q / (π r² + A) · V(p, q)
 *
 * where r is the distance between them, the angles are measured from the two normals to the
 * line between them and V is 1 when they see each other, else 0. The A in the denominator
 * keeps the value finite for pieces that almost touch (the disk-to-point form of the
 * formula). The irradiance at patch i is the sum over j of F(i, j) times the radiosity of j.
 *
 * Three ways of computing F(i, j), by how far apart the patches are for their size:
 *
 * - Far apart: f between the two centres, with the whole area of j. Exact in the limit, and
 *   free of noise, which matters for small bright senders.
 * - A few sizes apart: both patches are represented by four of their surfels
 *   (`PatchSamples`), each sender sample carrying a quarter of the area, and F(i, j) is the
 *   mean over the receiver's samples of the sum over the sender's. Half-hidden senders
 *   count for about half.
 * - Neighbours (and a patch with itself, if it curves inwards): f is no good here. Next to
 *   a crease it grows without bound, the near part of a sender counts for far more than
 *   its centre suggests, and it needs the sender's area, which is poorly known for narrow
 *   things. Instead, rays leave the receiver's surfels in directions drawn in proportion
 *   to the cosine, and F(i, j) is the share of them that land on j first. That needs no
 *   areas and no formula, sees exactly what is hidden, and its noise is small because
 *   neighbours fill a large part of the view.
 */
import { writePoseRows } from '../math/vec.ts';
import { PATCH_SAMPLES } from '../render/shaders.ts';
import type { Room } from '../scan/room.ts';
import { buildDiskBvh, DiskBvh } from '../trace/bvh.ts';
import { coveringDisk } from './cover.ts';

export interface WorldPatches {
  count: number;
  /** World-space centres and normals, xyz per patch. */
  position: Float32Array;
  normal: Float32Array;
  area: Float32Array;
  /** Surfels standing for each patch, in world space. Without them, centres only. */
  samples?: PatchSamples;
  /**
   * The patch of every occluding disk. With it and `samples`, neighbouring patches exchange
   * light by rays; without it, by sixteen of their surfels.
   */
  owner?: Int32Array;
  /**
   * The object of every patch and of every occluding disk. With both (and `samples`), a
   * patch that another object lies on neither gets light nor gives any: the floor under a
   * box, the wall behind a picture.
   */
  object?: Uint16Array;
  occluderObject?: Uint16Array;
  /** Filled in as needed, per sample: 1 open, 2 covered by another object. */
  open?: Uint8Array;
}

/** Slots per patch in `PatchSamples`. */
export const SAMPLES = PATCH_SAMPLES;

/**
 * Up to `SAMPLES` surfels of every patch, spread evenly over its area: positions and
 * normals, xyz, `SAMPLES` slots per patch of which the first `count[p]` are filled.
 */
export interface PatchSamples {
  count: Uint8Array;
  position: Float32Array;
  normal: Float32Array;
}

/** Disks that block light: a thinned-out copy of the room's surfels, in world space. */
export interface Occluders {
  count: number;
  position: Float32Array;
  normal: Float32Array;
  radius: Float32Array;
}

/** Occluders in the frames of their objects, with the object of each. */
export interface ObjectOccluders extends Occluders {
  object: Uint16Array;
  /** The patch each disk's surfel is a member of, when `member` was given. */
  patch?: Int32Array;
}

/**
 * The room's surfels thinned to at most `most` disks that block light: every k-th surfel,
 * enlarged to cover about the same area. `member` names the patch of every surfel.
 */
export function thinOccluders(room: Room, most = 90000, member?: Int32Array): ObjectOccluders {
  const s = room.surfels;
  const stride = Math.max(1, Math.ceil(s.count / most));
  const count = Math.ceil(s.count / stride);
  const occluders: ObjectOccluders = {
    count,
    position: new Float32Array(count * 3),
    normal: new Float32Array(count * 3),
    radius: new Float32Array(count),
    object: new Uint16Array(count),
  };
  if (member) occluders.patch = new Int32Array(count);
  const grow = Math.sqrt(stride) * (stride > 1 ? 0.85 : 1);
  for (let k = 0; k < count; k++) {
    const i = k * stride;
    if (occluders.patch && member) occluders.patch[k] = member[i];
    occluders.position.set(s.position.subarray(i * 3, i * 3 + 3), k * 3);
    occluders.normal.set(s.normal.subarray(i * 3, i * 3 + 3), k * 3);
    occluders.radius[k] = s.radius[i] * grow;
    occluders.object[k] = s.object[i];
  }
  return occluders;
}

/** The poses of a room's objects when it was captured, 16 floats per object. */
export function capturePoses(room: Room): Float32Array {
  const poses = new Float32Array(room.objects.length * 16);
  for (const [i, o] of room.objects.entries()) writePoseRows(poses, i * 16, o.position, o.rotation);
  return poses;
}

/** How far visibility rays start and end above the surfaces, in metres. */
const LIFT = 0.025;
/** Pairs exchanging less than this are treated as not seeing each other. */
const NEGLIGIBLE = 2e-7;

export function buildOccluderBvh(o: Occluders): DiskBvh {
  return new DiskBvh(buildDiskBvh(o.position, o.normal, o.radius, o.count));
}

/** Patches closer than this many times their summed radii are neighbours ... */
const NEAR = 1;
/** ... and those closer than this many times use four samples each. */
const MID = 3.5;
/** Rays cast from a patch to find what its neighbours send it. */
const RAYS = 256;

/** F(i, j) between centres without visibility; 0 when the patches face away from each other. */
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

/**
 * F(i, j) from `kr` samples of the receiver and `ks` of the sender (fewer when a patch has
 * fewer), with a visibility ray for every pair of samples that would exchange light.
 */
function sampledFactor(
  p: WorldPatches,
  s: PatchSamples,
  bvh: DiskBvh,
  i: number,
  j: number,
  kr: number,
  ks: number,
): number {
  const ni = s.count[i];
  const nj = s.count[j];
  if (ni === 0 || nj === 0) return 0;
  const ur = Math.min(kr, ni);
  const us = Math.min(ks, nj);
  const area = p.area[j] / us;
  const tiny = NEGLIGIBLE / us;
  const P = s.position;
  const N = s.normal;
  let sum = 0;
  for (let a = 0; a < ur; a++) {
    const slot = Math.floor(((a + 0.5) * ni) / ur);
    if (!sampleOpen(p, s, bvh, i, slot)) continue;
    const pa = (i * SAMPLES + slot) * 3;
    const px = P[pa];
    const py = P[pa + 1];
    const pz = P[pa + 2];
    const nx = N[pa];
    const ny = N[pa + 1];
    const nz = N[pa + 2];
    for (let b = 0; b < us; b++) {
      const other = Math.floor(((b + 0.5) * nj) / us);
      const qb = (j * SAMPLES + other) * 3;
      if (qb === pa || !sampleOpen(p, s, bvh, j, other)) continue;
      const dx = P[qb] - px;
      const dy = P[qb + 1] - py;
      const dz = P[qb + 2] - pz;
      const ci = nx * dx + ny * dy + nz * dz;
      if (ci <= 0) continue;
      const cj = -(N[qb] * dx + N[qb + 1] * dy + N[qb + 2] * dz);
      if (cj <= 0) continue;
      const r2 = dx * dx + dy * dy + dz * dz;
      const f = (area * ci * cj) / (r2 * (Math.PI * r2 + area));
      if (f < tiny) continue;
      // The ray runs between the two points lifted off their surfaces.
      const ox = px + nx * LIFT;
      const oy = py + ny * LIFT;
      const oz = pz + nz * LIFT;
      let ex = P[qb] + N[qb] * LIFT - ox;
      let ey = P[qb + 1] + N[qb + 1] * LIFT - oy;
      let ez = P[qb + 2] + N[qb + 2] * LIFT - oz;
      const d = Math.hypot(ex, ey, ez);
      if (d > 1e-6) {
        ex /= d;
        ey /= d;
        ez /= d;
        if (bvh.occluded(ox, oy, oz, ex, ey, ez, 0, d)) continue;
      }
      sum += f;
    }
  }
  return sum / ur;
}

/**
 * Whether a sample of patch i can receive and send light: not when it is inside another
 * object or right behind one. Rays start and end `LIFT` above the surfaces, which would be
 * past whatever lies on them.
 */
function sampleOpen(p: WorldPatches, s: PatchSamples, bvh: DiskBvh, i: number, k: number): boolean {
  const { object, occluderObject } = p;
  if (!object || !occluderObject) return true;
  if (!p.open) p.open = new Uint8Array(p.count * SAMPLES);
  const slot = i * SAMPLES + k;
  if (p.open[slot] === 0) {
    const a = slot * 3;
    // Anything within the lift counts as lying on the sample.
    const by = coveringDisk(
      bvh,
      s.position[a],
      s.position[a + 1],
      s.position[a + 2],
      s.normal[a],
      s.normal[a + 1],
      s.normal[a + 2],
      LIFT + 0.01,
    );
    p.open[slot] = by >= 0 && occluderObject[by] !== object[i] ? 2 : 1;
  }
  return p.open[slot] === 1;
}

/** The share of patch i's samples that can receive and send light. */
function openShare(p: WorldPatches, s: PatchSamples, bvh: DiskBvh, i: number): number {
  const n = s.count[i];
  if (n === 0) return 1;
  let open = 0;
  for (let k = 0; k < n; k++) if (sampleOpen(p, s, bvh, i, k)) open++;
  return open / n;
}

/** 0 for patches far apart, 1 for a few sizes apart, 2 for neighbours. */
function tier(p: WorldPatches, i: number, j: number): number {
  const P = p.position;
  const dx = P[j * 3] - P[i * 3];
  const dy = P[j * 3 + 1] - P[i * 3 + 1];
  const dz = P[j * 3 + 2] - P[i * 3 + 2];
  const r2 = dx * dx + dy * dy + dz * dz;
  // Summed radii of the two patches, squared: (√A_i + √A_j)² / π.
  const reach = Math.sqrt(p.area[i]) + Math.sqrt(p.area[j]);
  const reach2 = (reach * reach) / Math.PI;
  return r2 < NEAR * NEAR * reach2 ? 2 : r2 < MID * MID * reach2 ? 1 : 0;
}

/**
 * Casts the rays of patch i and reports the patch each lands on first. The directions are
 * the same every time for a patch (a low-discrepancy pattern, shifted per patch), so that
 * light does not flicker when a row is computed again.
 */
function castRays(
  p: WorldPatches,
  s: PatchSamples,
  owner: Int32Array,
  bvh: DiskBvh,
  i: number,
  visit: (patch: number) => void,
): void {
  const ni = s.count[i];
  if (ni === 0) return;
  // Look at the samples before changing how the hierarchy is read.
  for (let k = 0; k < ni; k++) sampleOpen(p, s, bvh, i, k);
  const open = p.open;
  const P = s.position;
  const N = s.normal;
  const u0 = (i * 0.6180339887498949) % 1;
  const v0 = (i * 0.41421356237309515) % 1;
  // Disks seen from behind are overhanging rims, not surfaces.
  const was = bvh.frontOnly;
  bvh.frontOnly = true;
  for (let k = 0; k < RAYS; k++) {
    if (open && open[i * SAMPLES + (k % ni)] === 2) continue;
    const a = (i * SAMPLES + (k % ni)) * 3;
    const nx = N[a];
    const ny = N[a + 1];
    const nz = N[a + 2];
    // Two unit vectors across the normal.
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
    const u = (u0 + (k + 0.5) * 0.7548776662466927) % 1;
    const v = (v0 + (k + 0.5) * 0.5698402909980532) % 1;
    const sin = Math.sqrt(u);
    const phi = 2 * Math.PI * v;
    const lx = sin * Math.cos(phi);
    const ly = sin * Math.sin(phi);
    const lz = Math.sqrt(1 - u);
    const dx = tx * lx + bx * ly + nx * lz;
    const dy = ty * lx + by * ly + ny * lz;
    const dz = tz * lx + bz * ly + nz * lz;
    const hit = bvh.closest(
      P[a] + nx * LIFT,
      P[a + 1] + ny * LIFT,
      P[a + 2] + nz * LIFT,
      dx,
      dy,
      dz,
      0,
      1e4,
    );
    if (hit) visit(owner[bvh.prim]);
  }
  bvh.frontOnly = was;
}

/** F(i, j) for patches that are not neighbours, or have no rays to cast. */
function formulaFactor(p: WorldPatches, bvh: DiskBvh, i: number, j: number, level: number): number {
  const s = p.samples;
  if (s && level === 2) return sampledFactor(p, s, bvh, i, j, 8, 16);
  if (s && level === 1) return sampledFactor(p, s, bvh, i, j, 4, 4);
  if (i === j) return 0;
  const f = unoccludedFactor(p, i, j);
  if (f < NEGLIGIBLE || !visible(p, bvh, i, j)) return 0;
  return s ? f * openShare(p, s, bvh, i) * openShare(p, s, bvh, j) : f;
}

/** F(i, j): what patch i receives from patch j, per unit of j's radiosity. */
export function formFactor(p: WorldPatches, bvh: DiskBvh, i: number, j: number): number {
  if (p.area[i] === 0) return 0;
  const s = p.samples;
  const level = s ? tier(p, i, j) : 0;
  if (s && p.owner && level === 2) {
    let hits = 0;
    castRays(p, s, p.owner, bvh, i, (patch) => {
      if (patch === j) hits++;
    });
    return hits / RAYS;
  }
  return formulaFactor(p, bvh, i, j, level);
}

let neighbour = new Uint8Array(0);

/** Row i of the matrix: what patch i receives from every patch, into out[0..count). */
export function formFactorRow(p: WorldPatches, bvh: DiskBvh, i: number, out: Float32Array): void {
  const s = p.samples;
  const owner = p.owner;
  if (p.area[i] === 0) {
    out.fill(0, 0, p.count);
    return;
  }
  if (!s || !owner) {
    for (let j = 0; j < p.count; j++) out[j] = formulaFactor(p, bvh, i, j, s ? tier(p, i, j) : 0);
    return;
  }
  if (neighbour.length < p.count) neighbour = new Uint8Array(p.count);
  const near = neighbour;
  for (let j = 0; j < p.count; j++) {
    const level = tier(p, i, j);
    near[j] = level === 2 ? 1 : 0;
    out[j] = level === 2 ? 0 : formulaFactor(p, bvh, i, j, level);
  }
  // One set of rays serves all neighbours; rays that land further away are left to the
  // formulas above.
  castRays(p, s, owner, bvh, i, (patch) => {
    if (near[patch]) out[patch] += 1 / RAYS;
  });
}

/** Column j of the matrix: what every patch receives from patch j, into out[0..count). */
export function formFactorColumn(
  p: WorldPatches,
  bvh: DiskBvh,
  j: number,
  out: Float32Array,
): void {
  formFactorColumns(p, bvh, [j], out);
}

let columnSlot = new Int32Array(0);

/**
 * Several columns at once, one after the other in `out` (count numbers each). A receiver
 * that neighbours several of the senders casts its rays once for all of them, which is what
 * makes this much faster than column by column when the senders are the patches of one
 * object.
 */
export function formFactorColumns(
  p: WorldPatches,
  bvh: DiskBvh,
  columns: ArrayLike<number>,
  out: Float32Array,
): void {
  const n = p.count;
  const s = p.samples;
  const owner = p.owner;
  const m = columns.length;
  if (columnSlot.length < n) columnSlot = new Int32Array(n);
  const slot = columnSlot;
  slot.fill(-1, 0, n);
  for (let c = 0; c < m; c++) slot[columns[c]] = c;
  for (let i = 0; i < n; i++) {
    let rays = false;
    for (let c = 0; c < m; c++) {
      const j = columns[c];
      let f = 0;
      if (p.area[i] > 0) {
        const level = s ? tier(p, i, j) : 0;
        if (s && owner && level === 2) rays = true;
        else f = formulaFactor(p, bvh, i, j, level);
      }
      out[c * n + i] = f;
    }
    if (!rays || !s || !owner) continue;
    castRays(p, s, owner, bvh, i, (patch) => {
      const c = slot[patch];
      // Rays that land on a sender further away are left to the formulas, as in a row.
      if (c >= 0 && tier(p, i, patch) === 2) out[c * n + i] += 1 / RAYS;
    });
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

/** The samples of patches moved from the frames of their objects into the world. */
export function samplesToWorld(
  poses: Float32Array,
  object: Uint16Array,
  samples: PatchSamples,
  count: number,
): PatchSamples {
  const owner = new Uint16Array(count * SAMPLES);
  for (let p = 0; p < count; p++) owner.fill(object[p], p * SAMPLES, (p + 1) * SAMPLES);
  const w = toWorld(poses, owner, samples.position, samples.normal, count * SAMPLES);
  return { count: samples.count, position: w.position, normal: w.normal };
}
