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
import { createSurfels, type Surfels } from '../scan/room.ts';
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
  const done = new Uint8Array(n);
  for (const [k, i] of keep.entries()) {
    thing[i] = things.thing[k];
    part[i] = parts.part[k];
    done[i] = 1;
  }
  if (!all) spread(s, near, opts, thing, part, done);
  return { thing, count: things.count, part, parts: parts.count, hidden, joined: things.joined };
}

/**
 * Gives every surfel not yet labelled the thing and part of a labelled one. First along
 * the surface: from a surfel to the neighbours that are the same surface, or around an
 * outward edge from it (the underside of a book from its sides). What that does not reach
 * goes to what it meets in a crease or lies flush with (the back of a bookcase to its
 * shelves), and last to whatever is nearest.
 */
function spread(
  s: Surfels,
  near: Near,
  opts: PartOptions,
  thing: Uint32Array,
  part: Uint32Array,
  done: Uint8Array,
): void {
  const n = s.count;
  const kind = classifyPairs(s, near, opts);
  const rounds: ((k: number) => boolean)[] = [
    (k) => k === SAME || k === EDGE,
    (k) => k === CREASE || k === STEP || k === PAINT,
    () => true,
  ];
  for (const along of rounds) {
    let queue: number[] = [];
    for (let i = 0; i < n; i++) if (done[i]) queue.push(i);
    while (queue.length > 0) {
      const next: number[] = [];
      for (const i of queue) {
        for (let k = near.start[i]; k < near.start[i + 1]; k++) {
          const j = near.to[k];
          if (done[j] || !along(kind[k])) continue;
          done[j] = 1;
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
