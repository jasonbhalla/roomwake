/**
 * Rigid-body physics for a room, on top of the Jolt engine.
 *
 * Every object becomes a body whose collision shape is the union of its convex hulls and
 * balls; the room's shell becomes one triangle mesh. Bodies start asleep, so a
 * room loads exactly as it was captured and nothing stirs until it is touched.
 *
 * This module does not depend on the renderer and runs in Node as well as the browser.
 */
import initJolt from 'jolt-physics';
import type { Quat, Vec3 } from '../math/vec.ts';
import type { Room } from '../scan/room.ts';

type JoltModule = Awaited<ReturnType<typeof initJolt>>;
type Body = InstanceType<JoltModule['Body']>;

export interface PhysicsOptions {
  /** Metres per second squared. */
  gravity?: Vec3;
  /** Simulation steps per second. */
  rate?: number;
}

export interface RayHit {
  /** Index of the object that was hit. 0 is the room itself. */
  object: number;
  distance: number;
  point: Vec3;
  normal: Vec3;
}

interface Hold {
  object: number;
  /** Where the body's origin should be. */
  target: Vec3;
  /** The orientation to keep while held. */
  rotation: Quat;
  /** From the body's origin to the grabbed point, in world axes. */
  offset: Vec3;
}

const STATIC = 0;
const MOVING = 1;
/** Jolt's limit on the corners of one convex hull is 256; stay well below it. */
const MAX_HULL_POINTS = 96;

let engine: Promise<JoltModule> | null = null;

/**
 * Reduces a convex point set to at most `max` points: the farthest point in each of a
 * set of evenly spread directions. The result is a subset, so its hull lies inside the
 * original hull and touches it wherever a direction was sampled.
 */
export function simplifyHull(points: Float32Array, max = MAX_HULL_POINTS): Float32Array {
  const n = points.length / 3;
  if (n <= max) return points;
  const keep = new Set<number>();
  // The six axis directions first, so that flat faces on the axes keep their extent.
  const directions = max * 3;
  for (let d = 0; d < directions + 6; d++) {
    let dx: number;
    let dy: number;
    let dz: number;
    if (d < 6) {
      dx = d === 0 ? 1 : d === 1 ? -1 : 0;
      dy = d === 2 ? 1 : d === 3 ? -1 : 0;
      dz = d === 4 ? 1 : d === 5 ? -1 : 0;
    } else {
      // Fibonacci sphere.
      const k = d - 6;
      dy = 1 - (2 * (k + 0.5)) / directions;
      const r = Math.sqrt(Math.max(0, 1 - dy * dy));
      const a = k * 2.399963229728653;
      dx = r * Math.cos(a);
      dz = r * Math.sin(a);
    }
    let best = -Infinity;
    let at = 0;
    for (let i = 0; i < n; i++) {
      const s = points[i * 3] * dx + points[i * 3 + 1] * dy + points[i * 3 + 2] * dz;
      if (s > best) {
        best = s;
        at = i;
      }
    }
    keep.add(at);
    if (keep.size >= max) break;
  }
  const out = new Float32Array(keep.size * 3);
  let k = 0;
  for (const i of keep) {
    out[k++] = points[i * 3];
    out[k++] = points[i * 3 + 1];
    out[k++] = points[i * 3 + 2];
  }
  return out;
}

export class Physics {
  /** Fastest speed, in m/s, at which a held object follows the hand. */
  holdSpeed = 9;
  private readonly J: JoltModule;
  private readonly jolt: InstanceType<JoltModule['JoltInterface']>;
  private readonly system: InstanceType<JoltModule['PhysicsSystem']>;
  private readonly bodyInterface: InstanceType<JoltModule['BodyInterface']>;
  /** Body of each object; null for objects that never move. */
  private readonly bodies: (Body | null)[];
  private readonly room: Room;
  private readonly step: number;
  private accumulator = 0;
  private held: Hold | null = null;
  private readonly lastPosition: Float32Array;
  private readonly lastRotation: Float32Array;
  private readonly forced = new Set<number>();
  // Scratch values, to avoid allocating in the engine's heap every frame.
  private readonly v: InstanceType<JoltModule['Vec3']>;
  private readonly w: InstanceType<JoltModule['Vec3']>;
  private readonly p: InstanceType<JoltModule['RVec3']>;
  private readonly q: InstanceType<JoltModule['Quat']>;
  private readonly ray: {
    cast: InstanceType<JoltModule['RRayCast']>;
    settings: InstanceType<JoltModule['RayCastSettings']>;
    collector: InstanceType<JoltModule['CastRayClosestHitCollisionCollector']>;
    broadPhase: InstanceType<JoltModule['DefaultBroadPhaseLayerFilter']>;
    layers: InstanceType<JoltModule['DefaultObjectLayerFilter']>;
    bodies: InstanceType<JoltModule['BodyFilter']>;
    shapes: InstanceType<JoltModule['ShapeFilter']>;
  };

  /** Loads the engine (once) and builds the bodies of a room. */
  static async create(room: Room, opts: PhysicsOptions = {}): Promise<Physics> {
    engine ??= initJolt();
    return new Physics(await engine, room, opts);
  }

  private constructor(J: JoltModule, room: Room, opts: PhysicsOptions) {
    this.J = J;
    this.room = room;
    this.step = 1 / (opts.rate ?? 120);

    // Two layers: things that never move, and things that can. Static things do not need
    // to be tested against each other.
    const settings = new J.JoltSettings();
    const pairs = new J.ObjectLayerPairFilterTable(2);
    pairs.EnableCollision(STATIC, MOVING);
    pairs.EnableCollision(MOVING, MOVING);
    const broad = new J.BroadPhaseLayerInterfaceTable(2, 2);
    const layer0 = new J.BroadPhaseLayer(STATIC);
    const layer1 = new J.BroadPhaseLayer(MOVING);
    broad.MapObjectToBroadPhaseLayer(STATIC, layer0);
    broad.MapObjectToBroadPhaseLayer(MOVING, layer1);
    J.destroy(layer0);
    J.destroy(layer1);
    settings.mObjectLayerPairFilter = pairs;
    settings.mBroadPhaseLayerInterface = broad;
    settings.mObjectVsBroadPhaseLayerFilter = new J.ObjectVsBroadPhaseLayerFilterTable(
      broad,
      2,
      pairs,
      2,
    );
    this.jolt = new J.JoltInterface(settings);
    J.destroy(settings);
    this.system = this.jolt.GetPhysicsSystem();
    this.bodyInterface = this.system.GetBodyInterface();

    this.v = new J.Vec3(0, 0, 0);
    this.w = new J.Vec3(0, 0, 0);
    this.p = new J.RVec3(0, 0, 0);
    this.q = new J.Quat(0, 0, 0, 1);

    const g = opts.gravity ?? [0, -9.81, 0];
    this.v.Set(g[0], g[1], g[2]);
    this.system.SetGravity(this.v);
    // A room is full of small things: allow far less sinking-in than the engine's default
    // of 2 cm, which suits vehicles and crates.
    const tuning = this.system.GetPhysicsSettings();
    tuning.mPenetrationSlop = 0.0005;
    tuning.mSpeculativeContactDistance = 0.01;
    this.system.SetPhysicsSettings(tuning);

    this.bodies = room.objects.map(() => null);
    this.lastPosition = new Float32Array(room.objects.length * 3);
    this.lastRotation = new Float32Array(room.objects.length * 4);
    for (const [i, o] of room.objects.entries()) {
      this.lastPosition.set(o.position, i * 3);
      this.lastRotation.set(o.rotation, i * 4);
    }

    this.addShell();
    for (let i = 0; i < room.objects.length; i++) this.addObject(i);
    this.system.OptimizeBroadPhase();

    this.ray = {
      cast: new J.RRayCast(),
      settings: new J.RayCastSettings(),
      collector: new J.CastRayClosestHitCollisionCollector(),
      broadPhase: new J.DefaultBroadPhaseLayerFilter(
        this.jolt.GetObjectVsBroadPhaseLayerFilter(),
        MOVING,
      ),
      layers: new J.DefaultObjectLayerFilter(this.jolt.GetObjectLayerPairFilter(), MOVING),
      bodies: new J.BodyFilter(),
      shapes: new J.ShapeFilter(),
    };
  }

  /** Everything static, as one triangle mesh. */
  private addShell(): void {
    const J = this.J;
    const shell = this.room.shell;
    const count = Math.floor(shell.length / 9);
    if (count === 0) return;
    const vertices = new J.VertexList();
    const triangles = new J.IndexedTriangleList();
    vertices.reserve(count * 3);
    triangles.reserve(count);
    const f = new J.Float3(0, 0, 0);
    const t = new J.IndexedTriangle(0, 0, 0, 0);
    for (let i = 0; i < count * 3; i++) {
      f.x = shell[i * 3];
      f.y = shell[i * 3 + 1];
      f.z = shell[i * 3 + 2];
      vertices.push_back(f);
    }
    for (let i = 0; i < count; i++) {
      t.set_mIdx(0, i * 3);
      t.set_mIdx(1, i * 3 + 1);
      t.set_mIdx(2, i * 3 + 2);
      triangles.push_back(t);
    }
    J.destroy(f);
    J.destroy(t);
    const materials = new J.PhysicsMaterialList();
    const mesh = new J.MeshShapeSettings(vertices, triangles, materials);
    const result = mesh.Create();
    if (result.HasError()) throw new Error(`Room shell: ${result.GetError().c_str()}`);
    this.p.Set(0, 0, 0);
    this.q.Set(0, 0, 0, 1);
    const creation = new J.BodyCreationSettings(
      result.Get(),
      this.p,
      this.q,
      J.EMotionType_Static,
      STATIC,
    );
    creation.mFriction = 0.7;
    creation.mRestitution = 0.05;
    creation.mUserData = 0;
    this.bodyInterface.CreateAndAddBody(creation, J.EActivation_DontActivate);
    J.destroy(creation);
    J.destroy(vertices);
    J.destroy(triangles);
    J.destroy(materials);
  }

  /** One object: a compound of its convex hulls, movable or fixed in place. */
  private addObject(index: number): void {
    const J = this.J;
    const o = this.room.objects[index];
    if (o.hulls.length === 0 && !o.spheres?.length) return;
    const compound = new J.StaticCompoundShapeSettings();
    let parts = 0;
    let size = 0;
    this.v.Set(0, 0, 0);
    this.q.Set(0, 0, 0, 1);
    for (const [h, raw] of o.hulls.entries()) {
      if (raw.length < 12) continue;
      const hull = simplifyHull(raw);
      const s = new J.ConvexHullShapeSettings();
      for (let k = 0; k < hull.length; k += 3) {
        this.w.Set(hull[k], hull[k + 1], hull[k + 2]);
        s.mPoints.push_back(this.w);
        size = Math.max(size, Math.hypot(hull[k], hull[k + 1], hull[k + 2]));
      }
      const density = o.hullDensity?.[h] ?? o.density;
      s.mDensity = density > 0 ? density : 500;
      // The engine rounds the edges of hulls and treats only the unrounded middle of a
      // face as flat. Its default rounding of up to 5 cm would leave a book standing on
      // a sliver; keep the rounding small so that thin things stand on their whole base.
      s.mMaxConvexRadius = 0.003;
      // Flat or degenerate point sets cannot make a solid: skip them.
      const made = s.Create();
      if (made.HasError()) continue;
      compound.AddShape(this.v, this.q, s, 0);
      parts++;
    }
    for (const sphere of o.spheres ?? []) {
      const s = new J.SphereShapeSettings(sphere.radius);
      const density = sphere.density ?? o.density;
      s.mDensity = density > 0 ? density : 500;
      this.w.Set(sphere.centre[0], sphere.centre[1], sphere.centre[2]);
      compound.AddShape(this.w, this.q, s, 0);
      size = Math.max(size, Math.hypot(...sphere.centre) + sphere.radius);
      parts++;
    }
    if (parts === 0) {
      J.destroy(compound);
      return;
    }
    const result = compound.Create();
    if (result.HasError()) {
      J.destroy(compound);
      return;
    }
    this.p.Set(o.position[0], o.position[1], o.position[2]);
    this.q.Set(o.rotation[0], o.rotation[1], o.rotation[2], o.rotation[3]);
    const creation = new J.BodyCreationSettings(
      result.Get(),
      this.p,
      this.q,
      o.dynamic ? J.EMotionType_Dynamic : J.EMotionType_Static,
      o.dynamic ? MOVING : STATIC,
    );
    creation.mFriction = o.friction ?? 0.6;
    creation.mRestitution = o.restitution ?? 0.1;
    creation.mLinearDamping = 0.05;
    creation.mAngularDamping = 0.2;
    creation.mUserData = index;
    // Small things move far relative to their size in one step: sweep them.
    if (size < 0.25) creation.mMotionQuality = J.EMotionQuality_LinearCast;
    const body = this.bodyInterface.CreateBody(creation);
    this.bodyInterface.AddBody(body.GetID(), J.EActivation_DontActivate);
    J.destroy(creation);
    // Only what moves can be held, pushed or asked where it is.
    if (o.dynamic) this.bodies[index] = body;
  }

  /**
   * Advances time by `dt` seconds in fixed steps and returns the indices of the objects
   * whose pose changed.
   */
  advance(dt: number): number[] {
    this.accumulator += Math.min(dt, 0.1);
    let stepped = false;
    while (this.accumulator >= this.step) {
      this.accumulator -= this.step;
      this.driveHeld();
      this.jolt.Step(this.step, 1);
      stepped = true;
    }
    if (!stepped && this.forced.size === 0) return [];
    const moved: number[] = [];
    const P = this.lastPosition;
    const R = this.lastRotation;
    for (let i = 0; i < this.bodies.length; i++) {
      const body = this.bodies[i];
      if (!body) continue;
      const force = this.forced.has(i);
      if (!force && !body.IsActive()) continue;
      const t = body.GetPosition();
      const tx = t.GetX();
      const ty = t.GetY();
      const tz = t.GetZ();
      const r = body.GetRotation();
      const rx = r.GetX();
      const ry = r.GetY();
      const rz = r.GetZ();
      const rw = r.GetW();
      const d =
        Math.abs(tx - P[i * 3]) +
        Math.abs(ty - P[i * 3 + 1]) +
        Math.abs(tz - P[i * 3 + 2]) +
        Math.abs(rx - R[i * 4]) +
        Math.abs(ry - R[i * 4 + 1]) +
        Math.abs(rz - R[i * 4 + 2]) +
        Math.abs(rw - R[i * 4 + 3]);
      if (!force && d < 1e-6) continue;
      P[i * 3] = tx;
      P[i * 3 + 1] = ty;
      P[i * 3 + 2] = tz;
      R[i * 4] = rx;
      R[i * 4 + 1] = ry;
      R[i * 4 + 2] = rz;
      R[i * 4 + 3] = rw;
      moved.push(i);
    }
    this.forced.clear();
    return moved;
  }

  /** Whether an object has a body, that is, whether it can move. */
  movable(object: number): boolean {
    return this.bodies[object] != null;
  }

  /** Current position of an object's origin. */
  position(object: number): Vec3 {
    const P = this.lastPosition;
    return [P[object * 3], P[object * 3 + 1], P[object * 3 + 2]];
  }

  /** Current orientation of an object. */
  rotation(object: number): Quat {
    const R = this.lastRotation;
    return [R[object * 4], R[object * 4 + 1], R[object * 4 + 2], R[object * 4 + 3]];
  }

  /** Puts an object somewhere, at rest. It is awake afterwards and settles by itself. */
  setPose(object: number, position: Vec3, rotation: Quat = this.rotation(object)): void {
    const body = this.bodies[object];
    if (!body) return;
    this.p.Set(position[0], position[1], position[2]);
    this.q.Set(rotation[0], rotation[1], rotation[2], rotation[3]);
    this.v.Set(0, 0, 0);
    this.bodyInterface.SetPositionRotationAndVelocity(body.GetID(), this.p, this.q, this.v, this.v);
    this.bodyInterface.ActivateBody(body.GetID());
    this.lastPosition.set(position, object * 3);
    this.lastRotation.set(rotation, object * 4);
    this.forced.add(object);
  }

  /** Linear velocity of an object in m/s. */
  velocity(object: number): Vec3 {
    const body = this.bodies[object];
    if (!body) return [0, 0, 0];
    const v = body.GetLinearVelocity();
    return [v.GetX(), v.GetY(), v.GetZ()];
  }

  /** Sets an object moving: metres per second, and radians per second about an axis. */
  setVelocity(object: number, linear: Vec3, angular: Vec3 = [0, 0, 0]): void {
    const body = this.bodies[object];
    if (!body) return;
    this.v.Set(linear[0], linear[1], linear[2]);
    this.w.Set(angular[0], angular[1], angular[2]);
    this.bodyInterface.SetLinearAndAngularVelocity(body.GetID(), this.v, this.w);
    this.bodyInterface.ActivateBody(body.GetID());
  }

  /** A push: an impulse in newton seconds, at a world point or at the centre of mass. */
  push(object: number, impulse: Vec3, at?: Vec3): void {
    const body = this.bodies[object];
    if (!body) return;
    this.v.Set(impulse[0], impulse[1], impulse[2]);
    this.bodyInterface.ActivateBody(body.GetID());
    if (at) {
      this.p.Set(at[0], at[1], at[2]);
      body.AddImpulse(this.v, this.p);
    } else {
      body.AddImpulse(this.v);
    }
  }

  /** Mass of an object in kilograms; 0 for objects that never move. */
  mass(object: number): number {
    const body = this.bodies[object];
    if (!body) return 0;
    const inverse = body.GetMotionProperties().GetInverseMass();
    return inverse > 0 ? 1 / inverse : 0;
  }

  /** Whether any object is still moving. */
  get moving(): boolean {
    for (const body of this.bodies) if (body?.IsActive()) return true;
    return false;
  }

  /** Whether one object is at rest. */
  resting(object: number): boolean {
    return !this.bodies[object]?.IsActive();
  }

  /**
   * Holds an object where it is, as if it were part of the room, or lets it go again.
   * Other objects rest on it and bump into it; nothing moves it.
   */
  fix(object: number, fixed: boolean): void {
    const body = this.bodies[object];
    if (!body) return;
    const J = this.J;
    this.bodyInterface.SetMotionType(
      body.GetID(),
      fixed ? J.EMotionType_Static : J.EMotionType_Dynamic,
      J.EActivation_DontActivate,
    );
  }

  /** Wakes an object, so that it falls or settles if nothing holds it up. */
  wake(object: number): void {
    const body = this.bodies[object];
    if (body) this.bodyInterface.ActivateBody(body.GetID());
  }

  /** The first thing a ray hits. `direction` must have unit length. */
  castRay(origin: Vec3, direction: Vec3, maxDistance = 100): RayHit | null {
    const { cast, settings, collector, broadPhase, layers, bodies, shapes } = this.ray;
    this.p.Set(origin[0], origin[1], origin[2]);
    this.v.Set(direction[0] * maxDistance, direction[1] * maxDistance, direction[2] * maxDistance);
    cast.mOrigin = this.p;
    cast.mDirection = this.v;
    collector.Reset();
    this.system
      .GetNarrowPhaseQuery()
      .CastRay(cast, settings, collector, broadPhase, layers, bodies, shapes);
    if (!collector.HadHit()) return null;
    const hit = collector.mHit;
    const distance = hit.mFraction * maxDistance;
    const point: Vec3 = [
      origin[0] + direction[0] * distance,
      origin[1] + direction[1] * distance,
      origin[2] + direction[2] * distance,
    ];
    const body = this.system.GetBodyLockInterfaceNoLock().TryGetBody(hit.mBodyID);
    this.p.Set(point[0], point[1], point[2]);
    const n = body.GetWorldSpaceSurfaceNormal(hit.mSubShapeID2, this.p);
    return {
      object: body.GetUserData(),
      distance,
      point,
      normal: [n.GetX(), n.GetY(), n.GetZ()],
    };
  }

  /**
   * Takes hold of an object at a world point. While held, the object follows the points
   * given to `moveHold`, keeps its orientation, and still collides with everything.
   */
  hold(object: number, at: Vec3): boolean {
    const body = this.bodies[object];
    if (!body) return false;
    const t = body.GetPosition();
    const origin: Vec3 = [t.GetX(), t.GetY(), t.GetZ()];
    const r = body.GetRotation();
    this.held = {
      object,
      target: origin,
      rotation: [r.GetX(), r.GetY(), r.GetZ(), r.GetW()],
      offset: [at[0] - origin[0], at[1] - origin[1], at[2] - origin[2]],
    };
    this.bodyInterface.ActivateBody(body.GetID());
    return true;
  }

  /** Moves the hand: the grabbed point of the held object heads for `point`. */
  moveHold(point: Vec3): void {
    const h = this.held;
    if (!h) return;
    h.target = [point[0] - h.offset[0], point[1] - h.offset[1], point[2] - h.offset[2]];
  }

  /** Turns the held object about the vertical axis by an angle in radians. */
  turnHold(angle: number): void {
    const h = this.held;
    if (!h) return;
    const s = Math.sin(angle / 2);
    const c = Math.cos(angle / 2);
    const [x, y, z, w] = h.rotation;
    // (0, s, 0, c) · q
    h.rotation = [c * x + s * z, c * y + s * w, c * z - s * x, c * w - s * y];
    // Keep the grabbed point under the hand.
    const [ox, , oz] = h.offset;
    const ca = Math.cos(angle);
    const sa = Math.sin(angle);
    const nx = ca * ox + sa * oz;
    const nz = -sa * ox + ca * oz;
    h.target = [h.target[0] + ox - nx, h.target[1], h.target[2] + oz - nz];
    h.offset = [nx, h.offset[1], nz];
  }

  /** Lets go. The object keeps the velocity it had, so a moving hand throws it. */
  release(): void {
    this.held = null;
  }

  /** Index of the held object, or -1. */
  get holding(): number {
    return this.held ? this.held.object : -1;
  }

  /** Puts every object back where it was captured, at rest. */
  reset(): void {
    this.held = null;
    for (const [i, o] of this.room.objects.entries()) {
      const body = this.bodies[i];
      if (!body) continue;
      this.setPose(i, o.position, o.rotation);
      this.bodyInterface.DeactivateBody(body.GetID());
    }
  }

  /** Frees the engine's memory. The object must not be used afterwards. */
  dispose(): void {
    const J = this.J;
    for (const value of Object.values(this.ray)) J.destroy(value);
    J.destroy(this.v);
    J.destroy(this.w);
    J.destroy(this.p);
    J.destroy(this.q);
    J.destroy(this.jolt);
  }

  /** Steers the held body towards its target by setting its velocity. */
  private driveHeld(): void {
    const h = this.held;
    if (!h) return;
    const body = this.bodies[h.object];
    if (!body) return;
    const t = body.GetPosition();
    let vx = (h.target[0] - t.GetX()) * 18;
    let vy = (h.target[1] - t.GetY()) * 18;
    let vz = (h.target[2] - t.GetZ()) * 18;
    const speed = Math.hypot(vx, vy, vz);
    // Heavy things follow more slowly.
    const mass = Math.max(1, this.mass(h.object));
    const limit = Math.max(1.5, Math.min(this.holdSpeed, 28 / Math.sqrt(mass)));
    if (speed > limit) {
      const k = limit / speed;
      vx *= k;
      vy *= k;
      vz *= k;
    }

    // Turn towards the orientation to keep: angular velocity along the rotation left to do,
    // d = target · conjugate(current).
    const r = body.GetRotation();
    const cx = -r.GetX();
    const cy = -r.GetY();
    const cz = -r.GetZ();
    const cw = r.GetW();
    const [ax, ay, az, aw] = h.rotation;
    let dx = aw * cx + ax * cw + ay * cz - az * cy;
    let dy = aw * cy - ax * cz + ay * cw + az * cx;
    let dz = aw * cz + ax * cy - ay * cx + az * cw;
    let dw = aw * cw - ax * cx - ay * cy - az * cz;
    if (dw < 0) {
      dx = -dx;
      dy = -dy;
      dz = -dz;
      dw = -dw;
    }
    const sin = Math.hypot(dx, dy, dz);
    const angle = 2 * Math.atan2(sin, dw);
    const k = sin > 1e-6 ? (angle * 14) / sin : 0;
    this.v.Set(vx, vy, vz);
    this.w.Set(dx * k, dy * k, dz * k);
    this.bodyInterface.SetLinearAndAngularVelocity(body.GetID(), this.v, this.w);
    this.bodyInterface.ActivateBody(body.GetID());
  }
}
