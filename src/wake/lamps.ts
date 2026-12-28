/**
 * Finding the lamps a scan does not show.
 *
 * Gathering the captured light (gather.ts) accounts for everything the scan recorded at
 * its true brightness. A bulb inside a shade is not recorded at all, and the light it
 * throws on the ceiling and the floor has no source in the scan. This file finds such
 * lamps and how strong they are.
 *
 * Where: a bulb sits inside what it lights most strongly, its shade. So the centre of each
 * cluster of very bright surfels that wraps around its centre is a candidate.
 *
 * How strong: with G_k(i) the light a lamp of unit intensity throws on surfel i, the
 * irradiance at capture was E_i = S_i + Σ_k x_k · G_k(i), where S is the gathered light
 * and x the unknown intensities. The surfel's captured radiance L_i = ρ_i · E_i / π then
 * gives
 *
 *   π / ρ_i = S_i / L_i + Σ_k x_k · G_k(i) / L_i,
 *
 * which is linear in x, and stays linear when L, S and G are averaged over a tile of
 * surface. Two tiles of the same stretch of surface mostly have the same colour ρ, so
 * every such pair gives one linear equation: the two right-hand sides are equal. The
 * intensities are the non-negative x that satisfies these equations best. Pairs that do
 * not share a colour (a rug and its border) are many; a robust loss stops them from
 * counting.
 *
 * Which candidates are lamps: the shade of a real bulb sends out more light than the scan
 * can account for. The bright surfaces of a false candidate (the pool of light under
 * another lamp) do not. So no piece of surface may come out reflecting more than it
 * receives, which gives each lamp a least intensity, and a candidate whose own cluster
 * does not need it is dropped (`findLamps` in wake.ts).
 */
import type { Surfels } from '../scan/room.ts';

export interface BrightCluster {
  members: Uint32Array;
  /** m². */
  area: number;
  /** Area-weighted centre. */
  centre: [number, number, number];
  /** Area-weighted mean radiance (luminance). */
  radiance: number;
  /**
   * How much the cluster wraps around its centre: the mean over its surfels of the cosine
   * between the surfel's normal and the direction to the centre, where positive. About
   * 0.5 for a shade seen inside and out, 0 for a flat patch.
   */
  enclosure: number;
  /** Distance from the centre to the nearest surfel of the cluster that faces it. */
  clearance: number;
}

const lum = (a: ArrayLike<number>, i: number): number =>
  0.2126 * a[i * 3] + 0.7152 * a[i * 3 + 1] + 0.0722 * a[i * 3 + 2];

/**
 * Groups the marked surfels into clusters of touching ones (centres closer than `link`
 * times the sum of the two radii), largest first.
 */
export function brightClusters(
  s: Surfels,
  areas: Float32Array,
  mask: Uint8Array,
  link = 1,
): BrightCluster[] {
  const idx: number[] = [];
  let widest = 0;
  for (let i = 0; i < s.count; i++) {
    if (!mask[i]) continue;
    idx.push(i);
    widest = Math.max(widest, s.radius[i]);
  }
  const cell = 2 * link * widest || 1;
  const P = s.position;
  const grid = new Map<number, number[]>();
  const key = (x: number, y: number, z: number) =>
    (Math.floor(x / cell) * 73856093) ^
    (Math.floor(y / cell) * 19349663) ^
    (Math.floor(z / cell) * 83492791);
  idx.forEach((i, k) => {
    const h = key(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]);
    const list = grid.get(h);
    if (list) list.push(k);
    else grid.set(h, [k]);
  });
  const parent = Int32Array.from(idx, (_, k) => k);
  const find = (a: number): number => {
    while (parent[a] !== a) {
      parent[a] = parent[parent[a]];
      a = parent[a];
    }
    return a;
  };
  idx.forEach((i, k) => {
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const list = grid.get(
            key(P[i * 3] + dx * cell, P[i * 3 + 1] + dy * cell, P[i * 3 + 2] + dz * cell),
          );
          if (!list) continue;
          for (const m of list) {
            if (m <= k) continue;
            const j = idx[m];
            const d = Math.hypot(
              P[i * 3] - P[j * 3],
              P[i * 3 + 1] - P[j * 3 + 1],
              P[i * 3 + 2] - P[j * 3 + 2],
            );
            if (d < link * (s.radius[i] + s.radius[j])) parent[find(k)] = find(m);
          }
        }
      }
    }
  });
  const groups = new Map<number, number[]>();
  idx.forEach((i, k) => {
    const root = find(k);
    const list = groups.get(root);
    if (list) list.push(i);
    else groups.set(root, [i]);
  });
  const clusters: BrightCluster[] = [];
  for (const g of groups.values()) {
    let area = 0;
    let x = 0;
    let y = 0;
    let z = 0;
    let radiance = 0;
    for (const i of g) {
      const a = areas[i];
      area += a;
      x += P[i * 3] * a;
      y += P[i * 3 + 1] * a;
      z += P[i * 3 + 2] * a;
      radiance += lum(s.color, i) * a;
    }
    const centre: [number, number, number] = [x / area, y / area, z / area];
    let enclosure = 0;
    let clearance = Infinity;
    for (const i of g) {
      const dx = centre[0] - P[i * 3];
      const dy = centre[1] - P[i * 3 + 1];
      const dz = centre[2] - P[i * 3 + 2];
      const d = Math.hypot(dx, dy, dz);
      if (d < 1e-9) continue;
      const cos = (dx * s.normal[i * 3] + dy * s.normal[i * 3 + 1] + dz * s.normal[i * 3 + 2]) / d;
      if (cos <= 0) continue;
      enclosure += (cos * areas[i]) / area;
      if (cos > 0.5 && d < clearance) clearance = d;
    }
    clusters.push({
      members: Uint32Array.from(g),
      area,
      centre,
      radiance: radiance / area,
      enclosure,
      clearance,
    });
  }
  return clusters.sort((a, b) => b.members.length - a.members.length);
}

/**
 * Tiles: the surfaces cut into pieces of about `size` across, each small enough to have
 * one colour (or one mix of colours) and large enough to average out the noise of the
 * gathered light. All sums are weighted by surfel area.
 */
export interface Tiles {
  count: number;
  /** Tile of every surfel, or -1 for surfels that are left out. */
  of: Int32Array;
  /** m² per tile. */
  area: Float32Array;
  /** Mean captured radiance, rgb per tile. */
  color: Float32Array;
  /** Mean gathered irradiance, rgb per tile. */
  gathered: Float32Array;
  /** Pairs of tiles of the same stretch of surface, which mostly share a colour. */
  pairs: Pairs;
}

/** Pairs of things that probably share a surface colour. */
export interface Pairs {
  a: Uint32Array;
  b: Uint32Array;
}

export interface TileOptions {
  /** Edge of the grid cells that bound a tile, metres. */
  size?: number;
  /** Surfaces further apart than this along their normal are separate tiles, metres. */
  slab?: number;
  /** Tiles smaller than this share of size² are dropped. */
  minFill?: number;
  /** Pairs of far-apart tiles of one stretch of surface, per tile. */
  farPairs?: number;
  seed?: number;
}

/** Six directions that sort normals into groups. */
function facing(nx: number, ny: number, nz: number): number {
  const ax = Math.abs(nx);
  const ay = Math.abs(ny);
  const az = Math.abs(nz);
  if (ax >= ay && ax >= az) return nx >= 0 ? 0 : 1;
  if (ay >= az) return ny >= 0 ? 2 : 3;
  return nz >= 0 ? 4 : 5;
}

export function buildTiles(
  s: Surfels,
  areas: Float32Array,
  use: Uint8Array,
  gathered: Float32Array,
  opts: TileOptions = {},
): Tiles {
  const size = opts.size ?? 0.25;
  const slab = opts.slab ?? 0.03;
  const P = s.position;
  const N = s.normal;
  const index = new Map<string, number>();
  const of = new Int32Array(s.count).fill(-1);
  // Per tile: cell (3), facing, depth, then area and area-weighted sums.
  const where: number[][] = [];
  const sums: number[][] = [];
  for (let i = 0; i < s.count; i++) {
    if (!use[i]) continue;
    const face = facing(N[i * 3], N[i * 3 + 1], N[i * 3 + 2]);
    const ix = Math.floor(P[i * 3] / size);
    const iy = Math.floor(P[i * 3 + 1] / size);
    const iz = Math.floor(P[i * 3 + 2] / size);
    const depth = Math.floor(P[i * 3 + (face >> 1)] / slab);
    const key = `${ix}|${iy}|${iz}|${face}|${depth}`;
    let t = index.get(key);
    if (t === undefined) {
      t = sums.length;
      index.set(key, t);
      where.push([ix, iy, iz, face, depth]);
      sums.push([0, 0, 0, 0, 0, 0, 0]);
    }
    of[i] = t;
    const a = areas[i];
    const c = sums[t];
    c[0] += a;
    for (let k = 0; k < 3; k++) {
      c[1 + k] += s.color[i * 3 + k] * a;
      c[4 + k] += gathered[i * 3 + k] * a;
    }
  }
  // Keep tiles that are large enough; renumber.
  const least = (opts.minFill ?? 0.15) * size * size;
  const renumber = new Int32Array(sums.length).fill(-1);
  let count = 0;
  for (let t = 0; t < sums.length; t++) if (sums[t][0] >= least) renumber[t] = count++;
  const tiles: Tiles = {
    count,
    of,
    area: new Float32Array(count),
    color: new Float32Array(count * 3),
    gathered: new Float32Array(count * 3),
    pairs: { a: new Uint32Array(0), b: new Uint32Array(0) },
  };
  for (let i = 0; i < s.count; i++) if (of[i] >= 0) of[i] = renumber[of[i]];
  const cellOf = new Map<string, number>();
  for (let t = 0; t < sums.length; t++) {
    const k = renumber[t];
    if (k < 0) continue;
    const c = sums[t];
    tiles.area[k] = c[0];
    for (let q = 0; q < 3; q++) {
      tiles.color[k * 3 + q] = c[1 + q] / c[0];
      tiles.gathered[k * 3 + q] = c[4 + q] / c[0];
    }
    cellOf.set(where[t].join('|'), k);
  }

  // Neighbouring tiles: next cell over, same facing, about the same depth. Stretches of
  // surface are the groups of tiles connected this way.
  const a: number[] = [];
  const b: number[] = [];
  const parent = Int32Array.from({ length: count }, (_, k) => k);
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const perCell = Math.round(size / slab);
  for (let t = 0; t < sums.length; t++) {
    const k = renumber[t];
    if (k < 0) continue;
    const [ix, iy, iz, face, depth] = where[t];
    const axis = face >> 1;
    for (let d = 0; d < 3; d++) {
      if (d === axis) continue;
      const cell = [ix, iy, iz];
      cell[d] += 1;
      for (let dd = -1; dd <= 1; dd++) {
        // Along the facing axis, a neighbour may lie in the next cell when the surface is
        // near a cell boundary: look by depth, and take the cell that depth falls in.
        const nd = depth + dd;
        cell[axis] = Math.floor((nd + 0.5) / perCell);
        const other = cellOf.get(`${cell[0]}|${cell[1]}|${cell[2]}|${face}|${nd}`);
        if (other === undefined) continue;
        a.push(k);
        b.push(other);
        parent[find(k)] = find(other);
      }
    }
  }
  // Far pairs: two tiles of the same stretch, any distance apart.
  const groups = new Map<number, number[]>();
  for (let k = 0; k < count; k++) {
    const root = find(k);
    const list = groups.get(root);
    if (list) list.push(k);
    else groups.set(root, [k]);
  }
  let state = (opts.seed ?? 1) | 0;
  const rand = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const far = opts.farPairs ?? 6;
  for (const g of groups.values()) {
    if (g.length < 3) continue;
    for (const k of g) {
      for (let q = 0; q < far; q++) {
        const other = g[Math.floor(rand() * g.length)];
        if (other === k) continue;
        a.push(k);
        b.push(other);
      }
    }
  }
  tiles.pairs = { a: Uint32Array.from(a), b: Uint32Array.from(b) };
  return tiles;
}

/** Area-weighted mean over each tile of a number per surfel. */
export function overTiles(tiles: Tiles, areas: Float32Array, values: Float32Array): Float32Array {
  const out = new Float32Array(tiles.count);
  for (let i = 0; i < tiles.of.length; i++) {
    const t = tiles.of[i];
    if (t >= 0) out[t] += values[i] * areas[i];
  }
  for (let t = 0; t < tiles.count; t++) out[t] /= tiles.area[t];
  return out;
}

/** Pieces of surface that must not come out reflecting more light than they receive. */
export interface Bounded {
  /** Mean captured radiance (rgb), gathered irradiance (rgb) and lamp light per piece. */
  color: Float32Array;
  gathered: Float32Array;
  light: Float32Array[];
  /** How much each piece counts, in pairs' worth. */
  weight: Float32Array;
}

export interface FitOptions {
  /** Rounds of reweighting. */
  rounds?: number;
  /**
   * Relative difference in 1/ρ between the two tiles of a pair at which the pair starts
   * to count less. The fit begins with a wide tolerance and narrows to this.
   */
  tolerance?: number;
  /** No surface reflects more than this share of the light it receives. */
  maxAlbedo?: number;
  bounded?: Bounded;
}

export interface Fit {
  /** rgb per lamp. */
  intensity: Float64Array;
  /** Robust cost at the solution, per pair and channel: lower is a better explanation. */
  cost: number;
}

/**
 * The lamp intensities that best equalise 1/ρ across the pairs, without letting any
 * bounded piece reflect more than it receives.
 *
 * `color` is L and `gathered` is S (rgb per tile), `light[k]` is G_k (one number per tile).
 *
 * The bound matters where the pairs say nothing: a small lamp may light everything in its
 * reach in the same proportion as the light gathered from its shade does, and then any
 * intensity keeps the tiles equal. But the inside of the shade is so bright that, without
 * the bulb, it would have to reflect several times the light that reaches it. Pieces that
 * break the bound by a wide margin whatever the lamps do are the ones that glow by
 * themselves, and they stop counting.
 */
export function fitIntensities(
  color: Float32Array,
  gathered: Float32Array,
  light: Float32Array[],
  pairs: Pairs,
  opts: FitOptions = {},
): Fit {
  const K = light.length;
  const M = pairs.a.length;
  const rounds = opts.rounds ?? 24;
  const tol = opts.tolerance ?? 0.05;
  const top = opts.maxAlbedo ?? 0.9;
  const bounded = opts.bounded;
  const x = new Float64Array(K * 3);
  let cost = 0;
  const A = new Float64Array(K * K);
  const rhs = new Float64Array(K);
  const row = new Float64Array(K);
  for (let c = 0; c < 3; c++) {
    const xc = new Float64Array(K);
    for (let round = 0; round <= rounds; round++) {
      // Tolerance narrows geometrically from 1 (nearly plain least squares) to `tol`.
      const sigma = tol ** Math.min(1, round / Math.max(1, rounds - 4));
      A.fill(0);
      rhs.fill(0);
      let total = 0;
      for (let p = 0; p < M; p++) {
        const i = pairs.a[p];
        const j = pairs.b[p];
        const li = color[i * 3 + c];
        const lj = color[j * 3 + c];
        if (li <= 1e-6 || lj <= 1e-6) continue;
        let ri = gathered[i * 3 + c] / li;
        let rj = gathered[j * 3 + c] / lj;
        const u = ri - rj;
        for (let k = 0; k < K; k++) {
          const gi = light[k][i] / li;
          const gj = light[k][j] / lj;
          row[k] = gi - gj;
          ri += xc[k] * gi;
          rj += xc[k] * gj;
        }
        const sum = ri + rj;
        if (sum <= 1e-9) continue;
        const res = (ri - rj) / sum;
        const robust = 1 / (1 + (res / sigma) ** 2);
        total += Math.log1p((res / sigma) ** 2);
        if (round === rounds) continue;
        const w = robust / (sum * sum);
        for (let k = 0; k < K; k++) {
          if (row[k] === 0) continue;
          const wk = w * row[k];
          rhs[k] -= wk * u;
          for (let m = k; m < K; m++) A[k * K + m] += wk * row[m];
        }
      }
      if (bounded) {
        // Shortfall of light at a piece: 1 − ρmax · E / (π L), where positive.
        const wide = 0.3;
        for (let t = 0; t < bounded.weight.length; t++) {
          const l = bounded.color[t * 3 + c];
          if (l <= 1e-6 || bounded.weight[t] <= 0) continue;
          const f = top / (Math.PI * l);
          const u = 1 - f * bounded.gathered[t * 3 + c];
          let res = u;
          for (let k = 0; k < K; k++) {
            row[k] = -f * bounded.light[k][t];
            res += xc[k] * row[k];
          }
          if (res <= 0) continue;
          const robust = bounded.weight[t] / (1 + (res / wide) ** 2);
          total += bounded.weight[t] * Math.log1p((res / wide) ** 2);
          if (round === rounds) continue;
          for (let k = 0; k < K; k++) {
            if (row[k] === 0) continue;
            const wk = robust * row[k];
            rhs[k] -= wk * u;
            for (let m = k; m < K; m++) A[k * K + m] += wk * row[m];
          }
        }
      }
      if (round === rounds) {
        cost += total / Math.max(1, M);
        break;
      }
      for (let k = 0; k < K; k++) for (let m = 0; m < k; m++) A[k * K + m] = A[m * K + k];
      // Non-negative least squares by coordinate descent on the normal equations.
      for (let sweep = 0; sweep < 200; sweep++) {
        let moved = 0;
        for (let k = 0; k < K; k++) {
          const d = A[k * K + k];
          if (d <= 0) continue;
          let g = rhs[k];
          for (let m = 0; m < K; m++) if (m !== k) g -= A[k * K + m] * xc[m];
          const v = Math.max(0, g / d);
          moved = Math.max(moved, Math.abs(v - xc[k]));
          xc[k] = v;
        }
        if (moved < 1e-7) break;
      }
    }
    for (let k = 0; k < K; k++) x[k * 3 + c] = xc[k];
  }
  return { intensity: x, cost: cost / 3 };
}
