/**
 * Bounding volume hierarchy for ray casting.
 *
 * `buildBvh` builds a binary tree over any primitives given their bounding boxes, using the
 * binned surface-area heuristic. The tree is stored in flat typed arrays so that it can be
 * shared between threads without copying. `TriangleBvh` and `DiskBvh` add the ray tests for
 * triangles and for surfel disks.
 */

export interface BvhArrays {
  /** min xyz, max xyz per node. */
  bounds: Float32Array;
  /** Inner node: index of the left child (the right child follows it). Leaf: first primitive. */
  left: Int32Array;
  /** 0 for an inner node, else the number of primitives in the leaf. */
  count: Int32Array;
  /** Primitive indices in tree order: leaf `i` holds order[left[i] .. left[i] + count[i]). */
  order: Uint32Array;
}

const BINS = 12;
const LEAF_SIZE = 4;

/** `primBounds` holds min xyz, max xyz for each of `n` primitives. */
export function buildBvh(primBounds: Float32Array, n: number): BvhArrays {
  const maxNodes = Math.max(1, 2 * n);
  const bounds = new Float32Array(maxNodes * 6);
  const left = new Int32Array(maxNodes);
  const count = new Int32Array(maxNodes);
  const order = new Uint32Array(n);
  for (let i = 0; i < n; i++) order[i] = i;
  const centroid = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    centroid[i * 3] = (primBounds[i * 6] + primBounds[i * 6 + 3]) / 2;
    centroid[i * 3 + 1] = (primBounds[i * 6 + 1] + primBounds[i * 6 + 4]) / 2;
    centroid[i * 3 + 2] = (primBounds[i * 6 + 2] + primBounds[i * 6 + 5]) / 2;
  }

  let nodes = 1;
  const binCount = new Int32Array(BINS);
  const binBounds = new Float32Array(BINS * 6);
  const rightArea = new Float32Array(BINS);

  const fitBounds = (node: number, first: number, num: number) => {
    let x0 = Infinity;
    let y0 = Infinity;
    let z0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    let z1 = -Infinity;
    for (let i = first; i < first + num; i++) {
      const p = order[i] * 6;
      if (primBounds[p] < x0) x0 = primBounds[p];
      if (primBounds[p + 1] < y0) y0 = primBounds[p + 1];
      if (primBounds[p + 2] < z0) z0 = primBounds[p + 2];
      if (primBounds[p + 3] > x1) x1 = primBounds[p + 3];
      if (primBounds[p + 4] > y1) y1 = primBounds[p + 4];
      if (primBounds[p + 5] > z1) z1 = primBounds[p + 5];
    }
    const b = node * 6;
    bounds[b] = x0;
    bounds[b + 1] = y0;
    bounds[b + 2] = z0;
    bounds[b + 3] = x1;
    bounds[b + 4] = y1;
    bounds[b + 5] = z1;
  };

  // Iterative build with an explicit stack of (node, first, count).
  const stack: number[] = [0, 0, n];
  fitBounds(0, 0, n);
  while (stack.length) {
    const num = stack.pop()!;
    const first = stack.pop()!;
    const node = stack.pop()!;
    if (num <= LEAF_SIZE) {
      left[node] = first;
      count[node] = num;
      continue;
    }
    // Bounds of the centroids decide the split axis and bin range.
    let c0x = Infinity;
    let c0y = Infinity;
    let c0z = Infinity;
    let c1x = -Infinity;
    let c1y = -Infinity;
    let c1z = -Infinity;
    for (let i = first; i < first + num; i++) {
      const c = order[i] * 3;
      if (centroid[c] < c0x) c0x = centroid[c];
      if (centroid[c + 1] < c0y) c0y = centroid[c + 1];
      if (centroid[c + 2] < c0z) c0z = centroid[c + 2];
      if (centroid[c] > c1x) c1x = centroid[c];
      if (centroid[c + 1] > c1y) c1y = centroid[c + 1];
      if (centroid[c + 2] > c1z) c1z = centroid[c + 2];
    }
    const ex = c1x - c0x;
    const ey = c1y - c0y;
    const ez = c1z - c0z;
    const axis = ex >= ey && ex >= ez ? 0 : ey >= ez ? 1 : 2;
    const lo = axis === 0 ? c0x : axis === 1 ? c0y : c0z;
    const extent = axis === 0 ? ex : axis === 1 ? ey : ez;
    if (extent <= 0) {
      left[node] = first;
      count[node] = num;
      continue;
    }

    binCount.fill(0);
    for (let b = 0; b < BINS; b++) {
      binBounds[b * 6] = binBounds[b * 6 + 1] = binBounds[b * 6 + 2] = Infinity;
      binBounds[b * 6 + 3] = binBounds[b * 6 + 4] = binBounds[b * 6 + 5] = -Infinity;
    }
    const k = (BINS * (1 - 1e-6)) / extent;
    for (let i = first; i < first + num; i++) {
      const prim = order[i];
      const b = Math.floor((centroid[prim * 3 + axis] - lo) * k);
      binCount[b]++;
      const bb = b * 6;
      const p = prim * 6;
      if (primBounds[p] < binBounds[bb]) binBounds[bb] = primBounds[p];
      if (primBounds[p + 1] < binBounds[bb + 1]) binBounds[bb + 1] = primBounds[p + 1];
      if (primBounds[p + 2] < binBounds[bb + 2]) binBounds[bb + 2] = primBounds[p + 2];
      if (primBounds[p + 3] > binBounds[bb + 3]) binBounds[bb + 3] = primBounds[p + 3];
      if (primBounds[p + 4] > binBounds[bb + 4]) binBounds[bb + 4] = primBounds[p + 4];
      if (primBounds[p + 5] > binBounds[bb + 5]) binBounds[bb + 5] = primBounds[p + 5];
    }
    // Sweep from the right to get areas, then from the left to find the cheapest split.
    let x0 = Infinity;
    let y0 = Infinity;
    let z0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    let z1 = -Infinity;
    for (let b = BINS - 1; b > 0; b--) {
      const bb = b * 6;
      x0 = Math.min(x0, binBounds[bb]);
      y0 = Math.min(y0, binBounds[bb + 1]);
      z0 = Math.min(z0, binBounds[bb + 2]);
      x1 = Math.max(x1, binBounds[bb + 3]);
      y1 = Math.max(y1, binBounds[bb + 4]);
      z1 = Math.max(z1, binBounds[bb + 5]);
      const dx = x1 - x0;
      const dy = y1 - y0;
      const dz = z1 - z0;
      rightArea[b] = dx * dy + dy * dz + dz * dx;
    }
    x0 = y0 = z0 = Infinity;
    x1 = y1 = z1 = -Infinity;
    let best = Infinity;
    let bestSplit = -1;
    let leftCount = 0;
    for (let b = 0; b < BINS - 1; b++) {
      const bb = b * 6;
      x0 = Math.min(x0, binBounds[bb]);
      y0 = Math.min(y0, binBounds[bb + 1]);
      z0 = Math.min(z0, binBounds[bb + 2]);
      x1 = Math.max(x1, binBounds[bb + 3]);
      y1 = Math.max(y1, binBounds[bb + 4]);
      z1 = Math.max(z1, binBounds[bb + 5]);
      leftCount += binCount[b];
      if (leftCount === 0 || leftCount === num) continue;
      const dx = x1 - x0;
      const dy = y1 - y0;
      const dz = z1 - z0;
      const cost = (dx * dy + dy * dz + dz * dx) * leftCount + rightArea[b + 1] * (num - leftCount);
      if (cost < best) {
        best = cost;
        bestSplit = b;
      }
    }
    if (bestSplit < 0) {
      left[node] = first;
      count[node] = num;
      continue;
    }
    // Partition primitives around the split.
    let i = first;
    let j = first + num - 1;
    while (i <= j) {
      const b = Math.floor((centroid[order[i] * 3 + axis] - lo) * k);
      if (b <= bestSplit) i++;
      else {
        const tmp = order[i];
        order[i] = order[j];
        order[j] = tmp;
        j--;
      }
    }
    const nLeft = i - first;
    const l = nodes;
    nodes += 2;
    left[node] = l;
    count[node] = 0;
    fitBounds(l, first, nLeft);
    fitBounds(l + 1, i, num - nLeft);
    stack.push(l, first, nLeft, l + 1, i, num - nLeft);
  }

  return {
    bounds: bounds.slice(0, nodes * 6),
    left: left.slice(0, nodes),
    count: count.slice(0, nodes),
    order,
  };
}

/** Everything a `TriangleBvh` needs, as plain arrays that can cross threads. */
export interface TriangleBvhData extends BvhArrays {
  /** Per triangle in tree order: corner 0 (3), edge 0→1 (3), edge 0→2 (3). */
  tris: Float32Array;
}

export function buildTriangleBvh(positions: Float32Array, n: number): TriangleBvhData {
  const pb = new Float32Array(n * 6);
  for (let t = 0; t < n; t++) {
    const i = t * 9;
    for (let a = 0; a < 3; a++) {
      const v0 = positions[i + a];
      const v1 = positions[i + 3 + a];
      const v2 = positions[i + 6 + a];
      pb[t * 6 + a] = Math.min(v0, v1, v2);
      pb[t * 6 + 3 + a] = Math.max(v0, v1, v2);
    }
  }
  const bvh = buildBvh(pb, n);
  const tris = new Float32Array(n * 9);
  for (let k = 0; k < n; k++) {
    const i = bvh.order[k] * 9;
    const o = k * 9;
    tris[o] = positions[i];
    tris[o + 1] = positions[i + 1];
    tris[o + 2] = positions[i + 2];
    tris[o + 3] = positions[i + 3] - positions[i];
    tris[o + 4] = positions[i + 4] - positions[i + 1];
    tris[o + 5] = positions[i + 5] - positions[i + 2];
    tris[o + 6] = positions[i + 6] - positions[i];
    tris[o + 7] = positions[i + 7] - positions[i + 1];
    tris[o + 8] = positions[i + 8] - positions[i + 2];
  }
  return { ...bvh, tris };
}

/**
 * Ray caster over triangles. Results of the last `closest` call are left in `t`, `prim`
 * (the original triangle index), `u` and `v` (barycentric weights of corners 1 and 2).
 */
export class TriangleBvh {
  t = 0;
  prim = -1;
  u = 0;
  v = 0;
  readonly data: TriangleBvhData;
  private readonly stack = new Int32Array(96);

  constructor(data: TriangleBvhData) {
    this.data = data;
  }

  /** Nearest hit with ray parameter in (tMin, tMax). Returns whether anything was hit. */
  closest(
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    tMin: number,
    tMax: number,
  ): boolean {
    const { bounds, left, count, order, tris } = this.data;
    const stack = this.stack;
    const ix = 1 / dx;
    const iy = 1 / dy;
    const iz = 1 / dz;
    let sp = 0;
    stack[sp++] = 0;
    let best = tMax;
    let hit = -1;
    let hu = 0;
    let hv = 0;
    while (sp > 0) {
      const node = stack[--sp];
      const b = node * 6;
      // Slab test.
      let t0 = (bounds[b] - ox) * ix;
      let t1 = (bounds[b + 3] - ox) * ix;
      let near = t0 < t1 ? t0 : t1;
      let far = t0 < t1 ? t1 : t0;
      t0 = (bounds[b + 1] - oy) * iy;
      t1 = (bounds[b + 4] - oy) * iy;
      let a = t0 < t1 ? t0 : t1;
      let c = t0 < t1 ? t1 : t0;
      if (a > near) near = a;
      if (c < far) far = c;
      t0 = (bounds[b + 2] - oz) * iz;
      t1 = (bounds[b + 5] - oz) * iz;
      a = t0 < t1 ? t0 : t1;
      c = t0 < t1 ? t1 : t0;
      if (a > near) near = a;
      if (c < far) far = c;
      if (near > far || far < tMin || near > best) continue;

      const n = count[node];
      if (n === 0) {
        stack[sp++] = left[node];
        stack[sp++] = left[node] + 1;
        continue;
      }
      const first = left[node];
      for (let k = first; k < first + n; k++) {
        const o = k * 9;
        const e1x = tris[o + 3];
        const e1y = tris[o + 4];
        const e1z = tris[o + 5];
        const e2x = tris[o + 6];
        const e2y = tris[o + 7];
        const e2z = tris[o + 8];
        const px = dy * e2z - dz * e2y;
        const py = dz * e2x - dx * e2z;
        const pz = dx * e2y - dy * e2x;
        const det = e1x * px + e1y * py + e1z * pz;
        if (det > -1e-12 && det < 1e-12) continue;
        const inv = 1 / det;
        const sx = ox - tris[o];
        const sy = oy - tris[o + 1];
        const sz = oz - tris[o + 2];
        const u = (sx * px + sy * py + sz * pz) * inv;
        if (u < 0 || u > 1) continue;
        const qx = sy * e1z - sz * e1y;
        const qy = sz * e1x - sx * e1z;
        const qz = sx * e1y - sy * e1x;
        const v = (dx * qx + dy * qy + dz * qz) * inv;
        if (v < 0 || u + v > 1) continue;
        const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
        if (t > tMin && t < best) {
          best = t;
          hit = order[k];
          hu = u;
          hv = v;
        }
      }
    }
    this.t = best;
    this.prim = hit;
    this.u = hu;
    this.v = hv;
    return hit >= 0;
  }

  /** Whether anything blocks the ray between tMin and tMax. */
  occluded(
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    tMin: number,
    tMax: number,
  ): boolean {
    const { bounds, left, count, tris } = this.data;
    const stack = this.stack;
    const ix = 1 / dx;
    const iy = 1 / dy;
    const iz = 1 / dz;
    let sp = 0;
    stack[sp++] = 0;
    while (sp > 0) {
      const node = stack[--sp];
      const b = node * 6;
      let t0 = (bounds[b] - ox) * ix;
      let t1 = (bounds[b + 3] - ox) * ix;
      let near = t0 < t1 ? t0 : t1;
      let far = t0 < t1 ? t1 : t0;
      t0 = (bounds[b + 1] - oy) * iy;
      t1 = (bounds[b + 4] - oy) * iy;
      let a = t0 < t1 ? t0 : t1;
      let c = t0 < t1 ? t1 : t0;
      if (a > near) near = a;
      if (c < far) far = c;
      t0 = (bounds[b + 2] - oz) * iz;
      t1 = (bounds[b + 5] - oz) * iz;
      a = t0 < t1 ? t0 : t1;
      c = t0 < t1 ? t1 : t0;
      if (a > near) near = a;
      if (c < far) far = c;
      if (near > far || far < tMin || near > tMax) continue;

      const n = count[node];
      if (n === 0) {
        stack[sp++] = left[node];
        stack[sp++] = left[node] + 1;
        continue;
      }
      const first = left[node];
      for (let k = first; k < first + n; k++) {
        const o = k * 9;
        const e1x = tris[o + 3];
        const e1y = tris[o + 4];
        const e1z = tris[o + 5];
        const e2x = tris[o + 6];
        const e2y = tris[o + 7];
        const e2z = tris[o + 8];
        const px = dy * e2z - dz * e2y;
        const py = dz * e2x - dx * e2z;
        const pz = dx * e2y - dy * e2x;
        const det = e1x * px + e1y * py + e1z * pz;
        if (det > -1e-12 && det < 1e-12) continue;
        const inv = 1 / det;
        const sx = ox - tris[o];
        const sy = oy - tris[o + 1];
        const sz = oz - tris[o + 2];
        const u = (sx * px + sy * py + sz * pz) * inv;
        if (u < 0 || u > 1) continue;
        const qx = sy * e1z - sz * e1y;
        const qy = sz * e1x - sx * e1z;
        const qz = sx * e1y - sy * e1x;
        const v = (dx * qx + dy * qy + dz * qz) * inv;
        if (v < 0 || u + v > 1) continue;
        const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
        if (t > tMin && t < tMax) return true;
      }
    }
    return false;
  }
}

/** Everything a `DiskBvh` needs, as plain arrays that can cross threads. */
export interface DiskBvhData extends BvhArrays {
  /** Per disk in tree order: centre xyz, normal xyz, radius squared. */
  disks: Float32Array;
  /**
   * Optional, per disk in tree order, twice: a vector in the disk's plane and a distance.
   * The part of the disk where (p − centre) · vector > distance is cut off (see
   * `surfelRims`, which finds up to two such lines per surfel).
   */
  clip?: Float32Array;
}

export const DISK_STRIDE = 7;

/** Builds a hierarchy over oriented disks (surfels). */
export function buildDiskBvh(
  centre: Float32Array,
  normal: Float32Array,
  radius: Float32Array,
  n: number,
  clip?: Float32Array,
  clip2?: Float32Array,
): DiskBvhData {
  const pb = new Float32Array(n * 6);
  for (let i = 0; i < n; i++) {
    const r = radius[i];
    for (let a = 0; a < 3; a++) {
      // A disk reaches r·sqrt(1 - n_a²) along axis a.
      const e = r * Math.sqrt(Math.max(0, 1 - normal[i * 3 + a] * normal[i * 3 + a]));
      pb[i * 6 + a] = centre[i * 3 + a] - e;
      pb[i * 6 + 3 + a] = centre[i * 3 + a] + e;
    }
  }
  const bvh = buildBvh(pb, n);
  const disks = new Float32Array(n * DISK_STRIDE);
  for (let k = 0; k < n; k++) {
    const i = bvh.order[k];
    const o = k * DISK_STRIDE;
    disks[o] = centre[i * 3];
    disks[o + 1] = centre[i * 3 + 1];
    disks[o + 2] = centre[i * 3 + 2];
    disks[o + 3] = normal[i * 3];
    disks[o + 4] = normal[i * 3 + 1];
    disks[o + 5] = normal[i * 3 + 2];
    disks[o + 6] = radius[i] * radius[i];
  }
  if (!clip) return { ...bvh, disks };
  const cut = new Float32Array(n * 8).fill(Infinity);
  for (let k = 0; k < n; k++) {
    const i = bvh.order[k];
    cut.set(clip.subarray(i * 4, i * 4 + 4), k * 8);
    if (clip2) cut.set(clip2.subarray(i * 4, i * 4 + 4), k * 8 + 4);
  }
  return { ...bvh, disks, clip: cut };
}

/**
 * Ray caster over disks, for visibility between points of a surfel cloud. Results of the
 * last `closest` call are left in `t`, `prim` (the original disk index) and `front`
 * (whether the ray met the side the disk's normal points out of).
 */
export class DiskBvh {
  t = 0;
  prim = -1;
  front = false;
  /**
   * When set, rays pass through the backs of disks. Disks are wider than the surface they
   * stand for and stick out past its edges, so a point close to an edge often has the back
   * of a neighbouring face's disk right in front of it. A solid thing that really is in
   * the way shows the ray a front first.
   */
  frontOnly = false;
  readonly data: DiskBvhData;
  private readonly stack = new Int32Array(96);

  constructor(data: DiskBvhData) {
    this.data = data;
  }

  /** Nearest disk met with ray parameter in (tMin, tMax). Returns whether there is one. */
  closest(
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    tMin: number,
    tMax: number,
  ): boolean {
    const { bounds, left, count, disks, order, clip } = this.data;
    const frontOnly = this.frontOnly;
    const stack = this.stack;
    const ix = 1 / dx;
    const iy = 1 / dy;
    const iz = 1 / dz;
    let best = tMax;
    let hit = -1;
    let front = false;
    let sp = 0;
    stack[sp++] = 0;
    while (sp > 0) {
      const node = stack[--sp];
      const b = node * 6;
      let t0 = (bounds[b] - ox) * ix;
      let t1 = (bounds[b + 3] - ox) * ix;
      let near = t0 < t1 ? t0 : t1;
      let far = t0 < t1 ? t1 : t0;
      t0 = (bounds[b + 1] - oy) * iy;
      t1 = (bounds[b + 4] - oy) * iy;
      let a = t0 < t1 ? t0 : t1;
      let c = t0 < t1 ? t1 : t0;
      if (a > near) near = a;
      if (c < far) far = c;
      t0 = (bounds[b + 2] - oz) * iz;
      t1 = (bounds[b + 5] - oz) * iz;
      a = t0 < t1 ? t0 : t1;
      c = t0 < t1 ? t1 : t0;
      if (a > near) near = a;
      if (c < far) far = c;
      if (near > far || far < tMin || near > best) continue;

      const n = count[node];
      if (n === 0) {
        stack[sp++] = left[node];
        stack[sp++] = left[node] + 1;
        continue;
      }
      const first = left[node];
      for (let k = first; k < first + n; k++) {
        const o = k * DISK_STRIDE;
        const nx = disks[o + 3];
        const ny = disks[o + 4];
        const nz = disks[o + 5];
        const denom = dx * nx + dy * ny + dz * nz;
        if (denom > -1e-9 && (denom < 1e-9 || frontOnly)) continue;
        const t =
          ((disks[o] - ox) * nx + (disks[o + 1] - oy) * ny + (disks[o + 2] - oz) * nz) / denom;
        if (t <= tMin || t >= best) continue;
        const hx = ox + dx * t - disks[o];
        const hy = oy + dy * t - disks[o + 1];
        const hz = oz + dz * t - disks[o + 2];
        if (hx * hx + hy * hy + hz * hz > disks[o + 6]) continue;
        if (
          clip &&
          (hx * clip[k * 8] + hy * clip[k * 8 + 1] + hz * clip[k * 8 + 2] > clip[k * 8 + 3] ||
            hx * clip[k * 8 + 4] + hy * clip[k * 8 + 5] + hz * clip[k * 8 + 6] > clip[k * 8 + 7])
        )
          continue;
        best = t;
        hit = order[k];
        front = denom < 0;
      }
    }
    this.t = best;
    this.prim = hit;
    this.front = front;
    return hit >= 0;
  }

  /**
   * How likely the ray's direction is to come up when a disk is picked with the chance
   * `chance[disk]` and then a point on it uniformly, with the direction taken from the
   * ray's origin to that point: the density per unit solid angle,
   *
   *   Σ chance · t² / (area · |cos|)
   *
   * over every disk whose front the ray meets beyond tMin, whatever lies in between.
   */
  directionDensity(
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    tMin: number,
    chance: ArrayLike<number>,
  ): number {
    const { bounds, left, count, disks, order, clip } = this.data;
    const stack = this.stack;
    const ix = 1 / dx;
    const iy = 1 / dy;
    const iz = 1 / dz;
    let density = 0;
    let sp = 0;
    stack[sp++] = 0;
    while (sp > 0) {
      const node = stack[--sp];
      const b = node * 6;
      let t0 = (bounds[b] - ox) * ix;
      let t1 = (bounds[b + 3] - ox) * ix;
      let near = t0 < t1 ? t0 : t1;
      let far = t0 < t1 ? t1 : t0;
      t0 = (bounds[b + 1] - oy) * iy;
      t1 = (bounds[b + 4] - oy) * iy;
      let a = t0 < t1 ? t0 : t1;
      let c = t0 < t1 ? t1 : t0;
      if (a > near) near = a;
      if (c < far) far = c;
      t0 = (bounds[b + 2] - oz) * iz;
      t1 = (bounds[b + 5] - oz) * iz;
      a = t0 < t1 ? t0 : t1;
      c = t0 < t1 ? t1 : t0;
      if (a > near) near = a;
      if (c < far) far = c;
      if (near > far || far < tMin) continue;

      const n = count[node];
      if (n === 0) {
        stack[sp++] = left[node];
        stack[sp++] = left[node] + 1;
        continue;
      }
      const first = left[node];
      for (let k = first; k < first + n; k++) {
        const o = k * DISK_STRIDE;
        const nx = disks[o + 3];
        const ny = disks[o + 4];
        const nz = disks[o + 5];
        const denom = dx * nx + dy * ny + dz * nz;
        if (denom > -1e-9) continue;
        const t =
          ((disks[o] - ox) * nx + (disks[o + 1] - oy) * ny + (disks[o + 2] - oz) * nz) / denom;
        if (t <= tMin) continue;
        const hx = ox + dx * t - disks[o];
        const hy = oy + dy * t - disks[o + 1];
        const hz = oz + dz * t - disks[o + 2];
        const r2 = disks[o + 6];
        if (hx * hx + hy * hy + hz * hz > r2) continue;
        if (
          clip &&
          (hx * clip[k * 8] + hy * clip[k * 8 + 1] + hz * clip[k * 8 + 2] > clip[k * 8 + 3] ||
            hx * clip[k * 8 + 4] + hy * clip[k * 8 + 5] + hz * clip[k * 8 + 6] > clip[k * 8 + 7])
        )
          continue;
        density += (chance[order[k]] * t * t) / (Math.PI * r2 * -denom);
      }
    }
    return density;
  }

  /** Whether any disk blocks the ray between tMin and tMax. */
  occluded(
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    tMin: number,
    tMax: number,
  ): boolean {
    const { bounds, left, count, disks, clip } = this.data;
    const frontOnly = this.frontOnly;
    const stack = this.stack;
    const ix = 1 / dx;
    const iy = 1 / dy;
    const iz = 1 / dz;
    let sp = 0;
    stack[sp++] = 0;
    while (sp > 0) {
      const node = stack[--sp];
      const b = node * 6;
      let t0 = (bounds[b] - ox) * ix;
      let t1 = (bounds[b + 3] - ox) * ix;
      let near = t0 < t1 ? t0 : t1;
      let far = t0 < t1 ? t1 : t0;
      t0 = (bounds[b + 1] - oy) * iy;
      t1 = (bounds[b + 4] - oy) * iy;
      let a = t0 < t1 ? t0 : t1;
      let c = t0 < t1 ? t1 : t0;
      if (a > near) near = a;
      if (c < far) far = c;
      t0 = (bounds[b + 2] - oz) * iz;
      t1 = (bounds[b + 5] - oz) * iz;
      a = t0 < t1 ? t0 : t1;
      c = t0 < t1 ? t1 : t0;
      if (a > near) near = a;
      if (c < far) far = c;
      if (near > far || far < tMin || near > tMax) continue;

      const n = count[node];
      if (n === 0) {
        stack[sp++] = left[node];
        stack[sp++] = left[node] + 1;
        continue;
      }
      const first = left[node];
      for (let k = first; k < first + n; k++) {
        const o = k * DISK_STRIDE;
        const nx = disks[o + 3];
        const ny = disks[o + 4];
        const nz = disks[o + 5];
        const denom = dx * nx + dy * ny + dz * nz;
        if (denom > -1e-9 && (denom < 1e-9 || frontOnly)) continue;
        const t =
          ((disks[o] - ox) * nx + (disks[o + 1] - oy) * ny + (disks[o + 2] - oz) * nz) / denom;
        if (t <= tMin || t >= tMax) continue;
        const hx = ox + dx * t - disks[o];
        const hy = oy + dy * t - disks[o + 1];
        const hz = oz + dz * t - disks[o + 2];
        if (hx * hx + hy * hy + hz * hz > disks[o + 6]) continue;
        if (
          clip &&
          (hx * clip[k * 8] + hy * clip[k * 8 + 1] + hz * clip[k * 8 + 2] > clip[k * 8 + 3] ||
            hx * clip[k * 8 + 4] + hy * clip[k * 8 + 5] + hz * clip[k * 8 + 6] > clip[k * 8 + 7])
        )
          continue;
        return true;
      }
    }
    return false;
  }
}
