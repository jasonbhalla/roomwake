/**
 * A small room with known answers for tests of the wake pipeline: grey walls, a red rug,
 * a green chest, a glowing panel on one wall, and a lamp whose bulb is hidden in a shade.
 */
import type { Room } from '../../src/scan/room.ts';
import { buildRoom } from '../../src/scene/build.ts';
import { glow, solid } from '../../src/scene/material.ts';
import { box, cylinder, lathe, plane } from '../../src/scene/mesh.ts';
import { Scene } from '../../src/scene/scene.ts';

export const BULB = {
  position: [-0.7, 1.31, -0.6] as [number, number, number],
  intensity: [1.6, 1.3, 0.9] as [number, number, number],
};

/** A box seen from inside: the walls, floor and ceiling of a room. */
function shell(w: number, h: number, d: number) {
  const walls = box(w, h, d);
  const P = walls.positions;
  const N = walls.normals;
  for (let i = 0; i < P.length; i += 9) {
    for (let k = 0; k < 3; k++) {
      const t = P[i + 3 + k];
      P[i + 3 + k] = P[i + 6 + k];
      P[i + 6 + k] = t;
      const m = N[i + 3 + k];
      N[i + 3 + k] = N[i + 6 + k];
      N[i + 6 + k] = m;
    }
  }
  for (let i = 0; i < N.length; i++) N[i] = -N[i];
  return walls;
}

export async function smallRoom(spacing = 0.04): Promise<Room> {
  const scene = new Scene('small room');
  scene.room.part(shell(3, 2.4, 3), solid('wall', [0.6, 0.58, 0.55]), { at: [0, 1.2, 0] });
  scene.room.part(plane(1.6, 1.2), solid('rug', [0.5, 0.16, 0.12]), { at: [0.3, 0.004, 0.3] });
  const chest = scene.object('chest', { at: [0.8, 0, -0.9] });
  chest.part(box(0.9, 0.5, 0.5), solid('chest', [0.2, 0.45, 0.25]), { at: [0, 0.25, 0] });

  const panel = scene.object('panel', { at: [0.4, 1.5, 1.49] });
  panel.part(box(0.7, 0.45, 0.01), glow('panel', [0.5, 0.5, 0.5], [2.2, 2.4, 2.8]), {
    emitter: scene.emitter('panel', panel),
  });

  // A standing lamp: pole, a shade that glows a little, and the bulb inside it.
  const lamp = scene.object('lamp', { at: [BULB.position[0], 0, BULB.position[2]] });
  const light = scene.emitter('lamp', lamp);
  lamp.part(cylinder(0.02, 1.15, 12), solid('pole', [0.3, 0.3, 0.3]), { at: [0, 0.575, 0] });
  lamp.part(
    lathe(
      [
        [0.2, 1.18],
        [0.13, 1.44],
      ],
      24,
      3,
    ),
    glow('shade', [0.8, 0.75, 0.6], [1.2, 0.95, 0.6], 0.7),
    { emitter: light },
  );
  lamp.part(
    lathe(
      [
        [0.128, 1.44],
        [0.198, 1.18],
      ],
      24,
      3,
    ),
    solid('lining', [0.85, 0.82, 0.74], 0.7),
  );
  scene.bulb(light, [0, BULB.position[1], 0], BULB.intensity, 0.03);

  return buildRoom(scene, {
    settle: false,
    spacing,
    smooth: 4,
    bake: { bulbSamples: 12, paths: 12, rays: 48 },
    seed: 3,
    threads: 0,
  });
}
