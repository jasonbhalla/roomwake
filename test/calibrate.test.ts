import { describe, expect, it } from 'vitest';
import { GAIN_RANGE, gainFloor, rowGain } from '../src/light/calibrate.ts';
import { buildPatches } from '../src/light/patches.ts';
import { referenceLight } from '../src/light/reference.ts';
import { smallRoom } from './helpers/small-room.ts';

describe('matching the live light to the capture', () => {
  /** Three patches; what each sends out as captured, and what each gathered. */
  const patches = (gathered: number[], covered = [0, 0, 0]) => ({
    count: 3,
    radius: new Float32Array([0.1, 0.1, 0.1]),
    captured: new Float32Array([1, 1, 1, 2, 2, 2, 4, 4, 4]),
    gathered: new Float32Array(gathered.flatMap((g) => [g, g, g])),
    covered: Uint8Array.from(covered),
  });
  const row = new Float32Array([0, 0.25, 0.125]); // gathers 0.25 × 2 + 0.125 × 4 = 1

  it('scales a row so that it gathers what the patch gathered when captured', () => {
    const p = patches([1.5, 1, 1]);
    const out = new Float32Array(3);
    rowGain(row, p, 0, [0, 0, 0], out);
    expect(Array.from(out)).toEqual([1.5, 1.5, 1.5]);
  });

  it('keeps the gain within its range', () => {
    const out = new Float32Array(3);
    rowGain(row, patches([10, 1, 1]), 0, [0, 0, 0], out);
    expect(out[0]).toBe(GAIN_RANGE);
    rowGain(row, patches([0.1, 1, 1]), 0, [0, 0, 0], out);
    expect(out[0]).toBe(1 / GAIN_RANGE);
  });

  it('leaves alone what was dark, what was covered, and rooms that do not say', () => {
    const out = new Float32Array(3);
    // Next to nothing gathered and next to nothing computed: no evidence either way.
    const dim = patches([0.002, 1, 1]);
    const floor = gainFloor({ ...dim, gathered: new Float32Array(9).fill(1) });
    rowGain(new Float32Array([0, 0.0001, 0]), dim, 0, floor, out);
    expect(out[0]).toBeGreaterThan(0.9);
    expect(out[0]).toBeLessThan(1.1);
    rowGain(row, patches([1.5, 1, 1], [2, 0, 0]), 0, [0, 0, 0], out);
    expect(Array.from(out)).toEqual([1, 1, 1]);
    rowGain(row, { count: 3, radius: dim.radius, captured: dim.captured }, 0, [0, 0, 0], out);
    expect(Array.from(out)).toEqual([1, 1, 1]);
  });

  it('makes the live light of a room at rest equal to its captured light', async () => {
    const room = await smallRoom();
    const p = buildPatches(room, { size: 0.3 });
    expect(p.gathered).toBeDefined();
    const captured = p.gathered as Float32Array;
    /** Light gathered by the open patches, live over captured, and the mean error. */
    const compare = (calibrate: boolean) => {
      const light = referenceLight(room, p, { calibrate });
      let live = 0;
      let was = 0;
      let error = 0;
      for (let i = 0; i < p.count; i++) {
        if (p.covered[i] !== 0) continue;
        const area = p.radius[i] ** 2;
        for (let c = 0; c < 3; c++) {
          live += area * light.gathered[i * 3 + c];
          was += area * captured[i * 3 + c];
          error += area * Math.abs(light.gathered[i * 3 + c] - captured[i * 3 + c]);
        }
      }
      return { ratio: live / was, error: error / was };
    };
    const raw = compare(false);
    const matched = compare(true);
    // The form factors alone are within a fifth; matched, within a few percent.
    expect(raw.ratio).toBeGreaterThan(0.8);
    expect(raw.ratio).toBeLessThan(1.2);
    expect(matched.ratio).toBeGreaterThan(0.97);
    expect(matched.ratio).toBeLessThan(1.03);
    expect(matched.error).toBeLessThan(0.06);
    expect(matched.error).toBeLessThan(raw.error);
  }, 60000);
});
