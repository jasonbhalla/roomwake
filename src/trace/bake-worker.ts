/**
 * Worker thread for `bakeIrradiance`: takes chunks of points from a shared counter and
 * writes their light into shared arrays.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { type BakeJob, runBakeJob } from './bake.ts';

const { job, slot } = workerData as { job: BakeJob; slot: number };
runBakeJob(job, slot, (points) => parentPort?.postMessage(points));
