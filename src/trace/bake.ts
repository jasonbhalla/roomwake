/**
 * Works out the light at many points on all CPU cores (Node only). See irradiance.ts for
 * the method.
 */
import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';
import { smoothOverSurface } from '../light/smooth.ts';
import {
  type BakeSettings,
  buildPointGrid,
  type PointGrid,
  Tracer,
  type TraceScene,
} from './irradiance.ts';

/** The points to light: one per surfel of the scan to be. */
export interface BakePoints {
  count: number;
  position: Float32Array;
  normal: Float32Array;
  albedo: Float32Array;
  /** Triangle of the scene each point lies on. */
  triangle: Uint32Array;
  /** Largest distance between neighbouring points of one surface, in metres. */
  spacing: number;
  /** Largest radius over which the bounced light at point i may be averaged, in metres. */
  smooth: (i: number) => number;
}

export interface BakeResult {
  /** Irradiance straight from the bulbs and the glowing surfaces, rgb per point. */
  direct: Float32Array;
  /** Irradiance that bounced off at least one surface first, rgb per point. */
  indirect: Float32Array;
  /** Share of the rays that landed where no point could be read (should be near zero). */
  lost: number;
}

/**
 * Bounced light is averaged over this share of the distance to what a point sees (and never
 * over more than `BakePoints.smooth`): it changes slowly in the open and quickly in corners
 * and under things, and averaging must not blur that.
 */
const SMOOTH_PER_REACH = 0.2;
/** Points that are averaged over less get up to this many times the rays instead. */
const MOST_EXTRA_RAYS = 8;
/** ... unless the bounced light they receive is below this (sum of rgb). */
const DARK = 0.02;

/** One pass over all points, shared between threads. */
export interface BakeJob {
  pass: 'direct' | 'walk' | 'gather';
  scene: TraceScene;
  grid: PointGrid;
  /** Surface (scene part) of every triangle. */
  surface: Uint32Array;
  settings: BakeSettings;
  seed: number;
  /** Out of 'direct': light from bulbs and glowing surfaces, and from promoted surfaces. */
  direct: Float32Array;
  promoted: Float32Array;
  /** Albedo × (direct + promoted), read by 'walk' and 'gather'. */
  lit: Float32Array;
  /** Albedo × the first estimate of the bounced light, read by 'gather'. */
  bounced: Float32Array;
  /** Out of 'walk' and 'gather': bounced light, and the reach of every point. */
  out: Float32Array;
  reach: Float32Array;
  /** Largest averaging radius of every point. */
  smooth: Float32Array;
  /** Rays landed and rays lost, per thread slot. */
  tally: Float64Array;
  next: Int32Array;
  chunk: number;
}

/** The radius over which the bounced light of a point is averaged. */
function smoothRadius(most: number, reach: number): number {
  return Math.min(most, SMOOTH_PER_REACH * reach);
}

/** Takes chunks of points from the shared counter until none are left. */
export function runBakeJob(job: BakeJob, slot: number, onChunk?: (points: number) => void): void {
  const tracer = new Tracer(job.scene, job.seed);
  const { grid, surface, settings, direct, promoted, lit, bounced, out, reach } = job;
  const P = grid.position;
  const N = grid.normal;
  const chunks = Math.ceil(grid.count / job.chunk);
  const salt = job.pass === 'direct' ? 7919 : job.pass === 'walk' ? 104729 : 1299709;
  for (;;) {
    const c = Atomics.add(job.next, 0, 1);
    if (c >= chunks) break;
    // Seed per chunk, so the result does not depend on which thread took the chunk.
    tracer.reseed(Math.imul(job.seed, salt) + c);
    const end = Math.min(grid.count, (c + 1) * job.chunk);
    for (let i = c * job.chunk; i < end; i++) {
      const k = i * 3;
      if (job.pass === 'direct') {
        tracer.direct(P[k], P[k + 1], P[k + 2], N[k], N[k + 1], N[k + 2], settings.bulbSamples);
        direct[k] = tracer.dr;
        direct[k + 1] = tracer.dg;
        direct[k + 2] = tracer.db;
        promoted[k] = tracer.pr;
        promoted[k + 1] = tracer.pg;
        promoted[k + 2] = tracer.pb;
      } else if (job.pass === 'walk') {
        tracer.walk(
          P[k],
          P[k + 1],
          P[k + 2],
          N[k],
          N[k + 1],
          N[k + 2],
          settings.paths,
          grid,
          surface,
          lit,
        );
        out[k] = tracer.ir;
        out[k + 1] = tracer.ig;
        out[k + 2] = tracer.ib;
        reach[i] = tracer.reach;
      } else {
        let rays = 0;
        let r = 0;
        let g = 0;
        let b = 0;
        let near = 0;
        let want = settings.rays;
        // Up to two rounds: the first tells how far the point sees, and with that how
        // much its light will be averaged; the less, the more rays it gets.
        for (let round = 0; round < 2 && want > 0; round++) {
          tracer.gather(
            P[k],
            P[k + 1],
            P[k + 2],
            N[k],
            N[k + 1],
            N[k + 2],
            want,
            grid,
            surface,
            lit,
            bounced,
          );
          const across = Math.max(1, Math.round(Math.sqrt(want)));
          const shot = across * Math.max(1, Math.ceil(want / across));
          r += tracer.ir * shot;
          g += tracer.ig * shot;
          b += tracer.ib * shot;
          near += shot / tracer.reach;
          rays += shot;
          const most = job.smooth[i];
          const radius = Math.max(smoothRadius(most, rays / near), most / 3);
          const times = Math.min(MOST_EXTRA_RAYS, (most / radius) ** 2);
          want = Math.round(settings.rays * times) - rays;
          // Not worth it for a few more rays, nor where next to no light arrives (places
          // pressed against other things).
          if (want < settings.rays / 2 || tracer.ir + tracer.ig + tracer.ib < DARK) want = 0;
        }
        out[k] = r / rays;
        out[k + 1] = g / rays;
        out[k + 2] = b / rays;
        reach[i] = near > 0 ? rays / near : Infinity;
      }
    }
    onChunk?.(end - c * job.chunk);
  }
  job.tally[slot * 2] += tracer.landed;
  job.tally[slot * 2 + 1] += tracer.lost;
}

function shared<T extends Float32Array | Int32Array | Uint32Array | Uint8Array>(a: T): T {
  const buffer = new SharedArrayBuffer(a.byteLength);
  const copy = new (a.constructor as new (b: SharedArrayBuffer) => T)(buffer);
  copy.set(a);
  return copy;
}

const floats = (n: number) => new Float32Array(new SharedArrayBuffer(n * 4));

/**
 * The light at every point. `surface` gives the surface (scene part) of every triangle of
 * the scene. With `threads: 0` everything runs on the calling thread.
 */
export async function bakeIrradiance(
  scene: TraceScene,
  surface: Uint32Array,
  points: BakePoints,
  settings: BakeSettings,
  opts: {
    threads?: number;
    seed?: number;
    onProgress?: (stage: string, done: number, total: number) => void;
  } = {},
): Promise<BakeResult> {
  const threads = opts.threads ?? Math.max(1, availableParallelism() - 1);
  const n = points.count;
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
    lightPos: shared(scene.lightPos),
    lightNormal: shared(scene.lightNormal),
    lightArea: shared(scene.lightArea),
    lightRadiance: shared(scene.lightRadiance),
    emissiveLights: scene.emissiveLights,
    promoted: shared(scene.promoted),
    bulbs: shared(scene.bulbs),
  };
  const sharedSurface = shared(surface);
  const pointSurface = new Uint32Array(new SharedArrayBuffer(n * 4));
  for (let i = 0; i < n; i++) pointSurface[i] = surface[points.triangle[i]];
  const grid = buildPointGrid(
    {
      count: n,
      position: shared(points.position),
      normal: shared(points.normal),
      albedo: shared(points.albedo),
      surface: pointSurface,
    },
    2.2 * points.spacing,
    (length) => new Int32Array(new SharedArrayBuffer(length * 4)),
  );
  const smooth = floats(n);
  for (let i = 0; i < n; i++) smooth[i] = points.smooth(i);
  const job: BakeJob = {
    pass: 'direct',
    scene: sharedScene,
    grid,
    surface: sharedSurface,
    settings,
    seed: opts.seed ?? 1,
    direct: floats(n * 3),
    promoted: floats(n * 3),
    lit: floats(n * 3),
    bounced: floats(n * 3),
    out: floats(n * 3),
    reach: floats(n),
    smooth,
    tally: new Float64Array(new SharedArrayBuffer(16 * Math.max(1, threads))),
    next: new Int32Array(new SharedArrayBuffer(4)),
    chunk: 1024,
  };

  const run = async (pass: BakeJob['pass'], stage: string) => {
    job.pass = pass;
    job.next[0] = 0;
    let done = 0;
    const progress = (points: number) => {
      done += points;
      opts.onProgress?.(stage, done, n);
    };
    if (threads === 0) {
      runBakeJob(job, 0, progress);
      return;
    }
    await Promise.all(
      Array.from({ length: threads }, (_, slot) => {
        return new Promise<void>((resolve, reject) => {
          const worker = new Worker(new URL('./bake-worker.ts', import.meta.url), {
            workerData: { job, slot },
          });
          worker.on('message', progress);
          worker.on('error', reject);
          worker.on('exit', (code) =>
            code === 0 ? resolve() : reject(new Error(`bake worker exited with code ${code}`)),
          );
        });
      }),
    );
  };
  const smoothed = (values: Float32Array) => {
    const radius = new Float32Array(n);
    for (let i = 0; i < n; i++) radius[i] = smoothRadius(smooth[i], job.reach[i]);
    return smoothOverSurface(points.position, points.normal, pointSurface, values, radius);
  };

  await run('direct', 'direct light');
  for (let k = 0; k < n * 3; k++) job.lit[k] = points.albedo[k] * (job.direct[k] + job.promoted[k]);

  await run('walk', 'bounced light, first estimate');
  const first = smoothed(job.out);
  for (let k = 0; k < n * 3; k++) job.bounced[k] = points.albedo[k] * first[k];

  await run('gather', 'bounced light');
  const indirect = smoothed(job.out);
  for (let k = 0; k < n * 3; k++) indirect[k] += job.promoted[k];

  let landed = 0;
  let lost = 0;
  for (let t = 0; t < job.tally.length; t += 2) {
    landed += job.tally[t];
    lost += job.tally[t + 1];
  }
  return { direct: new Float32Array(job.direct), indirect, lost: landed > 0 ? lost / landed : 0 };
}
