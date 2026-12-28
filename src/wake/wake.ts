/**
 * Waking a scan: from captured colours to a room that can be relit.
 *
 * Stage 1, the light: work out what light was arriving at every surfel when the room was
 * captured, find the lamps the scan does not show, and divide the light out to get each
 * surface's own colour.
 */
import { surfelAreas } from '../light/area.ts';
import { surfelRims } from '../light/rims.ts';
import { smoothOverSurface } from '../light/smooth.ts';
import { createSurfels, type Room, type RoomEmitter, type Surfels } from '../scan/room.ts';
import { buildDiskBvh } from '../trace/bvh.ts';
import { type BrightSet, brightSet, type GatherSettings, type Lamp, luminance } from './gather.ts';
import { runWakeJob, type WakeJob } from './jobs.ts';
import { type Bounded, brightClusters, buildTiles, fitIntensities, overTiles } from './lamps.ts';

type Shareable = Float32Array | Float64Array | Int32Array | Uint32Array | Uint16Array | Uint8Array;

/** How the heavy steps are run: on this thread, or shared between worker threads. */
export interface WakeRunner {
  /** A zeroed array that the threads can all write to. */
  floats: (n: number) => Float32Array;
  /** A copy of an array that the threads can all read. */
  share: <T extends Shareable>(a: T) => T;
  run: (job: WakeJob, onProgress?: (surfels: number) => void) => Promise<void>;
}

/** Runs everything on the calling thread. */
export const inlineRunner: WakeRunner = {
  floats: (n) => new Float32Array(n),
  share: (a) => a,
  run: async (job, onProgress) => runWakeJob(job, onProgress),
};

export interface WakeOptions {
  gather?: Partial<GatherSettings>;
  /** Surfels this many times brighter than the average are sampled one by one. */
  brightFactor?: number;
  /**
   * Gathered light is averaged over this share of the distance to what a surfel sees, and
   * over no more than `smooth` surfel radii.
   */
  smoothPerReach?: number;
  smooth?: number;
  /** As `smooth`, for the light from bright surfaces, which has sharper shadows. */
  smoothBright?: number;
  /** Cut off the parts of disks that hang over rims (default true). */
  rims?: boolean;
  /** No surface reflects more than this share of the light it receives. */
  maxAlbedo?: number;
  /** A surfel that sends out this many times the light it receives glows by itself. */
  glowAt?: number;
  /** The colour assumed for surfaces that glow, whose own colour cannot be seen. */
  glowAlbedo?: number;
  /** A glowing patch that gives less than this share of the room's light is not a light. */
  minLightShare?: number;
  runner?: WakeRunner;
  onProgress?: (stage: string, done: number, total: number) => void;
}

/** The light that the capture itself shows arriving at every surfel. */
export interface CapturedLight {
  /** Surface area each surfel stands for, m². */
  areas: Float32Array;
  bright: BrightSet;
  /** Irradiance gathered from the captured colours of all other surfels, rgb. */
  gathered: Float32Array;
  /** Harmonic mean distance to what each surfel sees, metres. */
  reach: Float32Array;
  /** The job the gather ran as: its shared arrays serve the later steps too. */
  job: WakeJob;
  runner: WakeRunner;
}

/**
 * Gathers the captured light: for every surfel, the irradiance it received from all the
 * surfaces the scan shows, with every bounce included (see gather.ts).
 */
export async function capturedLight(scan: Room, opts: WakeOptions = {}): Promise<CapturedLight> {
  const s: Surfels = scan.surfels;
  const n = s.count;
  const runner = opts.runner ?? inlineRunner;
  const areas = surfelAreas(s);

  // Bright surfels: far above the average radiance (weighted by area).
  let mean = 0;
  let area = 0;
  for (let i = 0; i < n; i++) {
    mean += luminance(s.color, i) * areas[i];
    area += areas[i];
  }
  mean /= area || 1;
  const factor = opts.brightFactor ?? 6;
  const mask = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (luminance(s.color, i) > factor * mean) mask[i] = 1;
  // Disks hang over the rims of their surfaces; cut that off, or openings look too narrow.
  const rims2 = opts.rims === false ? undefined : new Float32Array(n * 4).fill(Infinity);
  const rims = opts.rims === false ? undefined : surfelRims(s, 0, n, { second: rims2 });
  const bright = brightSet(s, mask, rims, rims2);

  const bvh = buildDiskBvh(s.position, s.normal, s.radius, n, rims, rims2);
  const job: WakeJob = {
    kind: 'gather',
    count: n,
    position: runner.share(s.position),
    normal: runner.share(s.normal),
    radius: runner.share(s.radius),
    color: runner.share(s.color),
    bvh: {
      bounds: runner.share(bvh.bounds),
      left: runner.share(bvh.left),
      count: runner.share(bvh.count),
      order: runner.share(bvh.order),
      disks: runner.share(bvh.disks),
      clip: bvh.clip && runner.share(bvh.clip),
    },
    bright: {
      mask: runner.share(bright.mask),
      index: runner.share(bright.index),
      cdf: runner.share(bright.cdf),
      chance: runner.share(bright.chance),
      bvh: {
        bounds: runner.share(bright.bvh.bounds),
        left: runner.share(bright.bvh.left),
        count: runner.share(bright.bvh.count),
        order: runner.share(bright.bvh.order),
        disks: runner.share(bright.bvh.disks),
        clip: bright.bvh.clip && runner.share(bright.bvh.clip),
      },
      clip: bright.clip && runner.share(bright.clip),
    },
    settings: { rays: 64, brightSamples: 48, seed: 1, ...opts.gather },
    dim: runner.floats(n * 3),
    lit: runner.floats(n * 3),
    reach: runner.floats(n),
    lamp: { position: [0, 0, 0], radius: 0.03 },
    light: runner.floats(n),
    next: runner.share(new Int32Array(1)),
    chunk: 1024,
  };
  let done = 0;
  await runner.run(job, (k) => {
    done += k;
    opts.onProgress?.('captured light', done, n);
  });

  // Average the gathered light over neighbouring surfels, as far as it stays even: a fifth
  // of the distance to what the surfel sees. Light from the bright surfaces has sharper
  // shadows and is averaged over less.
  const per = opts.smoothPerReach ?? 0.2;
  const smoothed = (values: Float32Array, most: number) => {
    const radius = new Float32Array(n);
    for (let i = 0; i < n; i++) radius[i] = Math.min(most * s.radius[i], per * job.reach[i]);
    return smoothOverSurface(s.position, s.normal, new Uint8Array(n), values, radius);
  };
  const dim = smoothed(job.dim, opts.smooth ?? 4);
  const lit = smoothed(job.lit, opts.smoothBright ?? 3);
  const gathered = new Float32Array(n * 3);
  for (let k = 0; k < n * 3; k++) gathered[k] = dim[k] + lit[k];
  return { areas, bright, gathered, reach: new Float32Array(job.reach), job, runner };
}

/** A lamp that the scan does not show, as found. */
export interface FoundLamp {
  position: [number, number, number];
  /** Radius of the glowing sphere it is taken to be, metres. */
  radius: number;
  /** Radiant intensity, rgb: the irradiance at distance d facing it is intensity / d². */
  intensity: [number, number, number];
  /** How far the bright surfaces around it (its shade) reach from it, metres. */
  shade: number;
}

/**
 * A surfel this dark for the light that reaches the place is covered by something (the
 * floor under a rug): the capture says nothing about its colour.
 */
const COVERED = 0.005;

export interface LampSearch {
  lamps: FoundLamp[];
  /** Irradiance from the lamps, rgb per surfel. */
  light: Float32Array;
  /** How many places a lamp was looked for in. */
  candidates: number;
}

/**
 * Finds the lamps the scan does not show (see lamps.ts): a candidate at the centre of
 * every cluster of bright surfels that wraps around its centre, then the intensities that
 * make the surface colours come out even and no surface reflect more than it receives.
 */
export async function findLamps(
  scan: Room,
  cap: CapturedLight,
  opts: WakeOptions = {},
): Promise<LampSearch> {
  const s = scan.surfels;
  const n = s.count;
  const clusters = brightClusters(s, cap.areas, cap.bright.mask)
    .filter((c) => c.members.length >= 12 && c.enclosure > 0.2)
    .slice(0, 16);
  const places: Lamp[] = clusters.map((c) => ({
    position: c.centre,
    // The bulb is small against the shade around it.
    radius: Math.max(0.005, Math.min(0.03, 0.3 * c.clearance)),
  }));
  const light: Float32Array[] = [];
  let done = 0;
  for (const lamp of places) {
    cap.job.kind = 'lamp';
    cap.job.lamp = lamp;
    cap.job.next[0] = 0;
    await cap.runner.run(cap.job);
    light.push(new Float32Array(cap.job.light));
    opts.onProgress?.('hidden lamps', ++done, places.length);
  }
  const total = new Float32Array(n * 3);
  if (places.length === 0) return { lamps: [], light: total, candidates: 0 };

  // Surfels within a hand's width of a candidate are left out of the tiles: the light
  // there swings too much with the exact place of the lamp. So are covered surfels.
  const use = new Uint8Array(n).fill(1);
  for (const g of light) for (let i = 0; i < n; i++) if (g[i] > 50) use[i] = 0;
  for (let i = 0; i < n; i++) {
    if (Math.PI * luminance(s.color, i) < COVERED * luminance(cap.gathered, i)) use[i] = 0;
  }
  const tiles = buildTiles(s, cap.areas, use, cap.gathered);
  const tileLight = light.map((g) => overTiles(tiles, cap.areas, g));
  const most = opts.maxAlbedo ?? 0.9;
  const solve = (which: number[]) => {
    // Bounded pieces: every tile, and for every candidate the part of its own cluster
    // that its lamp lights (the inside of the shade), which counts for many.
    const pieces = tiles.count + which.length;
    const bounded: Bounded = {
      color: new Float32Array(pieces * 3),
      gathered: new Float32Array(pieces * 3),
      light: which.map(() => new Float32Array(pieces)),
      weight: new Float32Array(pieces).fill(1, 0, tiles.count),
    };
    bounded.color.set(tiles.color);
    bounded.gathered.set(tiles.gathered);
    which.forEach((k, q) => {
      bounded.light[q].set(tileLight[k]);
    });
    which.forEach((k, q) => {
      const t = tiles.count + q;
      let area = 0;
      for (const i of clusters[k].members) {
        if (light[k][i] <= 0) continue;
        const a = cap.areas[i];
        area += a;
        for (let c = 0; c < 3; c++) {
          bounded.color[t * 3 + c] += s.color[i * 3 + c] * a;
          bounded.gathered[t * 3 + c] += cap.gathered[i * 3 + c] * a;
        }
        which.forEach((m, r) => {
          bounded.light[r][t] += light[m][i] * a;
        });
      }
      if (area <= 0) return;
      for (let c = 0; c < 3; c++) {
        bounded.color[t * 3 + c] /= area;
        bounded.gathered[t * 3 + c] /= area;
      }
      for (let r = 0; r < which.length; r++) bounded.light[r][t] /= area;
      bounded.weight[t] = 20;
    });
    const x = fitIntensities(
      tiles.color,
      tiles.gathered,
      which.map((k) => tileLight[k]),
      tiles.pairs,
      { bounded, maxAlbedo: most },
    ).intensity;
    // What each candidate's own shade needs of it: the intensity below which the shade
    // would reflect more than it receives, with the other lamps as fitted.
    const need = which.map((_, q) => {
      const t = tiles.count + q;
      let short = (Math.PI * luminance(bounded.color, t)) / most - luminance(bounded.gathered, t);
      for (let r = 0; r < which.length; r++) {
        if (r !== q) short -= luminance(x, r) * bounded.light[r][t];
      }
      const g = bounded.light[q][t];
      return g > 0 ? Math.max(0, short / g) : 0;
    });
    return { x, need };
  };

  // Fit all candidates, then drop those that come out faint against the brightest and
  // those whose own shade does not need them: bright surfaces around a point are a lamp
  // only if the light seen in the scan cannot account for them. Fit again until none drops.
  let which = places.map((_, k) => k);
  let x: Float64Array = new Float64Array(0);
  for (let round = 0; round < 6 && which.length > 0; round++) {
    const result = solve(which);
    x = result.x;
    let top = 0;
    for (let q = 0; q < which.length; q++) top = Math.max(top, luminance(x, q));
    const kept = which.filter((_, q) => {
      const power = luminance(x, q);
      return power > 0.05 * top && result.need[q] > 0.25 * power;
    });
    if (kept.length === which.length) break;
    which = kept;
    if (which.length === 0) x = new Float64Array(0);
  }
  const lamps: FoundLamp[] = which.map((k, q) => {
    const c = clusters[k];
    let shade = 0;
    for (const i of c.members) {
      shade = Math.max(
        shade,
        Math.hypot(
          s.position[i * 3] - c.centre[0],
          s.position[i * 3 + 1] - c.centre[1],
          s.position[i * 3 + 2] - c.centre[2],
        ),
      );
    }
    return {
      position: places[k].position,
      radius: places[k].radius,
      intensity: [x[q * 3], x[q * 3 + 1], x[q * 3 + 2]],
      shade,
    };
  });
  which.forEach((k, q) => {
    const g = light[k];
    for (let i = 0; i < n; i++) {
      if (g[i] === 0) continue;
      total[i * 3] += x[q * 3] * g[i];
      total[i * 3 + 1] += x[q * 3 + 1] * g[i];
      total[i * 3 + 2] += x[q * 3 + 2] * g[i];
    }
  });
  return { lamps, light: total, candidates: places.length };
}

export interface WakeResult {
  /** The room, ready to be lit anew: surface colours, glowing surfaces, lamps. */
  room: Room;
  lamps: FoundLamp[];
  /** The light that was arriving at every surfel at capture, rgb. */
  irradiance: Float32Array;
  /** 1 for surfels that got too little light for their colour to be told. */
  unlit: Uint8Array;
}

/**
 * Wakes a scan, as far as the light goes: every surfel gets its own colour with the light
 * of the capture taken out, the surfaces that glow are marked, and the lamps that the scan
 * does not show are put in. Objects are not separated yet: the room comes out in one piece.
 *
 * A surfel's captured radiance is L = ρ · E / π + (what it emits). E is known once the
 * captured light is gathered and the hidden lamps are found, so ρ = π · L / E. A surfel
 * that would have to reflect more than it receives glows by itself; it is given a neutral
 * colour, and what it sends out beyond that is its glow.
 */
export async function wake(scan: Room, opts: WakeOptions = {}): Promise<WakeResult> {
  const s = scan.surfels;
  const n = s.count;
  const cap = await capturedLight(scan, opts);
  const found = await findLamps(scan, cap, opts);
  const E = new Float32Array(n * 3);
  for (let k = 0; k < n * 3; k++) E[k] = cap.gathered[k] + found.light[k];

  const out = createSurfels(n);
  out.position.set(s.position);
  out.normal.set(s.normal);
  out.radius.set(s.radius);
  out.color.set(s.color);
  // How much of each surfel's light came straight from the lamps that were found.
  const bulbShare = new Uint8Array(n * 3);
  for (let k = 0; k < n * 3; k++) {
    if (E[k] > 0) bulbShare[k] = Math.round(255 * Math.min(1, found.light[k] / E[k]));
  }
  out.bulbShare = bulbShare;

  // Surfels with next to no light, and covered ones: their colour cannot be told from the
  // capture.
  let mean = 0;
  let radiance = 0;
  let area = 0;
  for (let i = 0; i < n; i++) {
    mean += luminance(E, i) * cap.areas[i];
    radiance += luminance(s.color, i) * cap.areas[i];
    area += cap.areas[i];
  }
  mean /= area || 1;
  radiance /= area || 1;
  const unlit = new Uint8Array(n);
  const glows = new Uint8Array(n);
  const glowAt = opts.glowAt ?? 1.3;
  const most = opts.maxAlbedo ?? 0.9;
  for (let i = 0; i < n; i++) {
    const e = luminance(E, i);
    const l = luminance(s.color, i);
    if (e < 0.02 * mean || Math.PI * l < COVERED * e) {
      unlit[i] = 1;
      continue;
    }
    // A surface that glows sends out more than it receives, and is brighter than the room
    // around it. (Where the gathered light falls short, in cracks and corners, surfaces
    // look as if they sent out too much, but they are dim.)
    if ((Math.PI * l) / e > glowAt && l > radiance) glows[i] = 1;
    for (let c = 0; c < 3; c++) {
      const ec = E[i * 3 + c];
      // A channel with no light of its own takes the overall ratio.
      const a = ec > 1e-4 * e ? (Math.PI * s.color[i * 3 + c]) / ec : (Math.PI * l) / e;
      out.albedo[i * 3 + c] = Math.min(most, Math.max(0, a));
    }
  }

  // Glowing surfaces: clusters of surfels that send out more than they receive.
  const emitters: RoomEmitter[] = found.lamps.map((lamp, k) => ({
    name: `lamp ${k + 1}`,
    object: 0,
    bulb: { position: lamp.position, intensity: lamp.intensity, radius: lamp.radius },
  }));
  const glowAlbedo = opts.glowAlbedo ?? 0.5;
  const emission = (i: number, c: number) =>
    Math.max(0, s.color[i * 3 + c] - (glowAlbedo * E[i * 3 + c]) / Math.PI);
  const clusters = brightClusters(s, cap.areas, glows).map((cluster) => {
    // A glow around a lamp (its shade) belongs to that lamp: one switch for both.
    const lamp = found.lamps.findIndex((l) => {
      let near = 0;
      for (const i of cluster.members) {
        const d = Math.hypot(
          s.position[i * 3] - l.position[0],
          s.position[i * 3 + 1] - l.position[1],
          s.position[i * 3 + 2] - l.position[2],
        );
        if (d < 1.2 * l.shade) near++;
      }
      return near * 2 > cluster.members.length;
    });
    // The light it gives off: π · emitted radiance · area.
    let power = 0;
    for (const i of cluster.members) {
      power +=
        Math.PI *
        cap.areas[i] *
        (0.2126 * emission(i, 0) + 0.7152 * emission(i, 1) + 0.0722 * emission(i, 2));
    }
    return { cluster, lamp, power };
  });
  // A glow that gives less than a thousandth of the room's light is left as a lit surface:
  // near a lamp, where the light is hardest to tell, small patches look as if they sent
  // out a little too much.
  let total = 0;
  for (const lamp of found.lamps) total += 4 * Math.PI * luminance(lamp.intensity, 0);
  for (const c of clusters) total += c.power;
  const least = (opts.minLightShare ?? 0.001) * total;
  let lights = 0;
  for (const { cluster, lamp, power } of clusters) {
    if (lamp < 0 && power < least) continue;
    let emitter = lamp;
    if (emitter < 0) {
      // The renderer has a fixed number of switches; glows past that share the last one.
      if (emitters.length < 16) emitters.push({ name: `light ${++lights}`, object: 0 });
      emitter = emitters.length - 1;
    }
    for (const i of cluster.members) {
      out.emitter[i] = emitter + 1;
      for (let c = 0; c < 3; c++) {
        out.albedo[i * 3 + c] = glowAlbedo;
        out.emission[i * 3 + c] = emission(i, c);
      }
    }
  }

  fillUnlit(out, unlit);

  const room: Room = {
    name: scan.name,
    surfels: out,
    objects: [
      {
        name: 'room',
        dynamic: false,
        density: 0,
        position: [0, 0, 0],
        rotation: [0, 0, 0, 1],
        first: 0,
        count: n,
        hulls: [],
      },
    ],
    emitters,
    shell: new Float32Array(0),
    meta: {
      ...scan.meta,
      source: 'woken',
      woken: {
        lamps: found.lamps.length,
        lampCandidates: found.candidates,
        lights: emitters.length,
      },
    },
  };
  return { room, lamps: found.lamps, irradiance: E, unlit };
}

/**
 * Gives surfels whose colour could not be told the colour of the nearest surfels that
 * face the same way and whose colour is known, looking further out step by step. What is
 * left after that gets the average colour of the room.
 */
function fillUnlit(s: Surfels, unlit: Uint8Array): void {
  const n = s.count;
  let todo: number[] = [];
  const sum = [0, 0, 0];
  let known = 0;
  for (let i = 0; i < n; i++) {
    if (unlit[i]) {
      todo.push(i);
      continue;
    }
    known++;
    for (let c = 0; c < 3; c++) sum[c] += s.albedo[i * 3 + c];
  }
  if (todo.length === 0) return;
  const average = known > 0 ? sum.map((v) => v / known) : [0.5, 0.5, 0.5];
  const P = s.position;
  const N = s.normal;
  const has = Uint8Array.from(unlit, (u) => (u ? 0 : 1));
  for (let pass = 0; pass < 6 && todo.length > 0; pass++) {
    // Cells grow with every pass: 3, 6, 12, ... radii.
    let r = 0;
    for (const i of todo) r += s.radius[i];
    const cell = (r / todo.length) * 3 * 2 ** pass;
    const grid = new Map<number, number[]>();
    const key = (x: number, y: number, z: number) =>
      (Math.floor(x / cell) * 73856093) ^
      (Math.floor(y / cell) * 19349663) ^
      (Math.floor(z / cell) * 83492791);
    for (let i = 0; i < n; i++) {
      if (!has[i]) continue;
      const h = key(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]);
      const list = grid.get(h);
      if (list) list.push(i);
      else grid.set(h, [i]);
    }
    const left: number[] = [];
    const filled: number[] = [];
    for (const i of todo) {
      let w = 0;
      let cr = 0;
      let cg = 0;
      let cb = 0;
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          for (let dz = -1; dz <= 1; dz++) {
            const list = grid.get(
              key(P[i * 3] + dx * cell, P[i * 3 + 1] + dy * cell, P[i * 3 + 2] + dz * cell),
            );
            if (!list) continue;
            for (const j of list) {
              if (
                N[i * 3] * N[j * 3] + N[i * 3 + 1] * N[j * 3 + 1] + N[i * 3 + 2] * N[j * 3 + 2] <
                0.7
              )
                continue;
              const d2 =
                (P[i * 3] - P[j * 3]) ** 2 +
                (P[i * 3 + 1] - P[j * 3 + 1]) ** 2 +
                (P[i * 3 + 2] - P[j * 3 + 2]) ** 2;
              if (d2 > cell * cell) continue;
              const k = 1 / (d2 + 1e-6);
              w += k;
              cr += k * s.albedo[j * 3];
              cg += k * s.albedo[j * 3 + 1];
              cb += k * s.albedo[j * 3 + 2];
            }
          }
        }
      }
      if (w === 0) {
        left.push(i);
        continue;
      }
      s.albedo[i * 3] = cr / w;
      s.albedo[i * 3 + 1] = cg / w;
      s.albedo[i * 3 + 2] = cb / w;
      filled.push(i);
    }
    // Surfels filled in this pass serve as known ones only from the next pass on.
    for (const i of filled) has[i] = 1;
    todo = left;
  }
  for (const i of todo) s.albedo.set(average, i * 3);
}
