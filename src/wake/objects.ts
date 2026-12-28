/**
 * From parts to things: which pieces of surface move together.
 *
 * `parts.ts` cuts the scan where geometry shows a seam. That cuts too much: a table comes
 * out as a top and four legs, a rug as a field and its dots, a lamp as a foot, a pole and a
 * shade. The parts are put back together by a few rules, each of which says why two parts
 * cannot be two things:
 *
 *   Paint.     Two parts that meet only within one smooth surface, with no crease or step
 *              between them anywhere, are a pattern: the dots of a rug, the keys printed
 *              on a toy, the grain of wood.
 *   Sheets.    A part most of whose surfels lie back to back with another part is the
 *              other face of a thin sheet (a leaf, a sheet of paper).
 *   Crumbs.    A part too small to be picked up belongs to what it touches most.
 *   Pillars.   A part that carries another at its very top, on a top that does not show,
 *              and is much taller than wide, much smaller than its load or of the same
 *              colour, is a leg, not a thing that something was put on.
 *   Gravity.   The room was at rest when it was scanned. A part that nothing holds up, or
 *              whose centre of mass is not over what holds it up, would have fallen, so it
 *              is fastened to something: to what it touches most. A lampshade, a picture
 *              on a wall, the lid of an open laptop, a shelf between the sides of a
 *              bookcase.
 *
 * What holds a thing up is mostly out of sight: no camera sees the underside of a book or
 * the shelf beneath it. So a thing is taken to rest wherever it could: where it was seen
 * to touch a surface that faces up, where its side stands straight over the side of
 * something whose top does not show, and under any of its surfels where, going straight
 * down, the first surface met is not one that faces up (`mayRest`).
 *
 * What is very large, or fastened to something very large, is the room itself and stays
 * where it is. Everything else can be moved.
 *
 * What these rules cannot tell: things of one colour that lie flush come out as one thing;
 * a thing that is glued or screwed on while it could also just be standing there (a
 * skirting board, a drawer front of another colour) comes out loose.
 */
import type { Vec3 } from '../math/vec.ts';
import type { Surfels } from '../scan/room.ts';
import type { Near } from './near.ts';
import { BACK, CREASE, PAINT, type Parts, STEP, TOUCHING } from './parts.ts';

export type Rule = 'paint' | 'sheets' | 'crumbs' | 'pillars' | 'gravity';

export interface ObjectOptions {
  /** Which way is up; +y when absent. */
  up?: Vec3;
  /** Things with an extent beyond this, in metres, are part of the room. */
  structure?: number;
  /** Parts with no extent beyond this, in metres, are too small to be things. */
  crumb?: number;
  /** A pillar is this many times as tall as wide, or carries this many times its own area. */
  slender?: number;
  /** A thing that would tip over when tilted by fewer degrees than this is fastened. */
  tip?: number;
  /** Rules to leave out, to see what each one does. */
  skip?: Rule[];
}

export interface Things {
  /** Thing of every surfel; 0 is the room itself. */
  thing: Uint32Array;
  /** Number of things, the room included. */
  count: number;
  /** How many times each rule joined two groups of parts. */
  joined: Record<Rule, number>;
}

interface Stat {
  n: number;
  area: number;
  /** Area-weighted sums of position. */
  x: number;
  y: number;
  z: number;
  lo: [number, number, number];
  hi: [number, number, number];
  /** Lowest and highest point along `up`. */
  low: number;
  high: number;
  /** Area-weighted sums of the surface colour. */
  colour: [number, number, number];
  members: number[];
}

interface Contact {
  paint: number;
  /** Crease, step and touching pairs: two solids meeting. */
  solid: number;
  back: number;
  /** Any pair at all, the merely near ones included. */
  all: number;
}

/** A surfel stands for a square of this side, as a share of its radius. */
const SPACING = 1 / 1.3;
/** A surface that shows this little above where a thing rests is still what it rests on. */
const ABOVE = 0.01;
/** A thing thinner than this may show no sides at all, only a top a little above what it lies on. */
const THIN = 0.02;

export function findThings(
  s: Surfels,
  near: Near,
  kind: Uint8Array,
  parts: Parts,
  opts: ObjectOptions = {},
): Things {
  const n = s.count;
  const P = s.position;
  const N = s.normal;
  const R = s.radius;
  const up = unit(opts.up ?? [0, 1, 0]);
  const structure = opts.structure ?? 2.5;
  const crumb = opts.crumb ?? 0.03;
  const slender = opts.slender ?? 3;
  const tip = Math.tan(((opts.tip ?? 4) * Math.PI) / 180);
  const skip = new Set(opts.skip ?? []);
  const K = parts.count;
  const joined: Record<Rule, number> = { paint: 0, sheets: 0, crumbs: 0, pillars: 0, gravity: 0 };

  // Every surfel across `up` (U, V), along it (H), and how far its normal points up (F).
  const eu = unit(cross(up, Math.abs(up[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
  const ev = cross(up, eu);
  const U = new Float32Array(n);
  const V = new Float32Array(n);
  const H = new Float32Array(n);
  const F = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = P[i * 3];
    const y = P[i * 3 + 1];
    const z = P[i * 3 + 2];
    U[i] = x * eu[0] + y * eu[1] + z * eu[2];
    V[i] = x * ev[0] + y * ev[1] + z * ev[2];
    H[i] = x * up[0] + y * up[1] + z * up[2];
    F[i] = N[i * 3] * up[0] + N[i * 3 + 1] * up[1] + N[i * 3 + 2] * up[2];
  }

  // Groups of parts. A group that is part of the room stays so, whatever joins it.
  const parent = new Uint32Array(K);
  for (let p = 0; p < K; p++) parent[p] = p;
  const fixed = new Uint8Array(K);
  const find = (p: number): number => {
    let r = p;
    while (parent[r] !== r) r = parent[r];
    while (parent[p] !== r) {
      const next = parent[p];
      parent[p] = r;
      p = next;
    }
    return r;
  };
  const join = (a: number, b: number, rule: Rule): void => {
    const x = find(a);
    const y = find(b);
    if (x === y) return;
    parent[x] = y;
    if (fixed[x]) fixed[y] = 1;
    joined[rule]++;
  };
  const isRoom = (g: number) => fixed[find(g)] === 1;

  /**
   * Whether a surfel's part ends next to it, going up (1) or down (-1): none of the part
   * shows beyond `level` there, and going up, no top of it either.
   */
  const ends = (i: number, way: number, level: number): boolean => {
    for (let k = near.start[i]; k < near.start[i + 1]; k++) {
      const m = near.to[k];
      if (parts.part[m] !== parts.part[i]) continue;
      if (way * (H[m] - level) > 0) return false;
      if (way > 0 && F[m] > 0.5 && H[m] > H[i]) return false;
    }
    return true;
  };

  // Contacts between parts, from the pairs, and who holds whom.
  const pairs = new Map<number, Contact>();
  const backed = new Map<number, number>();
  const seenBack = new Uint8Array(n);
  /** Pairs of a surfel that is held up and the surfel that holds it. */
  const foot: number[] = [];
  const hold: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = parts.part[i];
    for (let k = near.start[i]; k < near.start[i + 1]; k++) {
      const j = near.to[k];
      const b = parts.part[j];
      if (a === b) continue;
      const kd = kind[k];
      if (kd === BACK && !seenBack[i]) {
        // Counted per surfel, from both sides: how much of a part lies back to back.
        seenBack[i] = 1;
        backed.set(a * K + b, (backed.get(a * K + b) ?? 0) + 1);
      }
      if (j < i) continue;
      const key = a < b ? a * K + b : b * K + a;
      let c = pairs.get(key);
      if (!c) pairs.set(key, (c = { paint: 0, solid: 0, back: 0, all: 0 }));
      c.all++;
      if (kd === PAINT) c.paint++;
      else if (kd === BACK) c.back++;
      else if (kd === CREASE || kd === STEP || kd === TOUCHING) c.solid++;
      if (kd !== CREASE && kd !== STEP && kd !== PAINT) continue;
      const dh = H[j] - H[i];
      const slack = 0.5 * Math.min(R[i], R[j]) * SPACING;
      let top = -1;
      if (Math.abs(F[i]) <= 0.5 && Math.abs(F[j]) <= 0.5) {
        // Two sides, one straight over the other, as the spine of a book over the front
        // of its shelf: what holds the upper one is out of sight between them.
        if (kd === CREASE || Math.abs(dh) <= 0.5 * Math.hypot(U[j] - U[i], V[j] - V[i])) continue;
        top = dh > 0 ? j : i;
        // And only where the upper one ends: not between two things that stand side by side.
        if (!ends(top, -1, H[top === i ? j : i])) continue;
      } else if (kd === PAINT) continue;
      // A surface that faces up holds what lies on or above it; one that faces down is
      // held by what lies under it.
      else if (F[i] > 0.5 && F[j] > 0.5) {
        // Both face up, one a little higher: a thin thing lying on the other.
        if (Math.abs(dh) > slack && Math.abs(dh) < THIN) top = dh > 0 ? j : i;
      } else if (F[i] > 0.5 && dh > -slack) top = j;
      else if (F[j] > 0.5 && dh < slack) top = i;
      else if (F[i] < -0.5 && dh < slack && F[j] > -0.5) top = i;
      else if (F[j] < -0.5 && dh > -slack && F[i] > -0.5) top = j;
      if (top < 0) continue;
      const bottom = top === i ? j : i;
      // A holder that shows only its side holds with a top that is out of sight. If its
      // part goes on above, or its top shows, nothing lies on it there.
      if (F[bottom] <= 0.5 && !ends(bottom, 1, H[top])) continue;
      foot.push(top);
      hold.push(bottom);
    }
  }

  // Surfels that face up or down, in a grid across `up`: what one meets going straight down.
  const CELL = 0.05;
  const flats = new Map<number, number[]>();
  const cellOf = (a: number, b: number) => (a + 32768) * 65536 + (b + 32768);
  for (let i = 0; i < n; i++) {
    if (Math.abs(F[i]) <= 0.5) continue;
    const a1 = Math.floor((U[i] + R[i]) / CELL);
    const b1 = Math.floor((V[i] + R[i]) / CELL);
    for (let a = Math.floor((U[i] - R[i]) / CELL); a <= a1; a++) {
      for (let b = Math.floor((V[i] - R[i]) / CELL); b <= b1; b++) {
        const key = cellOf(a, b);
        const l = flats.get(key);
        if (l) l.push(i);
        else flats.set(key, [i]);
      }
    }
  }
  /**
   * Whether group g may rest on something at (u, v), at this height, out of sight. Going
   * straight down from there, the first surface met that is not its own tells: one that
   * faces up shows that there is air above it; the underside of a board, or nothing at
   * all, leaves room for a top that no camera saw.
   */
  const mayRest = (u: number, v: number, level: number, g: number): boolean => {
    const l = flats.get(cellOf(Math.floor(u / CELL), Math.floor(v / CELL)));
    if (!l) return true;
    let first = -1;
    for (const b of l) {
      if (H[b] > level + ABOVE || (first >= 0 && H[b] <= H[first])) continue;
      const du = U[b] - u;
      const dv = V[b] - v;
      if (du * du + dv * dv < R[b] * R[b] && find(parts.part[b]) !== g) first = b;
    }
    return first < 0 || F[first] < 0;
  };

  const stats = (): Map<number, Stat> => {
    const m = new Map<number, Stat>();
    for (let i = 0; i < n; i++) {
      const g = find(parts.part[i]);
      let t = m.get(g);
      if (!t) {
        t = {
          n: 0,
          area: 0,
          x: 0,
          y: 0,
          z: 0,
          lo: [Infinity, Infinity, Infinity],
          hi: [-Infinity, -Infinity, -Infinity],
          low: Infinity,
          high: -Infinity,
          colour: [0, 0, 0],
          members: [],
        };
        m.set(g, t);
      }
      const area = (R[i] * SPACING) ** 2;
      t.n++;
      t.area += area;
      t.x += P[i * 3] * area;
      t.y += P[i * 3 + 1] * area;
      t.z += P[i * 3 + 2] * area;
      for (let c = 0; c < 3; c++) {
        if (P[i * 3 + c] < t.lo[c]) t.lo[c] = P[i * 3 + c];
        if (P[i * 3 + c] > t.hi[c]) t.hi[c] = P[i * 3 + c];
        t.colour[c] += s.albedo[i * 3 + c] * area;
      }
      if (H[i] < t.low) t.low = H[i];
      if (H[i] > t.high) t.high = H[i];
      t.members.push(i);
    }
    return m;
  };
  /** Contacts summed per pair of groups, listed for each group with the group it touches. */
  const contacts = (): Map<number, [number, Contact][]> => {
    const m = new Map<number, Contact>();
    for (const [key, c] of pairs) {
      const a = find(Math.floor(key / K));
      const b = find(key % K);
      if (a === b) continue;
      const k2 = a < b ? a * K + b : b * K + a;
      let t = m.get(k2);
      if (!t) m.set(k2, (t = { paint: 0, solid: 0, back: 0, all: 0 }));
      t.paint += c.paint;
      t.solid += c.solid;
      t.back += c.back;
      t.all += c.all;
    }
    const out = new Map<number, [number, Contact][]>();
    const add = (a: number, b: number, c: Contact) => {
      const l = out.get(a);
      if (l) l.push([b, c]);
      else out.set(a, [[b, c]]);
    };
    for (const [key, c] of m) {
      add(Math.floor(key / K), key % K, c);
      add(key % K, Math.floor(key / K), c);
    }
    return out;
  };
  const extent = (t: Stat) => Math.max(t.hi[0] - t.lo[0], t.hi[1] - t.lo[1], t.hi[2] - t.lo[2]);

  /**
   * Joins every group to the neighbour `choose` names for it, round after round until none
   * is named. A group takes part in one join per round: what a join makes is weighed anew
   * as a whole, so that two things with a seam between them are not joined through a
   * third that each of them was joined to.
   */
  const gather = (
    rule: Rule,
    choose: (g: number, touching: [number, Contact][], st: Map<number, Stat>) => number,
    order?: (a: Stat, b: Stat) => number,
  ): void => {
    if (skip.has(rule)) return;
    for (let round = 0; round < 200; round++) {
      const st = stats();
      const ct = contacts();
      const groups = [...st.keys()];
      if (order) groups.sort((a, b) => order(st.get(a) as Stat, st.get(b) as Stat));
      const taken = new Set<number>();
      for (const g of groups) {
        if (taken.has(g)) continue;
        const touching = (ct.get(g) ?? []).filter(([other]) => !taken.has(other));
        const best = choose(g, touching, st);
        if (best < 0 || taken.has(best)) continue;
        taken.add(g);
        taken.add(best);
        join(g, best, rule);
      }
      if (taken.size === 0) break;
    }
  };

  // Paint: only smooth surface between the two, no seam anywhere.
  gather('paint', (_g, touching) => {
    let best = -1;
    let most = 0;
    for (const [other, c] of touching) {
      // Any pair between the two that is not smooth surface speaks against it.
      if (c.all - c.paint > 0.1 * c.paint || c.paint <= most) continue;
      most = c.paint;
      best = other;
    }
    return best;
  });

  // Sheets: most of a part lies back to back with one other part.
  if (!skip.has('sheets')) {
    for (const [key, count] of backed) {
      const a = Math.floor(key / K);
      if (count >= 0.5 * parts.size[a]) join(a, key % K, 'sheets');
    }
  }

  // Crumbs: too small to be a thing. Smallest first, so that crumbs gather.
  gather(
    'crumbs',
    (g, touching, st) => {
      const me = st.get(g) as Stat;
      if (me.n >= 12 && extent(me) >= crumb) return -1;
      let best = -1;
      let most = 0;
      for (const [other, c] of touching) {
        if (c.all <= most) continue;
        most = c.all;
        best = other;
      }
      return best;
    },
    (a, b) => a.n - b.n,
  );

  // The room itself: what is very large.
  for (const [g, t] of stats()) if (extent(t) > structure) fixed[g] = 1;

  // Pillars and gravity. Each round weighs every group once, as the groups then are.
  for (let round = 0; round < 200; round++) {
    const st = stats();
    const ct = contacts();
    // What holds each group, and what each group holds.
    const feet = new Map<number, number[]>();
    const loads = new Map<number, Map<number, [number, number, number]>>();
    for (let k = 0; k < foot.length; k++) {
      const g = find(parts.part[foot[k]]);
      const h = find(parts.part[hold[k]]);
      if (g === h) continue;
      // A holder that shows only its side holds what is over it, not what is beside it:
      // a leg under a table top, but not the wall under a picture.
      const hidden = F[hold[k]] <= 0.5;
      if (hidden && !behind(st.get(g) as Stat, hold[k])) continue;
      const l = feet.get(g);
      if (l) l.push(k);
      else feet.set(g, [k]);
      let m = loads.get(h);
      if (!m) loads.set(h, (m = new Map()));
      let t = m.get(g);
      if (!t) m.set(g, (t = [0, 0, 0]));
      t[0]++;
      if (hidden) t[1]++;
      // Whether it is held at the top of its holder.
      const hs = st.get(h) as Stat;
      if (H[hold[k]] > hs.high - Math.max(0.03, 0.1 * (hs.high - hs.low))) t[2]++;
    }
    const taken = new Set<number>();
    const take = (g: number, other: number, rule: Rule) => {
      taken.add(g);
      taken.add(other);
      join(g, other, rule);
    };

    // Pillars: carries something on a top that does not show, and is slight beside it.
    if (!skip.has('pillars')) {
      for (const [g, carried] of loads) {
        if (isRoom(g) || taken.has(g)) continue;
        const me = st.get(g) as Stat;
        const tall = me.high - me.low;
        const wide = width(me.members);
        let best = -1;
        let most = 0;
        for (const [other, [count, hid, atTop]] of carried) {
          if (taken.has(other) || count < 3 || count <= most) continue;
          if (hid < 0.9 * count || atTop < 0.9 * count) continue;
          const load = st.get(other) as Stat;
          if (!(tall > slender * wide || load.area > slender * me.area || alike(me, load)))
            continue;
          most = count;
          best = other;
        }
        if (best >= 0) take(g, best, 'pillars');
      }
    }

    // Gravity: what does not stand is fastened to what it touches most. Smallest first: a
    // shade is fastened to its pole before the lamp is judged as a whole.
    if (!skip.has('gravity') && taken.size === 0) {
      const loose = [...st].filter(([g]) => !isRoom(g)).sort((a, b) => a[1].area - b[1].area);
      for (const [g, me] of loose) {
        if (taken.has(g) || stands(g, me, feet.get(g) ?? [])) continue;
        let best = -1;
        let most = 0;
        const carried = loads.get(g);
        for (const [other, c] of ct.get(g) ?? []) {
          // Not to what stands on it: a shelf is not fastened to its books. (The room
          // stands on nothing.)
          const on = carried?.get(other)?.[0] ?? 0;
          if (!isRoom(other) && on > 0.5 * (feet.get(other)?.length ?? 0)) continue;
          const weight = c.solid + c.paint + c.back;
          if (weight <= most) continue;
          most = weight;
          best = other;
        }
        // Touching nothing (a shade that hangs around its bulb, with nothing of what holds
        // it in the scan): fastened to whatever is nearest to its middle.
        if (best < 0 && !carried) best = nearest(g, me)[0];
        if (best >= 0 && !taken.has(best)) take(g, best, 'gravity');
      }
    }
    if (taken.size === 0) break;
  }

  // Number the things: the room is 0, the rest by first surfel.
  const thing = new Uint32Array(n);
  const index = new Map<number, number>();
  let count = 1;
  for (let i = 0; i < n; i++) {
    const g = find(parts.part[i]);
    if (fixed[g]) continue;
    let t = index.get(g);
    if (t === undefined) {
      t = count++;
      index.set(g, t);
    }
    thing[i] = t;
  }
  return { thing, count, joined };

  /** Whether the middle of a group lies behind the plane of surfel b. */
  function behind(me: Stat, b: number): boolean {
    return (
      (me.x / me.area - P[b * 3]) * N[b * 3] +
        (me.y / me.area - P[b * 3 + 1]) * N[b * 3 + 1] +
        (me.z / me.area - P[b * 3 + 2]) * N[b * 3 + 2] <
      0
    );
  }

  /** The group of the surfel nearest to the middle of group g that is not its own, and how far. */
  function nearest(g: number, me: Stat): [number, number] {
    const cx = (me.lo[0] + me.hi[0]) / 2;
    const cy = (me.lo[1] + me.hi[1]) / 2;
    const cz = (me.lo[2] + me.hi[2]) / 2;
    let best = -1;
    let least = Infinity;
    for (let i = 0; i < n; i++) {
      const d = (P[i * 3] - cx) ** 2 + (P[i * 3 + 1] - cy) ** 2 + (P[i * 3 + 2] - cz) ** 2;
      if (d >= least || find(parts.part[i]) === g) continue;
      least = d;
      best = i;
    }
    return best < 0 ? [-1, Infinity] : [find(parts.part[best]), Math.sqrt(least)];
  }

  /** The lesser extent of some surfels across `up`: the width of the narrowest box around. */
  function width(members: number[]): number {
    // Second moments of the footprint; the smaller principal one gives the narrow side.
    let mu = 0;
    let mv = 0;
    for (const i of members) {
      mu += U[i];
      mv += V[i];
    }
    mu /= members.length;
    mv /= members.length;
    let a = 0;
    let b = 0;
    let c = 0;
    for (const i of members) {
      a += (U[i] - mu) ** 2;
      b += (U[i] - mu) * (V[i] - mv);
      c += (V[i] - mv) ** 2;
    }
    const angle = 0.5 * Math.atan2(2 * b, a - c);
    const cs = Math.cos(angle);
    const sn = Math.sin(angle);
    let lo1 = Infinity;
    let hi1 = -Infinity;
    let lo2 = Infinity;
    let hi2 = -Infinity;
    for (const i of members) {
      const p = (U[i] - mu) * cs + (V[i] - mv) * sn;
      const q = (V[i] - mv) * cs - (U[i] - mu) * sn;
      if (p < lo1) lo1 = p;
      if (p > hi1) hi1 = p;
      if (q < lo2) lo2 = q;
      if (q > hi2) hi2 = q;
    }
    return Math.max(1e-4, Math.min(hi1 - lo1, hi2 - lo2));
  }

  /**
   * Whether a group stands on what holds it: its centre of mass is over its support, with
   * room to spare. Its support is where it was seen to touch (`feet`, near its bottom),
   * and wherever under it the surface it rests on does not show.
   */
  function stands(g: number, me: Stat, feet: number[]): boolean {
    // The centre of mass is taken as the middle of the footprint and of the height. The
    // mean of the surfels would lean towards the side that was seen.
    const [cu, cv] = middle(convexHull(me.members.map((i) => [U[i], V[i]])));
    const ch = (me.low + me.high) / 2;
    const bottom = me.low + Math.max(0.03, 0.25 * (me.high - me.low));
    const pts: [number, number][] = [];
    let level = Infinity;
    for (const k of feet) {
      const i = foot[k];
      if (H[i] > bottom) continue;
      pts.push([U[i] - cu, V[i] - cv]);
      const h = F[hold[k]] > 0.5 ? H[hold[k]] : H[i];
      if (h < level) level = h;
    }
    if (pts.length < 3) return false;
    for (const i of me.members) {
      if (mayRest(U[i], V[i], level, g)) pts.push([U[i] - cu, V[i] - cv]);
    }
    const hull = convexHull(pts);
    if (hull.length < 3) return false;
    // How far inside its support the centre of mass is, against how high above it.
    let inside = Infinity;
    for (let k = 0; k < hull.length; k++) {
      const a = hull[k];
      const b = hull[(k + 1) % hull.length];
      const ex = b[0] - a[0];
      const ey = b[1] - a[1];
      // The hull runs anticlockwise: inside is to the left of every side.
      const d = (ey * a[0] - ex * a[1]) / (Math.hypot(ex, ey) || 1);
      if (d < inside) inside = d;
    }
    return inside > Math.max(0, ch - level) * tip;
  }
}

/** Whether two groups have the same surface colour, as nearly as two parts of one thing do. */
function alike(a: Stat, b: Stat): boolean {
  for (let c = 0; c < 3; c++) {
    const x = a.colour[c] / a.area;
    const y = b.colour[c] / b.area;
    if (Math.abs(x - y) > 0.2 * Math.max(x, y) + 0.03) return false;
  }
  return true;
}

/** The centre of area of a convex polygon; of its corners when it has no area. */
function middle(hull: [number, number][]): [number, number] {
  let area = 0;
  let x = 0;
  let y = 0;
  for (let k = 0; k < hull.length; k++) {
    const a = hull[k];
    const b = hull[(k + 1) % hull.length];
    const w = a[0] * b[1] - b[0] * a[1];
    area += w;
    x += (a[0] + b[0]) * w;
    y += (a[1] + b[1]) * w;
  }
  if (Math.abs(area) > 1e-12) return [x / (3 * area), y / (3 * area)];
  for (const p of hull) {
    x += p[0] / hull.length;
    y += p[1] / hull.length;
  }
  return [x, y];
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function unit(a: Vec3): Vec3 {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}

/** Convex hull of points in the plane, anticlockwise (Andrew's monotone chain). */
export function convexHull(points: [number, number][]): [number, number][] {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const turn = (o: [number, number], a: [number, number], b: [number, number]) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: [number, number][] = [];
  for (const q of p) {
    while (lower.length >= 2 && turn(lower[lower.length - 2], lower[lower.length - 1], q) <= 0)
      lower.pop();
    lower.push(q);
  }
  const upper: [number, number][] = [];
  for (let k = p.length - 1; k >= 0; k--) {
    const q = p[k];
    while (upper.length >= 2 && turn(upper[upper.length - 2], upper[upper.length - 1], q) <= 0)
      upper.pop();
    upper.push(q);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}
