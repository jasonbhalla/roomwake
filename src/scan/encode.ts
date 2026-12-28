/**
 * Compact encodings used by the room file: half floats, octahedral normals, 8-bit colour.
 */

const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);

/** Largest finite half float. */
const HALF_MAX = 65504;

/**
 * IEEE 754 single to half precision, round to nearest. Values beyond the range of a half
 * float are clamped to the largest finite one: a very bright surfel stays very bright
 * instead of becoming infinite.
 */
export function toHalf(value: number): number {
  f32[0] = value > HALF_MAX ? HALF_MAX : value < -HALF_MAX ? -HALF_MAX : value;
  const x = u32[0];
  const sign = (x >>> 16) & 0x8000;
  const exp = (x >>> 23) & 0xff;
  let mant = x & 0x7fffff;
  if (exp === 0xff) return sign | 0x7c00 | (mant ? 0x200 : 0);
  const e = exp - 127 + 15;
  if (e >= 31) return sign | 0x7c00;
  if (e <= 0) {
    if (e < -10) return sign;
    mant = (mant | 0x800000) >>> (1 - e);
    return sign | ((mant + 0x1000) >>> 13);
  }
  const half = sign | (e << 10) | (mant >>> 13);
  // Round to nearest; a carry correctly bumps the exponent. The largest finite value must
  // not round up into infinity.
  return mant & 0x1000 && (half & 0x7fff) < 0x7bff ? half + 1 : half;
}

export function fromHalf(h: number): number {
  const sign = h & 0x8000 ? -1 : 1;
  const exp = (h >>> 10) & 0x1f;
  const mant = h & 0x3ff;
  if (exp === 0) return sign * mant * 2 ** -24;
  if (exp === 31) return mant ? Number.NaN : sign * Infinity;
  return sign * (1 + mant / 1024) * 2 ** (exp - 15);
}

export function packHalf(values: Float32Array): Uint16Array {
  const out = new Uint16Array(values.length);
  for (let i = 0; i < values.length; i++) out[i] = toHalf(values[i]);
  return out;
}

export function unpackHalf(values: Uint16Array): Float32Array {
  const out = new Float32Array(values.length);
  for (let i = 0; i < values.length; i++) out[i] = fromHalf(values[i]);
  return out;
}

/** Unit vectors (xyz) to octahedral coordinates, two signed 16-bit numbers each. */
export function packNormals(normals: Float32Array): Int16Array {
  const n = normals.length / 3;
  const out = new Int16Array(n * 2);
  for (let i = 0; i < n; i++) {
    const x = normals[i * 3];
    const y = normals[i * 3 + 1];
    const z = normals[i * 3 + 2];
    const l = Math.abs(x) + Math.abs(y) + Math.abs(z) || 1;
    let u = x / l;
    let v = y / l;
    if (z < 0) {
      const ou = u;
      u = (1 - Math.abs(v)) * (ou >= 0 ? 1 : -1);
      v = (1 - Math.abs(ou)) * (v >= 0 ? 1 : -1);
    }
    out[i * 2] = Math.round(u * 32767);
    out[i * 2 + 1] = Math.round(v * 32767);
  }
  return out;
}

export function unpackNormals(packed: Int16Array): Float32Array {
  const n = packed.length / 2;
  const out = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const u = packed[i * 2] / 32767;
    const v = packed[i * 2 + 1] / 32767;
    let x = u;
    let y = v;
    const z = 1 - Math.abs(u) - Math.abs(v);
    if (z < 0) {
      x = (1 - Math.abs(v)) * (u >= 0 ? 1 : -1);
      y = (1 - Math.abs(u)) * (v >= 0 ? 1 : -1);
    }
    const l = Math.hypot(x, y, z) || 1;
    out[i * 3] = x / l;
    out[i * 3 + 1] = y / l;
    out[i * 3 + 2] = z / l;
  }
  return out;
}

/** Linear values in [0, 1] to 8 bits with a square-root curve (more steps in the darks). */
export function packUnit(values: Float32Array): Uint8Array {
  const out = new Uint8Array(values.length);
  for (let i = 0; i < values.length; i++) {
    out[i] = Math.round(Math.sqrt(Math.min(1, Math.max(0, values[i]))) * 255);
  }
  return out;
}

export function unpackUnit(values: Uint8Array): Float32Array {
  const out = new Float32Array(values.length);
  for (let i = 0; i < values.length; i++) out[i] = (values[i] / 255) ** 2;
  return out;
}
