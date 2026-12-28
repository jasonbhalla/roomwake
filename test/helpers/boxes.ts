import type { Vec3 } from '../../src/math/vec.ts';
import { createSurfels, type Surfels } from '../../src/scan/room.ts';

/**
 * Small scenes of boxes and flat pieces as surfels, to try the object stage of the wake
 * on. Surfels lie on a regular grid; `object` holds the owner given for each piece.
 */
export class Boxes {
  private points: number[] = [];
  private normals: number[] = [];
  private radii: number[] = [];
  private colours: number[] = [];
  private owners: number[] = [];

  /** A flat piece from `origin` along `u` and `v`; it faces along u × v. */
  rect(origin: Vec3, u: Vec3, v: Vec3, colour: Vec3, owner: number, spacing: number): this {
    const n: Vec3 = [
      u[1] * v[2] - u[2] * v[1],
      u[2] * v[0] - u[0] * v[2],
      u[0] * v[1] - u[1] * v[0],
    ];
    const l = Math.hypot(n[0], n[1], n[2]);
    const nu = Math.max(1, Math.round(Math.hypot(u[0], u[1], u[2]) / spacing));
    const nv = Math.max(1, Math.round(Math.hypot(v[0], v[1], v[2]) / spacing));
    for (let a = 0; a < nu; a++) {
      for (let b = 0; b < nv; b++) {
        const s = (a + 0.5) / nu;
        const t = (b + 0.5) / nv;
        for (let c = 0; c < 3; c++) {
          this.points.push(origin[c] + u[c] * s + v[c] * t);
          this.normals.push(n[c] / l);
          this.colours.push(colour[c]);
        }
        this.radii.push(1.3 * spacing);
        this.owners.push(owner);
      }
    }
    return this;
  }

  /** The faces of a box, but for those named in `skip` (as in '-y' for its underside). */
  box(lo: Vec3, hi: Vec3, colour: Vec3, owner: number, spacing: number, skip = ''): this {
    const [dx, dy, dz] = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
    const faces: [string, Vec3, Vec3, Vec3][] = [
      ['+x', [hi[0], lo[1], lo[2]], [0, dy, 0], [0, 0, dz]],
      ['-x', lo, [0, 0, dz], [0, dy, 0]],
      ['+y', [lo[0], hi[1], lo[2]], [0, 0, dz], [dx, 0, 0]],
      ['-y', lo, [dx, 0, 0], [0, 0, dz]],
      ['+z', [lo[0], lo[1], hi[2]], [dx, 0, 0], [0, dy, 0]],
      ['-z', lo, [0, dy, 0], [dx, 0, 0]],
    ];
    for (const [name, origin, u, v] of faces) {
      if (!skip.includes(name)) this.rect(origin, u, v, colour, owner, spacing);
    }
    return this;
  }

  /** A ball, as evenly spread surfels. */
  ball(centre: Vec3, radius: number, colour: Vec3, owner: number, spacing: number): this {
    const count = Math.max(12, Math.round((4 * Math.PI * radius * radius) / (spacing * spacing)));
    for (let k = 0; k < count; k++) {
      const y = 1 - (2 * (k + 0.5)) / count;
      const r = Math.sqrt(1 - y * y);
      const a = k * 2.399963229728653;
      const n: Vec3 = [r * Math.cos(a), y, r * Math.sin(a)];
      for (let c = 0; c < 3; c++) {
        this.points.push(centre[c] + n[c] * radius);
        this.normals.push(n[c]);
        this.colours.push(colour[c]);
      }
      this.radii.push(1.3 * spacing);
      this.owners.push(owner);
    }
    return this;
  }

  surfels(): Surfels {
    const s = createSurfels(this.radii.length);
    s.position.set(this.points);
    s.normal.set(this.normals);
    s.radius.set(this.radii);
    s.albedo.set(this.colours);
    // As captured: under an even light.
    s.color.set(this.colours.map((c) => c * 0.5));
    s.object.set(this.owners);
    return s;
  }
}

/** The distinct things that the surfels of one owner were given. */
export function thingsOf(thing: Uint32Array, s: Surfels, owner: number): number[] {
  const found = new Set<number>();
  for (let i = 0; i < s.count; i++) if (s.object[i] === owner) found.add(thing[i]);
  return [...found];
}
