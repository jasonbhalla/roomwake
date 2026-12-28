/**
 * A room that is running: drawn, lit, simulated and ready to be handled.
 *
 * `LiveRoom` ties together the renderer, the physics, the light transport and a camera,
 * and offers the handful of verbs a person or a program needs: look, pick, grab, carry,
 * let go, switch a light, reset.
 */

import { LightTransport } from '../light/light-transport.ts';
import { buildPatches, type Patches } from '../light/patches.ts';
import type { RimsJob } from '../light/rims-worker.ts';
import type { Quat, Vec3 } from '../math/vec.ts';
import { Physics, type RayHit } from '../physics/physics.ts';
import { Renderer, type RendererOptions } from '../render/renderer.ts';
import type { Room } from '../scan/room.ts';
import { OrbitCamera } from './camera.ts';

export interface LiveRoomOptions {
  /** Compute and show bounced light. On by default. */
  bounce?: boolean;
  /**
   * Cut surfel disks off where their surfaces end, so that they do not hang over edges. On
   * by default; worked out in the background, so it takes effect a moment after loading.
   */
  rims?: boolean;
  renderer?: RendererOptions;
}

export interface Light {
  /** Index of the emitter in the room. */
  index: number;
  name: string;
  /** The object the light is attached to. */
  object: number;
  /** Brightness the light is heading for: 1 as captured, 0 off. */
  power: number;
  /** Brightness when on, kept while the light is switched off. */
  level: number;
}

export interface Held {
  object: number;
  /** Height of the horizontal plane the hand moves in. */
  height: number;
}

export type LiveRoomEvent = 'lights' | 'wake' | 'hold' | 'transport';

export class LiveRoom {
  readonly room: Room;
  readonly canvas: HTMLCanvasElement;
  readonly renderer: Renderer;
  readonly physics: Physics;
  readonly camera = new OrbitCamera();
  readonly patches: Patches | null;
  readonly transport: LightTransport | null;
  readonly lights: Light[];
  /** Seconds simulated per second of real time; 0 pauses the physics. */
  timeScale = 1;
  /** How long changes of light and of the scan/woken blend take, in seconds. */
  fade = 0.18;

  private wakeTarget = 1;
  private readonly shownPower: Float32Array;
  private held: Held | null = null;
  private handPoint: Vec3 | null = null;
  /** Objects whose light exchange is out of date. */
  private readonly stale = new Set<number>();
  private needsFullRefresh = false;
  private running = false;
  private last = 0;
  private readonly listeners = new Map<LiveRoomEvent, Set<() => void>>();
  private rimsWorker: Worker | null = null;

  /** Builds everything a room needs to run. Resolves when the first frame can be drawn. */
  static async create(
    canvas: HTMLCanvasElement,
    room: Room,
    opts: LiveRoomOptions = {},
  ): Promise<LiveRoom> {
    const physics = await Physics.create(room);
    return new LiveRoom(canvas, room, physics, opts);
  }

  private constructor(
    canvas: HTMLCanvasElement,
    room: Room,
    physics: Physics,
    opts: LiveRoomOptions,
  ) {
    this.canvas = canvas;
    this.room = room;
    this.physics = physics;
    this.renderer = new Renderer(canvas, opts.renderer);
    this.patches = opts.bounce === false ? null : buildPatches(room);
    this.renderer.setRoom(room, this.patches);
    if (opts.rims !== false) this.findRims();
    this.transport = this.patches ? new LightTransport(room, this.patches, this.renderer) : null;
    if (this.transport) {
      this.transport.onProgress = () => this.emit('transport');
      this.transport.refreshAll();
    }
    this.lights = room.emitters.map((e, index) => ({
      index,
      name: e.name,
      object: e.object,
      power: 1,
      level: 1,
    }));
    this.shownPower = new Float32Array(this.lights.length).fill(1);
    this.renderer.wake = 1;
    this.frameRoom();
  }

  // --- Looking -------------------------------------------------------------------------

  /** Points the camera at the middle of the room from a three-quarter view. */
  frameRoom(): void {
    const s = this.room.surfels;
    const o = this.room.objects[0];
    let lo: Vec3 = [Infinity, Infinity, Infinity];
    let hi: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (let i = o.first; i < o.first + o.count; i += 16) {
      for (let a = 0; a < 3; a++) {
        const v = s.position[i * 3 + a];
        if (v < lo[a]) lo[a] = v;
        if (v > hi[a]) hi[a] = v;
      }
    }
    if (!Number.isFinite(lo[0])) {
      lo = [-2, 0, -2];
      hi = [2, 2.5, 2];
    }
    const size = Math.hypot(hi[0] - lo[0], hi[2] - lo[2]);
    this.camera.target = [(lo[0] + hi[0]) / 2, lo[1] + (hi[1] - lo[1]) * 0.35, (lo[2] + hi[2]) / 2];
    this.camera.yaw = 0.75;
    this.camera.pitch = 0.32;
    this.camera.distance = Math.max(2, size * 0.72);
    this.camera.maxDistance = Math.max(8, size * 2.5);
  }

  /** The ray through a point of the canvas, in CSS pixels from its top left corner. */
  rayAt(x: number, y: number): { origin: Vec3; direction: Vec3 } {
    const w = this.canvas.clientWidth || 1;
    const h = this.canvas.clientHeight || 1;
    return this.camera.ray(x / w, y / h, w / h);
  }

  /** What is under a point of the canvas. */
  pick(x: number, y: number): RayHit | null {
    const { origin, direction } = this.rayAt(x, y);
    return this.physics.castRay(origin, direction, 60);
  }

  // --- Light ---------------------------------------------------------------------------

  /** 0 shows the room as scanned, light baked in; 1 shows it lit live. */
  get wake(): number {
    return this.wakeTarget;
  }

  set wake(value: number) {
    this.wakeTarget = Math.max(0, Math.min(1, value));
    this.emit('wake');
  }

  /** Sets a light's brightness: 1 as captured, 0 off, up to 3. */
  setLight(index: number, power: number): void {
    const light = this.lights[index];
    if (!light) return;
    light.power = Math.max(0, Math.min(3, power));
    if (light.power > 0) light.level = light.power;
    this.emit('lights');
  }

  /** Switches a light off, or back on at the brightness it had. */
  toggleLight(index: number): void {
    const light = this.lights[index];
    if (!light) return;
    this.setLight(index, light.power > 0 ? 0 : light.level || 1);
  }

  /** The light attached to an object, if it is a lamp. */
  lightOf(object: number): Light | null {
    return this.lights.find((l) => l.object === object) ?? null;
  }

  // --- Hands ---------------------------------------------------------------------------

  /** Whether an object can be picked up. */
  movable(object: number): boolean {
    return this.physics.movable(object);
  }

  /**
   * Takes hold of the object under a point of the canvas. Returns the object's index, or
   * -1 when there is nothing there that can move.
   */
  grab(x: number, y: number): number {
    const hit = this.pick(x, y);
    if (!hit || !this.physics.movable(hit.object)) return -1;
    this.grabObject(hit.object, hit.point);
    return hit.object;
  }

  /** Takes hold of an object at a world point (its origin when no point is given). */
  grabObject(object: number, at: Vec3 = this.physics.position(object)): boolean {
    if (!this.physics.hold(object, at)) return false;
    // Light things are lifted a little so that they do not scrape; heavy ones slide.
    const lift = this.physics.mass(object) < 15 ? 0.04 : 0.004;
    this.held = { object, height: at[1] + lift };
    this.handPoint = [at[0], at[1] + lift, at[2]];
    this.physics.moveHold(this.handPoint);
    this.emit('hold');
    return true;
  }

  /**
   * Moves the hand to under a point of the canvas. The hand travels in a horizontal plane
   * at the height it took hold, so things slide across the room and do not fly at the
   * camera; `raise` changes that height.
   */
  drag(x: number, y: number): void {
    const held = this.held;
    if (!held) return;
    const { origin, direction } = this.rayAt(x, y);
    let point: Vec3;
    if (direction[1] < -0.12) {
      // Looking down enough: meet the horizontal plane.
      const t = Math.min((held.height - origin[1]) / direction[1], 30);
      point = [origin[0] + direction[0] * t, held.height, origin[2] + direction[2] * t];
    } else {
      // Looking along the floor, the plane is met far away or never: keep the hand's
      // distance from the eye instead.
      const hand = this.handPoint ?? origin;
      const t = Math.hypot(hand[0] - origin[0], hand[1] - origin[1], hand[2] - origin[2]);
      point = [origin[0] + direction[0] * t, held.height, origin[2] + direction[2] * t];
    }
    this.moveHand(point);
  }

  /** Moves the hand to a world point. */
  moveHand(point: Vec3): void {
    if (!this.held) return;
    this.handPoint = [point[0], point[1], point[2]];
    this.held.height = point[1];
    this.physics.moveHold(this.handPoint);
  }

  /** Raises (or, with a negative number, lowers) the hand by a distance in metres. */
  raise(distance: number): void {
    if (!this.held || !this.handPoint) return;
    const floor = -0.5;
    this.held.height = Math.max(floor, Math.min(4, this.held.height + distance));
    this.handPoint[1] = this.held.height;
    this.physics.moveHold(this.handPoint);
  }

  /** Turns the held object about the vertical axis, in radians. */
  turn(angle: number): void {
    this.physics.turnHold(angle);
  }

  /** Lets go of the held object. It keeps its speed, so a moving hand throws. */
  release(): void {
    if (!this.held) return;
    this.physics.release();
    this.held = null;
    this.handPoint = null;
    this.emit('hold');
  }

  /** Index of the held object, or -1. */
  get holding(): number {
    return this.held ? this.held.object : -1;
  }

  /** Places an object, at rest. */
  place(object: number, position: Vec3, rotation?: Quat): void {
    this.physics.setPose(object, position, rotation);
  }

  /** Puts everything back where it was captured and restores the lights. */
  reset(): void {
    this.release();
    this.physics.reset();
    for (const light of this.lights) {
      light.power = 1;
      light.level = 1;
    }
    this.emit('lights');
  }

  // --- Time ----------------------------------------------------------------------------

  /** Advances the room by `dt` seconds and draws it. */
  update(dt: number): void {
    const moved = this.physics.advance(dt * this.timeScale);
    for (const i of moved) {
      this.renderer.setObjectPose(i, this.physics.position(i), this.physics.rotation(i));
      this.stale.add(i);
    }
    this.refreshTransport();

    // Ease lights and the scan/woken blend towards their targets.
    const k = this.fade > 0 ? 1 - Math.exp(-dt / this.fade) : 1;
    for (const light of this.lights) {
      const shown = this.shownPower[light.index];
      if (shown === light.power) continue;
      let next = shown + (light.power - shown) * k;
      if (Math.abs(next - light.power) < 0.002) next = light.power;
      this.shownPower[light.index] = next;
      this.renderer.setEmitterPower(light.index, next);
    }
    const w = this.renderer.wake;
    if (w !== this.wakeTarget) {
      let next = w + (this.wakeTarget - w) * k;
      if (Math.abs(next - this.wakeTarget) < 0.002) next = this.wakeTarget;
      this.renderer.wake = next;
    }

    const aspect = (this.canvas.clientWidth || 1) / (this.canvas.clientHeight || 1);
    this.renderer.render(this.camera.view(aspect));
  }

  /** Starts drawing every frame. */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.last = performance.now();
    const frame = (now: number) => {
      if (!this.running) return;
      const dt = Math.min(0.1, (now - this.last) / 1000);
      this.last = now;
      this.update(dt);
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }

  stop(): void {
    this.running = false;
  }

  /** Calls `listener` whenever something of the given kind changes. Returns an undo. */
  on(event: LiveRoomEvent, listener: () => void): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener);
    return () => set.delete(listener);
  }

  /** Finds the rims of the room's surfaces in a worker and hands them to the renderer. */
  private findRims(): void {
    const s = this.room.surfels;
    const worker = new Worker(new URL('../light/rims-worker.ts', import.meta.url), {
      type: 'module',
    });
    this.rimsWorker = worker;
    worker.onmessage = (event: MessageEvent<Int8Array>) => {
      this.renderer.setRims(event.data);
      worker.terminate();
      this.rimsWorker = null;
    };
    const job: RimsJob = {
      count: s.count,
      position: s.position,
      normal: s.normal,
      radius: s.radius,
      runs: this.room.objects.map((o) => [o.first, o.count]),
    };
    // Covered surfaces (the wall behind a picture) end where their cover ends.
    const patches = this.patches;
    if (patches) job.group = Uint8Array.from(patches.member, (p) => patches.covered[p]);
    worker.postMessage(job);
  }

  dispose(): void {
    this.stop();
    this.rimsWorker?.terminate();
    this.transport?.dispose();
    this.physics.dispose();
  }

  private emit(event: LiveRoomEvent): void {
    for (const listener of this.listeners.get(event) ?? []) listener();
  }

  /**
   * Keeps bounced light in step with moved objects: their own exchange with the room
   * first and often, everything else once things have come to rest.
   */
  private refreshTransport(): void {
    const transport = this.transport;
    if (!transport || transport.busy) return;
    if (this.stale.size > 0) {
      transport.refreshObjects(this.stale);
      this.stale.clear();
      this.needsFullRefresh = true;
    } else if (this.needsFullRefresh && !this.physics.moving && !this.held) {
      transport.refreshAll();
      this.needsFullRefresh = false;
    }
  }
}
