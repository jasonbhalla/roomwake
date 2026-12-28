/**
 * Matching the live light to the capture.
 *
 * The live light between patches is approximate: one number per patch, one visibility ray
 * for most pairs, thinned-out occluders, surface areas estimated from the surfels. Patch by
 * patch it gathers a little more or less light than there was. But a captured room says how
 * much light every patch received from other surfaces (`Patches.gathered`) and how much
 * every patch sent out (`Patches.captured`) when it was captured. So for each receiving
 * patch i, with the form factors F of the room as captured,
 *
 *   gain(i) = gathered(i) / Σ_j F(i, j) · captured(j)
 *
 * is what the patch's row of form factors is off by, and the renderer multiplies what the
 * patch gathers by it. With everything where it was captured and every light as it was,
 * the live light then settles at the captured light: patch i gathers gain(i) · Σ F captured
 * = gathered(i), and reflects what it reflected. (The weighting in `Patches.gathered` makes
 * that exact: reflected light is albedo times received light.) When things move or lights
 * change, the form factors and the radiosities change and the gain stays: it corrects how
 * the patch's surroundings are summed, not what is in them.
 *
 * The gain is per colour channel, kept within a factor of `GAIN_RANGE` of 1, and tends to 1
 * for patches that received next to nothing (a ratio of two small numbers says little).
 * Patches that something lay on at capture keep a gain of 1: they received nothing then,
 * and must receive their full share once they are uncovered.
 */

/** The gain stays between 1 / GAIN_RANGE and GAIN_RANGE. */
export const GAIN_RANGE = 2;
/** Patches that gathered less than this share of the room's average are barely corrected. */
const FLOOR_SHARE = 0.02;

export interface CapturedPatches {
  count: number;
  /** Disk radius per patch, for its area. */
  radius: Float32Array;
  captured: Float32Array;
  gathered?: Float32Array;
  /** Non-zero for patches that something lay on when the room was captured. */
  covered?: Uint8Array;
}

/**
 * The amount of gathered light, per channel, below which the gain fades to 1: a small share
 * of the room's area-weighted average.
 */
export function gainFloor(patches: CapturedPatches): [number, number, number] {
  const floor: [number, number, number] = [0, 0, 0];
  const gathered = patches.gathered;
  if (!gathered) return floor;
  let area = 0;
  for (let p = 0; p < patches.count; p++) {
    const a = patches.radius[p] * patches.radius[p];
    area += a;
    for (let c = 0; c < 3; c++) floor[c] += gathered[p * 3 + c] * a;
  }
  for (let c = 0; c < 3; c++) floor[c] = (FLOOR_SHARE * floor[c]) / (area || 1);
  return floor;
}

/**
 * The gain of patch i from its row of form factors, computed with everything where it was
 * captured. Writes rgb into `out` at `at`; 1 when the room does not say what was gathered.
 */
export function rowGain(
  row: Float32Array,
  patches: CapturedPatches,
  i: number,
  floor: [number, number, number],
  out: Float32Array,
  at = 0,
): void {
  const { captured, gathered, count } = patches;
  // A covered patch received next to nothing; that says nothing about its form factors.
  if (!gathered || patches.covered?.[i]) {
    out[at] = out[at + 1] = out[at + 2] = 1;
    return;
  }
  let r = 0;
  let g = 0;
  let b = 0;
  for (let j = 0; j < count; j++) {
    const f = row[j];
    if (f === 0) continue;
    r += f * captured[j * 3];
    g += f * captured[j * 3 + 1];
    b += f * captured[j * 3 + 2];
  }
  const sums = [r, g, b];
  for (let c = 0; c < 3; c++) {
    const gain = (gathered[i * 3 + c] + floor[c]) / (sums[c] + floor[c] || 1);
    out[at + c] = Math.min(GAIN_RANGE, Math.max(1 / GAIN_RANGE, gain));
  }
}
