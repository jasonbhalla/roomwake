/**
 * Web worker that computes rows and columns of the form-factor matrix off the main thread.
 *
 * It keeps the patches and occluding disks in object frames; every job brings the current
 * object poses, so the result follows whatever has been moved.
 */
import {
  buildOccluderBvh,
  formFactorColumns,
  formFactorRow,
  type PatchSamples,
  samplesToWorld,
  toWorld,
  type WorldPatches,
} from './transport.ts';

export interface TransportSetup {
  type: 'setup';
  patches: {
    count: number;
    position: Float32Array;
    normal: Float32Array;
    area: Float32Array;
    object: Uint16Array;
    /** Surfels standing for each patch, in the frames of their objects. */
    samples: PatchSamples;
  };
  occluders: {
    count: number;
    position: Float32Array;
    normal: Float32Array;
    radius: Float32Array;
    object: Uint16Array;
    /** The patch of each occluding disk. */
    patch: Int32Array;
  };
}

export interface TransportJob {
  type: 'job';
  id: number;
  poses: Float32Array;
  rows: Uint32Array;
  columns: Uint32Array;
}

export interface TransportResult {
  id: number;
  rows: Uint32Array;
  columns: Uint32Array;
  /** rows.length × count values, then columns.length × count values. */
  data: Float32Array;
}

let setup: TransportSetup | null = null;
// World-space patches and the occluder hierarchy, kept while the poses stay the same.
let cached: {
  poses: Float32Array;
  world: WorldPatches;
  bvh: ReturnType<typeof buildOccluderBvh>;
} | null = null;

function samePoses(a: Float32Array, b: Float32Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

self.onmessage = (event: MessageEvent<TransportSetup | TransportJob>) => {
  const message = event.data;
  if (message.type === 'setup') {
    setup = message;
    cached = null;
    return;
  }
  if (!setup) return;
  const { patches, occluders } = setup;
  if (!cached || !samePoses(cached.poses, message.poses)) {
    const pw = toWorld(
      message.poses,
      patches.object,
      patches.position,
      patches.normal,
      patches.count,
    );
    const ow = toWorld(
      message.poses,
      occluders.object,
      occluders.position,
      occluders.normal,
      occluders.count,
    );
    cached = {
      poses: message.poses,
      world: {
        count: patches.count,
        position: pw.position,
        normal: pw.normal,
        area: patches.area,
        samples: samplesToWorld(message.poses, patches.object, patches.samples, patches.count),
        owner: occluders.patch,
        object: patches.object,
        occluderObject: occluders.object,
      },
      bvh: buildOccluderBvh({
        count: occluders.count,
        position: ow.position,
        normal: ow.normal,
        radius: occluders.radius,
      }),
    };
  }
  const { world, bvh } = cached;

  const n = patches.count;
  const data = new Float32Array((message.rows.length + message.columns.length) * n);
  let at = 0;
  for (const i of message.rows) {
    formFactorRow(world, bvh, i, data.subarray(at, at + n));
    at += n;
  }
  formFactorColumns(world, bvh, message.columns, data.subarray(at));
  const result: TransportResult = {
    id: message.id,
    rows: message.rows,
    columns: message.columns,
    data,
  };
  (self as unknown as Worker).postMessage(result, [data.buffer]);
};
