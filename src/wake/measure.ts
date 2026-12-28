/**
 * How close a woken room comes to the truth, for rooms whose truth is known (the test
 * rooms): the surface colours, the glowing surfaces and the lamps.
 */
import { quatRotate } from '../math/vec.ts';
import type { Room, RoomEmitter } from '../scan/room.ts';

/** Where an emitter's bulb is in the room. */
function bulbPosition(room: Room, e: RoomEmitter): [number, number, number] {
  const o = room.objects[e.object];
  const b = e.bulb as NonNullable<RoomEmitter['bulb']>;
  const p = quatRotate(o.rotation, b.position);
  return [p[0] + o.position[0], p[1] + o.position[1], p[2] + o.position[2]];
}

export interface AlbedoScore {
  /** Surfels (times three channels) that were compared. */
  count: number;
  /** Mean absolute error of the albedo, 0 to 1. */
  meanError: number;
  /** Median of |estimate − truth| / truth. */
  medianRelative: number;
  /** Shares of values within 10% and within 20% of the truth. */
  within10: number;
  within20: number;
}

export interface LampScore {
  name: string;
  /** Distance from the true bulb to the nearest lamp found, metres; Infinity if none. */
  distance: number;
  /** Found intensity over true intensity, rgb. */
  ratio: [number, number, number];
}

export interface WakeScore {
  /** Surfels whose colour the capture can tell: lit, and not glowing. */
  lit: AlbedoScore;
  /** The same surfels, had the captured colour been taken for the surface colour, scaled
   * as well as one number can scale it. */
  capturedAsAlbedo: AlbedoScore;
  /** Surfels that got next to no light at capture; their colour is a guess. */
  unlit: AlbedoScore;
  lamps: LampScore[];
  /** Lamps found that are not within 10 cm of a true bulb. */
  falseLamps: number;
  /** Of the surfels that truly glow, the share marked as glowing; and of those marked,
   * the share that truly glow. */
  glowFound: number;
  glowRight: number;
}

function albedoScore(
  estimate: (i: number, c: number) => number,
  truth: Float32Array,
  pick: (i: number) => boolean,
  n: number,
): AlbedoScore {
  const rel: number[] = [];
  let sum = 0;
  for (let i = 0; i < n; i++) {
    if (!pick(i)) continue;
    for (let c = 0; c < 3; c++) {
      const t = truth[i * 3 + c];
      const e = estimate(i, c);
      sum += Math.abs(e - t);
      rel.push(Math.abs(e - t) / Math.max(t, 0.02));
    }
  }
  const count = rel.length;
  rel.sort((a, b) => a - b);
  const share = (limit: number) => {
    let lo = 0;
    let hi = count;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (rel[mid] <= limit) lo = mid + 1;
      else hi = mid;
    }
    return count > 0 ? lo / count : 0;
  };
  return {
    count,
    meanError: count > 0 ? sum / count : 0,
    medianRelative: count > 0 ? rel[count >> 1] : 0,
    within10: share(0.1),
    within20: share(0.2),
  };
}

/**
 * Scores a woken room against the room it was made from. Surfel k of one must be surfel k
 * of the other (as with `toScan`).
 */
export function scoreWake(woken: Room, truth: Room): WakeScore {
  const w = woken.surfels;
  const t = truth.surfels;
  const n = t.count;
  if (w.count !== n) throw new Error('The two rooms do not have the same surfels.');
  const lum = (a: Float32Array, i: number) =>
    0.2126 * a[i * 3] + 0.7152 * a[i * 3 + 1] + 0.0722 * a[i * 3 + 2];
  let mean = 0;
  for (let i = 0; i < n; i++) mean += lum(t.color, i);
  mean /= n || 1;
  // Lit: the capture holds at least a hundredth of the room's average radiance, and the
  // true irradiance is not next to nothing (a black surface in good light counts).
  const lit = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (t.emitter[i] > 0) continue;
    const a = lum(t.albedo, i);
    if (a < 1e-3) continue;
    if (lum(t.color, i) / a > 0.02 * mean) lit[i] = 1;
  }
  const estimate = (i: number, c: number) => w.albedo[i * 3 + c];

  // The captured colour as albedo, with the one scale that makes its median right.
  const ratios: number[] = [];
  for (let i = 0; i < n; i += 7) {
    if (lit[i] && t.color[i * 3 + 1] > 0) ratios.push(t.albedo[i * 3 + 1] / t.color[i * 3 + 1]);
  }
  ratios.sort((a, b) => a - b);
  const scale = ratios.length > 0 ? ratios[ratios.length >> 1] : 1;

  const bulbs = truth.emitters.filter((e) => e.bulb);
  const used = new Set<number>();
  const lamps: LampScore[] = bulbs.map((e) => {
    const b = e.bulb as NonNullable<typeof e.bulb>;
    const at = bulbPosition(truth, e);
    let best = -1;
    let distance = Infinity;
    woken.emitters.forEach((f, k) => {
      if (!f.bulb) return;
      const p = bulbPosition(woken, f);
      const d = Math.hypot(p[0] - at[0], p[1] - at[1], p[2] - at[2]);
      if (d < distance) {
        distance = d;
        best = k;
      }
    });
    if (best < 0 || distance > 0.1) return { name: e.name, distance, ratio: [0, 0, 0] };
    used.add(best);
    const f = woken.emitters[best].bulb as NonNullable<typeof e.bulb>;
    return {
      name: e.name,
      distance,
      ratio: [
        f.intensity[0] / b.intensity[0],
        f.intensity[1] / b.intensity[1],
        f.intensity[2] / b.intensity[2],
      ],
    };
  });
  const falseLamps = woken.emitters.filter((e, k) => e.bulb && !used.has(k)).length;

  let glowTrue = 0;
  let glowMarked = 0;
  let glowBoth = 0;
  for (let i = 0; i < n; i++) {
    // Glowing surfaces that are hidden from everything do not count either way.
    const truly = t.emitter[i] > 0 && lum(t.color, i) > 0.02 * mean;
    const marked = w.emitter[i] > 0;
    if (truly) glowTrue++;
    if (marked) glowMarked++;
    if (truly && marked) glowBoth++;
  }
  return {
    lit: albedoScore(estimate, t.albedo, (i) => lit[i] === 1, n),
    capturedAsAlbedo: albedoScore(
      (i, c) => Math.min(1, t.color[i * 3 + c] * scale),
      t.albedo,
      (i) => lit[i] === 1,
      n,
    ),
    unlit: albedoScore(estimate, t.albedo, (i) => lit[i] === 0 && t.emitter[i] === 0, n),
    lamps,
    falseLamps,
    glowFound: glowTrue > 0 ? glowBoth / glowTrue : 1,
    glowRight: glowMarked > 0 ? glowBoth / glowMarked : 1,
  };
}

export interface ThingScore {
  /** Movable objects of the true room, and how many of them came out whole. */
  objects: number;
  whole: number;
  /**
   * For every true movable object, how well the best thing matches it: the area that is in
   * both over the area that is in either, 1 for a perfect match.
   */
  overlaps: { name: string; overlap: number }[];
  /** Of the area of what does not move, the share that came out as the room. */
  room: number;
  /** Things found, the room not counted. */
  things: number;
}

/**
 * Scores the things found in a scan (`segment`) against the objects of the room it was
 * made from: `thing[k]` is the thing of surfel k of the true room, 0 for the room itself.
 * An object came out whole when one thing overlaps it by `atLeast` or more. Surfels marked
 * in `leaveOut` are not counted: pass `hidden` of the segmentation to score only the
 * surface a camera can have seen.
 */
export function scoreThings(
  thing: Uint32Array,
  truth: Room,
  atLeast = 0.75,
  leaveOut?: Uint8Array,
): ThingScore {
  const t = truth.surfels;
  if (thing.length !== t.count) throw new Error('One thing per surfel of the true room.');
  const objectArea = new Float64Array(truth.objects.length);
  const thingArea = new Map<number, number>();
  const shared = new Map<number, number>();
  // Both numberings fit in 2^24: a pair of them is one key.
  const key = (o: number, th: number) => o * 16777216 + th;
  for (let i = 0; i < t.count; i++) {
    if (leaveOut?.[i]) continue;
    const area = t.radius[i] * t.radius[i];
    objectArea[t.object[i]] += area;
    thingArea.set(thing[i], (thingArea.get(thing[i]) ?? 0) + area);
    shared.set(key(t.object[i], thing[i]), (shared.get(key(t.object[i], thing[i])) ?? 0) + area);
  }
  const best = new Float64Array(truth.objects.length);
  let still = 0;
  let stillAsRoom = 0;
  for (const [k, both] of shared) {
    const o = Math.floor(k / 16777216);
    const th = k % 16777216;
    if (!truth.objects[o].dynamic) {
      still += both;
      if (th === 0) stillAsRoom += both;
    } else if (th !== 0) {
      const overlap = both / (objectArea[o] + (thingArea.get(th) as number) - both);
      if (overlap > best[o]) best[o] = overlap;
    }
  }
  const overlaps: ThingScore['overlaps'] = [];
  for (const [o, object] of truth.objects.entries()) {
    if (object.dynamic && objectArea[o] > 0) overlaps.push({ name: object.name, overlap: best[o] });
  }
  return {
    objects: overlaps.length,
    whole: overlaps.filter((o) => o.overlap >= atLeast).length,
    overlaps,
    room: still > 0 ? stillAsRoom / still : 1,
    things: thingArea.size - (thingArea.has(0) ? 1 : 0),
  };
}
