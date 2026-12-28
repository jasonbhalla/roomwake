/**
 * Solids that were at rest when they were scanned do not overlap.
 *
 * The convex pieces made for the things of a scan (`pieces.ts`) are each a little wrong: a
 * surfel given to the wrong thing, a rim put a few millimetres too far out, a hollow
 * filled. Two pieces that overlap by a few millimetres are harmless to look at, but a
 * physics engine pushes them apart the moment they are woken, and a shelf of books bursts.
 *
 * So wherever the pieces of two different things overlap, both give way. Two convex solids
 * overlap exactly if there is no direction along which one ends before the other begins
 * (the separating axis theorem). Among the directions looked at, the one along which they
 * overlap least is where they are taken apart: each is cut back to the plane halfway
 * through the overlap. A solid that cannot give way (a ball, which has to stay round, or
 * a piece of the room) keeps its shape and the other is cut back all the way.
 *
 * Cutting back only ever makes solids smaller, so a pair that has been taken apart stays
 * apart, and one pass over all pairs is enough.
 */
import { basisFromNormal, type Vec3 } from '../math/vec.ts';

export interface Solid {
  /** The thing the solid is a piece of. Pieces of one thing may overlap. */
  owner: number;
  /** Corners, xyz each. Replaced when the solid is cut back. Empty for a ball. */
  points: Float32Array;
  /** Unit directions along which to look for a gap: the solid's own faces, xyz each. */
  axes: ArrayLike<number>;
  /** Set for what keeps its shape: the room, and what stands for it. */
  fixed?: boolean;
  ball?: { centre: Vec3; radius: number };
}

/** Furthest and nearest reach of a solid along a direction. */
function span(a: Solid, x: number, y: number, z: number): [number, number] {
  if (a.ball) {
    const c = a.ball.centre[0] * x + a.ball.centre[1] * y + a.ball.centre[2] * z;
    return [c - a.ball.radius, c + a.ball.radius];
  }
  let lo = Infinity;
  let hi = -Infinity;
  const p = a.points;
  for (let k = 0; k < p.length; k += 3) {
    const d = p[k] * x + p[k + 1] * y + p[k + 2] * z;
    if (d < lo) lo = d;
    if (d > hi) hi = d;
  }
  return [lo, hi];
}

/** A cut leaves at most this many corners. */
const MOST = 96;

/**
 * Cuts a solid back to the side of a plane where direction · p <= limit: what is left is
 * the part of the solid on that side, exactly. Its corners are the corners on that side
 * and the points where the plane crosses the lines from them to the corners beyond it.
 * (Which corners are joined by an edge is not known. Lines that are not edges cross the
 * plane inside the cut face, where they do no harm.)
 */
function cutBack(a: Solid, x: number, y: number, z: number, limit: number): void {
  const p = a.points;
  const n = p.length / 3;
  const over = new Float64Array(n);
  let beyond = 0;
  for (let i = 0; i < n; i++) {
    over[i] = p[i * 3] * x + p[i * 3 + 1] * y + p[i * 3 + 2] * z - limit;
    if (over[i] > 0) beyond++;
  }
  if (beyond === 0) return;
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    if (over[i] > 0) continue;
    out.push(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]);
    if (over[i] === 0) continue;
    for (let j = 0; j < n; j++) {
      if (over[j] <= 0) continue;
      const t = over[i] / (over[i] - over[j]);
      out.push(
        p[i * 3] + t * (p[j * 3] - p[i * 3]),
        p[i * 3 + 1] + t * (p[j * 3 + 1] - p[i * 3 + 1]),
        p[i * 3 + 2] + t * (p[j * 3 + 2] - p[i * 3 + 2]),
      );
    }
  }
  a.points = out.length / 3 > MOST ? furthest(out, a.axes, [x, y, z]) : new Float32Array(out);
}

/**
 * The points that reach furthest along the directions given and against them, and along
 * the three axes. Their hull lies inside the hull of all the points.
 */
function furthest(points: number[], axes: ArrayLike<number>, cut: Vec3): Float32Array {
  const keep = new Set<number>();
  const along = (x: number, y: number, z: number) => {
    let lo = Infinity;
    let hi = -Infinity;
    let least = 0;
    let most = 0;
    for (let k = 0; k < points.length; k += 3) {
      const d = points[k] * x + points[k + 1] * y + points[k + 2] * z;
      if (d < lo) {
        lo = d;
        least = k;
      }
      if (d > hi) {
        hi = d;
        most = k;
      }
    }
    keep.add(least);
    keep.add(most);
  };
  along(1, 0, 0);
  along(0, 1, 0);
  along(0, 0, 1);
  for (let k = 0; k + 2 < axes.length; k += 3) along(axes[k], axes[k + 1], axes[k + 2]);
  // The cut face keeps its outline: the points on it that reach furthest sideways.
  const [u, v] = basisFromNormal(cut);
  for (let k = 0; k < 16; k++) {
    const angle = (k * Math.PI) / 16;
    const c = Math.cos(angle);
    const d = Math.sin(angle);
    along(u[0] * c + v[0] * d, u[1] * c + v[1] * d, u[2] * c + v[2] * d);
  }
  const out = new Float32Array(keep.size * 3);
  let at = 0;
  for (const k of keep) {
    out[at++] = points[k];
    out[at++] = points[k + 1];
    out[at++] = points[k + 2];
  }
  return out;
}

/** How thick a solid is where it is thinnest, looked at along its own faces and the axes. */
export function thickness(a: Solid): number {
  if (a.ball) return 2 * a.ball.radius;
  if (a.points.length < 12) return 0;
  let least = Infinity;
  const along = (x: number, y: number, z: number) => {
    if (!(Math.abs(x * x + y * y + z * z - 1) < 0.01)) return;
    const [lo, hi] = span(a, x, y, z);
    if (hi - lo < least) least = hi - lo;
  };
  along(1, 0, 0);
  along(0, 1, 0);
  along(0, 0, 1);
  for (let k = 0; k + 2 < a.axes.length; k += 3) along(a.axes[k], a.axes[k + 1], a.axes[k + 2]);
  return least;
}

function box(a: Solid): [number, number, number, number, number, number] {
  if (a.ball) {
    const { centre: c, radius: r } = a.ball;
    return [c[0] - r, c[1] - r, c[2] - r, c[0] + r, c[1] + r, c[2] + r];
  }
  const b: [number, number, number, number, number, number] = [
    Infinity,
    Infinity,
    Infinity,
    -Infinity,
    -Infinity,
    -Infinity,
  ];
  const p = a.points;
  for (let k = 0; k < p.length; k += 3) {
    for (let c = 0; c < 3; c++) {
      if (p[k + c] < b[c]) b[c] = p[k + c];
      if (p[k + c] > b[3 + c]) b[3 + c] = p[k + c];
    }
  }
  return b;
}

/**
 * Takes apart the solids of different things that overlap. Returns how many pairs
 * overlapped, and the deepest overlap found, in metres.
 */
export function apart(
  solids: Solid[],
  up: Vec3 = [0, 1, 0],
  slack = 0,
): { pairs: number; deepest: number } {
  const boxes = solids.map(box);
  // Sweep along x.
  const begins = boxes.map((b) => b[0]);
  const order = solids.map((_, k) => k).sort((a, b) => begins[a] - begins[b]);
  let pairs = 0;
  let deepest = 0;
  for (let u = 0; u < order.length; u++) {
    const ia = order[u];
    const a = solids[ia];
    const ba = boxes[ia];
    for (let v = u + 1; v < order.length; v++) {
      const ib = order[v];
      const bb = boxes[ib];
      // Sorted by where they began at first: cuts since then have only moved that on.
      if (begins[ib] > ba[3]) break;
      if (bb[0] > ba[3]) continue;
      const b = solids[ib];
      if (a.owner === b.owner) continue;
      // Cut away altogether.
      if (!a.ball && a.points.length === 0) break;
      if (!b.ball && b.points.length === 0) continue;
      const aStays = a.fixed || a.ball !== undefined;
      const bStays = b.fixed || b.ball !== undefined;
      if (aStays && bStays) continue;
      if (bb[1] > ba[4] || bb[2] > ba[5] || ba[1] > bb[4] || ba[2] > bb[5]) continue;
      // The direction of least overlap, among the faces of both.
      let least = Infinity;
      let dx = 0;
      let dy = 0;
      let dz = 0;
      // Where the first ends and the second begins along it.
      let end = 0;
      let begin = 0;
      let separate = false;
      // Things lie on each other: straight up is always looked at, and first, so that
      // it is taken where another direction is no better.
      for (const axes of [up, a.axes, b.axes]) {
        for (let k = 0; k + 2 < axes.length && !separate; k += 3) {
          const x = axes[k];
          const y = axes[k + 1];
          const z = axes[k + 2];
          const [alo, ahi] = span(a, x, y, z);
          const [blo, bhi] = span(b, x, y, z);
          // a before b along the direction, and b before a.
          const forward = ahi - blo;
          const backward = bhi - alo;
          if (forward <= slack || backward <= slack) {
            separate = true;
            break;
          }
          if (forward < least) {
            least = forward;
            dx = x;
            dy = y;
            dz = z;
            end = ahi;
            begin = blo;
          }
          if (backward < least) {
            least = backward;
            dx = -x;
            dy = -y;
            dz = -z;
            end = -alo;
            begin = -bhi;
          }
        }
        if (separate) break;
      }
      if (separate || least === Infinity) continue;
      pairs++;
      if (least > deepest) deepest = least;
      // a ends at `end` along the direction, b begins at `begin`, and end > begin.
      const meet = aStays ? end : bStays ? begin : (end + begin) / 2;
      if (!aStays) cutBack(a, dx, dy, dz, meet);
      if (!bStays) cutBack(b, -dx, -dy, -dz, -meet);
      boxes[ia] = box(a);
      boxes[ib] = box(b);
    }
  }
  return { pairs, deepest };
}
