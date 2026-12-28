/**
 * The light between patches as the renderer computes it on the GPU, redone on one thread
 * with everything where it was captured and every light as it was. For tests and for
 * measuring how close the live light is to the captured light; far too slow for a frame.
 */
import type { Room } from '../scan/room.ts';
import { gainFloor, rowGain } from './calibrate.ts';
import type { Patches } from './patches.ts';
import {
  buildOccluderBvh,
  capturePoses,
  formFactorRow,
  samplesToWorld,
  thinOccluders,
  toWorld,
  type WorldPatches,
} from './transport.ts';

export interface ReferenceOptions {
  /** Whether to match the gathered light to the capture (`calibrate.ts`). Default true. */
  calibrate?: boolean;
  /** Upper bound on the number of occluding disks, as in `LightTransport`. */
  maxOccluders?: number;
  /** Whether near patches exchange light between several of their surfels. Default true. */
  samples?: boolean;
  /** Whether neighbouring patches exchange light by rays. Default true. */
  rays?: boolean;
  /** Rounds of exchange; the light settles well within the default of 60. */
  rounds?: number;
  /**
   * Irradiance from the bulbs at every patch, rgb. Default: what the capture says
   * (`Patches.direct`), or none.
   */
  direct?: Float32Array;
}

export interface ReferenceLight {
  /** Form factors, one row per receiving patch. */
  factors: Float32Array;
  /** Gain per patch, rgb (all 1 without calibration). */
  gain: Float32Array;
  /** Irradiance every patch gathers from the others once the light has settled, rgb. */
  gathered: Float32Array;
  /** What every patch sends out, rgb. */
  radiosity: Float32Array;
}

export function referenceLight(
  room: Room,
  patches: Patches,
  opts: ReferenceOptions = {},
): ReferenceLight {
  const m = patches.count;
  const poses = capturePoses(room);
  const thin = thinOccluders(room, opts.maxOccluders, patches.member);
  const pw = toWorld(poses, patches.object, patches.position, patches.normal, m);
  const ow = toWorld(poses, thin.object, thin.position, thin.normal, thin.count);
  const area = new Float32Array(m);
  for (let p = 0; p < m; p++) area[p] = Math.PI * patches.radius[p] * patches.radius[p];
  const world: WorldPatches = {
    count: m,
    position: pw.position,
    normal: pw.normal,
    area,
    samples:
      opts.samples === false
        ? undefined
        : samplesToWorld(poses, patches.object, patches.samples, m),
    owner: opts.rays === false ? undefined : thin.patch,
    object: patches.object,
    occluderObject: thin.object,
  };
  const bvh = buildOccluderBvh({
    count: thin.count,
    position: ow.position,
    normal: ow.normal,
    radius: thin.radius,
  });

  const factors = new Float32Array(m * m);
  const gain = new Float32Array(m * 3).fill(1);
  const floor = gainFloor(patches);
  for (let i = 0; i < m; i++) {
    const row = factors.subarray(i * m, (i + 1) * m);
    formFactorRow(world, bvh, i, row);
    if (opts.calibrate !== false) rowGain(row, patches, i, floor, gain, i * 3);
  }

  const direct = opts.direct ?? patches.direct ?? new Float32Array(m * 3);
  let radiosity = new Float32Array(m * 3);
  const gathered = new Float32Array(m * 3);
  const gather = () => {
    for (let i = 0; i < m; i++) {
      let r = 0;
      let g = 0;
      let b = 0;
      const row = i * m;
      for (let j = 0; j < m; j++) {
        const f = factors[row + j];
        if (f === 0) continue;
        r += f * radiosity[j * 3];
        g += f * radiosity[j * 3 + 1];
        b += f * radiosity[j * 3 + 2];
      }
      gathered[i * 3] = r * gain[i * 3];
      gathered[i * 3 + 1] = g * gain[i * 3 + 1];
      gathered[i * 3 + 2] = b * gain[i * 3 + 2];
    }
  };
  for (let round = 0; round < (opts.rounds ?? 60); round++) {
    gather();
    const next = new Float32Array(m * 3);
    for (let k = 0; k < m * 3; k++) {
      next[k] = Math.PI * patches.emission[k] + patches.albedo[k] * (direct[k] + gathered[k]);
    }
    radiosity = next;
  }
  gather();
  return { factors, gain, gathered, radiosity };
}

/** Values per patch (rgb) as each surfel reads them: a blend of the three patches it names. */
export function atSurfels(patches: Patches, values: Float32Array, count: number): Float32Array {
  const out = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const w0 = patches.surfelWeights[i * 2] / 255;
    const w1 = patches.surfelWeights[i * 2 + 1] / 255;
    const w2 = Math.max(0, 1 - w0 - w1);
    const a = patches.surfelPatches[i * 3] * 3;
    const b = patches.surfelPatches[i * 3 + 1] * 3;
    const c = patches.surfelPatches[i * 3 + 2] * 3;
    for (let k = 0; k < 3; k++) {
      out[i * 3 + k] = w0 * values[a + k] + w1 * values[b + k] + w2 * values[c + k];
    }
  }
  return out;
}
