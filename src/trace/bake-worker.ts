/**
 * Worker thread for `bakeIrradiance`: takes chunks of points from a shared counter and
 * writes their direct and indirect irradiance into shared arrays.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { type BakeSettings, Tracer, type TraceScene } from './irradiance.ts';

interface Job {
  scene: TraceScene;
  position: Float32Array;
  normal: Float32Array;
  count: number;
  direct: Float32Array;
  indirect: Float32Array;
  next: Int32Array;
  chunk: number;
  settings: BakeSettings;
  seed: number;
}

const job = workerData as Job;
const tracer = new Tracer(job.scene, job.seed);
const { position: P, normal: N, direct, indirect, settings } = job;
const chunks = Math.ceil(job.count / job.chunk);

for (;;) {
  const c = Atomics.add(job.next, 0, 1);
  if (c >= chunks) break;
  // Seed per chunk, so the result does not depend on which thread took the chunk.
  tracer.reseed(job.seed * 7919 + c);
  const end = Math.min(job.count, (c + 1) * job.chunk);
  for (let i = c * job.chunk; i < end; i++) {
    const k = i * 3;
    tracer.direct(
      P[k],
      P[k + 1],
      P[k + 2],
      N[k],
      N[k + 1],
      N[k + 2],
      settings.bulbSamples,
      settings.areaSamples,
    );
    direct[k] = tracer.dr;
    direct[k + 1] = tracer.dg;
    direct[k + 2] = tracer.db;
    // Light from promoted surfaces has bounced once, so it counts as indirect.
    indirect[k] = tracer.pr;
    indirect[k + 1] = tracer.pg;
    indirect[k + 2] = tracer.pb;
    tracer.indirect(
      P[k],
      P[k + 1],
      P[k + 2],
      N[k],
      N[k + 1],
      N[k + 2],
      settings.paths,
      settings.maxDepth,
    );
    indirect[k] += tracer.ir;
    indirect[k + 1] += tracer.ig;
    indirect[k + 2] += tracer.ib;
  }
  parentPort?.postMessage(end - c * job.chunk);
}
