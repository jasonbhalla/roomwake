/**
 * Triangle mesh primitives for building synthetic rooms.
 *
 * A `Mesh` is a triangle soup with per-vertex normals: 9 position floats and 9 normal floats
 * per triangle. Primitives are built at their final size, centred on the origin unless noted,
 * and are placed with rigid transforms only, so surface areas never change.
 */
import { cross, normalize, type Quat, quatRotate, sub, type Vec3 } from '../math/vec.ts';

export class Mesh {
  positions: number[] = [];
  normals: number[] = [];

  get triangleCount(): number {
    return this.positions.length / 9;
  }

  /** Adds a triangle. Without normals, the face normal is used for all three corners. */
  tri(a: Vec3, b: Vec3, c: Vec3, na?: Vec3, nb?: Vec3, nc?: Vec3): this {
    this.positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    if (!na || !nb || !nc) {
      const n = normalize(cross(sub(b, a), sub(c, a)));
      na = nb = nc = n;
    }
    this.normals.push(na[0], na[1], na[2], nb[0], nb[1], nb[2], nc[0], nc[1], nc[2]);
    return this;
  }

  /** Adds a quad a-b-c-d (counter-clockwise seen from the front). */
  quad(a: Vec3, b: Vec3, c: Vec3, d: Vec3, na?: Vec3, nb?: Vec3, nc?: Vec3, nd?: Vec3): this {
    this.tri(a, b, c, na, nb, nc);
    this.tri(a, c, d, na, nc, nd);
    return this;
  }

  merge(other: Mesh): this {
    for (const v of other.positions) this.positions.push(v);
    for (const v of other.normals) this.normals.push(v);
    return this;
  }

  /** Returns a copy rotated by `q` and then moved by `t`. */
  transformed(q: Quat, t: Vec3): Mesh {
    const out = new Mesh();
    for (let i = 0; i < this.positions.length; i += 3) {
      const p = quatRotate(q, [this.positions[i], this.positions[i + 1], this.positions[i + 2]]);
      out.positions.push(p[0] + t[0], p[1] + t[1], p[2] + t[2]);
      const n = quatRotate(q, [this.normals[i], this.normals[i + 1], this.normals[i + 2]]);
      out.normals.push(n[0], n[1], n[2]);
    }
    return out;
  }

  translated(t: Vec3): Mesh {
    return this.transformed([0, 0, 0, 1], t);
  }

  /** Adds a back side to a one-sided sheet, `thickness` behind the front. */
  doubleSided(thickness = 0.001): Mesh {
    const out = new Mesh().merge(this);
    const P = this.positions;
    const N = this.normals;
    for (let i = 0; i < P.length; i += 9) {
      const v = (k: number): Vec3 => [
        P[i + k * 3] - N[i + k * 3] * thickness,
        P[i + k * 3 + 1] - N[i + k * 3 + 1] * thickness,
        P[i + k * 3 + 2] - N[i + k * 3 + 2] * thickness,
      ];
      const n = (k: number): Vec3 => [-N[i + k * 3], -N[i + k * 3 + 1], -N[i + k * 3 + 2]];
      out.tri(v(0), v(2), v(1), n(0), n(2), n(1));
    }
    return out;
  }
}

/** Axis-aligned box of the given full size, centred on the origin. */
export function box(w: number, h: number, d: number): Mesh {
  const m = new Mesh();
  const x = w / 2;
  const y = h / 2;
  const z = d / 2;
  m.quad([-x, -y, z], [x, -y, z], [x, y, z], [-x, y, z]); // +Z
  m.quad([x, -y, -z], [-x, -y, -z], [-x, y, -z], [x, y, -z]); // -Z
  m.quad([x, -y, z], [x, -y, -z], [x, y, -z], [x, y, z]); // +X
  m.quad([-x, -y, -z], [-x, -y, z], [-x, y, z], [-x, y, -z]); // -X
  m.quad([-x, y, z], [x, y, z], [x, y, -z], [-x, y, -z]); // +Y
  m.quad([-x, -y, -z], [x, -y, -z], [x, -y, z], [-x, -y, z]); // -Y
  return m;
}

/**
 * Box with rounded edges and corners. `r` is the rounding radius; `seg` the number of
 * segments across each rounded band.
 */
export function roundedBox(w: number, h: number, d: number, r: number, seg = 3): Mesh {
  r = Math.min(r, w / 2, h / 2, d / 2);
  if (r <= 0) return box(w, h, d);
  const m = new Mesh();
  const half: Vec3 = [w / 2, h / 2, d / 2];
  const inner: Vec3 = [half[0] - r, half[1] - r, half[2] - r];
  // Parameter stops along one axis: a rounded band, the flat middle, a rounded band.
  const stops = (hi: number, lo: number): number[] => {
    const s: number[] = [];
    for (let i = 0; i <= seg; i++) s.push(-hi + ((hi - lo) * i) / seg);
    for (let i = 0; i <= seg; i++) s.push(lo + ((hi - lo) * i) / seg);
    return s;
  };
  // Maps a point on the surface of the sharp cube onto the rounded box.
  const place = (p: Vec3): [Vec3, Vec3] => {
    const c: Vec3 = [
      Math.max(-inner[0], Math.min(inner[0], p[0])),
      Math.max(-inner[1], Math.min(inner[1], p[1])),
      Math.max(-inner[2], Math.min(inner[2], p[2])),
    ];
    const n = normalize(sub(p, c));
    return [[c[0] + n[0] * r, c[1] + n[1] * r, c[2] + n[2] * r], n];
  };
  // Remaps a stop inside a band so that the arc is sampled evenly by angle.
  const bend = (v: number, hi: number, lo: number): number => {
    if (Math.abs(v) <= lo) return v;
    const t = (Math.abs(v) - lo) / (hi - lo); // 0..1 across the band
    return Math.sign(v) * (lo + r * Math.tan((t * Math.PI) / 4));
  };
  for (let axis = 0; axis < 3; axis++) {
    const u = (axis + 1) % 3;
    const v = (axis + 2) % 3;
    const su = stops(half[u], inner[u]);
    const sv = stops(half[v], inner[v]);
    for (const side of [-1, 1]) {
      for (let i = 0; i + 1 < su.length; i++) {
        for (let j = 0; j + 1 < sv.length; j++) {
          if (su[i] === su[i + 1] || sv[j] === sv[j + 1]) continue;
          const corner = (a: number, b: number): [Vec3, Vec3] => {
            const p: Vec3 = [0, 0, 0];
            p[axis] = side * (inner[axis] + r);
            p[u] = bend(a, half[u], inner[u]);
            p[v] = bend(b, half[v], inner[v]);
            return place(p);
          };
          const [a, na] = corner(su[i], sv[j]);
          const [b, nb] = corner(su[i + 1], sv[j]);
          const [c, nc] = corner(su[i + 1], sv[j + 1]);
          const [e, ne] = corner(su[i], sv[j + 1]);
          if (side > 0) m.quad(a, b, c, e, na, nb, nc, ne);
          else m.quad(a, e, c, b, na, ne, nc, nb);
        }
      }
    }
  }
  return m;
}

/**
 * Surface of revolution around the Y axis. `profile` is a list of [radius, y] points from
 * bottom to top; the surface faces away from the axis when the profile runs upwards.
 * Consecutive points whose normals differ by more than `crease` radians get a hard edge.
 */
export function lathe(profile: [number, number][], segments = 32, crease = 0.7): Mesh {
  const m = new Mesh();
  const n = profile.length;
  // Normal of each profile segment in the (radius, y) plane.
  const segN: [number, number][] = [];
  for (let i = 0; i + 1 < n; i++) {
    const dr = profile[i + 1][0] - profile[i][0];
    const dy = profile[i + 1][1] - profile[i][1];
    const l = Math.hypot(dr, dy) || 1;
    segN.push([dy / l, -dr / l]);
  }
  const vertexNormal = (seg: number, end: 0 | 1): [number, number] => {
    const other = end === 0 ? seg - 1 : seg + 1;
    if (other < 0 || other >= segN.length) return segN[seg];
    const a = segN[seg];
    const b = segN[other];
    const cos = a[0] * b[0] + a[1] * b[1];
    if (Math.acos(Math.max(-1, Math.min(1, cos))) > crease) return a;
    const l = Math.hypot(a[0] + b[0], a[1] + b[1]) || 1;
    return [(a[0] + b[0]) / l, (a[1] + b[1]) / l];
  };
  for (let i = 0; i + 1 < n; i++) {
    const [r0, y0] = profile[i];
    const [r1, y1] = profile[i + 1];
    if (r0 === r1 && y0 === y1) continue;
    const n0 = vertexNormal(i, 0);
    const n1 = vertexNormal(i, 1);
    for (let s = 0; s < segments; s++) {
      const a0 = (s / segments) * Math.PI * 2;
      const a1 = ((s + 1) / segments) * Math.PI * 2;
      const c0 = Math.cos(a0);
      const s0 = Math.sin(a0);
      const c1 = Math.cos(a1);
      const s1 = Math.sin(a1);
      const p00: Vec3 = [r0 * c0, y0, r0 * s0];
      const p01: Vec3 = [r0 * c1, y0, r0 * s1];
      const p10: Vec3 = [r1 * c0, y1, r1 * s0];
      const p11: Vec3 = [r1 * c1, y1, r1 * s1];
      const m00: Vec3 = [n0[0] * c0, n0[1], n0[0] * s0];
      const m01: Vec3 = [n0[0] * c1, n0[1], n0[0] * s1];
      const m10: Vec3 = [n1[0] * c0, n1[1], n1[0] * s0];
      const m11: Vec3 = [n1[0] * c1, n1[1], n1[0] * s1];
      if (r0 > 1e-9) m.tri(p00, p10, p01, m00, m10, m01);
      if (r1 > 1e-9) m.tri(p01, p10, p11, m01, m10, m11);
    }
  }
  return m;
}

/** Solid cylinder along Y, centred on the origin. */
export function cylinder(radius: number, height: number, segments = 32): Mesh {
  const y = height / 2;
  return lathe(
    [
      [0, -y],
      [radius, -y],
      [radius, y],
      [0, y],
    ],
    segments,
  );
}

/** Solid cone frustum along Y, centred on the origin. */
export function cone(r0: number, r1: number, height: number, segments = 32): Mesh {
  const y = height / 2;
  return lathe(
    [
      [0, -y],
      [r0, -y],
      [r1, y],
      [0, y],
    ],
    segments,
  );
}

export function sphere(radius: number, segments = 32): Mesh {
  const rings = Math.max(4, Math.round(segments / 2));
  const profile: [number, number][] = [];
  for (let i = 0; i <= rings; i++) {
    const a = -Math.PI / 2 + (i / rings) * Math.PI;
    profile.push([Math.max(0, Math.cos(a)) * radius, Math.sin(a) * radius]);
  }
  profile[0][0] = 0;
  profile[rings][0] = 0;
  return lathe(profile, segments, 10);
}

/**
 * Tube of the given radius swept along a polyline. Ends are capped.
 */
export function tube(path: Vec3[], radius: number, segments = 12): Mesh {
  const m = new Mesh();
  const rings: { p: Vec3; n: Vec3 }[][] = [];
  let prevU: Vec3 | null = null;
  for (let i = 0; i < path.length; i++) {
    const a = path[Math.max(0, i - 1)];
    const b = path[Math.min(path.length - 1, i + 1)];
    const dir = normalize(sub(b, a));
    // Carry the frame along the path to avoid twisting.
    let u: Vec3 = prevU ?? (Math.abs(dir[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]);
    u = normalize(sub(u, [dir[0] * dotv(u, dir), dir[1] * dotv(u, dir), dir[2] * dotv(u, dir)]));
    const v = cross(dir, u);
    prevU = u;
    const ring: { p: Vec3; n: Vec3 }[] = [];
    for (let s = 0; s < segments; s++) {
      const ang = (s / segments) * Math.PI * 2;
      const n: Vec3 = [
        u[0] * Math.cos(ang) + v[0] * Math.sin(ang),
        u[1] * Math.cos(ang) + v[1] * Math.sin(ang),
        u[2] * Math.cos(ang) + v[2] * Math.sin(ang),
      ];
      ring.push({
        p: [path[i][0] + n[0] * radius, path[i][1] + n[1] * radius, path[i][2] + n[2] * radius],
        n,
      });
    }
    rings.push(ring);
  }
  for (let i = 0; i + 1 < rings.length; i++) {
    for (let s = 0; s < segments; s++) {
      const a = rings[i][s];
      const b = rings[i][(s + 1) % segments];
      const c = rings[i + 1][(s + 1) % segments];
      const d = rings[i + 1][s];
      m.quad(a.p, d.p, c.p, b.p, a.n, d.n, c.n, b.n);
    }
  }
  // Caps.
  const cap = (ring: { p: Vec3 }[], centre: Vec3, flip: boolean) => {
    for (let s = 0; s < segments; s++) {
      const a = ring[s].p;
      const b = ring[(s + 1) % segments].p;
      if (flip) m.tri(centre, b, a);
      else m.tri(centre, a, b);
    }
  };
  cap(rings[0], path[0], false);
  cap(rings[rings.length - 1], path[path.length - 1], true);
  return m;
}

const dotv = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Flat rectangle in the XZ plane facing +Y, centred on the origin. */
export function plane(w: number, d: number): Mesh {
  const x = w / 2;
  const z = d / 2;
  return new Mesh().quad([-x, 0, z], [x, 0, z], [x, 0, -z], [-x, 0, -z]);
}

/** Points along a circular arc in the XY plane, for use with `tube`. */
export function arc(radius: number, from: number, to: number, steps = 12): Vec3[] {
  const pts: Vec3[] = [];
  for (let i = 0; i <= steps; i++) {
    const a = from + ((to - from) * i) / steps;
    pts.push([Math.cos(a) * radius, Math.sin(a) * radius, 0]);
  }
  return pts;
}
