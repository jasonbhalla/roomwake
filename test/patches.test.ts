import { describe, expect, it } from 'vitest';
import {
  buildPatches,
  COVERED_BY_OTHER,
  COVERED_BY_OWN,
  coveredSurfels,
  SEALED,
} from '../src/light/patches.ts';
import { smallRoom } from './helpers/small-room.ts';

describe('patches', async () => {
  const room = await smallRoom();
  const s = room.surfels;
  const patches = buildPatches(room, { size: 0.3 });

  it('tell what lies under a thing of its own object from what lies under another', () => {
    const covered = coveredSurfels(room);
    const chest = room.objects.findIndex((o) => o.name === 'chest');
    let underRug = 0;
    let underChest = 0;
    for (let i = 0; i < s.count; i++) {
      if (s.object[i] !== 0 || s.normal[i * 3 + 1] < 0.9 || s.position[i * 3 + 1] > 0.002) continue;
      const x = s.position[i * 3];
      const z = s.position[i * 3 + 2];
      // Well inside the rug (part of the room itself) and well inside the chest's footprint.
      if (Math.abs(x - 0.3) < 0.6 && Math.abs(z - 0.3) < 0.4) {
        expect(covered[i]).toBe(COVERED_BY_OWN);
        underRug++;
      }
      if (Math.abs(x - 0.8) < 0.3 && Math.abs(z + 0.9) < 0.12) {
        expect(covered[i]).toBe(COVERED_BY_OTHER);
        underChest++;
      }
    }
    expect(underRug).toBeGreaterThan(100);
    expect(underChest).toBeGreaterThan(20);
    // Patches remember which thing lay on them, so that they wake when it is moved.
    let floorUnderChest = 0;
    for (let p = 0; p < patches.count; p++) {
      const by = patches.coveredBy[p];
      expect(by >= 0).toBe(patches.covered[p] === COVERED_BY_OTHER);
      if (by === chest && patches.object[p] === 0 && patches.normal[p * 3 + 1] > 0.9) {
        floorUnderChest++;
      }
    }
    expect(floorUnderChest).toBeGreaterThan(0);
  });

  it('keep what is sealed in the dark out of the light altogether', () => {
    // The floor under the rug never saw light: one patch of no size holds all of it.
    const sealed: number[] = [];
    for (let p = 0; p < patches.count; p++) if (patches.covered[p] === SEALED) sealed.push(p);
    expect(sealed.length).toBe(1);
    expect(patches.radius[sealed[0]]).toBe(0);
    expect(patches.samples.count[sealed[0]]).toBe(0);
    let members = 0;
    for (let i = 0; i < s.count; i++) {
      if (patches.member[i] !== sealed[0]) continue;
      members++;
      expect(patches.surfelPatches[i * 3]).toBe(sealed[0]);
      expect(patches.surfelWeights[i * 2]).toBe(255);
    }
    expect(members).toBeGreaterThan(100);
  });

  it('say what each patch sent, and how much of it came from bulbs and from surfaces', () => {
    const { captured, gathered, direct } = patches;
    expect(gathered).toBeDefined();
    expect(direct).toBeDefined();
    if (!gathered || !direct) return;
    // Sent out = glow + albedo × (light from bulbs + light from surfaces), patch by patch.
    let worst = 0;
    for (let p = 0; p < patches.count; p++) {
      if (patches.radius[p] === 0) continue;
      for (let c = 0; c < 3; c++) {
        const k = p * 3 + c;
        const sent = Math.PI * patches.emission[k] + patches.albedo[k] * (direct[k] + gathered[k]);
        worst = Math.max(worst, Math.abs(sent - captured[k]) / (captured[k] + 0.05));
        expect(gathered[k]).toBeGreaterThanOrEqual(0);
        expect(direct[k]).toBeGreaterThanOrEqual(0);
      }
    }
    expect(worst).toBeLessThan(0.02);
  });

  it('cover the surfaces of the room once', () => {
    let fromPatches = 0;
    for (let p = 0; p < patches.count; p++) fromPatches += Math.PI * patches.radius[p] ** 2;
    let fromSurfels = 0;
    for (let i = 0; i < s.count; i++) {
      if (patches.covered[patches.member[i]] !== SEALED) fromSurfels += patches.areas[i];
    }
    expect(Math.abs(fromPatches - fromSurfels) / fromSurfels).toBeLessThan(0.001);
    // The room is 3 × 2.4 × 3 m with a few things in it: some 50 to 60 m² of surface.
    expect(fromSurfels).toBeGreaterThan(48);
    expect(fromSurfels).toBeLessThan(62);
  });

  it('joins slivers to their neighbours', () => {
    const whole = buildPatches(room, { size: 0.3, least: 0 });
    expect(patches.count).toBeLessThan(whole.count);
    // The same surface is shared out, and every surfel still has its patch.
    const area = (p: typeof patches) => {
      let a = 0;
      for (let k = 0; k < p.count; k++) a += Math.PI * p.radius[k] ** 2;
      return a;
    };
    expect(area(patches)).toBeCloseTo(area(whole), 3);
    for (let i = 0; i < s.count; i++) {
      const p = patches.member[i];
      expect(p).toBeGreaterThanOrEqual(0);
      expect(p).toBeLessThan(patches.count);
      // A surfel stays with its own object and kind of cover.
      expect(patches.object[p]).toBe(s.object[i]);
      expect(patches.covered[p]).toBe(whole.covered[whole.member[i]]);
    }
    // What is left below the least size had no neighbour to join.
    const least = 0.06 * 0.3 * 0.3;
    const small = (p: typeof patches) => {
      let k = 0;
      for (let q = 0; q < p.count; q++) {
        const a = Math.PI * p.radius[q] ** 2;
        if (a > 0 && a < least) k++;
      }
      return k;
    };
    expect(small(patches)).toBeLessThan(0.5 * small(whole));
  });
});
