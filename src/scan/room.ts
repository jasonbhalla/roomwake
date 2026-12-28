/**
 * The data model: a room as a cloud of surfels, plus what makes it work.
 *
 * A surfel is a small oriented disk on a surface. A *scan* only knows what a camera saw:
 * where each surfel is, which way it faces and what colour it had under the light that was
 * on. A *woken room* adds what Roomwake recovers: the surface's own colour with the light
 * removed (albedo), which object each surfel belongs to, which surfels glow, and where the
 * lamps are.
 */
import type { Quat, Vec3 } from '../math/vec.ts';

export interface Surfels {
  count: number;
  /** xyz per surfel, in the frame of the surfel's object (world frame for object 0). */
  position: Float32Array;
  /** Unit normal per surfel, same frame as `position`. */
  normal: Float32Array;
  /** Disk radius in metres. */
  radius: Float32Array;
  /** Colour as captured: outgoing radiance under the original light, linear RGB. */
  color: Float32Array;
  /** Diffuse reflectance with the light removed, linear RGB in [0, 1]. */
  albedo: Float32Array;
  /** Radiance emitted by the surfel when its emitter is at full power, linear RGB. */
  emission: Float32Array;
  /** Index of the object the surfel belongs to. */
  object: Uint16Array;
  /** 0 when the surfel does not glow, else the index of its emitter plus one. */
  emitter: Uint8Array;
  /**
   * Optional. Of the light that fell on the surfel when it was captured, the share that came
   * straight from the room's bulbs: rgb per surfel, 0 to 255 for none to all. The rest came
   * from other surfaces, glowing or lit. With it, the live light can be matched to the
   * capture (see `src/light/calibrate.ts`).
   */
  bulbShare?: Uint8Array;
}

export interface RoomObject {
  name: string;
  /** Whether the object can be moved. Object 0 is the static shell of the room. */
  dynamic: boolean;
  /** kg/m³. */
  density: number;
  /** Coefficient of friction; 0.6 when absent. */
  friction?: number;
  /** How much of its speed the object keeps when it bounces, 0 to 1; 0.1 when absent. */
  restitution?: number;
  /** Pose when the room was captured. */
  position: Vec3;
  rotation: Quat;
  /** The object's surfels are the contiguous range [first, first + count). */
  first: number;
  count: number;
  /** Collision shape in the object's frame: a union of convex hulls, xyz per vertex. */
  hulls: Float32Array[];
  /** kg/m³ per hull, when the parts of the object differ; `density` for all when absent. */
  hullDensity?: number[];
  /** Round parts of the collision shape, in the object's frame. They roll; hulls do not. */
  spheres?: { centre: Vec3; radius: number; density?: number }[];
}

export interface RoomEmitter {
  name: string;
  /** Index of the object the light is attached to. */
  object: number;
  /** A bulb in the object's frame; irradiance at distance d facing it is intensity / d². */
  bulb?: { position: Vec3; intensity: Vec3; radius: number };
}

export interface Room {
  name: string;
  surfels: Surfels;
  objects: RoomObject[];
  emitters: RoomEmitter[];
  /**
   * Static collision geometry of the room shell as triangles (9 floats each), world frame.
   */
  shell: Float32Array;
  /** Free-form provenance: how the room was made. */
  meta: Record<string, unknown>;
}

export function createSurfels(count: number): Surfels {
  return {
    count,
    position: new Float32Array(count * 3),
    normal: new Float32Array(count * 3),
    radius: new Float32Array(count),
    color: new Float32Array(count * 3),
    albedo: new Float32Array(count * 3),
    emission: new Float32Array(count * 3),
    object: new Uint16Array(count),
    emitter: new Uint8Array(count),
  };
}
