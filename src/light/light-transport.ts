/**
 * Keeps the form-factor matrix on the GPU up to date, using a pool of web workers.
 *
 * On start it computes the whole matrix, streaming rows to the renderer as they finish, so
 * bounced light fills in over the first seconds. When objects move, the rows and columns of
 * their patches are recomputed first; `refreshAll` then brings everything else up to date
 * (other patches' views of each other change when something moves between them).
 */
import type { PatchData, Renderer } from '../render/renderer.ts';
import type { Room } from '../scan/room.ts';
import type { TransportJob, TransportResult, TransportSetup } from './transport-worker.ts';

export interface LightTransportOptions {
  /** Number of worker threads. */
  workers?: number;
  /** Upper bound on the number of occluding disks (the room's surfels are thinned to this). */
  maxOccluders?: number;
  /** Surface area a surfel stands for, as a multiple of its radius squared. */
  areaPerRadiusSquared?: number;
}

interface Pending {
  rows: Uint32Array;
  columns: Uint32Array;
}

export class LightTransport {
  private readonly renderer: Renderer;
  private readonly patches: PatchData;
  private readonly workers: Worker[] = [];
  private readonly idle: Worker[] = [];
  private urgent: Pending[] = [];
  private queue: Pending[] = [];
  private nextId = 1;
  /** Patch indices of each object. */
  private readonly objectPatches: number[][];
  /** Fraction of the first full computation that is done, 0..1. */
  progress = 0;
  private total = 0;
  private done = 0;
  onProgress?: (fraction: number) => void;

  constructor(
    room: Room,
    patches: PatchData,
    renderer: Renderer,
    opts: LightTransportOptions = {},
  ) {
    this.renderer = renderer;
    this.patches = patches;
    this.objectPatches = room.objects.map(() => []);
    for (let p = 0; p < patches.count; p++) this.objectPatches[patches.object[p]].push(p);

    // Occluders: every k-th surfel, enlarged to cover the same area.
    const s = room.surfels;
    const stride = Math.max(1, Math.ceil(s.count / (opts.maxOccluders ?? 90000)));
    const count = Math.ceil(s.count / stride);
    const occluders = {
      count,
      position: new Float32Array(count * 3),
      normal: new Float32Array(count * 3),
      radius: new Float32Array(count),
      object: new Uint16Array(count),
    };
    const grow = Math.sqrt(stride) * (stride > 1 ? 0.85 : 1);
    for (let k = 0; k < count; k++) {
      const i = k * stride;
      occluders.position.set(s.position.subarray(i * 3, i * 3 + 3), k * 3);
      occluders.normal.set(s.normal.subarray(i * 3, i * 3 + 3), k * 3);
      occluders.radius[k] = s.radius[i] * grow;
      occluders.object[k] = s.object[i];
    }
    const area = new Float32Array(patches.count);
    for (let p = 0; p < patches.count; p++)
      area[p] = Math.PI * patches.radius[p] * patches.radius[p];

    const setup: TransportSetup = {
      type: 'setup',
      patches: {
        count: patches.count,
        position: patches.position,
        normal: patches.normal,
        area,
        object: patches.object,
      },
      occluders,
    };
    const n = opts.workers ?? Math.max(1, Math.min(6, (navigator.hardwareConcurrency || 4) - 1));
    for (let i = 0; i < n; i++) {
      const worker = new Worker(new URL('./transport-worker.ts', import.meta.url), {
        type: 'module',
      });
      worker.onmessage = (event: MessageEvent<TransportResult>) => this.receive(worker, event.data);
      worker.postMessage(setup);
      this.workers.push(worker);
      this.idle.push(worker);
    }
  }

  /** Recomputes the whole matrix for the current poses, in the background. */
  refreshAll(): void {
    const n = this.patches.count;
    const chunk = 32;
    this.queue = [];
    // Interleave rows so that light fills in evenly across the room.
    const order = Array.from({ length: n }, (_, i) => i);
    for (let i = n - 1; i > 0; i--) {
      const j = (i * 7919 + 13) % (i + 1);
      const t = order[i];
      order[i] = order[j];
      order[j] = t;
    }
    for (let first = 0; first < n; first += chunk) {
      this.queue.push({
        rows: Uint32Array.from(order.slice(first, first + chunk)),
        columns: new Uint32Array(0),
      });
    }
    this.total = n;
    this.done = 0;
    this.pump();
  }

  /** Recomputes, ahead of everything else, the light to and from the given objects. */
  refreshObjects(objects: Iterable<number>): void {
    const list: number[] = [];
    for (const o of objects) for (const p of this.objectPatches[o] ?? []) list.push(p);
    if (list.length === 0) return;
    const chunk = 24;
    // Newer requests replace older ones that have not started.
    this.urgent = [];
    for (let first = 0; first < list.length; first += chunk) {
      const part = Uint32Array.from(list.slice(first, first + chunk));
      this.urgent.push({ rows: part, columns: part });
    }
    this.pump();
  }

  /** Whether background work is still running or waiting. */
  get busy(): boolean {
    return (
      this.urgent.length > 0 || this.queue.length > 0 || this.idle.length < this.workers.length
    );
  }

  private pump(): void {
    while (this.idle.length > 0) {
      const next = this.urgent.shift() ?? this.queue.shift();
      if (!next) return;
      const worker = this.idle.pop()!;
      const job: TransportJob = {
        type: 'job',
        id: this.nextId++,
        poses: this.renderer.poses.slice(),
        rows: next.rows,
        columns: next.columns,
      };
      worker.postMessage(job);
    }
  }

  private receive(worker: Worker, result: TransportResult): void {
    const n = this.patches.count;
    let at = 0;
    for (const row of result.rows) {
      this.renderer.setFormFactorRow(row, result.data.subarray(at, at + n));
      at += n;
    }
    for (const column of result.columns) {
      this.renderer.setFormFactorColumn(column, result.data.subarray(at, at + n));
      at += n;
    }
    if (result.columns.length === 0 && this.total > 0) {
      this.done += result.rows.length;
      this.progress = Math.min(1, this.done / this.total);
      this.onProgress?.(this.progress);
    }
    this.idle.push(worker);
    this.pump();
  }

  dispose(): void {
    for (const w of this.workers) w.terminate();
    this.workers.length = 0;
    this.idle.length = 0;
  }
}
