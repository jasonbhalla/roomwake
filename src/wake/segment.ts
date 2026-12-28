/**
 * Which surfels of a scan move together: the scan as a room and the things in it.
 *
 * Four steps, each in its own file:
 *
 *   hidden.ts    sets aside what no camera can have seen (a synthetic scan has surfels
 *                under the sofa; a real one does not), so that the rest is judged as a
 *                real scan would be;
 *   parts.ts     cuts the seen surface wherever geometry shows a seam;
 *   objects.ts   joins the parts that cannot be two things;
 *   this file    gives every surfel that was set aside to the thing whose surface it
 *                continues.
 */

import { surfelRims } from '../light/rims.ts';
import { createSurfels, type Surfels } from '../scan/room.ts';
import { buildDiskBvh, DiskBvh } from '../trace/bvh.ts';
import { type HiddenOptions, hiddenSurfels } from './hidden.ts';
import { type Near, nearSurfels } from './near.ts';
import { findThings, type ObjectOptions, type Rule } from './objects.ts';
import {
  CREASE,
  classifyPairs,
  EDGE,
  findParts,
  PAINT,
  type PartOptions,
  SAME,
  STEP,
  TOUCHING,
} from './parts.ts';

export interface SegmentOptions extends HiddenOptions, PartOptions, ObjectOptions {
  /** Whether to set aside what no camera can have seen; true when absent. */
  dropHidden?: boolean;
}

export interface Segmentation {
  /** Thing of every surfel; 0 is the room itself. */
  thing: Uint32Array;
  /** Number of things, the room included. */
  count: number;
  /** Part of every surfel: the piece of its thing that geometry alone found. */
  part: Uint32Array;
  parts: number;
  /** 1 for surfels no camera can have seen. */
  hidden: Uint8Array;
  /**
   * How each surfel came by its thing: 0 when it was seen, 1 when it continues the surface
   * of a seen one, and 2 and up for guesses, the higher the weaker.
   */
  guess: Uint8Array;
  /** How many times each rule joined two groups of parts. */
  joined: Record<Rule, number>;
}

export function segment(s: Surfels, opts: SegmentOptions = {}): Segmentation {
  const n = s.count;
  const near = nearSurfels(s);
  const hidden = opts.dropHidden === false ? new Uint8Array(n) : hiddenSurfels(s, near, opts);
  const keep: number[] = [];
  for (let i = 0; i < n; i++) if (!hidden[i]) keep.push(i);
  const all = keep.length === n;
  const seen = all ? s : pick(s, keep);
  const seenNear = all ? near : nearSurfels(seen);
  const kind = classifyPairs(seen, seenNear, opts);
  const parts = findParts(seen, seenNear, kind);
  const things = findThings(seen, seenNear, kind, parts, opts);

  const thing = new Uint32Array(n);
  const part = new Uint32Array(n);
  // 1 for a surfel with a thing, 2 if others may take theirs from it. Scraps at the edges
  // of things (parts of a few surfels) are right where the unseen faces begin, and are the
  // surfels most likely to be with the wrong thing: they pass nothing on.
  const done = new Uint8Array(n);
  for (const [k, i] of keep.entries()) {
    thing[i] = things.thing[k];
    part[i] = parts.part[k];
    done[i] = parts.size[parts.part[k]] >= SCRAP ? 2 : 1;
  }
  const guess = new Uint8Array(n);
  if (!all) spread(s, near, opts, thing, part, done, guess);
  return {
    thing,
    count: things.count,
    part,
    parts: parts.count,
    hidden,
    guess,
    joined: things.joined,
  };
}

/** How far behind an edge the point lies that has to be inside the solid, in metres. */
const INSIDE = 0.0015;
/** Parts of fewer surfels than this are scraps. */
const SCRAP = 12;
/**
 * Gives every surfel not yet labelled the thing and part of a labelled one. First along
 * the surface: from a surfel to the neighbours that are the same surface, or around an
 * outward edge from it (the underside of a book from its sides) where one solid lies
 * behind both; then around any outward edge. What that does not reach goes to what it
 * meets in a crease or lies flush with (the back of a bookcase to its shelves), as long as
 * that lies behind it, and last to whatever is nearest. Scraps of a few surfels pass
 * nothing on at first: they are as often a slip of the eye as a thing.
 */
function spread(
  s: Surfels,
  near: Near,
  opts: PartOptions,
  thing: Uint32Array,
  part: Uint32Array,
  done: Uint8Array,
  guess: Uint8Array,
): void {
  const n = s.count;
  const P = s.position;
  const N = s.normal;
  const kind = classifyPairs(s, near, opts);
  // A surfel is the skin of what lies behind it. So it goes with a neighbour that lies
  // behind its plane, not with one in front: the hidden side of a book goes with the
  // book's spine and not with the spine of the book it leans on.
  const behind = (i: number, j: number) =>
    (P[i * 3] - P[j * 3]) * N[j * 3] +
      (P[i * 3 + 1] - P[j * 3 + 1]) * N[j * 3 + 1] +
      (P[i * 3 + 2] - P[j * 3 + 2]) * N[j * 3 + 2] <
    0.25 * s.radius[j];
  // Two surfels that meet in an outward edge are faces of one solid only if the solid is
  // behind both: a point just behind the edge, inside it, has each of the two surfaces
  // right in front of it, seen from behind. Surfaces are met from behind by a hierarchy
  // with the normals turned round; the disks are cut off at the rims of their surfaces,
  // or the disk of the next book's top would do for this one's.
  const turned = new Float32Array(n * 3);
  for (let k = 0; k < n * 3; k++) turned[k] = -N[k];
  const second = new Float32Array(n * 4).fill(Infinity);
  const rims = surfelRims(s, 0, n, { second });
  const backs = new DiskBvh(buildDiskBvh(P, turned, s.radius, n, rims, second));
  backs.frontOnly = true;
  const oneSolid = (i: number, j: number): boolean => {
    const c = N[i * 3] * N[j * 3] + N[i * 3 + 1] * N[j * 3 + 1] + N[i * 3 + 2] * N[j * 3 + 2];
    if (Math.abs(c) > 0.95) return true;
    // The point of the edge nearest to the middle between the two.
    const mx = (P[i * 3] + P[j * 3]) / 2;
    const my = (P[i * 3 + 1] + P[j * 3 + 1]) / 2;
    const mz = (P[i * 3 + 2] + P[j * 3 + 2]) / 2;
    const di =
      (P[i * 3] - mx) * N[i * 3] +
      (P[i * 3 + 1] - my) * N[i * 3 + 1] +
      (P[i * 3 + 2] - mz) * N[i * 3 + 2];
    const dj =
      (P[j * 3] - mx) * N[j * 3] +
      (P[j * 3 + 1] - my) * N[j * 3 + 1] +
      (P[j * 3 + 2] - mz) * N[j * 3 + 2];
    const a = (di - c * dj) / (1 - c * c) - INSIDE;
    const b = (dj - c * di) / (1 - c * c) - INSIDE;
    const qx = mx + a * N[i * 3] + b * N[j * 3];
    const qy = my + a * N[i * 3 + 1] + b * N[j * 3 + 1];
    const qz = mz + a * N[i * 3 + 2] + b * N[j * 3 + 2];
    const far = INSIDE * (1 + c) + 0.001;
    return (
      backs.closest(qx, qy, qz, N[i * 3], N[i * 3 + 1], N[i * 3 + 2], 0, far) &&
      backs.closest(qx, qy, qz, N[j * 3], N[j * 3 + 1], N[j * 3 + 2], 0, far)
    );
  };
  const rounds: ((k: number, i: number, j: number) => boolean)[] = [
    (k, i, j) => k === SAME || (k === EDGE && oneSolid(i, j)),
    // An edge that did not pass is still the best there is: where surfaces end is only
    // estimated, and the estimate is poor where two surfaces lie on each other.
    // (What gets its thing in a later round still passes it on along its own surface.)
    (k) => k === SAME || k === EDGE,
    (k, i, j) => k === SAME || ((k === CREASE || k === STEP || k === PAINT) && behind(i, j)),
    (k, i, j) => k === SAME || (k !== TOUCHING && behind(i, j)),
    () => true,
  ];
  for (const [round, along] of rounds.entries()) {
    let queue: number[] = [];
    for (let i = 0; i < n; i++) if (done[i] === 2 || (done[i] && round > 0)) queue.push(i);
    while (queue.length > 0) {
      const next: number[] = [];
      for (const i of queue) {
        for (let k = near.start[i]; k < near.start[i + 1]; k++) {
          const j = near.to[k];
          if (done[j] || !along(kind[k], i, j)) continue;
          done[j] = 2;
          guess[j] = round + 1;
          thing[j] = thing[i];
          part[j] = part[i];
          next.push(j);
        }
      }
      queue = next;
    }
  }
}

/** The surfels with the given indices, as a cloud of their own. */
export function pick(s: Surfels, keep: ArrayLike<number>): Surfels {
  const out = createSurfels(keep.length);
  for (let k = 0; k < keep.length; k++) {
    const i = keep[k];
    for (let c = 0; c < 3; c++) {
      out.position[k * 3 + c] = s.position[i * 3 + c];
      out.normal[k * 3 + c] = s.normal[i * 3 + c];
      out.color[k * 3 + c] = s.color[i * 3 + c];
      out.albedo[k * 3 + c] = s.albedo[i * 3 + c];
      out.emission[k * 3 + c] = s.emission[i * 3 + c];
    }
    out.radius[k] = s.radius[i];
    out.object[k] = s.object[i];
    out.emitter[k] = s.emitter[i];
  }
  return out;
}
