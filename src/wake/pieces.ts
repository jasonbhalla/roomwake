/**
 * Collision shapes from surfels: a thing as a few convex pieces.
 *
 * A physics engine wants solids, and wants them convex. A thing found in a scan is a set
 * of surfels: its surface, as far as a camera saw it. The smallest convex solid around
 * them (their convex hull) is right for a book and wrong for a sofa, whose hull fills the
 * place where one sits, so that nothing could lie there.
 *
 * The surfels say where a hull is wrong. In front of a surfel there is air: that is how
 * the camera saw it. A surfel that lies deep inside the hull, with air in front of it, is
 * the floor of a hollow that the hull has filled. So:
 *
 *   1. Start from the parts of the thing (`parts.ts`), which end at inward edges and are
 *      mostly convex already: a table is a top and four legs.
 *   2. For every surfel of a piece, measure how deep the hull fills the air in front of
 *      it: the way along its normal to where it leaves the hull, or to the next surface if
 *      that comes first. Where that is more than a few centimetres, cut the piece along
 *      the plane of the deepest surfel (the seat of the sofa, the inner side of its arm)
 *      and take what is still connected on either side as new pieces. A hollow that is
 *      shallower than that stays filled: the inside of a saucer.
 *   3. A piece can be all skin: the outside of a bookcase is a top, two sides and a back
 *      that look outward, and none of its surfels knows that the hull around them is full
 *      of books. Other surfels do: a surfel of anything else that lies inside the hull
 *      with air in front of it shows that the hull is wrong there. Such a piece is taken
 *      apart into its faces, and a face that is still wrong (the outside of a bowl of
 *      fruit) is halved until it is not.
 *   4. Put pieces back together where the hull around both fills no hollow, so that a
 *      thing is not left in more pieces than it needs.
 *
 * The hull is not computed as a mesh. A convex solid is known by how far it reaches in
 * every direction (its support function); here that is taken in a fixed set of directions
 * and along the piece's own faces, and the solid meant is the one those bounds enclose.
 * The points that reach furthest are the corners handed to the physics engine.
 *
 * Splitting shapes at their hollows until the pieces are nearly convex is approximate
 * convex decomposition (Lien and Amato, 2007; Mamou and Ghorbel, HACD, 2009; Wei et al.,
 * CoACD, 2022). Those work on closed meshes. This works on what a scan has: oriented
 * points, with the hidden sides missing.
 */
import type { Vec3 } from '../math/vec.ts';
import type { Near } from './near.ts';

export interface PieceOptions {
  /** The deepest hollow a piece may fill, in metres. */
  hollow?: number;
  /** Most pieces for one thing. */
  most?: number;
  /** Fewest surfels that make a piece. */
  least?: number;
  /** Pieces thinner than this, in metres, are made this thick: a solid needs a volume. */
  thin?: number;
}

/** The surfels the pieces are made of, all in one frame. */
export interface PieceCloud {
  position: Float32Array;
  normal: Float32Array;
  radius: Float32Array;
  /**
   * How far the air in front of each surfel reaches: along its normal to the first surface
   * met, in metres.
   */
  gap: Float32Array;
  /**
   * Optional: up to two more points per surfel that lie on its surface, xyz each and NaN
   * where there is none. Meant for the points where a surfel's disk meets the rim of its
   * surface: the centres of the outermost surfels lie inside the rim, and a solid made of
   * centres alone is that much too small.
   */
  rim?: Float32Array;
}

/** Directions spread evenly over the sphere: direction SPREAD - 1 - k is the opposite of k. */
const SPREAD = 96;
/** The most directions of a piece's own faces added to them. */
const FACES = 24;
const DIRECTIONS = new Float64Array(SPREAD * 3);
for (let k = 0; k < SPREAD / 2; k++) {
  const z = 1 - (k + 0.5) / (SPREAD / 2);
  const r = Math.sqrt(Math.max(0, 1 - z * z));
  const a = k * Math.PI * (3 - Math.sqrt(5));
  const o = (SPREAD - 1 - k) * 3;
  DIRECTIONS[k * 3] = r * Math.cos(a);
  DIRECTIONS[k * 3 + 1] = z;
  DIRECTIONS[k * 3 + 2] = r * Math.sin(a);
  DIRECTIONS[o] = -DIRECTIONS[k * 3];
  DIRECTIONS[o + 1] = -DIRECTIONS[k * 3 + 1];
  DIRECTIONS[o + 2] = -DIRECTIONS[k * 3 + 2];
}

/** Side of the cubes that surfels are sorted into, in metres. */
const CELL = 0.1;

/** A convex solid by its reach in a set of directions. */
interface Reach {
  directions: Float64Array;
  /** The furthest any point of the piece lies along each direction. */
  reach: Float64Array;
  /** The point that lies furthest: three times a surfel, plus 1 or 2 for one of its rim points. */
  at: Int32Array;
}

export class Pieces {
  readonly hollow: number;
  readonly most: number;
  readonly least: number;
  readonly thin: number;
  private readonly cloud: PieceCloud;
  private readonly near: Near;
  /** The piece each surfel is in while pieces are cut and joined; -1 for none. */
  private readonly owner: Int32Array;
  private readonly depth: Float32Array;
  /** How often a piece was cut at a hollow of its own, taken apart into faces, and halved. */
  readonly tally = { hollow: 0, faces: 0, halves: 0 };
  /** Marks the surfels of the piece being looked at. */
  private readonly mark: Int32Array;
  private marked = 0;
  /** All surfels sorted into a grid of cubes, to find those inside a solid. */
  private readonly origin: Vec3 = [0, 0, 0];
  private readonly cells: [number, number, number] = [1, 1, 1];
  private readonly cellStart: Uint32Array;
  private readonly cellItems: Uint32Array;

  constructor(cloud: PieceCloud, near: Near, opts: PieceOptions = {}) {
    this.cloud = cloud;
    this.near = near;
    this.hollow = opts.hollow ?? 0.03;
    this.most = opts.most ?? 96;
    this.least = opts.least ?? 6;
    this.thin = opts.thin ?? 0.008;
    const n = cloud.radius.length;
    this.owner = new Int32Array(n).fill(-1);
    this.depth = new Float32Array(n);
    this.mark = new Int32Array(n);
    const P = cloud.position;
    const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
    this.origin = [Infinity, Infinity, Infinity];
    for (let i = 0; i < n; i++) {
      for (let c = 0; c < 3; c++) {
        if (P[i * 3 + c] < this.origin[c]) this.origin[c] = P[i * 3 + c];
        if (P[i * 3 + c] > hi[c]) hi[c] = P[i * 3 + c];
      }
    }
    if (n === 0) this.origin = [0, 0, 0];
    for (let c = 0; c < 3; c++) {
      this.cells[c] = Math.max(1, Math.floor((hi[c] - this.origin[c]) / CELL) + 1);
    }
    const count = this.cells[0] * this.cells[1] * this.cells[2];
    this.cellStart = new Uint32Array(count + 1);
    for (let i = 0; i < n; i++)
      this.cellStart[this.cell(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]) + 1]++;
    for (let c = 0; c < count; c++) this.cellStart[c + 1] += this.cellStart[c];
    const fill = this.cellStart.slice(0, count);
    this.cellItems = new Uint32Array(n);
    for (let i = 0; i < n; i++)
      this.cellItems[fill[this.cell(P[i * 3], P[i * 3 + 1], P[i * 3 + 2])]++] = i;
  }

  private cell(x: number, y: number, z: number): number {
    const cx = Math.min(this.cells[0] - 1, Math.max(0, Math.floor((x - this.origin[0]) / CELL)));
    const cy = Math.min(this.cells[1] - 1, Math.max(0, Math.floor((y - this.origin[1]) / CELL)));
    const cz = Math.min(this.cells[2] - 1, Math.max(0, Math.floor((z - this.origin[2]) / CELL)));
    return (cz * this.cells[1] + cy) * this.cells[0] + cx;
  }

  /**
   * Cuts the given groups of surfels (the parts of one thing) into pieces whose hulls fill
   * no hollow deeper than `hollow`, and joins the pieces that need not be apart. Groups
   * and pieces of fewer than `least` surfels are left out. No more than `most` pieces are
   * made by cutting.
   */
  split(start: number[][], most = this.most): number[][] {
    const queue = start
      .flatMap((group) => this.connected(group))
      .filter((m) => m.length >= this.least);
    const done: number[][] = [];
    while (queue.length > 0) {
      // The largest first: if the thing gets its fill of pieces, the small ones go uncut.
      let largest = 0;
      for (let k = 1; k < queue.length; k++) {
        if (queue[k].length > queue[largest].length) largest = k;
      }
      const piece = queue[largest];
      queue[largest] = queue[queue.length - 1];
      queue.pop();
      const sides =
        done.length + queue.length + 2 <= most && piece.length >= 2 * this.least
          ? this.cut(piece)
          : null;
      if (!sides) {
        done.push(piece);
        continue;
      }
      for (const side of sides) {
        for (const part of this.connected(side)) {
          if (part.length >= this.least) queue.push(part);
        }
      }
    }
    return this.join(done);
  }

  /** How far the piece reaches in every direction looked at. */
  private reach(piece: number[]): Reach {
    const { position: P, normal: N, radius: R, rim } = this.cloud;
    // The piece's own faces: its most common normals.
    const bins = new Map<number, [number, number, number, number]>();
    for (const i of piece) {
      const key =
        Math.round(N[i * 3] * 6) * 169 +
        Math.round(N[i * 3 + 1] * 6) * 13 +
        Math.round(N[i * 3 + 2] * 6);
      let bin = bins.get(key);
      if (!bin) {
        bin = [0, 0, 0, 0];
        bins.set(key, bin);
      }
      const area = R[i] * R[i];
      bin[0] += N[i * 3] * area;
      bin[1] += N[i * 3 + 1] * area;
      bin[2] += N[i * 3 + 2] * area;
      bin[3] += area;
    }
    const faces = [...bins.values()].sort((a, b) => b[3] - a[3]).slice(0, FACES);
    const count = SPREAD + faces.length;
    const directions = new Float64Array(count * 3);
    directions.set(DIRECTIONS);
    for (const [f, face] of faces.entries()) {
      const l = Math.hypot(face[0], face[1], face[2]) || 1;
      directions[(SPREAD + f) * 3] = face[0] / l;
      directions[(SPREAD + f) * 3 + 1] = face[1] / l;
      directions[(SPREAD + f) * 3 + 2] = face[2] / l;
    }
    const reach = new Float64Array(count).fill(-Infinity);
    const at = new Int32Array(count).fill(-1);
    for (const i of piece) {
      const x = P[i * 3];
      const y = P[i * 3 + 1];
      const z = P[i * 3 + 2];
      for (let k = 0; k < count; k++) {
        const d = directions[k * 3] * x + directions[k * 3 + 1] * y + directions[k * 3 + 2] * z;
        if (d > reach[k]) {
          reach[k] = d;
          at[k] = i * 3;
        }
      }
      if (!rim) continue;
      for (let e = 0; e < 2; e++) {
        const rx = rim[i * 6 + e * 3];
        if (Number.isNaN(rx)) continue;
        const ry = rim[i * 6 + e * 3 + 1];
        const rz = rim[i * 6 + e * 3 + 2];
        for (let k = 0; k < count; k++) {
          const d =
            directions[k * 3] * rx + directions[k * 3 + 1] * ry + directions[k * 3 + 2] * rz;
          if (d > reach[k]) {
            reach[k] = d;
            at[k] = i * 3 + 1 + e;
          }
        }
      }
    }
    return { directions, reach, at };
  }

  /**
   * How deep the solid fills the air in front of each surfel of the piece (left in
   * `depth`). Returns how many of them are in a hollow, and how many surfels that are not
   * of the piece lie in the solid with more than a hollow's depth of air in front of them.
   */
  private survey(piece: number[], solid: Reach): { own: number; others: number } {
    const { position: P, normal: N, gap } = this.cloud;
    const { directions, reach } = solid;
    const count = reach.length;
    const stamp = ++this.marked;
    const lo: Vec3 = [Infinity, Infinity, Infinity];
    const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
    let own = 0;
    for (const i of piece) {
      this.mark[i] = stamp;
      const x = P[i * 3];
      const y = P[i * 3 + 1];
      const z = P[i * 3 + 2];
      if (x < lo[0]) lo[0] = x;
      if (y < lo[1]) lo[1] = y;
      if (z < lo[2]) lo[2] = z;
      if (x > hi[0]) hi[0] = x;
      if (y > hi[1]) hi[1] = y;
      if (z > hi[2]) hi[2] = z;
      const nx = N[i * 3];
      const ny = N[i * 3 + 1];
      const nz = N[i * 3 + 2];
      let out = gap[i];
      for (let k = 0; k < count && out > 0; k++) {
        const dx = directions[k * 3];
        const dy = directions[k * 3 + 1];
        const dz = directions[k * 3 + 2];
        const along = dx * nx + dy * ny + dz * nz;
        if (along < 0.2) continue;
        const t = (reach[k] - (dx * x + dy * y + dz * z)) / along;
        if (t < out) out = t;
      }
      this.depth[i] = out > 0 ? out : 0;
      if (out > this.hollow) own++;
    }
    // Everything else that is inside.
    let others = 0;
    const x0 = Math.max(0, Math.floor((lo[0] - this.origin[0]) / CELL));
    const y0 = Math.max(0, Math.floor((lo[1] - this.origin[1]) / CELL));
    const z0 = Math.max(0, Math.floor((lo[2] - this.origin[2]) / CELL));
    const x1 = Math.min(this.cells[0] - 1, Math.floor((hi[0] - this.origin[0]) / CELL));
    const y1 = Math.min(this.cells[1] - 1, Math.floor((hi[1] - this.origin[1]) / CELL));
    const z1 = Math.min(this.cells[2] - 1, Math.floor((hi[2] - this.origin[2]) / CELL));
    for (let cz = z0; cz <= z1; cz++) {
      for (let cy = y0; cy <= y1; cy++) {
        const row = (cz * this.cells[1] + cy) * this.cells[0];
        for (let item = this.cellStart[row + x0]; item < this.cellStart[row + x1 + 1]; item++) {
          const i = this.cellItems[item];
          if (this.mark[i] === stamp || gap[i] <= this.hollow) continue;
          const x = P[i * 3];
          const y = P[i * 3 + 1];
          const z = P[i * 3 + 2];
          const nx = N[i * 3];
          const ny = N[i * 3 + 1];
          const nz = N[i * 3 + 2];
          let out = gap[i];
          for (let k = 0; k < count; k++) {
            const dx = directions[k * 3];
            const dy = directions[k * 3 + 1];
            const dz = directions[k * 3 + 2];
            const inside = reach[k] - (dx * x + dy * y + dz * z);
            if (inside < 0) {
              out = 0;
              break;
            }
            const along = dx * nx + dy * ny + dz * nz;
            if (along >= 0.2 && inside < out * along) out = inside / along;
            if (out <= this.hollow) break;
          }
          if (out > this.hollow) {
            others++;
          }
        }
      }
    }
    return { own, others };
  }

  /** Whether the hull around the piece fills a hollow, its own or one that others show. */
  wrong(piece: number[]): boolean {
    const found = this.survey(piece, this.reach(piece));
    return found.own >= 3 || found.others >= 3;
  }

  /**
   * Takes a piece apart: along the plane of a surfel at the bottom of its deepest hollow,
   * or, when only other surfels show that its hull is wrong, into its faces or the halves
   * of its one face. Returns null when the piece fills no hollow or cannot be cut.
   */
  private cut(piece: number[]): number[][] | null {
    const { position: P, normal: N, radius: R } = this.cloud;
    const found = this.survey(piece, this.reach(piece));
    if (found.own >= 3) {
      this.tally.hollow++;
      const depth = new Float32Array(piece.length);
      for (const [k, i] of piece.entries()) depth[k] = this.depth[i];
      for (let attempt = 0; attempt < 6; attempt++) {
        let best = -1;
        for (let k = 0; k < piece.length; k++) {
          if (depth[k] > this.hollow && (best < 0 || depth[k] > depth[best])) best = k;
        }
        if (best < 0) break;
        const c = piece[best];
        const nx = N[c * 3];
        const ny = N[c * 3 + 1];
        const nz = N[c * 3 + 2];
        const front: number[] = [];
        const back: number[] = [];
        for (const [k, i] of piece.entries()) {
          const a =
            (P[i * 3] - P[c * 3]) * nx +
            (P[i * 3 + 1] - P[c * 3 + 1]) * ny +
            (P[i * 3 + 2] - P[c * 3 + 2]) * nz;
          if (a > 0.25 * R[i]) front.push(i);
          else back.push(i);
          // Whatever comes of this cut, the surfels of this face are not tried again.
          const cos = N[i * 3] * nx + N[i * 3 + 1] * ny + N[i * 3 + 2] * nz;
          if (cos > 0.95 && Math.abs(a) < R[i]) depth[k] = 0;
        }
        if (front.length >= this.least && back.length >= this.least) return [front, back];
      }
    }
    if (found.others < 3) return null;
    const faces = this.faces(piece);
    if (faces.length > 1) {
      this.tally.faces++;
      return faces;
    }
    this.tally.halves++;
    return this.halves(piece);
  }

  /** The faces of a piece: its surfels grouped by the way they look. */
  private faces(piece: number[]): number[][] {
    const { start, to } = this.near;
    const N = this.cloud.normal;
    const owner = this.owner;
    for (const i of piece) owner[i] = -2;
    const groups: number[][] = [];
    for (const seed of piece) {
      if (owner[seed] !== -2) continue;
      const group = [seed];
      owner[seed] = -1;
      for (let head = 0; head < group.length; head++) {
        const i = group[head];
        for (let k = start[i]; k < start[i + 1]; k++) {
          const j = to[k];
          if (owner[j] !== -2) continue;
          if (
            N[i * 3] * N[j * 3] + N[i * 3 + 1] * N[j * 3 + 1] + N[i * 3 + 2] * N[j * 3 + 2] <
            0.9
          ) {
            continue;
          }
          owner[j] = -1;
          group.push(j);
        }
      }
      groups.push(group);
    }
    return groups;
  }

  /** A piece cut in two across its longest way. */
  private halves(piece: number[]): number[][] | null {
    const P = this.cloud.position;
    const mean = [0, 0, 0];
    for (const i of piece) for (let c = 0; c < 3; c++) mean[c] += P[i * 3 + c] / piece.length;
    const cov = new Float64Array(9);
    for (const i of piece) {
      for (let a = 0; a < 3; a++) {
        for (let b = 0; b < 3; b++) {
          cov[a * 3 + b] += (P[i * 3 + a] - mean[a]) * (P[i * 3 + b] - mean[b]);
        }
      }
    }
    // The direction of largest spread, by repeated multiplication.
    let axis = [1, 0.7, 0.4];
    for (let round = 0; round < 32; round++) {
      const next = [0, 0, 0];
      for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) next[a] += cov[a * 3 + b] * axis[b];
      const l = Math.hypot(next[0], next[1], next[2]);
      if (!(l > 0)) return null;
      axis = [next[0] / l, next[1] / l, next[2] / l];
    }
    const low: number[] = [];
    const high: number[] = [];
    for (const i of piece) {
      const a =
        (P[i * 3] - mean[0]) * axis[0] +
        (P[i * 3 + 1] - mean[1]) * axis[1] +
        (P[i * 3 + 2] - mean[2]) * axis[2];
      if (a < 0) low.push(i);
      else high.push(i);
    }
    if (low.length < this.least || high.length < this.least) return null;
    return [low, high];
  }

  /** The groups of surfels of a piece that hang together. */
  private connected(piece: number[]): number[][] {
    const { start, to } = this.near;
    const owner = this.owner;
    for (const i of piece) owner[i] = -2;
    const groups: number[][] = [];
    for (const seed of piece) {
      if (owner[seed] !== -2) continue;
      const group = [seed];
      owner[seed] = -1;
      for (let head = 0; head < group.length; head++) {
        const i = group[head];
        for (let k = start[i]; k < start[i + 1]; k++) {
          const j = to[k];
          if (owner[j] !== -2) continue;
          owner[j] = -1;
          group.push(j);
        }
      }
      groups.push(group);
    }
    return groups;
  }

  /** Joins neighbouring pieces while the hull around two of them fills no hollow. */
  private join(pieces: number[][]): number[][] {
    const { start, to } = this.near;
    const owner = this.owner;
    let list = pieces;
    for (let round = 0; round < 32; round++) {
      for (const [p, piece] of list.entries()) for (const i of piece) owner[i] = p;
      // How many neighbour pairs each two pieces share.
      const shared = new Map<number, number>();
      for (const [p, piece] of list.entries()) {
        for (const i of piece) {
          for (let k = start[i]; k < start[i + 1]; k++) {
            const q = owner[to[k]];
            if (q > p) shared.set(p * list.length + q, (shared.get(p * list.length + q) ?? 0) + 1);
          }
        }
      }
      for (const piece of list) for (const i of piece) owner[i] = -1;
      const pairs = [...shared].sort((a, b) => b[1] - a[1]);
      const into = list.map((_, p) => p);
      const taken = new Uint8Array(list.length);
      let joined = false;
      for (const [key] of pairs) {
        const p = Math.floor(key / list.length);
        const q = key % list.length;
        // A piece that has been taken up waits for the next round; one that took another
        // up may take more.
        if (taken[p] || taken[q]) continue;
        const both = list[p].concat(list[q]);
        if (this.wrong(both)) continue;
        taken[q] = 1;
        into[q] = p;
        list[p] = both;
        joined = true;
      }
      if (!joined) break;
      list = list.filter((_, p) => into[p] === p);
    }
    return list;
  }

  /**
   * The convex solid around a piece: its corners (the points that reach furthest in each
   * direction, xyz each, with `origin` taken off) and the directions it was measured in,
   * those of its own faces among them. A piece too thin to be a solid is given thickness.
   */
  solid(piece: number[], origin: Vec3 = [0, 0, 0]): { corners: Float32Array; faces: Float64Array } {
    const { position: P, rim } = this.cloud;
    const solid = this.reach(piece);
    const count = solid.reach.length;
    const points: number[] = [];
    const seen = new Set<number>();
    for (let k = 0; k < count; k++) {
      const a = solid.at[k];
      if (a < 0 || seen.has(a)) continue;
      seen.add(a);
      const i = Math.floor(a / 3);
      const e = a % 3;
      const from = e === 0 || !rim ? P : rim;
      const o = e === 0 || !rim ? i * 3 : i * 6 + (e - 1) * 3;
      points.push(from[o] - origin[0], from[o + 1] - origin[1], from[o + 2] - origin[2]);
    }
    // The thinnest way through the piece, among the spread directions.
    let thinnest = Infinity;
    let across = 0;
    for (let k = 0; k < SPREAD / 2; k++) {
      const width = solid.reach[k] + solid.reach[SPREAD - 1 - k];
      if (width < thinnest) {
        thinnest = width;
        across = k;
      }
    }
    if (thinnest < this.thin) {
      // A surface seen from one side grows backwards, away from what lies on it; a sheet
      // seen from both sides grows both ways.
      const N = this.cloud.normal;
      let nx = 0;
      let ny = 0;
      let nz = 0;
      for (const i of piece) {
        nx += N[i * 3];
        ny += N[i * 3 + 1];
        nz += N[i * 3 + 2];
      }
      const oneSided = Math.hypot(nx, ny, nz) > 0.9 * piece.length;
      const grow = oneSided ? this.thin : (this.thin - thinnest) / 2;
      const l = Math.hypot(nx, ny, nz) || 1;
      const dx = (oneSided ? nx / l : solid.directions[across * 3]) * grow;
      const dy = (oneSided ? ny / l : solid.directions[across * 3 + 1]) * grow;
      const dz = (oneSided ? nz / l : solid.directions[across * 3 + 2]) * grow;
      const flat = points.length;
      for (let k = 0; k < flat; k += 3) {
        points.push(points[k] - dx, points[k + 1] - dy, points[k + 2] - dz);
        if (oneSided) continue;
        points[k] += dx;
        points[k + 1] += dy;
        points[k + 2] += dz;
      }
    }
    return { corners: new Float32Array(points), faces: solid.directions };
  }

  /**
   * The ball a piece is, if it is one: its surfels lie on a sphere, face away from its
   * centre and go most of the way round. Balls get a shape that rolls.
   */
  ball(piece: number[]): { centre: Vec3; radius: number } | null {
    const { position: P, normal: N } = this.cloud;
    if (piece.length < 24) return null;
    // Least squares for |p|² = 2 c·p + k, about the mean for the sake of precision.
    let mx = 0;
    let my = 0;
    let mz = 0;
    for (const i of piece) {
      mx += P[i * 3];
      my += P[i * 3 + 1];
      mz += P[i * 3 + 2];
    }
    mx /= piece.length;
    my /= piece.length;
    mz /= piece.length;
    const A = new Float64Array(16);
    const b = new Float64Array(4);
    for (const i of piece) {
      const row = [P[i * 3] - mx, P[i * 3 + 1] - my, P[i * 3 + 2] - mz, 1];
      const rhs = row[0] * row[0] + row[1] * row[1] + row[2] * row[2];
      for (let r = 0; r < 4; r++) {
        for (let c = 0; c < 4; c++) A[r * 4 + c] += row[r] * row[c];
        b[r] += row[r] * rhs;
      }
    }
    const x = solve4(A, b);
    if (!x) return null;
    const cx = x[0] / 2;
    const cy = x[1] / 2;
    const cz = x[2] / 2;
    const radius = Math.sqrt(Math.max(0, x[3] + cx * cx + cy * cy + cz * cz));
    if (!(radius > 0)) return null;
    let off = 0;
    let outward = 0;
    const covered = new Uint8Array(SPREAD);
    for (const i of piece) {
      const dx = P[i * 3] - mx - cx;
      const dy = P[i * 3 + 1] - my - cy;
      const dz = P[i * 3 + 2] - mz - cz;
      const d = Math.hypot(dx, dy, dz);
      if (Math.abs(d - radius) > 0.05 * radius) off++;
      if (dx * N[i * 3] + dy * N[i * 3 + 1] + dz * N[i * 3 + 2] > 0.9 * d) outward++;
      let best = 0;
      let most = -Infinity;
      for (let k = 0; k < SPREAD; k++) {
        const along =
          DIRECTIONS[k * 3] * dx + DIRECTIONS[k * 3 + 1] * dy + DIRECTIONS[k * 3 + 2] * dz;
        if (along > most) {
          most = along;
          best = k;
        }
      }
      covered[best] = 1;
    }
    let around = 0;
    for (let k = 0; k < SPREAD; k++) around += covered[k];
    if (off > 0.05 * piece.length || outward < 0.9 * piece.length || around < 0.6 * SPREAD) {
      return null;
    }
    return { centre: [cx + mx, cy + my, cz + mz], radius };
  }
}

/** Solves a 4 by 4 system by elimination with pivoting; null when it has no one answer. */
function solve4(A: Float64Array, b: Float64Array): Float64Array | null {
  const m = Float64Array.from(A);
  const x = Float64Array.from(b);
  for (let c = 0; c < 4; c++) {
    let pivot = c;
    for (let r = c + 1; r < 4; r++)
      if (Math.abs(m[r * 4 + c]) > Math.abs(m[pivot * 4 + c])) pivot = r;
    if (Math.abs(m[pivot * 4 + c]) < 1e-12) return null;
    if (pivot !== c) {
      for (let k = 0; k < 4; k++) {
        const t = m[c * 4 + k];
        m[c * 4 + k] = m[pivot * 4 + k];
        m[pivot * 4 + k] = t;
      }
      const t = x[c];
      x[c] = x[pivot];
      x[pivot] = t;
    }
    for (let r = c + 1; r < 4; r++) {
      const f = m[r * 4 + c] / m[c * 4 + c];
      for (let k = c; k < 4; k++) m[r * 4 + k] -= f * m[c * 4 + k];
      x[r] -= f * x[c];
    }
  }
  for (let c = 3; c >= 0; c--) {
    for (let k = c + 1; k < 4; k++) x[c] -= m[c * 4 + k] * x[k];
    x[c] /= m[c * 4 + c];
  }
  return x;
}
