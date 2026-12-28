/**
 * From the things found in a scan to a room that can be handled.
 *
 * `segment` says which surfels move together. A room needs more of each thing: its
 * surfels in one run and in a frame of its own, a shape to collide with, a weight, and
 * the lamps that belong to it. And of what does not move it needs something to stand on
 * and bump into.
 *
 * - Things that move get convex pieces made from their surfels (`pieces.ts`), and a ball
 *   where a piece is one, so that it rolls.
 * - The room itself is mostly flat surfaces: floor, walls, ceiling, sills. Each is laid out
 *   on a grid in its own plane and covered with as few rectangles as will do; holes in a
 *   floor that are closed all round are covered too, because what stood there hid the
 *   floor from the camera and still needs something under it. What is not flat (a round
 *   pillar) gets convex pieces like the things, which stay where they are.
 * - A lamp or a glowing surface goes with the thing that most of its glowing surfels are
 *   part of: carry the lampshade and the bulb comes along.
 * - Last, the shapes of different things are taken apart where they overlap (`apart.ts`):
 *   the room was at rest when it was scanned, and solids at rest do not overlap.
 *
 * Nothing here knows what a thing is. Weights are a guess from size alone; `rest.ts`
 * corrects the worst of them and fastens what cannot have been a thing by itself.
 */
import { surfelRims } from '../light/rims.ts';
import type { Vec3 } from '../math/vec.ts';
import { createSurfels, type Room, type RoomEmitter, type RoomObject } from '../scan/room.ts';
import { buildDiskBvh, DiskBvh } from '../trace/bvh.ts';
import { apart, type Solid, thickness } from './apart.ts';
import { type Near, nearSurfels } from './near.ts';
import { type PieceOptions, Pieces } from './pieces.ts';
import type { Segmentation } from './segment.ts';

export interface AssembleOptions extends PieceOptions {
  /** Which way is up; +y when absent. */
  up?: Vec3;
  /** Flat stretches of the room of at least this many surfels are covered with rectangles. */
  flat?: number;
  /** Size of the grid the rectangles are laid out on, in metres. */
  cell?: number;
  /** Receives a line per thing about how its pieces were made. */
  log?: (line: string) => void;
}

export interface Assembled {
  room: Room;
  /** Surfel k of the room is surfel `order[k]` of the room that went in. */
  order: Uint32Array;
  /** Convex pieces and balls made for the things that move, and for the room. */
  pieces: number;
  roomPieces: number;
  /** Triangles that cover the flat surfaces of the room. */
  triangles: number;
}

/** How far ahead the air in front of a surfel is looked into, metres. */
const AHEAD = 4;
/** Two surfaces closer than this lie on each other, metres. */
const FLUSH = 0.005;
/** A piece thinner than this after the cuts is dropped, metres. */
const SLIVER = 0.002;
/** How thick the room's walls and floor are taken to be, metres. */
const BEHIND_WALL = 0.1;
/** How far behind a surfel the look ahead starts, metres. */
const BEHIND = 0.003;

/**
 * Builds a room with separate things from a room in one piece (as `wake` leaves it: all
 * surfels in the frame of the room) and the things found in it.
 */
export function assemble(woken: Room, seg: Segmentation, opts: AssembleOptions = {}): Assembled {
  const from = woken.surfels;
  const n = from.count;
  if (seg.thing.length !== n) throw new Error('One thing per surfel of the room.');
  const up = opts.up ?? [0, 1, 0];

  // Surfels in the order of their things.
  const first = new Uint32Array(seg.count + 1);
  for (let i = 0; i < n; i++) first[seg.thing[i] + 1]++;
  for (let t = 0; t < seg.count; t++) first[t + 1] += first[t];
  const order = new Uint32Array(n);
  const fill = first.slice(0, seg.count);
  for (let i = 0; i < n; i++) order[fill[seg.thing[i]]++] = i;

  const s = createSurfels(n);
  const part = new Uint32Array(n);
  if (from.bulbShare) s.bulbShare = new Uint8Array(n * 3);
  for (let k = 0; k < n; k++) {
    const i = order[k];
    for (let c = 0; c < 3; c++) {
      s.position[k * 3 + c] = from.position[i * 3 + c];
      s.normal[k * 3 + c] = from.normal[i * 3 + c];
      s.color[k * 3 + c] = from.color[i * 3 + c];
      s.albedo[k * 3 + c] = from.albedo[i * 3 + c];
      s.emission[k * 3 + c] = from.emission[i * 3 + c];
      if (s.bulbShare && from.bulbShare) s.bulbShare[k * 3 + c] = from.bulbShare[i * 3 + c];
    }
    s.radius[k] = from.radius[i];
    s.emitter[k] = from.emitter[i];
    s.object[k] = seg.thing[i];
    part[k] = seg.part[i];
  }
  const P = s.position;
  const N = s.normal;

  const near = nearSurfels(s);

  // The air in front of every surfel: how far it is to the next surface that faces it.
  // The ray starts a little behind the surfel, so that a surface lying right on it (the
  // floor under a rug) is met, and passes through backs, its own surface's among them.
  const gap = new Float32Array(n);
  const bvh = new DiskBvh(buildDiskBvh(P, N, s.radius, n));
  bvh.frontOnly = true;
  for (let i = 0; i < n; i++) {
    const hit = bvh.closest(
      P[i * 3] - N[i * 3] * BEHIND,
      P[i * 3 + 1] - N[i * 3 + 1] * BEHIND,
      P[i * 3 + 2] - N[i * 3 + 2] * BEHIND,
      N[i * 3],
      N[i * 3 + 1],
      N[i * 3 + 2],
      0,
      AHEAD,
    );
    gap[i] = hit ? Math.max(0, bvh.t - BEHIND) : AHEAD;
  }

  // Where surfaces end: a point on the rim for every surfel whose disk reaches over it.
  const rim = new Float32Array(n * 6).fill(Number.NaN);
  const cut = new Float32Array(n * 4).fill(Infinity);
  const cut2 = new Float32Array(n * 4).fill(Infinity);
  for (let t = 0; t < seg.count; t++) {
    surfelRims(s, first[t], first[t + 1] - first[t], { second: cut2 }, cut);
  }
  for (let i = 0; i < n; i++) {
    for (const [e, c] of [cut, cut2].entries()) {
      const d = c[i * 4 + 3];
      if (!(d < s.radius[i])) continue;
      for (let a = 0; a < 3; a++) rim[i * 6 + e * 3 + a] = P[i * 3 + a] + c[i * 4 + a] * d;
    }
  }

  const shaper = new Pieces({ position: P, normal: N, radius: s.radius, gap, rim }, near, opts);
  const byPart = (a: number, b: number): number[][] => {
    const groups = new Map<number, number[]>();
    for (let i = a; i < b; i++) {
      const g = groups.get(part[i]);
      if (g) g.push(i);
      else groups.set(part[i], [i]);
    }
    return [...groups.values()];
  };

  const objects: RoomObject[] = [];
  const solids: Solid[] = [];
  let pieces = 0;
  for (let t = 1; t < seg.count; t++) {
    const a = first[t];
    const b = first[t + 1];
    const lo: Vec3 = [Infinity, Infinity, Infinity];
    const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (let i = a; i < b; i++) {
      for (let c = 0; c < 3; c++) {
        if (P[i * 3 + c] < lo[c]) lo[c] = P[i * 3 + c];
        if (P[i * 3 + c] > hi[c]) hi[c] = P[i * 3 + c];
      }
    }
    const centre: Vec3 =
      b > a ? [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2] : [0, 0, 0];
    const thin = b > a ? Math.min(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) : 0;
    const hulls: Float32Array[] = [];
    const spheres: NonNullable<RoomObject['spheres']> = [];
    const before = { ...shaper.tally };
    let made = shaper.split(byPart(a, b));
    if (opts.log) {
      const tally = shaper.tally;
      opts.log(
        `thing ${t}: ${b - a} surfels, ${tally.hollow - before.hollow} cuts at hollows, ` +
          `${tally.faces - before.faces} into faces, ${tally.halves - before.halves} halved, ` +
          `${made.length} pieces`,
      );
    }
    // A thing too small or too scattered for pieces is one solid.
    if (made.length === 0 && b - a >= 4) made = [Array.from({ length: b - a }, (_, k) => a + k)];
    for (const piece of made) {
      const ball = shaper.ball(piece);
      if (ball) {
        spheres.push({ ...ball, density: weight(2 * ball.radius) });
        solids.push({ owner: t, points: new Float32Array(0), axes: [], ball });
      } else {
        const solid = shaper.solid(piece);
        solids.push({ owner: t, points: solid.corners, axes: solid.faces });
      }
    }
    const object: RoomObject = {
      name: `thing ${t}`,
      dynamic: true,
      density: weight(thin),
      position: centre,
      rotation: [0, 0, 0, 1],
      first: a,
      count: b - a,
      hulls,
    };
    if (spheres.length > 0) object.spheres = spheres;
    objects.push(object);
  }

  // The room itself: rectangles over what is flat, pieces for the rest.
  const shell: number[] = [];
  // Not every surfel of the room is a surface of the room. The back of a cupboard that
  // stands against the wall lies right on the wall and looks out of the room: beyond the
  // wall there is nothing. Such surfels bound no space that anything could be in.
  const outward = new Uint8Array(first[1]);
  for (let i = 0; i < first[1]; i++) {
    if (gap[i] > FLUSH) continue;
    const from = gap[i] + 2 * FLUSH;
    outward[i] = bvh.closest(
      P[i * 3] + N[i * 3] * from,
      P[i * 3 + 1] + N[i * 3 + 1] * from,
      P[i * 3 + 2] + N[i * 3 + 2] * from,
      N[i * 3],
      N[i * 3 + 1],
      N[i * 3 + 2],
      0,
      AHEAD,
    )
      ? 0
      : 1;
  }
  const rest = cover(s, near, first[1], up, opts, shell, outward);
  const roomHulls: Float32Array[] = [];
  for (const piece of shaper.split(groupsOf(rest, part), 1024)) {
    const solid = shaper.solid(piece);
    solids.push({ owner: 0, points: solid.corners, axes: solid.faces, fixed: true });
  }
  objects.unshift({
    name: 'room',
    dynamic: false,
    density: 0,
    position: [0, 0, 0],
    rotation: [0, 0, 0, 1],
    first: 0,
    count: first[1],
    hulls: roomHulls,
  });
  // Every rectangle of the room stands for the wall or floor behind it.
  for (let k = 0; k < shell.length; k += 18) {
    const e1 = [shell[k + 3] - shell[k], shell[k + 4] - shell[k + 1], shell[k + 5] - shell[k + 2]];
    const e2 = [
      shell[k + 15] - shell[k],
      shell[k + 16] - shell[k + 1],
      shell[k + 17] - shell[k + 2],
    ];
    const l1 = Math.hypot(e1[0], e1[1], e1[2]);
    const l2 = Math.hypot(e2[0], e2[1], e2[2]);
    const u = [e1[0] / l1, e1[1] / l1, e1[2] / l1];
    const v = [e2[0] / l2, e2[1] / l2, e2[2] / l2];
    const normal = [
      u[1] * v[2] - u[2] * v[1],
      u[2] * v[0] - u[0] * v[2],
      u[0] * v[1] - u[1] * v[0],
    ];
    // The four corners of the rectangle, and the same pushed back into the wall.
    const points = new Float32Array(24);
    for (const [c, at] of [0, 3, 6, 15].entries()) {
      for (let x = 0; x < 3; x++) {
        points[c * 3 + x] = shell[k + at + x];
        points[12 + c * 3 + x] = shell[k + at + x] - normal[x] * BEHIND_WALL;
      }
    }
    solids.push({
      owner: 0,
      points,
      axes: [...normal, ...u, ...v],
      fixed: true,
    });
  }

  // Nothing overlaps anything else: the room was at rest.
  const overlap = apart(solids, up);
  opts.log?.(
    `${overlap.pairs} pairs of pieces overlapped, by up to ${(overlap.deepest * 1000).toFixed(0)} mm`,
  );

  // Each object gets what is left of its pieces. (The slabs behind the room's rectangles
  // were only there to be in the way.)
  const slabs = solids.length - shell.length / 18;
  for (const solid of solids.slice(0, slabs)) {
    // A sliver left over by the cuts is no solid: it would only get squeezed.
    const thick = thickness(solid);
    if (solid.ball || thick < SLIVER) continue;
    const o = objects[solid.owner];
    o.hulls.push(solid.points);
    if (o.dynamic) (o.hullDensity ??= []).push(weight(thick));
  }
  for (const o of objects) pieces += o.dynamic ? o.hulls.length + (o.spheres?.length ?? 0) : 0;

  // Things have a frame of their own.
  for (let t = 1; t < seg.count; t++) {
    const c = objects[t].position;
    for (let i = first[t]; i < first[t + 1]; i++) {
      P[i * 3] -= c[0];
      P[i * 3 + 1] -= c[1];
      P[i * 3 + 2] -= c[2];
    }
    for (const hull of objects[t].hulls) {
      for (let k = 0; k < hull.length; k++) hull[k] -= c[k % 3];
    }
    const spheres = objects[t].spheres;
    if (spheres) {
      objects[t].spheres = spheres.map((ball) => ({
        ...ball,
        centre: [ball.centre[0] - c[0], ball.centre[1] - c[1], ball.centre[2] - c[2]],
      }));
    }
  }

  // Lights go with the thing that most of their glowing surfels are part of.
  const emitters: RoomEmitter[] = woken.emitters.map((e, k) => {
    const votes = new Map<number, number>();
    for (let i = 0; i < n; i++) {
      if (s.emitter[i] === k + 1) votes.set(s.object[i], (votes.get(s.object[i]) ?? 0) + 1);
    }
    let object = 0;
    let most = 0;
    for (const [t, count] of votes) {
      if (count > most) {
        most = count;
        object = t;
      }
    }
    const out: RoomEmitter = { name: e.name, object };
    if (e.bulb) {
      const c = objects[object].position;
      const p = e.bulb.position;
      out.bulb = { ...e.bulb, position: [p[0] - c[0], p[1] - c[1], p[2] - c[2]] };
    }
    return out;
  });

  const room: Room = {
    name: woken.name,
    surfels: s,
    objects,
    emitters,
    shell: new Float32Array(shell),
    meta: { ...woken.meta, things: seg.count - 1 },
  };
  return { room, order, pieces, roomPieces: roomHulls.length, triangles: shell.length / 9 };
}

/** A weight for a thing of which only the size is known, in kg/m³ of its solid shape. */
/**
 * How heavy a piece is taken to be, in kg/m³, from how thick it is where it is thinnest:
 * a board or a book is solid, the bulk of a sofa is mostly air.
 */
export function weight(thick: number): number {
  if (thick < 0.06) return 600;
  if (thick < 0.2) return 300;
  return 120;
}

function groupsOf(members: number[], label: Uint32Array): number[][] {
  const groups = new Map<number, number[]>();
  for (const i of members) {
    const g = groups.get(label[i]);
    if (g) g.push(i);
    else groups.set(label[i], [i]);
  }
  return [...groups.values()];
}

/**
 * Covers the large flat surfaces among the first `count` surfels with triangles (nine
 * numbers each, appended to `shell`, facing the way the surface faces) and returns the
 * surfels that are not part of one.
 */
function cover(
  s: Room['surfels'],
  near: Near,
  count: number,
  up: Vec3,
  opts: AssembleOptions,
  shell: number[],
  outward: Uint8Array,
): number[] {
  const P = s.position;
  const N = s.normal;
  const R = s.radius;
  const least = opts.flat ?? 6;
  // Surfels that continue each other's plane, whatever their colour.
  const parent = new Int32Array(count);
  for (let i = 0; i < count; i++) parent[i] = i;
  const find = (i: number): number => {
    let r = i;
    while (parent[r] !== r) r = parent[r];
    while (parent[i] !== r) {
      const next = parent[i];
      parent[i] = r;
      i = next;
    }
    return r;
  };
  for (let i = 0; i < count; i++) {
    for (let k = near.start[i]; k < near.start[i + 1]; k++) {
      const j = near.to[k];
      if (j <= i || j >= count || outward[i] || outward[j]) continue;
      const cos = N[i * 3] * N[j * 3] + N[i * 3 + 1] * N[j * 3 + 1] + N[i * 3 + 2] * N[j * 3 + 2];
      if (cos < 0.98) continue;
      const dx = P[j * 3] - P[i * 3];
      const dy = P[j * 3 + 1] - P[i * 3 + 1];
      const dz = P[j * 3 + 2] - P[i * 3 + 2];
      const tolerance = 0.3 * Math.max(R[i], R[j]);
      if (Math.abs(dx * N[i * 3] + dy * N[i * 3 + 1] + dz * N[i * 3 + 2]) > tolerance) continue;
      if (Math.abs(dx * N[j * 3] + dy * N[j * 3 + 1] + dz * N[j * 3 + 2]) > tolerance) continue;
      const a = find(i);
      const b = find(j);
      if (a !== b) parent[a] = b;
    }
  }
  const sheets = new Map<number, number[]>();
  for (let i = 0; i < count; i++) {
    if (outward[i]) continue;
    const r = find(i);
    const sheet = sheets.get(r);
    if (sheet) sheet.push(i);
    else sheets.set(r, [i]);
  }
  const rest: number[] = [];
  for (const sheet of sheets.values()) {
    let area = 0;
    const normal: Vec3 = [0, 0, 0];
    for (const i of sheet) {
      const a = (R[i] / 1.3) ** 2;
      area += a;
      for (let c = 0; c < 3; c++) normal[c] += N[i * 3 + c] * a;
    }
    const l = Math.hypot(normal[0], normal[1], normal[2]);
    let flat = sheet.length >= least && l > 0.98 * area;
    let height = 0;
    if (flat) {
      for (let c = 0; c < 3; c++) normal[c] /= l;
      for (const i of sheet) {
        height +=
          (P[i * 3] * normal[0] + P[i * 3 + 1] * normal[1] + P[i * 3 + 2] * normal[2]) *
          (R[i] / 1.3) ** 2;
      }
      height /= area;
      for (const i of sheet) {
        const off =
          P[i * 3] * normal[0] + P[i * 3 + 1] * normal[1] + P[i * 3 + 2] * normal[2] - height;
        if (Math.abs(off) > 0.02) {
          flat = false;
          break;
        }
      }
    }
    if (!flat) {
      for (const i of sheet) rest.push(i);
      continue;
    }
    tile(s, sheet, normal, height, up, opts.cell ?? 0.05, shell);
  }
  return rest;
}

/** Covers one flat sheet of surfels with rectangles in its plane. */
function tile(
  s: Room['surfels'],
  sheet: number[],
  normal: Vec3,
  height: number,
  up: Vec3,
  cell: number,
  shell: number[],
): void {
  const P = s.position;
  const R = s.radius;
  const facing = normal[0] * up[0] + normal[1] * up[1] + normal[2] * up[2];
  // Two directions in the plane: level and uphill for a wall, any two for a floor.
  const other: Vec3 = Math.abs(facing) < 0.9 ? up : Math.abs(up[0]) < 0.9 ? [1, 0, 0] : [0, 0, 1];
  let u: Vec3 = [
    other[1] * normal[2] - other[2] * normal[1],
    other[2] * normal[0] - other[0] * normal[2],
    other[0] * normal[1] - other[1] * normal[0],
  ];
  const ul = Math.hypot(u[0], u[1], u[2]);
  u = [u[0] / ul, u[1] / ul, u[2] / ul];
  const v: Vec3 = [
    normal[1] * u[2] - normal[2] * u[1],
    normal[2] * u[0] - normal[0] * u[2],
    normal[0] * u[1] - normal[1] * u[0],
  ];
  let a0 = Infinity;
  let b0 = Infinity;
  let a1 = -Infinity;
  let b1 = -Infinity;
  for (const i of sheet) {
    const a = P[i * 3] * u[0] + P[i * 3 + 1] * u[1] + P[i * 3 + 2] * u[2];
    const b = P[i * 3] * v[0] + P[i * 3 + 1] * v[1] + P[i * 3 + 2] * v[2];
    const half = R[i] / 2.6;
    a0 = Math.min(a0, a - half);
    a1 = Math.max(a1, a + half);
    b0 = Math.min(b0, b - half);
    b1 = Math.max(b1, b + half);
  }
  const w = Math.max(1, Math.ceil((a1 - a0) / cell - 1e-6));
  const h = Math.max(1, Math.ceil((b1 - b0) / cell - 1e-6));
  const filled = new Uint8Array(w * h);
  // How far the surface reaches inside each cell.
  const aLo = new Float32Array(w * h).fill(Infinity);
  const aHi = new Float32Array(w * h).fill(-Infinity);
  const bLo = new Float32Array(w * h).fill(Infinity);
  const bHi = new Float32Array(w * h).fill(-Infinity);
  for (const i of sheet) {
    const a = P[i * 3] * u[0] + P[i * 3 + 1] * u[1] + P[i * 3 + 2] * u[2];
    const b = P[i * 3] * v[0] + P[i * 3 + 1] * v[1] + P[i * 3 + 2] * v[2];
    const half = R[i] / 2.6;
    const i0 = Math.max(0, Math.floor((a - half - a0) / cell));
    const i1 = Math.min(w - 1, Math.floor((a + half - a0) / cell));
    const j0 = Math.max(0, Math.floor((b - half - b0) / cell));
    const j1 = Math.min(h - 1, Math.floor((b + half - b0) / cell));
    for (let y = j0; y <= j1; y++) {
      for (let x = i0; x <= i1; x++) {
        const c = y * w + x;
        filled[c] = 1;
        aLo[c] = Math.min(aLo[c], Math.max(a - half, a0 + x * cell));
        aHi[c] = Math.max(aHi[c], Math.min(a + half, a0 + (x + 1) * cell));
        bLo[c] = Math.min(bLo[c], Math.max(b - half, b0 + y * cell));
        bHi[c] = Math.max(bHi[c], Math.min(b + half, b0 + (y + 1) * cell));
      }
    }
  }
  if (facing > 0.9) {
    // A floor: holes closed all round are where something stood.
    const outside = new Uint8Array(w * h);
    const stack: number[] = [];
    const visit = (x: number, y: number) => {
      if (x < 0 || y < 0 || x >= w || y >= h) return;
      const c = y * w + x;
      if (filled[c] || outside[c]) return;
      outside[c] = 1;
      stack.push(c);
    };
    for (let x = 0; x < w; x++) {
      visit(x, 0);
      visit(x, h - 1);
    }
    for (let y = 0; y < h; y++) {
      visit(0, y);
      visit(w - 1, y);
    }
    while (stack.length > 0) {
      const c = stack.pop() as number;
      const x = c % w;
      const y = (c - x) / w;
      visit(x - 1, y);
      visit(x + 1, y);
      visit(x, y - 1);
      visit(x, y + 1);
    }
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const c = y * w + x;
        if (filled[c] || outside[c]) continue;
        filled[c] = 1;
        aLo[c] = a0 + x * cell;
        aHi[c] = a0 + (x + 1) * cell;
        bLo[c] = b0 + y * cell;
        bHi[c] = b0 + (y + 1) * cell;
      }
    }
  }
  // As few rectangles as a greedy sweep finds.
  const used = new Uint8Array(w * h);
  const free = (x: number, y: number) =>
    x >= 0 && y >= 0 && x < w && y < h && filled[y * w + x] === 1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!filled[y * w + x] || used[y * w + x]) continue;
      let x1 = x;
      while (x1 + 1 < w && filled[y * w + x1 + 1] && !used[y * w + x1 + 1]) x1++;
      let y1 = y;
      grow: while (y1 + 1 < h) {
        for (let i = x; i <= x1; i++) {
          if (!filled[(y1 + 1) * w + i] || used[(y1 + 1) * w + i]) break grow;
        }
        y1++;
      }
      for (let j = y; j <= y1; j++) for (let i = x; i <= x1; i++) used[j * w + i] = 1;
      // The rectangle ends at the cells' edges, or where the surface ends if there is
      // nothing beyond that side.
      let aMin = a0 + x * cell;
      let aMax = a0 + (x1 + 1) * cell;
      let bMin = b0 + y * cell;
      let bMax = b0 + (y1 + 1) * cell;
      let open = true;
      for (let j = y; j <= y1 && open; j++) open = !free(x - 1, j);
      if (open) {
        aMin = Infinity;
        for (let j = y; j <= y1; j++) aMin = Math.min(aMin, aLo[j * w + x]);
      }
      open = true;
      for (let j = y; j <= y1 && open; j++) open = !free(x1 + 1, j);
      if (open) {
        aMax = -Infinity;
        for (let j = y; j <= y1; j++) aMax = Math.max(aMax, aHi[j * w + x1]);
      }
      open = true;
      for (let i = x; i <= x1 && open; i++) open = !free(i, y - 1);
      if (open) {
        bMin = Infinity;
        for (let i = x; i <= x1; i++) bMin = Math.min(bMin, bLo[y * w + i]);
      }
      open = true;
      for (let i = x; i <= x1 && open; i++) open = !free(i, y1 + 1);
      if (open) {
        bMax = -Infinity;
        for (let i = x; i <= x1; i++) bMax = Math.max(bMax, bHi[y1 * w + i]);
      }
      if (!(aMax > aMin && bMax > bMin)) continue;
      const corner = (a: number, b: number): Vec3 => [
        u[0] * a + v[0] * b + normal[0] * height,
        u[1] * a + v[1] * b + normal[1] * height,
        u[2] * a + v[2] * b + normal[2] * height,
      ];
      const c00 = corner(aMin, bMin);
      const c10 = corner(aMax, bMin);
      const c11 = corner(aMax, bMax);
      const c01 = corner(aMin, bMax);
      shell.push(...c00, ...c10, ...c11, ...c00, ...c11, ...c01);
    }
  }
}
