/**
 * The heavy steps of waking a scan, cut into chunks that threads can share.
 *
 * A job is a plain object whose arrays live in shared memory. Every thread runs
 * `runWakeJob` on the same job and takes chunks of surfels from the counter in it. The
 * code here does not know about threads: `threads.ts` (Node) starts them.
 */
import type { Surfels } from '../scan/room.ts';
import { DiskBvh, type DiskBvhData } from '../trace/bvh.ts';
import {
  type BrightSet,
  type GatherSettings,
  gatherCaptured,
  type Lamp,
  lampLight,
} from './gather.ts';

export interface WakeJob {
  kind: 'gather' | 'lamp';
  count: number;
  position: Float32Array;
  normal: Float32Array;
  radius: Float32Array;
  color: Float32Array;
  bvh: DiskBvhData;
  bright: BrightSet;
  settings: GatherSettings;
  /** Out of 'gather': captured light from dim and from bright surfels (rgb), and the reach. */
  dim: Float32Array;
  lit: Float32Array;
  reach: Float32Array;
  /** For 'lamp': the lamp, and where its light on every surfel goes. */
  lamp: Lamp;
  light: Float32Array;
  /** Counter of chunks taken, and surfels per chunk. */
  next: Int32Array;
  chunk: number;
}

export function runWakeJob(job: WakeJob, onChunk?: (surfels: number) => void): void {
  const s = {
    count: job.count,
    position: job.position,
    normal: job.normal,
    radius: job.radius,
    color: job.color,
  } as Surfels;
  const bvh = new DiskBvh(job.bvh);
  bvh.frontOnly = true;
  const brightBvh = new DiskBvh(job.bright.bvh);
  const chunks = Math.ceil(job.count / job.chunk);
  for (;;) {
    const c = Atomics.add(job.next, 0, 1);
    if (c >= chunks) break;
    const first = c * job.chunk;
    const last = Math.min(job.count, first + job.chunk);
    if (job.kind === 'gather') {
      gatherCaptured(
        s,
        bvh,
        job.bright,
        brightBvh,
        job.settings,
        first,
        last,
        job.dim,
        job.lit,
        job.reach,
      );
    } else {
      for (let i = first; i < last; i++) job.light[i] = lampLight(s, bvh, job.lamp, i);
    }
    onChunk?.(last - first);
  }
}
