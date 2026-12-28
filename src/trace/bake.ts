/**
 * Runs the path tracer over many points on all CPU cores (Node only).
 */
import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';
import type { BakeSettings, TraceScene } from './irradiance.ts';

export interface BakeResult {
  /** Irradiance straight from the lights, rgb per point. */
  direct: Float32Array;
  /** Irradiance that bounced off at least one surface first, rgb per point. */
  indirect: Float32Array;
}

function shared<T extends Float32Array | Int32Array | Uint32Array | Uint8Array>(a: T): T {
  const buffer = new SharedArrayBuffer(a.byteLength);
  const copy = new (a.constructor as new (b: SharedArrayBuffer) => T)(buffer);
  copy.set(a);
  return copy;
}

export async function bakeIrradiance(
  scene: TraceScene,
  position: Float32Array,
  normal: Float32Array,
  count: number,
  settings: BakeSettings,
  opts: {
    threads?: number;
    seed?: number;
    onProgress?: (done: number, total: number) => void;
  } = {},
): Promise<BakeResult> {
  const threads = opts.threads ?? Math.max(1, availableParallelism() - 1);
  const sharedScene: TraceScene = {
    bvh: {
      bounds: shared(scene.bvh.bounds),
      left: shared(scene.bvh.left),
      count: shared(scene.bvh.count),
      order: shared(scene.bvh.order),
      tris: shared(scene.bvh.tris),
    },
    positions: shared(scene.positions),
    normals: shared(scene.normals),
    albedo: shared(scene.albedo),
    emission: shared(scene.emission),
    lightTris: shared(scene.lightTris),
    lightCdf: shared(scene.lightCdf),
    lightRadiance: shared(scene.lightRadiance),
    emissiveLights: scene.emissiveLights,
    promoted: shared(scene.promoted),
    bulbs: shared(scene.bulbs),
  };
  const direct = new Float32Array(new SharedArrayBuffer(count * 12));
  const indirect = new Float32Array(new SharedArrayBuffer(count * 12));
  const next = new Int32Array(new SharedArrayBuffer(4));
  const job = {
    scene: sharedScene,
    position: shared(position),
    normal: shared(normal),
    count,
    direct,
    indirect,
    next,
    chunk: 2048,
    settings,
    seed: opts.seed ?? 1,
  };
  let done = 0;
  await Promise.all(
    Array.from({ length: threads }, () => {
      return new Promise<void>((resolve, reject) => {
        const worker = new Worker(new URL('./bake-worker.ts', import.meta.url), {
          workerData: job,
        });
        worker.on('message', (n: number) => {
          done += n;
          opts.onProgress?.(done, count);
        });
        worker.on('error', reject);
        worker.on('exit', (code) =>
          code === 0 ? resolve() : reject(new Error(`bake worker exited with code ${code}`)),
        );
      });
    }),
  );
  return { direct: new Float32Array(direct), indirect: new Float32Array(indirect) };
}
