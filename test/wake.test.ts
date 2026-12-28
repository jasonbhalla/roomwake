import { describe, expect, it } from 'vitest';
import { createSurfels } from '../src/scan/room.ts';
import { buildDiskBvh, DiskBvh } from '../src/trace/bvh.ts';
import { brightSet, gatherCaptured } from '../src/wake/gather.ts';
import { brightClusters, fitIntensities } from '../src/wake/lamps.ts';
import { scoreWake } from '../src/wake/measure.ts';
import { toScan } from '../src/wake/scan.ts';
import { wake } from '../src/wake/wake.ts';
import { BULB, smallRoom } from './helpers/small-room.ts';

describe('bright clusters', () => {
  it('groups touching surfels, and tells a shell around a point from a flat patch', () => {
    // A sphere of surfels facing inward at the origin, and a flat patch 2 m away.
    const shell = 200;
    const patch = 100;
    const s = createSurfels(shell + patch + 1);
    for (let i = 0; i < shell; i++) {
      // Points spread evenly over a sphere of radius 0.2.
      const y = 1 - (2 * (i + 0.5)) / shell;
      const r = Math.sqrt(1 - y * y);
      const a = i * 2.39996;
      const p = [Math.cos(a) * r, y, Math.sin(a) * r];
      s.position.set([p[0] * 0.2, p[1] * 0.2, p[2] * 0.2], i * 3);
      s.normal.set([-p[0], -p[1], -p[2]], i * 3);
      s.radius[i] = 0.03;
    }
    for (let i = 0; i < patch; i++) {
      const k = shell + i;
      s.position.set([2 + (i % 10) * 0.03, 0, Math.floor(i / 10) * 0.03], k * 3);
      s.normal.set([0, 1, 0], k * 3);
      s.radius[k] = 0.03;
    }
    // One more surfel, which is not marked and lies between the two.
    s.position.set([1, 0, 0], (shell + patch) * 3);
    s.normal.set([0, 1, 0], (shell + patch) * 3);
    s.radius[shell + patch] = 0.03;
    const mask = new Uint8Array(s.count).fill(1);
    mask[shell + patch] = 0;
    const areas = new Float32Array(s.count).fill(0.001);
    const clusters = brightClusters(s, areas, mask);
    expect(clusters.length).toBe(2);
    const [ball, flat] = clusters;
    expect(ball.members.length).toBe(shell);
    expect(Math.hypot(...ball.centre)).toBeLessThan(0.01);
    expect(ball.enclosure).toBeGreaterThan(0.95);
    expect(ball.clearance).toBeCloseTo(0.2, 2);
    expect(flat.members.length).toBe(patch);
    expect(flat.enclosure).toBeLessThan(0.01);
    expect(flat.area).toBeCloseTo(0.1, 5);
  });
});

describe('light gathered from bright surfels', () => {
  it('counts a bright disk once, also when another is aimed at past its rim', () => {
    // A surfel at the origin, facing up (set 2 mm low, since rays start 2 mm above it).
    // Far above it a bright disk of which half is cut off at a rim; close above it a small
    // bright disk, right on the way to the half that is cut off.
    const s = createSurfels(3);
    s.position.set([0, -0.002, 0, 0, 1, 0, 0.005, 0.05, 0]);
    s.normal.set([0, 1, 0, 0, -1, 0, 0, -1, 0]);
    s.radius.set([0.01, 0.2, 0.004]);
    s.color.set([0, 0, 0, 1, 1, 1, 1, 1, 1]);
    const mask = Uint8Array.from([0, 1, 1]);
    const rims = new Float32Array(12).fill(Infinity);
    rims.set([1, 0, 0, 0], 4);
    const bright = brightSet(s, mask, rims);
    const bvh = new DiskBvh(buildDiskBvh(s.position, s.normal, s.radius, 3, rims));
    bvh.frontOnly = true;
    const brightBvh = new DiskBvh(bright.bvh);
    brightBvh.frontOnly = true;
    const dim = new Float32Array(9);
    const lit = new Float32Array(9);
    gatherCaptured(s, bvh, bright, brightBvh, { rays: 8, brightSamples: 20000 }, 0, 1, dim, lit);
    // Half of a disk of radius a at height h straight above: π a² / (a² + h²) / 2. The
    // small one, of area A at distance d: A cos² / d².
    const far = (Math.PI * 0.04) / 1.04 / 2;
    const d2 = 0.05 ** 2 + 0.005 ** 2;
    const near = (Math.PI * 0.004 ** 2 * (0.05 ** 2 / d2)) / d2;
    expect(lit[1]).toBeGreaterThan(0.95 * (far + near));
    expect(lit[1]).toBeLessThan(1.05 * (far + near));
    expect(dim[1]).toBe(0);
  });
});

describe('lamp intensities', () => {
  // Tiles of four surfaces, each with one colour; two lamps whose light falls off across
  // the tiles in different ways; captured radiance L = ρ · (S + Σ x·G) / π.
  const tiles = 80;
  const truth = [2.5, 0.8];
  const rho = [0.2, 0.45, 0.6, 0.75];
  let state = 7;
  const rand = () => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
  const gathered = new Float32Array(tiles * 3);
  const color = new Float32Array(tiles * 3);
  const light = [new Float32Array(tiles), new Float32Array(tiles)];
  for (let t = 0; t < tiles; t++) {
    light[0][t] = 0.1 + 2 * rand() ** 3;
    light[1][t] = 0.1 + 3 * rand() ** 3;
    for (let c = 0; c < 3; c++) {
      gathered[t * 3 + c] = 0.5 + rand();
      const e = gathered[t * 3 + c] + truth[0] * light[0][t] + truth[1] * light[1][t];
      // A little noise on the captured colour.
      color[t * 3 + c] = ((rho[t % 4] * e) / Math.PI) * (1 + 0.02 * (rand() - 0.5));
    }
  }
  const a: number[] = [];
  const b: number[] = [];
  for (let t = 0; t < tiles; t++) {
    // Pairs within a surface, and one pair in five across surfaces, which is wrong.
    for (const step of [4, 8, 12]) {
      a.push(t);
      b.push((t + step) % tiles);
    }
    if (t % 5 === 0) {
      a.push(t);
      b.push((t + 1) % tiles);
    }
  }
  const pairs = { a: Uint32Array.from(a), b: Uint32Array.from(b) };

  it('are the ones that make tiles of one surface come out one colour', () => {
    const fit = fitIntensities(color, gathered, light, pairs);
    for (let k = 0; k < 2; k++) {
      for (let c = 0; c < 3; c++) {
        expect(fit.intensity[k * 3 + c]).toBeGreaterThan(truth[k] * 0.95);
        expect(fit.intensity[k * 3 + c]).toBeLessThan(truth[k] * 1.05);
      }
    }
    // A lamp that is not there gets nothing.
    const none = new Float32Array(tiles);
    for (let t = 0; t < tiles; t++) none[t] = rand();
    const three = fitIntensities(color, gathered, [...light, none], pairs);
    expect(three.intensity[6]).toBeLessThan(0.08);
    expect(three.intensity[0]).toBeGreaterThan(truth[0] * 0.9);
  });

  it('are at least what keeps a surface from reflecting more than it receives', () => {
    // No pairs at all: only the bound speaks. A piece with radiance 10 that gathers 5 and
    // gets 20 per unit of lamp must get (π · 10 / 0.9 − 5) / 20 from the lamp.
    const bounded = {
      color: new Float32Array([10, 10, 10]),
      gathered: new Float32Array([5, 5, 5]),
      light: [new Float32Array([20])],
      weight: new Float32Array([1]),
    };
    const fit = fitIntensities(
      new Float32Array(0),
      new Float32Array(0),
      [new Float32Array(0)],
      { a: new Uint32Array(0), b: new Uint32Array(0) },
      { bounded, maxAlbedo: 0.9 },
    );
    const least = ((Math.PI * 10) / 0.9 - 5) / 20;
    expect(fit.intensity[0]).toBeGreaterThan(least * 0.97);
    expect(fit.intensity[0]).toBeLessThan(least * 1.03);
  });
});

describe('waking a scan', () => {
  it('finds the hidden lamp, the glowing panel and the surface colours of a small room', async () => {
    const truth = await smallRoom();
    const scan = toScan(truth);
    // The scan holds positions in the world, the captured colour, and nothing else.
    expect(scan.emitters.length).toBe(0);
    expect(scan.objects.length).toBe(1);
    expect(Math.max(...scan.surfels.albedo)).toBe(0);
    expect(scan.surfels.color).toEqual(truth.surfels.color);

    const { room, lamps } = await wake(scan);
    const score = scoreWake(room, truth);

    // One lamp, where the bulb is, about as strong.
    expect(lamps.length).toBe(1);
    expect(score.falseLamps).toBe(0);
    expect(score.lamps[0].distance).toBeLessThan(0.03);
    expect(Math.abs(lamps[0].position[1] - BULB.position[1])).toBeLessThan(0.03);
    for (const ratio of score.lamps[0].ratio) {
      expect(ratio).toBeGreaterThan(0.6);
      expect(ratio).toBeLessThan(1.3);
    }
    // The panel is found as a light with a switch of its own; the shade goes with the lamp.
    expect(room.emitters.map((e) => e.name)).toEqual(['lamp 1', 'light 1']);
    expect(score.glowFound).toBeGreaterThan(0.75);
    expect(score.glowRight).toBeGreaterThan(0.9);
    // Surface colours: far closer than the captured colours are, however they are scaled.
    expect(score.lit.medianRelative).toBeLessThan(0.1);
    expect(score.lit.within20).toBeGreaterThan(0.85);
    expect(score.lit.meanError).toBeLessThan(0.4 * score.capturedAsAlbedo.meanError);
    // The woken room is a valid room that keeps every surfel in its place.
    expect(room.surfels.count).toBe(scan.surfels.count);
    expect(room.surfels.position).toEqual(scan.surfels.position);
  }, 60_000);

  it('scores the truth against itself as exact', async () => {
    const truth = await smallRoom(0.08);
    const score = scoreWake(truth, truth);
    expect(score.lit.meanError).toBe(0);
    expect(score.lit.within10).toBe(1);
    expect(score.glowFound).toBe(1);
    expect(score.glowRight).toBe(1);
    expect(score.lamps[0].distance).toBeLessThan(1e-6);
    expect(score.lamps[0].ratio).toEqual([1, 1, 1]);
  }, 60_000);
});
