/** Runs wake jobs on worker threads (Node only). */
import { defaultThreads, runWorkers, shared, sharedFloats } from '../node/threads.ts';
import type { WakeJob } from './jobs.ts';
import type { WakeRunner } from './wake.ts';

/** A runner that shares the job's arrays between `threads` worker threads. */
export function threadRunner(threads = defaultThreads()): WakeRunner {
  return {
    floats: sharedFloats,
    share: shared,
    run: (job: WakeJob, onProgress) =>
      runWorkers(new URL('./wake-worker.ts', import.meta.url), job, threads, onProgress),
  };
}
