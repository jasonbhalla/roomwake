/**
 * Description of a synthetic room: objects made of mesh parts, and the light sources.
 *
 * Synthetic rooms exist to give the rest of Roomwake ground truth. Everything a real scan
 * hides is known here exactly: which surfel belongs to which object, the true paint colour
 * under the light, where each lamp is and how bright. A scan is produced from a scene by
 * sampling its surfaces and baking the light into the colours, the way a camera would see it;
 * the pipeline is then scored against what the scene knows.
 */
import { add, type Quat, quatIdentity, quatMul, quatRotate, type Vec3 } from '../math/vec.ts';
import type { Material } from './material.ts';
import type { Mesh } from './mesh.ts';

export interface Part {
  /** Geometry in the primitive's own frame; materials are evaluated in this frame. */
  mesh: Mesh;
  material: Material;
  /** Placement of the primitive inside its object. */
  rotation: Quat;
  position: Vec3;
  /** Shift applied to material coordinates, so that equal primitives do not look identical. */
  textureOffset: Vec3;
  /** Index into `Scene.emitters` when this part glows as part of a light source, else -1. */
  emitter: number;
  /** kg/m³ for this part's collision shape; the object's density when absent. */
  density?: number;
  /**
   * What the part collides as: its own convex hull (the default), the convex hull of
   * another mesh given in the part's frame, a sphere about its origin, or nothing.
   */
  collider: Mesh | 'hull' | 'sphere' | 'none';
}

export interface PartOptions {
  at?: Vec3;
  rot?: Quat;
  emitter?: Emitter;
  /** kg/m³, when the part is much lighter or heavier than the rest of its object. */
  density?: number;
  /**
   * Collision shape. The convex hull of a hollow thing is solid, so a thin shell is
   * better given a light density, and a dish a flat stand-in. 'sphere' for balls, which
   * should roll. 'none' for parts that lie inside or on another part.
   */
  collider?: Mesh | 'hull' | 'sphere' | 'none';
}

/** A light source that can be switched and dimmed as one thing. */
export interface Emitter {
  id: number;
  name: string;
  /** The object the light is attached to and moves with. */
  object: number;
  /**
   * A small spherical source (a bulb), in the object's frame. `intensity` is radiant
   * intensity per colour channel: irradiance at distance d facing the bulb is intensity / d².
   */
  bulb?: { position: Vec3; intensity: Vec3; radius: number };
}

export class SceneObject {
  parts: Part[] = [];
  position: Vec3;
  rotation: Quat;
  /** Whether the object can move. Static objects make up the room itself. */
  dynamic: boolean;
  /** kg/m³, used with the collision shape to get the mass. */
  density: number;
  friction?: number;
  restitution?: number;

  readonly id: number;
  readonly name: string;
  private readonly scene: Scene;

  constructor(id: number, name: string, scene: Scene, opts: ObjectOptions = {}) {
    this.id = id;
    this.name = name;
    this.scene = scene;
    this.position = opts.at ?? [0, 0, 0];
    this.rotation = opts.rot ?? quatIdentity();
    this.dynamic = opts.dynamic ?? false;
    this.density = opts.density ?? 500;
    this.friction = opts.friction;
    this.restitution = opts.restitution;
  }

  /** Adds a primitive painted with a material. */
  part(mesh: Mesh, material: Material, opts: PartOptions = {}): this {
    const k = this.scene.nextTextureSeed();
    this.parts.push({
      mesh,
      material,
      rotation: opts.rot ?? quatIdentity(),
      position: opts.at ?? [0, 0, 0],
      textureOffset: material.placed
        ? [0, 0, 0]
        : [(k * 7.13) % 50, (k * 3.71) % 50, (k * 5.29) % 50],
      emitter: opts.emitter ? opts.emitter.id : -1,
      density: opts.density,
      collider: opts.collider ?? 'hull',
    });
    return this;
  }

  /** Object-local point to world, at the object's initial pose. */
  toWorld(p: Vec3): Vec3 {
    return add(quatRotate(this.rotation, p), this.position);
  }
}

export interface ObjectOptions {
  at?: Vec3;
  rot?: Quat;
  dynamic?: boolean;
  density?: number;
  /** Coefficient of friction. */
  friction?: number;
  /** Bounciness, 0 to 1. */
  restitution?: number;
}

export class Scene {
  objects: SceneObject[] = [];
  emitters: Emitter[] = [];
  readonly name: string;
  private textureSeed = 0;

  constructor(name: string) {
    this.name = name;
    // Object 0 is always the static shell of the room.
    this.object('room');
  }

  get room(): SceneObject {
    return this.objects[0];
  }

  nextTextureSeed(): number {
    return ++this.textureSeed;
  }

  object(name: string, opts: ObjectOptions = {}): SceneObject {
    const o = new SceneObject(this.objects.length, name, this, opts);
    this.objects.push(o);
    return o;
  }

  emitter(name: string, object: SceneObject): Emitter {
    const e: Emitter = { id: this.emitters.length, name, object: object.id };
    this.emitters.push(e);
    return e;
  }

  /** Gives an emitter a bulb at an object-local position. */
  bulb(emitter: Emitter, position: Vec3, intensity: Vec3, radius = 0.03): void {
    emitter.bulb = { position, intensity, radius };
  }
}

/**
 * The scene flattened to world-space triangles, ready for ray tracing and sampling.
 * All arrays are indexed by triangle; `part` indexes `parts`.
 */
export interface TriangleSoup {
  count: number;
  /** 9 floats per triangle, world space. */
  positions: Float32Array;
  normals: Float32Array;
  /** 9 floats per triangle: the same corners in material coordinates. */
  texture: Float32Array;
  object: Uint16Array;
  part: Uint32Array;
  parts: { part: Part; object: SceneObject }[];
}

export function flatten(scene: Scene): TriangleSoup {
  let count = 0;
  for (const o of scene.objects) for (const p of o.parts) count += p.mesh.triangleCount;
  const soup: TriangleSoup = {
    count,
    positions: new Float32Array(count * 9),
    normals: new Float32Array(count * 9),
    texture: new Float32Array(count * 9),
    object: new Uint16Array(count),
    part: new Uint32Array(count),
    parts: [],
  };
  let t = 0;
  for (const o of scene.objects) {
    for (const part of o.parts) {
      const partIndex = soup.parts.length;
      soup.parts.push({ part, object: o });
      const q = quatMul(o.rotation, part.rotation);
      const origin = o.toWorld(part.position);
      const P = part.mesh.positions;
      const N = part.mesh.normals;
      for (let i = 0; i < P.length; i += 9, t++) {
        for (let k = 0; k < 9; k += 3) {
          const local: Vec3 = [P[i + k], P[i + k + 1], P[i + k + 2]];
          const w = add(quatRotate(q, local), origin);
          const n = quatRotate(q, [N[i + k], N[i + k + 1], N[i + k + 2]]);
          soup.positions.set(w, t * 9 + k);
          soup.normals.set(n, t * 9 + k);
          soup.texture[t * 9 + k] = local[0] + part.textureOffset[0];
          soup.texture[t * 9 + k + 1] = local[1] + part.textureOffset[1];
          soup.texture[t * 9 + k + 2] = local[2] + part.textureOffset[2];
        }
        soup.object[t] = o.id;
        soup.part[t] = partIndex;
      }
    }
  }
  return soup;
}
