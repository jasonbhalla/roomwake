/**
 * Procedural materials for synthetic rooms.
 *
 * A material gives the diffuse reflectance (albedo, linear RGB in [0, 1]) at a point on a
 * surface, and optionally an emitted radiance. Points are in the local frame of the primitive
 * the material is painted on, so patterns travel with their object.
 */
import { fbm3, hash3, noise3 } from '../math/random.ts';
import { clamp, type Vec3 } from '../math/vec.ts';

export interface Material {
  name: string;
  /** Diffuse reflectance at local point `p`; `n` is the surface normal in world space. */
  albedo(p: Vec3, n: Vec3): Vec3;
  /** Emitted radiance (linear RGB). Surfaces with emission are light sources. */
  emission?: Vec3;
  /**
   * Relative surfel spacing. 1 is the scene default; larger values sample the surface more
   * coarsely (plain walls), smaller values more finely (small detailed things).
   */
  spacing?: number;
  /**
   * The pattern is laid out in the part's own coordinates (a rug's border, a painting).
   * Other materials are shifted by a different amount on every part, so that two planks
   * do not show the same grain.
   */
  placed?: boolean;
}

/** sRGB hex colour (0xRRGGBB) to linear RGB. */
export function rgb(hex: number): Vec3 {
  const f = (v: number) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return [f((hex >> 16) & 255), f((hex >> 8) & 255), f(hex & 255)];
}

const mix = (a: Vec3, b: Vec3, t: number): Vec3 => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];
const tint = (a: Vec3, s: number): Vec3 => [
  clamp(a[0] * s, 0, 1),
  clamp(a[1] * s, 0, 1),
  clamp(a[2] * s, 0, 1),
];

export function solid(name: string, color: Vec3, spacing = 1): Material {
  return { name, albedo: () => color, spacing };
}

/** A light source: a surface that glows with the given radiance. */
export function glow(name: string, color: Vec3, radiance: Vec3, spacing = 1): Material {
  return { name, albedo: () => color, emission: radiance, spacing };
}

/** Wall paint: a flat colour with faint large-scale unevenness. */
export function paint(name: string, color: Vec3, spacing = 2): Material {
  return {
    name,
    spacing,
    albedo: (p) => tint(color, 0.97 + 0.06 * fbm3(p[0] * 1.3, p[1] * 1.3, p[2] * 1.3, 3)),
  };
}

/** Wood with grain running along the local axis `axis` (0 = X, 1 = Y, 2 = Z). */
export function wood(
  name: string,
  light: Vec3,
  dark: Vec3,
  axis = 0,
  grain = 1,
  spacing = 1,
): Material {
  const u = (axis + 1) % 3;
  const v = (axis + 2) % 3;
  return {
    name,
    spacing,
    albedo: (p) => {
      const along = p[axis] * 1.5 * grain;
      const warp = fbm3(along, p[u] * 14 * grain, p[v] * 14 * grain, 3);
      const rings = Math.sin((p[u] * 60 + p[v] * 37) * grain + warp * 9);
      const streak = fbm3(along * 0.7, p[u] * 90 * grain, p[v] * 90 * grain, 2);
      const t = clamp(0.5 + 0.28 * rings + 0.5 * (streak - 0.5), 0, 1);
      return mix(dark, light, t);
    },
  };
}

/**
 * Floorboards lying in the local XZ plane, running along X. Each board has its own tone.
 */
export function planks(
  name: string,
  light: Vec3,
  dark: Vec3,
  width = 0.14,
  length = 1.6,
): Material {
  const board = wood(name, light, dark, 0, 1);
  return {
    name,
    spacing: 1.2,
    albedo: (p, n) => {
      const row = Math.floor(p[2] / width);
      const offset = hash3(row, 7, 0) * length;
      const col = Math.floor((p[0] + offset) / length);
      const tone = 0.82 + 0.3 * hash3(row, col, 3);
      const local: Vec3 = [p[0] + hash3(row, col, 5) * 10, p[1], p[2] + hash3(row, col, 9) * 10];
      const base = board.albedo(local, n);
      // Dark seams between boards.
      const dz = Math.abs(p[2] / width - row - 0.5) * 2;
      const dx = Math.abs((p[0] + offset) / length - col - 0.5) * 2;
      const seam = dz > 1 - 0.05 || dx > 1 - 0.006 ? 0.55 : 1;
      return tint(base, tone * seam);
    },
  };
}

/** Woven cloth: a colour with a fine weave and soft blotches. */
export function fabric(name: string, color: Vec3, spacing = 1): Material {
  return {
    name,
    spacing,
    albedo: (p) => {
      const weave = 0.5 + 0.5 * Math.sin(p[0] * 900) * Math.sin(p[1] * 900 + p[2] * 900);
      const blotch = fbm3(p[0] * 5, p[1] * 5, p[2] * 5, 3);
      return tint(color, 0.9 + 0.08 * weave + 0.14 * (blotch - 0.5));
    },
  };
}

/** Rug lying in the local XZ plane: a border, a field and a simple repeating motif. */
export function rug(
  name: string,
  field: Vec3,
  border: Vec3,
  accent: Vec3,
  w: number,
  d: number,
): Material {
  return {
    name,
    spacing: 0.9,
    placed: true,
    albedo: (p) => {
      const x = p[0] / (w / 2);
      const z = p[2] / (d / 2);
      const edge = Math.max(Math.abs(x), Math.abs(z));
      const fuzz = 0.9 + 0.2 * noise3(p[0] * 220, 0, p[2] * 220);
      if (edge > 0.9) return tint(border, fuzz);
      if (edge > 0.84) return tint(accent, fuzz);
      const cell = 0.22;
      const cx = (((p[0] / cell) % 1) + 1) % 1;
      const cz = (((p[2] / cell) % 1) + 1) % 1;
      const diamond = Math.abs(cx - 0.5) + Math.abs(cz - 0.5);
      if (diamond < 0.16) return tint(accent, fuzz);
      if (diamond < 0.24) return tint(border, fuzz);
      return tint(field, fuzz);
    },
  };
}

/** Glazed pottery: a colour with slight mottling. */
export function ceramic(name: string, color: Vec3, spacing = 0.6): Material {
  return {
    name,
    spacing,
    albedo: (p) => tint(color, 0.94 + 0.12 * fbm3(p[0] * 40, p[1] * 40, p[2] * 40, 2)),
  };
}

/** Speckled, slightly uneven surface: plaster, stone, soil. */
export function speckle(
  name: string,
  color: Vec3,
  amount = 0.3,
  scale = 120,
  spacing = 1,
): Material {
  return {
    name,
    spacing,
    albedo: (p) =>
      tint(color, 1 - amount / 2 + amount * noise3(p[0] * scale, p[1] * scale, p[2] * scale)),
  };
}

/**
 * Abstract painting in the local XY plane, for picture frames: soft colour fields with a few
 * hard-edged shapes. `seed` picks the composition.
 */
export function painting(
  name: string,
  seed: number,
  palette: Vec3[],
  w: number,
  h: number,
): Material {
  const pick = (i: number) =>
    palette[Math.floor(hash3(seed, i, 1) * palette.length) % palette.length];
  return {
    name,
    spacing: 0.5,
    placed: true,
    albedo: (p) => {
      const x = p[0] / w + 0.5;
      const y = p[1] / h + 0.5;
      const warp = fbm3(x * 2 + seed, y * 2, seed * 0.37, 3);
      let c = mix(pick(0), pick(1), clamp(y + (warp - 0.5) * 0.8, 0, 1));
      for (let i = 0; i < 4; i++) {
        const cx = hash3(seed, i, 11);
        const cy = hash3(seed, i, 12);
        const r = 0.08 + 0.2 * hash3(seed, i, 13);
        const dist = Math.hypot(x - cx, (y - cy) * (h / w));
        if (dist < r) c = mix(c, pick(2 + i), 0.85);
      }
      const band = Math.abs(y - (0.25 + 0.5 * hash3(seed, 5, 14)) - (warp - 0.5) * 0.15);
      if (band < 0.012) c = pick(7);
      return tint(c, 0.92 + 0.16 * fbm3(x * 60, y * 60, seed, 2));
    },
  };
}

/** Horizontal stripes along local Y, for book spines and the like. */
export function striped(
  name: string,
  base: Vec3,
  stripe: Vec3,
  at: number[],
  halfWidth = 0.004,
): Material {
  return {
    name,
    spacing: 0.6,
    albedo: (p) => {
      for (const y of at) if (Math.abs(p[1] - y) < halfWidth) return stripe;
      return tint(base, 0.94 + 0.12 * noise3(p[0] * 150, p[1] * 150, p[2] * 150));
    },
  };
}
