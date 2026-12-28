/**
 * Running a job on several threads (Node only).
 *
 * A job is a plain object whose large arrays live in shared memory; every thread gets the
 * same object and takes chunks of work from a counter inside it.
 */
import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';

type Shareable = Float32Array | Float64Array | Int32Array | Uint32Array | Uint16Array | Uint8Array;

/** A copy of the array in memory that threads can share. */
export function shared<T extends Shareable>(a: T): T {
  const buffer = new SharedArrayBuffer(a.byteLength);
  const copy = new (a.constructor as new (b: SharedArrayBuffer) => T)(buffer);
  copy.set(a);
  return copy;
}

/** A zeroed Float32Array in shared memory. */
export const sharedFloats = (n: number) => new Float32Array(new SharedArrayBuffer(n * 4));

/** As many threads as there are cores, less one for the caller. */
export const defaultThreads = () => Math.max(1, availableParallelism() - 1);

/**
 * Starts `threads` workers from the module at `url`, each with `{ job, slot }` as its
 * worker data, and resolves when all have exited. Numbers the workers post are handed to
 * `onMessage` (used for progress).
 */
export async function runWorkers(
  url: URL,
  job: unknown,
  threads: number,
  onMessage?: (value: number) => void,
): Promise<void> {
  await Promise.all(
    Array.from({ length: threads }, (_, slot) => {
      return new Promise<void>((resolve, reject) => {
        const worker = new Worker(url, { workerData: { job, slot } });
        if (onMessage) worker.on('message', onMessage);
        worker.on('error', reject);
        worker.on('exit', (code) =>
          code === 0 ? resolve() : reject(new Error(`worker exited with code ${code}`)),
        );
      });
    }),
  );
}
