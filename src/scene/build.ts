/**
 * Builds a room from a synthetic scene (Node only).
 *
 * The surfels' captured colour is produced the honest way, by simulating the light. Everything else in the room made here is ground truth taken from the scene
 * description: albedo, object membership, emitters, collision shapes. It is the reference
 * that rooms recovered from scans are compared with.
 */
import { quatConjugate, quatRotate, sub, type Vec3 } from '../math/vec.ts';
import { Physics, simplifyHull } from '../physics/physics.ts';
import { createSurfels, type Room, type RoomObject } from '../scan/room.ts';
import { bakeIrradiance } from '../trace/bake.ts';
import { buildTriangleBvh } from '../trace/bvh.ts';
import {
  type BakeSettings,
  BULB_STRIDE,
  buildLights,
  Tracer,
  type TraceScene,
  triangleArea,
} from '../trace/irradiance.ts';
import { sampleSurfaces, triangleMaterials } from './sample.ts';
import { flatten, type Scene, type TriangleSoup } from './scene.ts';

export interface BuildOptions {
  /** Let the scene come to rest under gravity before capturing it. On unless set to false. */
  settle?: boolean;
  /** Base distance between surfels in metres. */
  spacing: number;
  bake: BakeSettings;
  /** Radius over which bounced light is averaged, in surfel radii. */
  smooth: number;
  seed?: number;
  threads?: number;
  onProgress?: (stage: string, done: number, total: number) => void;
}

export const QUALITY: Record<
  'draft' | 'good' | 'final',
  { spacing: number; smooth: number; bake: BakeSettings }
> = {
  draft: {
    spacing: 0.02,
    smooth: 4,
    bake: { bulbSamples: 12, paths: 12, rays: 48 },
  },
  good: {
    spacing: 0.01,
    smooth: 5,
    bake: { bulbSamples: 24, paths: 16, rays: 96 },
  },
  final: {
    spacing: 0.007,
    smooth: 5,
    bake: { bulbSamples: 48, paths: 24, rays: 192 },
  },
};

/** The scene as plain arrays for the light simulation. */
export function traceScene(scene: Scene, soup: TriangleSoup): TraceScene {
  const mats = triangleMaterials(soup);
  const bulbs: number[] = [];
  for (const e of scene.emitters) {
    if (!e.bulb) continue;
    const p = scene.objects[e.object].toWorld(e.bulb.position);
    bulbs.push(
      p[0],
      p[1],
      p[2],
      e.bulb.radius,
      e.bulb.intensity[0],
      e.bulb.intensity[1],
      e.bulb.intensity[2],
    );
  }
  if (bulbs.length % BULB_STRIDE !== 0) throw new Error('internal: bad bulb layout');
  const base: TraceScene = {
    bvh: buildTriangleBvh(soup.positions, soup.count),
    positions: soup.positions,
    normals: soup.normals,
    albedo: mats.albedo,
    emission: mats.emission,
    ...buildLights(soup.positions, soup.normals, mats.emission, soup.count),
    bulbs: Float32Array.from(bulbs),
  };

  // Promote small surfaces that a bulb lights very strongly (the lining of a lampshade):
  // from here on they are lights, with the radiance they reflect.
  const P = soup.positions;
  const N = soup.normals;
  const taps: [number, number][] = [
    [1 / 3, 1 / 3],
    [0.15, 0.15],
    [0.7, 0.15],
    [0.15, 0.7],
    [0.45, 0.1],
    [0.1, 0.45],
    [0.45, 0.45],
  ];
  /** Calls `f` with the place and normal of each tap on triangle t. */
  const eachTap = (
    t: number,
    f: (x: number, y: number, z: number, nx: number, ny: number, nz: number) => void,
  ) => {
    const i = t * 9;
    for (const [u, v] of taps) {
      const w = 1 - u - v;
      let nx = N[i] * w + N[i + 3] * u + N[i + 6] * v;
      let ny = N[i + 1] * w + N[i + 4] * u + N[i + 7] * v;
      let nz = N[i + 2] * w + N[i + 5] * u + N[i + 8] * v;
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl;
      ny /= nl;
      nz /= nl;
      f(
        P[i] * w + P[i + 3] * u + P[i + 6] * v,
        P[i + 1] * w + P[i + 4] * u + P[i + 7] * v,
        P[i + 2] * w + P[i + 5] * u + P[i + 8] * v,
        nx,
        ny,
        nz,
      );
    }
  };
  // Only a bulb can light a surface that strongly, so look at the bulbs alone first.
  const none = new Float32Array(0);
  const bulbsOnly = new Tracer(
    { ...base, lightPos: none, lightNormal: none, lightArea: none, lightRadiance: none },
    99,
  );
  const tracer = new Tracer(base, 99);
  const chosen: number[] = [];
  const direct: number[] = [];
  for (let t = 0; t < soup.count; t++) {
    if (triangleArea(P, t) > PROMOTE_MAX_AREA) continue;
    if (mats.emission[t * 3] + mats.emission[t * 3 + 1] + mats.emission[t * 3 + 2] > 0) continue;
    let r = 0;
    let g = 0;
    let b = 0;
    eachTap(t, (x, y, z, nx, ny, nz) => {
      bulbsOnly.direct(x, y, z, nx, ny, nz, 8);
      r += bulbsOnly.dr / taps.length;
      g += bulbsOnly.dg / taps.length;
      b += bulbsOnly.db / taps.length;
    });
    if (r + g + b < PROMOTE_MIN_IRRADIANCE) continue;
    // Its direct light in full: the bulbs again, with more rays, and the glowing surfaces.
    r = g = b = 0;
    eachTap(t, (x, y, z, nx, ny, nz) => {
      tracer.direct(x, y, z, nx, ny, nz, 32);
      r += tracer.dr / taps.length;
      g += tracer.dg / taps.length;
      b += tracer.db / taps.length;
    });
    chosen.push(t);
    direct.push(r, g, b);
  }
  const m = chosen.length;
  if (m === 0) return base;

  // The promoted surfaces also light each other (a lampshade is lit by its own lining,
  // many times over). Solve that small system exactly: the irradiance e of each is its
  // direct light plus what the others send, e = d + F ρ e.
  const radiance = new Float32Array(soup.count * 3);
  for (const t of chosen) radiance[t * 3] = radiance[t * 3 + 1] = radiance[t * 3 + 2] = 1;
  const unit: TraceScene = {
    ...base,
    ...buildLights(soup.positions, soup.normals, mats.emission, soup.count, radiance),
  };
  if (unit.lightArea.length - unit.emissiveLights !== m)
    throw new Error('internal: promoted triangles must each be one light');
  const factors = new Tracer(unit, 98);
  const F = new Float32Array(m * m);
  for (let j = 0; j < m; j++) {
    eachTap(chosen[j], (x, y, z, nx, ny, nz) => {
      for (let k = 0; k < m; k++) {
        if (k === j) continue;
        F[j * m + k] +=
          factors.lightFactor(unit.emissiveLights + k, x, y, z, nx, ny, nz) / taps.length;
      }
    });
  }
  const e = Float64Array.from(direct);
  const sent = new Float64Array(m * 3);
  for (let round = 0; round < 60; round++) {
    for (let k = 0; k < m; k++)
      for (let c = 0; c < 3; c++)
        sent[k * 3 + c] = (mats.albedo[chosen[k] * 3 + c] * e[k * 3 + c]) / Math.PI;
    for (let j = 0; j < m; j++) {
      for (let c = 0; c < 3; c++) {
        let sum = direct[j * 3 + c];
        for (let k = 0; k < m; k++) sum += F[j * m + k] * sent[k * 3 + c];
        e[j * 3 + c] = sum;
      }
    }
  }
  for (let k = 0; k < m; k++)
    for (let c = 0; c < 3; c++)
      radiance[chosen[k] * 3 + c] = (mats.albedo[chosen[k] * 3 + c] * e[k * 3 + c]) / Math.PI;
  return {
    ...base,
    ...buildLights(soup.positions, soup.normals, mats.emission, soup.count, radiance),
  };
}

/** Only triangles smaller than this (m²) are promoted to lights. */
const PROMOTE_MAX_AREA = 0.006;
/** ... and only when the bulbs give them more irradiance than this (sum of rgb). */
const PROMOTE_MIN_IRRADIANCE = 24;

/**
 * The objects of a scene with their collision shapes (one convex hull or sphere per part),
 * and the static geometry as triangles. Surfel ranges are left empty.
 */
export function collisionShapes(
  scene: Scene,
  soup: TriangleSoup,
): { objects: RoomObject[]; shell: Float32Array } {
  const objects: RoomObject[] = scene.objects.map((o) => ({
    name: o.name,
    dynamic: o.dynamic,
    density: o.density,
    ...(o.friction !== undefined ? { friction: o.friction } : {}),
    ...(o.restitution !== undefined ? { restitution: o.restitution } : {}),
    position: o.position,
    rotation: o.rotation,
    first: 0,
    count: 0,
    hulls: [],
  }));

  for (const o of scene.objects) {
    if (!o.dynamic) continue;
    const densities: number[] = [];
    for (const part of o.parts) {
      if (part.collider === 'none') continue;
      if (part.collider === 'sphere') {
        // The smallest sphere about the part's origin that holds the part.
        let r = 0;
        const P = part.mesh.positions;
        for (let i = 0; i < P.length; i += 3) r = Math.max(r, Math.hypot(P[i], P[i + 1], P[i + 2]));
        const sphere: { centre: Vec3; radius: number; density?: number } = {
          centre: part.position,
          radius: r,
        };
        if (part.density !== undefined) sphere.density = part.density;
        (objects[o.id].spheres ??= []).push(sphere);
        continue;
      }
      const seen = new Set<string>();
      const pts: number[] = [];
      const P = (part.collider === 'hull' ? part.mesh : part.collider).positions;
      for (let i = 0; i < P.length; i += 3) {
        const local: Vec3 = quatRotate(part.rotation, [P[i], P[i + 1], P[i + 2]]);
        const p: Vec3 = [
          local[0] + part.position[0],
          local[1] + part.position[1],
          local[2] + part.position[2],
        ];
        const id = `${Math.round(p[0] * 2000)},${Math.round(p[1] * 2000)},${Math.round(p[2] * 2000)}`;
        if (seen.has(id)) continue;
        seen.add(id);
        pts.push(p[0], p[1], p[2]);
      }
      objects[o.id].hulls.push(simplifyHull(Float32Array.from(pts)));
      densities.push(part.density ?? o.density);
    }
    if (densities.some((d) => d !== o.density)) objects[o.id].hullDensity = densities;
  }

  // Everything that does not move, as triangles.
  let shellCount = 0;
  for (let t = 0; t < soup.count; t++) if (!scene.objects[soup.object[t]].dynamic) shellCount++;
  const shell = new Float32Array(shellCount * 9);
  let k = 0;
  for (let t = 0; t < soup.count; t++) {
    if (scene.objects[soup.object[t]].dynamic) continue;
    shell.set(soup.positions.subarray(t * 9, t * 9 + 9), k * 9);
    k++;
  }
  return { objects, shell };
}

/**
 * Lets the scene come to rest under gravity and moves its objects to where they ended up.
 * A real room is at rest when it is scanned; this makes a modelled one the same, so that
 * nothing shifts the first time it is touched. Returns the largest distance anything
 * moved, in metres.
 */
export async function settleScene(scene: Scene, seconds = 6): Promise<number> {
  const { objects, shell } = collisionShapes(scene, flatten(scene));
  const room: Room = {
    name: scene.name,
    surfels: createSurfels(0),
    objects,
    emitters: [],
    shell,
    meta: {},
  };
  const physics = await Physics.create(room);
  for (let i = 0; i < objects.length; i++) physics.wake(i);
  for (let t = 0; t < seconds * 60 && (t < 30 || physics.moving); t++) physics.advance(1 / 60);
  let farthest = 0;
  for (const o of scene.objects) {
    if (!physics.movable(o.id)) continue;
    const p = physics.position(o.id);
    farthest = Math.max(
      farthest,
      Math.hypot(p[0] - o.position[0], p[1] - o.position[1], p[2] - o.position[2]),
    );
    o.position = p;
    o.rotation = physics.rotation(o.id);
  }
  physics.dispose();
  return farthest;
}

export async function buildRoom(scene: Scene, opts: BuildOptions): Promise<Room> {
  if (opts.settle !== false) await settleScene(scene);
  const soup = flatten(scene);
  const trace = traceScene(scene, soup);
  const samples = sampleSurfaces(soup, { spacing: opts.spacing, seed: opts.seed });
  const n = samples.count;

  let widest = 1;
  for (const { part } of soup.parts) widest = Math.max(widest, part.material.spacing ?? 1);
  const light = await bakeIrradiance(
    trace,
    soup.part,
    {
      count: n,
      position: samples.position,
      normal: samples.normal,
      albedo: samples.albedo,
      triangle: samples.triangle,
      spacing: opts.spacing * widest,
      // Bounced light is smooth: averaging it over a few surfel radii removes noise.
      smooth: (i) => samples.radius[i] * opts.smooth,
    },
    opts.bake,
    {
      threads: opts.threads,
      seed: opts.seed,
      onProgress: opts.onProgress,
    },
  );
  const indirect = light.indirect;

  // Order surfels by object, and along a space-filling curve within each object, so that
  // every object is one contiguous run and nearby surfels sit together.
  const key = new Float64Array(n);
  {
    let x0 = Infinity;
    let y0 = Infinity;
    let z0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    let z1 = -Infinity;
    for (let i = 0; i < n; i++) {
      x0 = Math.min(x0, samples.position[i * 3]);
      y0 = Math.min(y0, samples.position[i * 3 + 1]);
      z0 = Math.min(z0, samples.position[i * 3 + 2]);
      x1 = Math.max(x1, samples.position[i * 3]);
      y1 = Math.max(y1, samples.position[i * 3 + 1]);
      z1 = Math.max(z1, samples.position[i * 3 + 2]);
    }
    const size = Math.max(x1 - x0, y1 - y0, z1 - z0) || 1;
    for (let i = 0; i < n; i++) {
      const m = morton(
        ((samples.position[i * 3] - x0) / size) * 1023,
        ((samples.position[i * 3 + 1] - y0) / size) * 1023,
        ((samples.position[i * 3 + 2] - z0) / size) * 1023,
      );
      key[i] = samples.object[i] * 2 ** 30 + m;
    }
  }
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => key[a] - key[b]);

  const s = createSurfels(n);
  const bulbShare = new Uint8Array(n * 3);
  s.bulbShare = bulbShare;
  const collision = collisionShapes(scene, soup);
  const objects = collision.objects;
  for (let k = 0; k < n; k++) {
    const i = order[k];
    const id = samples.object[i];
    const o = scene.objects[id];
    if (objects[id].count === 0) objects[id].first = k;
    objects[id].count++;
    const inv = quatConjugate(o.rotation);
    const p = quatRotate(
      inv,
      sub(
        [samples.position[i * 3], samples.position[i * 3 + 1], samples.position[i * 3 + 2]],
        o.position,
      ),
    );
    const nn = quatRotate(inv, [
      samples.normal[i * 3],
      samples.normal[i * 3 + 1],
      samples.normal[i * 3 + 2],
    ]);
    s.position.set(p, k * 3);
    s.normal.set(nn, k * 3);
    s.radius[k] = samples.radius[i];
    s.object[k] = id;
    s.emitter[k] = samples.emitter[i];
    for (let c = 0; c < 3; c++) {
      const albedo = samples.albedo[i * 3 + c];
      const emission = samples.emission[i * 3 + c];
      const irradiance = light.direct[i * 3 + c] + indirect[i * 3 + c];
      s.albedo[k * 3 + c] = albedo;
      s.emission[k * 3 + c] = emission;
      s.color[k * 3 + c] = (albedo * irradiance) / Math.PI + emission;
      if (irradiance > 0) {
        bulbShare[k * 3 + c] = Math.round(255 * Math.min(1, light.bulb[i * 3 + c] / irradiance));
      }
    }
  }

  const { shell } = collision;

  return {
    name: scene.name,
    surfels: s,
    objects,
    emitters: scene.emitters.map((e) => ({ name: e.name, object: e.object, bulb: e.bulb })),
    shell,
    meta: {
      source: 'synthetic',
      note: 'Captured colour is simulated light; albedo, objects, emitters and collision shapes are ground truth from the scene description.',
      spacing: opts.spacing,
      bake: opts.bake,
      smooth: opts.smooth,
      seed: opts.seed ?? 1,
    },
  };
}

/** Interleaves the low 10 bits of x, y and z. */
function morton(x: number, y: number, z: number): number {
  const spread = (v: number) => {
    v = Math.max(0, Math.min(1023, v | 0));
    v = (v | (v << 16)) & 0x030000ff;
    v = (v | (v << 8)) & 0x0300f00f;
    v = (v | (v << 4)) & 0x030c30c3;
    v = (v | (v << 2)) & 0x09249249;
    return v;
  };
  return (spread(x) | (spread(y) << 1) | (spread(z) << 2)) >>> 0;
}
