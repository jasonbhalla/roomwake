/**
 * The second half of waking a scan: from a room in one piece to a room of things.
 *
 * 1. `segment` finds which surfels move together: the things, and the room they are in.
 * 2. `assemble` gives each thing a run of surfels, a frame and a collision shape, and the
 *    room a floor and walls.
 * 3. `settle` lets every thing go in the physics engine and fastens what does not stay
 *    put: the room was at rest when it was scanned.
 */
import type { Room } from '../scan/room.ts';
import { type AssembleOptions, assemble } from './assemble.ts';
import { type RestOptions, type Settled, settle } from './rest.ts';
import { type Segmentation, type SegmentOptions, segment } from './segment.ts';

export interface ThingsOptions {
  segment?: SegmentOptions;
  assemble?: AssembleOptions;
  /** `false` leaves out the test in the physics engine. */
  rest?: RestOptions | false;
  /** Called as each stage begins. */
  onStage?: (stage: 'things' | 'shapes' | 'rest') => void;
}

export interface ThingsResult {
  /** The room with its things. */
  room: Room;
  /** Surfel k of the room is surfel `order[k]` of the room that went in. */
  order: Uint32Array;
  /** The things as they were found, by surfel of the room that went in. */
  segmentation: Segmentation;
  /** Convex pieces and balls made for the things, and pieces made for the room. */
  pieces: number;
  roomPieces: number;
  /** Triangles that cover the flat surfaces of the room. */
  triangles: number;
  /** What the test at rest fastened, made heavy at the foot, and could not make stay. */
  fastened: Settled['fastened'];
  weighted: number;
  left: Settled['left'];
}

/** Finds the things in a woken room and builds the room that holds them. */
export async function wakeThings(woken: Room, opts: ThingsOptions = {}): Promise<ThingsResult> {
  opts.onStage?.('things');
  const segmentation = segment(woken.surfels, opts.segment);
  opts.onStage?.('shapes');
  const built = assemble(woken, segmentation, opts.assemble);
  let room = built.room;
  let order = built.order;
  let fastened: Settled['fastened'] = [];
  let weighted = 0;
  let left: Settled['left'] = [];
  if (opts.rest !== false) {
    opts.onStage?.('rest');
    const settled = await settle(room, opts.rest);
    room = settled.room;
    order = settled.order.map((k) => built.order[k]);
    ({ fastened, weighted, left } = settled);
  }
  // Things are numbered as they are in the room that comes out.
  const objects = room.objects.map((o, i) => (i === 0 ? o : { ...o, name: `thing ${i}` }));
  let pieces = 0;
  for (const o of objects) if (o.dynamic) pieces += o.hulls.length + (o.spheres?.length ?? 0);
  return {
    room: { ...room, objects, meta: { ...room.meta, things: objects.length - 1 } },
    order,
    segmentation,
    pieces,
    roomPieces: objects[0].hulls.length,
    triangles: built.triangles,
    fastened,
    weighted,
    left,
  };
}
