/**
 * What was at rest stays at rest.
 *
 * A scan shows a room at one moment, and at that moment nothing in it was falling. That
 * is worth a great deal, because it can be tested: every thing found in the scan is let
 * go in turn, in the physics engine, with everything else held where it is. A thing that
 * then falls, rolls away or tips over was never a thing by itself. A lampshade without
 * its pole drops; a window lifted out of its wall falls out. Each is fastened to what it
 * touches most, and the test is repeated until the room keeps still.
 *
 * Two refinements:
 *
 * - A thing that tips over may only be top-heavy because its weight was guessed from its
 *   size. A lamp has a heavy foot. So before it is fastened, the thing is tried again with
 *   its weight in the pieces it stands on.
 * - A thing may stand by itself and still not carry what stands on it: a table top found
 *   apart from its foot balances on the foot until the lamp on it is let go as well. So
 *   each thing is also let go together with everything that rests on it, and if they do
 *   not stay, it is the carrier that is fastened to what is under it.
 *
 * The test errs on the side of a room that holds together: a thing whose collision shape
 * came out badly may be fastened although it is a thing of its own. It can then no longer
 * be picked up by itself, but nothing bursts or falls through the floor either.
 */
import { quatRotate, type Vec3 } from '../math/vec.ts';
import { Physics } from '../physics/physics.ts';
import { createSurfels, type Room, type RoomObject } from '../scan/room.ts';
import { fasten } from './fasten.ts';
import { nearSurfels } from './near.ts';

export interface RestOptions {
  /** How long things are watched after they are let go, in seconds. */
  seconds?: number;
  /** A thing that ends up further away than this did not stay, in metres. */
  far?: number;
  /** Nor did one that ends up turned further than this, in degrees. */
  turn?: number;
  /** Nor one that is still moving faster than this when the time is up, in metres a second. */
  speed?: number;
  /** The test is repeated at most this often. */
  rounds?: number;
  /** Which way is up. */
  up?: Vec3;
  log?: (line: string) => void;
}

export interface Unrest {
  object: number;
  /** How far it moved, in metres, and turned, in degrees. */
  moved: number;
  turned: number;
  /** How fast it was still moving at the end, in metres a second. */
  speed: number;
}

/** A room in the physics engine with everything held still, to let things go in. */
class Trial {
  private readonly physics: Physics;
  private readonly room: Room;
  private readonly opts: RestOptions;

  private constructor(physics: Physics, room: Room, opts: RestOptions) {
    this.physics = physics;
    this.room = room;
    this.opts = opts;
  }

  static async open(room: Room, opts: RestOptions): Promise<Trial> {
    const physics = await Physics.create(room);
    for (let i = 0; i < room.objects.length; i++) physics.fix(i, true);
    return new Trial(physics, room, opts);
  }

  close(): void {
    this.physics.dispose();
  }

  /** Whether an object has a shape, so that it can be let go at all. */
  solid(object: number): boolean {
    return this.physics.movable(object);
  }

  /**
   * Lets some objects go together and reports those that did not stay. Settling is
   * staying: a book that tips a few degrees until it leans on the next one has stayed.
   * `slack` allows that many times more of it.
   */
  letGo(group: number[], slack = 1): Unrest[] {
    const { physics, room } = this;
    const steps = Math.round((this.opts.seconds ?? 2) * 60);
    const far = (this.opts.far ?? 0.05) * slack;
    const turn = (this.opts.turn ?? 20) * Math.sqrt(slack);
    const fast = this.opts.speed ?? 0.05;
    const free = group.filter((i) => physics.movable(i));
    for (const i of free) {
      physics.fix(i, false);
      physics.wake(i);
    }
    const seen = free.map((i) => ({ object: i, moved: 0, turned: 0, speed: 0 }));
    for (let k = 0; k < steps; k++) {
      physics.advance(1 / 60);
      let gone = false;
      let asleep = true;
      for (const u of seen) {
        const o = room.objects[u.object];
        const p = physics.position(u.object);
        const q = physics.rotation(u.object);
        u.moved = Math.hypot(p[0] - o.position[0], p[1] - o.position[1], p[2] - o.position[2]);
        const dot = Math.abs(
          q[0] * o.rotation[0] + q[1] * o.rotation[1] + q[2] * o.rotation[2] + q[3] * o.rotation[3],
        );
        u.turned = (2 * Math.acos(Math.min(1, dot)) * 180) / Math.PI;
        if (u.moved > Math.max(far, 0.2)) gone = true;
        if (!physics.resting(u.object)) asleep = false;
      }
      // Gone for good, or all asleep again.
      if (gone || (k > 2 && asleep)) break;
    }
    for (const u of seen) {
      const v = physics.velocity(u.object);
      u.speed = physics.resting(u.object) ? 0 : Math.hypot(v[0], v[1], v[2]);
    }
    for (const i of free) {
      const o = room.objects[i];
      physics.setPose(i, o.position, o.rotation);
      physics.fix(i, true);
    }
    return seen.filter((u) => u.moved > far || u.turned > turn || u.speed > fast);
  }
}

/**
 * The objects of a room that do not stay where they are when they alone are let go, all
 * else held still. An object that should move but has no shape counts among them.
 * `only` limits the test to some objects.
 */
export async function unrest(
  room: Room,
  opts: RestOptions = {},
  only?: number[],
): Promise<Unrest[]> {
  const trial = await Trial.open(room, opts);
  try {
    const out: Unrest[] = [];
    for (const i of only ?? room.objects.keys()) {
      if (!room.objects[i].dynamic) continue;
      if (!trial.solid(i)) out.push({ object: i, moved: 0, turned: 0, speed: 0 });
      else out.push(...trial.letGo([i]));
    }
    return out;
  } finally {
    trial.close();
  }
}

/**
 * How many objects of a room move when all of them are let go at once: further than
 * `far` or turned more than `turn` after `seconds`. The measure of a room that holds
 * together.
 */
export async function stir(room: Room, opts: RestOptions = {}): Promise<Unrest[]> {
  const trial = await Trial.open(room, opts);
  try {
    return trial.letGo(room.objects.map((_, i) => i).filter((i) => room.objects[i].dynamic));
  } finally {
    trial.close();
  }
}

export interface Settled {
  room: Room;
  /** Surfel k of the room is surfel `order[k]` of the room given. */
  order: Uint32Array;
  /**
   * What was fastened: the object, and the object it became part of, as they were
   * numbered in the round.
   */
  fastened: { object: number; to: number; round: number }[];
  /** How many things stand because their foot was made heavy. */
  weighted: number;
  /** What still does not stay after the last round. */
  left: Unrest[];
}

/** The weight of iron and of a hollow shell, kg/m³: a heavy foot and what it carries. */
const FOOT = 7800;
const SHELL = 60;

/**
 * The same object with its weight in its foot: the pieces it stands on are heavy and the
 * rest is light. Nothing, if it has no such pieces or nothing but them.
 */
function heavyFoot(o: RoomObject): RoomObject | undefined {
  const lows = o.hulls.map((hull) => {
    let low = Infinity;
    for (let k = 1; k < hull.length; k += 3) if (hull[k] < low) low = hull[k];
    return low;
  });
  const balls = (o.spheres ?? []).map((ball) => ball.centre[1] - ball.radius);
  const bottom = Math.min(...lows, ...balls);
  let top = -Infinity;
  for (const hull of o.hulls) {
    for (let k = 1; k < hull.length; k += 3) if (hull[k] > top) top = hull[k];
  }
  for (const ball of o.spheres ?? []) top = Math.max(top, ball.centre[1] + ball.radius);
  const foot = bottom + Math.max(0.01, 0.05 * (top - bottom));
  const heavy = lows.filter((low) => low < foot).length + balls.filter((low) => low < foot).length;
  if (heavy === 0 || heavy === lows.length + balls.length) return undefined;
  const out: RoomObject = { ...o, hullDensity: lows.map((low) => (low < foot ? FOOT : SHELL)) };
  if (o.spheres) {
    out.spheres = o.spheres.map((ball, k) => ({
      ...ball,
      density: balls[k] < foot ? FOOT : SHELL,
    }));
  }
  return out;
}

/**
 * Makes a room keep still: what does not stay put gets a heavy foot if that is enough,
 * and is otherwise fastened to what it touches most.
 */
export async function settle(room: Room, opts: RestOptions = {}): Promise<Settled> {
  const rounds = opts.rounds ?? 6;
  let order = Uint32Array.from({ length: room.surfels.count }, (_, k) => k);
  const fastened: Settled['fastened'] = [];
  let weighted = 0;
  let left: Unrest[] = [];
  for (let round = 0; ; round++) {
    left = await unrest(room, opts);
    // A lamp is not as heavy at the top as it looks: we only guessed the weights.
    const tried = new Map<number, RoomObject>();
    for (const { object } of left) {
      const o = heavyFoot(room.objects[object]);
      if (o) tried.set(object, o);
    }
    if (tried.size > 0) {
      const objects = room.objects.map((o, i) => tried.get(i) ?? o);
      const still = new Set(
        (await unrest({ ...room, objects }, opts, [...tried.keys()])).map((u) => u.object),
      );
      for (const i of tried.keys()) {
        if (still.has(i)) objects[i] = room.objects[i];
        else weighted++;
      }
      room = { ...room, objects };
      left = left.filter((u) => !tried.has(u.object) || still.has(u.object));
    }
    // When everything stands by itself: does everything carry what stands on it?
    const touching = contacts(room, opts.up ?? [0, 1, 0]);
    const stacks = new Map<number, Set<number>>();
    if (left.length === 0) {
      const trial = await Trial.open(room, opts);
      try {
        const carriers: [number, Set<number>][] = [];
        for (let i = 1; i < room.objects.length; i++) {
          const stack = new Set([i]);
          for (const a of stack) for (const c of touching.loads[a]) stack.add(c);
          if (stack.size > 1) carriers.push([i, stack]);
        }
        // Small stacks first: the top of a pile is judged before the pile.
        carriers.sort((a, b) => a[1].size - b[1].size);
        for (const [i, stack] of carriers) {
          if (left.some((u) => stack.has(u.object))) continue;
          // Things that lie on each other shift a little when all are let go: only
          // falling counts.
          const fell = trial.letGo([...stack], 4);
          if (fell.length === 0) continue;
          const worst = fell.reduce((a, b) => (b.moved > a.moved ? b : a));
          left.push({ ...worst, object: i });
          stacks.set(i, stack);
        }
      } finally {
        trial.close();
      }
    }
    opts.log?.(
      `round ${round + 1}: ${left.length} of ${room.objects.length - 1} things do not stay` +
        left
          .map(
            (u) =>
              `\n  ${room.objects[u.object].name}${stacks.has(u.object) ? ' with what it carries' : ''}: ` +
              `${(u.moved * 100).toFixed(1)} cm, ${u.turned.toFixed(0)} degrees, ${u.speed.toFixed(2)} m/s`,
          )
          .join(''),
    );
    if (left.length === 0 || round === rounds) break;
    const into = Int32Array.from({ length: room.objects.length }, (_, i) => i);
    for (const { object } of left) {
      // What touches nothing hangs in the air: the room holds it.
      let best = 0;
      let most = 0;
      const stack = stacks.get(object);
      // A carrier much smaller than what stands on it is that thing's foot. Any other
      // carrier is fastened to what is under it.
      const size = room.objects[object].count;
      const load = touching.loads[object].reduce(
        (a, b) => (room.objects[b].count > room.objects[a].count ? b : a),
        object,
      );
      if (stack && room.objects[load].count > 2 * size) {
        best = load;
      } else {
        for (const [other, count] of touching.pairs[object]) {
          if (count > most && !stack?.has(other)) {
            most = count;
            best = other;
          }
        }
      }
      into[object] = best;
      fastened.push({ object, to: best, round });
    }
    const joined = fasten(room, into);
    room = joined.room;
    order = joined.order.map((k) => order[k]);
  }
  return { room, order, fastened, weighted, left };
}

interface Contacts {
  /** How many pairs of neighbouring surfels each object shares with each other object. */
  pairs: Map<number, number>[];
  /** The objects that rest on each object. */
  loads: number[][];
}

/** Which objects touch, and which rest on which. */
function contacts(room: Room, up: Vec3): Contacts {
  const from = room.surfels;
  const n = from.count;
  // Neighbours are found in the frame of the room.
  const s = createSurfels(n);
  s.radius.set(from.radius.subarray(0, n));
  const height = new Float32Array(n);
  const low = new Float64Array(room.objects.length).fill(Infinity);
  const high = new Float64Array(room.objects.length).fill(-Infinity);
  for (const [k, o] of room.objects.entries()) {
    for (let i = o.first; i < o.first + o.count; i++) {
      const p = quatRotate(o.rotation, [
        from.position[i * 3],
        from.position[i * 3 + 1],
        from.position[i * 3 + 2],
      ]);
      const normal = quatRotate(o.rotation, [
        from.normal[i * 3],
        from.normal[i * 3 + 1],
        from.normal[i * 3 + 2],
      ]);
      for (let c = 0; c < 3; c++) {
        s.position[i * 3 + c] = p[c] + o.position[c];
        s.normal[i * 3 + c] = normal[c];
      }
      height[i] =
        s.position[i * 3] * up[0] + s.position[i * 3 + 1] * up[1] + s.position[i * 3 + 2] * up[2];
      if (height[i] < low[k]) low[k] = height[i];
      if (height[i] > high[k]) high[k] = height[i];
    }
  }
  const near = nearSurfels(s);
  const pairs: Map<number, number>[] = room.objects.map(() => new Map());
  // Where each object touches each other one: the summed heights of its own surfels there.
  const where: Map<number, number>[] = room.objects.map(() => new Map());
  for (let i = 0; i < n; i++) {
    const a = from.object[i];
    for (let e = near.start[i]; e < near.start[i + 1]; e++) {
      const b = from.object[near.to[e]];
      if (a === b) continue;
      pairs[a].set(b, (pairs[a].get(b) ?? 0) + 1);
      where[a].set(b, (where[a].get(b) ?? 0) + height[i]);
    }
  }
  // An object rests on another if it touches it with its underside.
  const under = (a: number, b: number): boolean => {
    const count = pairs[a].get(b) ?? 0;
    if (count < 4) return false;
    const at = (where[a].get(b) ?? 0) / count;
    return at < low[a] + 0.3 * (high[a] - low[a]) + 0.003;
  };
  const loads: number[][] = room.objects.map(() => []);
  for (let a = 1; a < room.objects.length; a++) {
    for (const b of pairs[a].keys()) {
      if (b !== 0 && under(a, b) && !under(b, a)) loads[b].push(a);
    }
  }
  return { pairs, loads };
}
