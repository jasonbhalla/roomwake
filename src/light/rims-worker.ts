/**
 * Web worker that finds where the surfaces of a room end (`surfelRims`), so that the page
 * can show the room at once and cut its disks off at the rims a moment later.
 */
import type { Surfels } from '../scan/room.ts';
import { packRims, surfelRims } from './rims.ts';

export interface RimsJob {
  count: number;
  /** In the frames of the objects, as in a room. */
  position: Float32Array;
  normal: Float32Array;
  radius: Float32Array;
  /** First surfel and number of surfels of every object. */
  runs: [number, number][];
  /** A label per surfel; surfaces also end where it changes (see `RimOptions.group`). */
  group?: Uint8Array;
}

self.onmessage = (event: MessageEvent<RimsJob>) => {
  const { count, position, normal, radius, runs, group } = event.data;
  // Only where the surfels are matters here.
  const surfels = { count, position, normal, radius } as Surfels;
  const rims = new Float32Array(count * 4).fill(Infinity);
  const second = new Float32Array(count * 4).fill(Infinity);
  for (const [first, n] of runs) surfelRims(surfels, first, n, { second, group }, rims);
  const packed = packRims(rims, second, radius);
  (self as unknown as Worker).postMessage(packed, [packed.buffer]);
};
