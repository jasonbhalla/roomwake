import { describe, expect, it } from 'vitest';
import { decodeRoom, encodeRoom, validateRoom } from '../src/scan/file.ts';
import { createSurfels, type Room } from '../src/scan/room.ts';

function tinyRoom(): Room {
  const surfels = createSurfels(5);
  for (let i = 0; i < 5; i++) {
    surfels.position.set([i * 0.1, 1 + i, -i], i * 3);
    surfels.normal.set([0, 1, 0], i * 3);
    surfels.radius[i] = 0.01 + i * 0.001;
    surfels.color.set([0.5 * i, 0.25, 2], i * 3);
    surfels.albedo.set([0.2, 0.4, 0.8], i * 3);
    surfels.object[i] = i < 3 ? 0 : 1;
  }
  surfels.emission.set([4, 2, 1], 12);
  surfels.emitter[4] = 1;
  return {
    name: 'tiny',
    surfels,
    objects: [
      {
        name: 'room',
        dynamic: false,
        density: 0,
        position: [0, 0, 0],
        rotation: [0, 0, 0, 1],
        first: 0,
        count: 3,
        hulls: [],
      },
      {
        name: 'lamp',
        dynamic: true,
        density: 800,
        position: [1, 2, 3],
        rotation: [0, 0.6, 0, 0.8],
        first: 3,
        count: 2,
        hulls: [new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1])],
      },
    ],
    emitters: [
      {
        name: 'lamp',
        object: 1,
        bulb: { position: [0, 0.3, 0], intensity: [9, 8, 7], radius: 0.03 },
      },
    ],
    shell: new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1]),
    meta: { source: 'test' },
  };
}

describe('room files', () => {
  it('round-trip a room', () => {
    const room = tinyRoom();
    const back = decodeRoom(encodeRoom(room));
    expect(back.name).toBe('tiny');
    expect(back.surfels.count).toBe(5);
    expect(Array.from(back.surfels.position)).toEqual(Array.from(room.surfels.position));
    expect(Array.from(back.surfels.object)).toEqual([0, 0, 0, 1, 1]);
    expect(Array.from(back.surfels.emitter)).toEqual([0, 0, 0, 0, 1]);
    expect(back.objects[1].name).toBe('lamp');
    expect(back.objects[1].dynamic).toBe(true);
    expect(back.objects[1].position).toEqual([1, 2, 3]);
    expect(Array.from(back.objects[1].hulls[0])).toEqual(Array.from(room.objects[1].hulls[0]));
    expect(back.emitters[0].bulb?.intensity).toEqual([9, 8, 7]);
    expect(Array.from(back.shell)).toEqual(Array.from(room.shell));
    expect(back.meta.source).toBe('test');
    for (let i = 0; i < 15; i++) {
      expect(back.surfels.color[i]).toBeCloseTo(room.surfels.color[i], 2);
      expect(back.surfels.albedo[i]).toBeCloseTo(room.surfels.albedo[i], 2);
      expect(back.surfels.normal[i]).toBeCloseTo(room.surfels.normal[i], 3);
    }
    expect(back.surfels.emission[12]).toBeCloseTo(4, 1);
  });

  it('keeps the share of light that came straight from bulbs, when a room has it', () => {
    const room = tinyRoom();
    expect(decodeRoom(encodeRoom(room)).surfels.bulbShare).toBeUndefined();
    room.surfels.bulbShare = Uint8Array.from({ length: 15 }, (_, i) => i * 17);
    const back = decodeRoom(encodeRoom(room));
    expect(Array.from(back.surfels.bulbShare ?? [])).toEqual(Array.from(room.surfels.bulbShare));
    room.surfels.bulbShare = new Uint8Array(14);
    expect(() => validateRoom(room)).toThrow(/bulbShare/);
  });

  it('rejects rooms that are not consistent with themselves', () => {
    const room = tinyRoom();
    room.surfels.object[1] = 1;
    expect(() => decodeRoom(encodeRoom(room))).toThrow(/names another/);
    const other = tinyRoom();
    other.surfels.emitter[0] = 9;
    expect(() => decodeRoom(encodeRoom(other))).toThrow(/emitter/);
  });

  it('keeps the parts of a collision shape, and rejects ones that make no sense', () => {
    const room = tinyRoom();
    room.objects[1].friction = 0.3;
    room.objects[1].hullDensity = [7800];
    room.objects[1].spheres = [{ centre: [0, 0.1, 0], radius: 0.05 }];
    const back = decodeRoom(encodeRoom(room));
    expect(back.objects[1].friction).toBe(0.3);
    expect(back.objects[1].hullDensity).toEqual([7800]);
    expect(back.objects[1].spheres).toEqual([{ centre: [0, 0.1, 0], radius: 0.05 }]);

    room.objects[1].spheres = [{ centre: [0, 0.1, 0], radius: 0 }];
    expect(() => decodeRoom(encodeRoom(room))).toThrow(/sphere/);
    room.objects[1].spheres = undefined;
    room.objects[1].hullDensity = [1, 2];
    expect(() => decodeRoom(encodeRoom(room))).toThrow(/densities/);
  });

  it('rejects files that are not rooms', () => {
    expect(() => decodeRoom(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]))).toThrow();
  });
});
