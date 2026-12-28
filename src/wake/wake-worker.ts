/** Worker thread for the wake pipeline (Node): runs chunks of a shared job. */
import { parentPort, workerData } from 'node:worker_threads';
import { runWakeJob, type WakeJob } from './jobs.ts';

const { job } = workerData as { job: WakeJob };
runWakeJob(job, (surfels) => parentPort?.postMessage(surfels));
