/**
 * The room file (.rwk): one binary file holding a woken room.
 *
 * Layout, little-endian:
 *
 *   bytes 0..3    the ASCII characters "RWK1"
 *   bytes 4..7    length of the header in bytes (unsigned 32-bit)
 *   header        UTF-8 JSON, padded with spaces to a multiple of 8 bytes
 *   data          the arrays named in the header, each starting on an 8-byte boundary
 *
 * The header lists every array with its element type, element count and byte offset from the
 * start of the data section, so a reader can skip arrays it does not know.
 */

import {
  packHalf,
  packNormals,
  packUnit,
  unpackHalf,
  unpackNormals,
  unpackUnit,
} from './encode.ts';
import type { Room, RoomEmitter, RoomObject } from './room.ts';

export const ROOM_FILE_VERSION = 1;
const MAGIC = 'RWK1';

type TypeName = 'f32' | 'u32' | 'u16' | 'i16' | 'u8';
type AnyArray = Float32Array | Uint32Array | Uint16Array | Int16Array | Uint8Array;

const TYPES: Record<
  TypeName,
  { new (buffer: ArrayBuffer, offset: number, length: number): AnyArray; BYTES_PER_ELEMENT: number }
> = {
  f32: Float32Array,
  u32: Uint32Array,
  u16: Uint16Array,
  i16: Int16Array,
  u8: Uint8Array,
};

function typeName(a: AnyArray): TypeName {
  if (a instanceof Float32Array) return 'f32';
  if (a instanceof Uint32Array) return 'u32';
  if (a instanceof Uint16Array) return 'u16';
  if (a instanceof Int16Array) return 'i16';
  return 'u8';
}

interface Header {
  format: 'roomwake.room';
  version: number;
  name: string;
  surfels: number;
  objects: (Omit<RoomObject, 'hulls'> & { hulls: [number, number][] })[];
  emitters: RoomEmitter[];
  meta: Record<string, unknown>;
  arrays: Record<string, { type: TypeName; length: number; offset: number }>;
}

export function encodeRoom(room: Room): Uint8Array {
  const s = room.surfels;
  // All hull vertices in one array; each object lists [first float, float count] per hull.
  const hullRanges: [number, number][][] = [];
  let hullFloats = 0;
  for (const o of room.objects) for (const h of o.hulls) hullFloats += h.length;
  const hulls = new Float32Array(hullFloats);
  {
    let at = 0;
    for (const [i, o] of room.objects.entries()) {
      hullRanges[i] = o.hulls.map((h) => {
        hulls.set(h, at);
        const range: [number, number] = [at, h.length];
        at += h.length;
        return range;
      });
    }
  }

  const arrays: Record<string, AnyArray> = {
    position: s.position,
    normal: packNormals(s.normal),
    radius: s.radius,
    color: packHalf(s.color),
    albedo: packUnit(s.albedo),
    emission: packHalf(s.emission),
    object: s.object,
    emitter: s.emitter,
    hulls,
    shell: room.shell,
  };
  if (s.bulbShare) arrays.bulbShare = s.bulbShare;

  const header: Header = {
    format: 'roomwake.room',
    version: ROOM_FILE_VERSION,
    name: room.name,
    surfels: s.count,
    objects: room.objects.map((o, i) => ({ ...o, hulls: hullRanges[i] })),
    emitters: room.emitters,
    meta: room.meta,
    arrays: {},
  };
  let offset = 0;
  for (const [name, a] of Object.entries(arrays)) {
    header.arrays[name] = { type: typeName(a), length: a.length, offset };
    offset += Math.ceil(a.byteLength / 8) * 8;
  }
  let json = new TextEncoder().encode(JSON.stringify(header));
  const padded = Math.ceil((8 + json.length) / 8) * 8 - 8;
  if (padded > json.length) {
    const p = new Uint8Array(padded).fill(0x20);
    p.set(json);
    json = p;
  }
  const out = new Uint8Array(8 + json.length + offset);
  out.set(new TextEncoder().encode(MAGIC), 0);
  new DataView(out.buffer).setUint32(4, json.length, true);
  out.set(json, 8);
  const base = 8 + json.length;
  for (const [name, a] of Object.entries(arrays)) {
    out.set(
      new Uint8Array(a.buffer, a.byteOffset, a.byteLength),
      base + header.arrays[name].offset,
    );
  }
  return out;
}

export function decodeRoom(bytes: Uint8Array): Room {
  const magic = new TextDecoder().decode(bytes.subarray(0, 4));
  if (magic !== MAGIC) throw new Error('Not a Roomwake room file (missing "RWK1" at the start).');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerLength = view.getUint32(4, true);
  const header = JSON.parse(
    new TextDecoder().decode(bytes.subarray(8, 8 + headerLength)),
  ) as Header;
  if (header.format !== 'roomwake.room') throw new Error(`Unknown file format "${header.format}".`);
  if (header.version > ROOM_FILE_VERSION) {
    throw new Error(
      `Room file version ${header.version} is newer than this reader (${ROOM_FILE_VERSION}).`,
    );
  }
  const base = 8 + headerLength;
  // Copy into an aligned buffer so that typed-array views are always valid.
  const data = bytes.slice(base).buffer;
  const get = <T extends AnyArray>(name: string): T => {
    const info = header.arrays[name];
    if (!info) throw new Error(`Room file has no "${name}" array.`);
    return new TYPES[info.type](data, info.offset, info.length) as T;
  };
  const hulls = get<Float32Array>('hulls');
  const room: Room = {
    name: header.name,
    surfels: {
      count: header.surfels,
      position: get<Float32Array>('position'),
      normal: unpackNormals(get<Int16Array>('normal')),
      radius: get<Float32Array>('radius'),
      color: unpackHalf(get<Uint16Array>('color')),
      albedo: unpackUnit(get<Uint8Array>('albedo')),
      emission: unpackHalf(get<Uint16Array>('emission')),
      object: get<Uint16Array>('object'),
      emitter: get<Uint8Array>('emitter'),
    },
    objects: header.objects.map((o) => ({
      ...o,
      hulls: o.hulls.map(([first, length]) => hulls.subarray(first, first + length)),
    })),
    emitters: header.emitters,
    shell: get<Float32Array>('shell'),
    meta: header.meta,
  };
  if (header.arrays.bulbShare) room.surfels.bulbShare = get<Uint8Array>('bulbShare');
  validateRoom(room);
  return room;
}

/**
 * Checks that a room is consistent with itself: array sizes match the surfel count, every
 * index points at something that exists. Room files can come from anywhere, so nothing
 * after this point should have to distrust the data. Throws with a description of the
 * first problem found.
 */
export function validateRoom(room: Room): void {
  const s = room.surfels;
  const n = s.count;
  const fail = (what: string): never => {
    throw new Error(`Invalid room: ${what}.`);
  };
  if (!Number.isInteger(n) || n < 0) fail('the surfel count is not a whole number');
  const sizes: [string, { length: number }, number][] = [
    ['position', s.position, 3],
    ['normal', s.normal, 3],
    ['radius', s.radius, 1],
    ['color', s.color, 3],
    ['albedo', s.albedo, 3],
    ['emission', s.emission, 3],
    ['object', s.object, 1],
    ['emitter', s.emitter, 1],
  ];
  for (const [name, array, per] of sizes) {
    if (array.length !== n * per) {
      fail(`"${name}" holds ${array.length} values, expected ${n * per}`);
    }
  }
  if (s.bulbShare && s.bulbShare.length !== n * 3) {
    fail(`"bulbShare" holds ${s.bulbShare.length} values, expected ${n * 3}`);
  }
  if (room.objects.length === 0) fail('there are no objects (object 0 is the room itself)');
  if (room.objects.length > 65535) fail('there are more than 65535 objects');
  if (room.emitters.length > 255) fail('there are more than 255 emitters');
  let next = 0;
  for (const [i, o] of room.objects.entries()) {
    if (o.first !== next || !Number.isInteger(o.count) || o.count < 0) {
      fail(`the surfels of object ${i} do not follow those of object ${i - 1}`);
    }
    next = o.first + o.count;
    for (const hull of o.hulls) {
      if (hull.length % 3 !== 0) fail(`a collision hull of object ${i} is not a list of points`);
    }
    if (o.hullDensity && o.hullDensity.length !== o.hulls.length) {
      fail(`object ${i} gives ${o.hullDensity.length} densities for ${o.hulls.length} hulls`);
    }
    for (const sphere of o.spheres ?? []) {
      if (!(sphere.radius > 0) || !sphere.centre?.every(Number.isFinite)) {
        fail(`a collision sphere of object ${i} has no size or no place`);
      }
    }
  }
  if (next !== n) fail('the objects do not cover all surfels');
  for (const [i, o] of room.objects.entries()) {
    for (let k = o.first; k < o.first + o.count; k++) {
      if (s.object[k] !== i) fail(`surfel ${k} is in the range of object ${i} but names another`);
    }
  }
  for (let k = 0; k < n; k++) {
    if (s.emitter[k] > room.emitters.length)
      fail(`surfel ${k} names an emitter that does not exist`);
  }
  for (const [i, e] of room.emitters.entries()) {
    if (!(e.object >= 0 && e.object < room.objects.length)) {
      fail(`emitter ${i} is attached to an object that does not exist`);
    }
  }
  if (room.shell.length % 9 !== 0) fail('the shell is not a list of triangles');
}
