/**
 * "Study": the synthetic demo room. A small living room and study at dusk: a desk under a
 * window, a sofa, a rug, shelves of books, three lamps and a laptop that give light, and
 * plenty of things to carry, stack and knock over.
 *
 * Interior: x from -2.5 to 2.5, z from -2 to 2, floor at y = 0, ceiling at y = 2.6 (metres).
 */
import { Rng } from '../../math/random.ts';
import { type Quat, quatFromAxisAngle, quatMul, quatRotate, type Vec3 } from '../../math/vec.ts';
import {
  ceramic,
  fabric,
  glow,
  type Material,
  paint,
  painting,
  planks,
  rgb,
  rug,
  solid,
  speckle,
  striped,
  wood,
} from '../material.ts';
import { arc, box, cone, cylinder, lathe, Mesh, roundedBox, sphere, tube } from '../mesh.ts';
import { Scene, type SceneObject } from '../scene.ts';

const Y = (angle: number): Quat => quatFromAxisAngle([0, 1, 0], angle);
const X = (angle: number): Quat => quatFromAxisAngle([1, 0, 0], angle);
const Z = (angle: number): Quat => quatFromAxisAngle([0, 0, 1], angle);

/** Rectangle with corners a, b, c, d given counter-clockwise as seen from its front. */
const rect = (a: Vec3, b: Vec3, c: Vec3, d: Vec3): Mesh => new Mesh().quad(a, b, c, d);

const W = 2.5; // half width (x)
const D = 2.0; // half depth (z)
const H = 2.6; // height

export function study(): Scene {
  const scene = new Scene('study');
  const rng = new Rng(20261228);
  const room = scene.room;

  // --- Materials shared across the room -------------------------------------------------
  const wallPaint = paint('wall', rgb(0xe9e4da));
  const ceilingPaint = paint('ceiling', rgb(0xf3f1ec), 2.4);
  const trim = paint('trim', rgb(0xf4f2ee), 1);
  const floor = planks('floor', rgb(0xc89a66), rgb(0x8a5a33));
  const oak = wood('oak', rgb(0xd2a56d), rgb(0x9a6a3a), 0);
  const oakY = wood('oak', rgb(0xd2a56d), rgb(0x9a6a3a), 1);
  const walnut = wood('walnut', rgb(0x7a5236), rgb(0x4a2f1f), 0);
  const walnutY = wood('walnut', rgb(0x7a5236), rgb(0x4a2f1f), 1);
  const blackMetal = solid('black metal', rgb(0x2b2b2e), 0.8);
  const brass = solid('brass', rgb(0xb08d4a), 0.6);

  // --- Shell ------------------------------------------------------------------------------
  room.part(rect([-W, 0, D], [W, 0, D], [W, 0, -D], [-W, 0, -D]), floor);
  room.part(rect([-W, H, -D], [W, H, -D], [W, H, D], [-W, H, D]), ceilingPaint);
  // Left wall (x = -W) faces +x; right wall faces -x; front wall (z = +D) faces -z.
  room.part(rect([-W, 0, D], [-W, 0, -D], [-W, H, -D], [-W, H, D]), wallPaint);
  room.part(rect([W, 0, -D], [W, 0, D], [W, H, D], [W, H, -D]), wallPaint);
  room.part(rect([W, 0, D], [-W, 0, D], [-W, H, D], [W, H, D]), wallPaint);

  // Back wall (z = -D) faces +z, with a window opening.
  const wx0 = -1.95;
  const wx1 = -0.45;
  const wy0 = 1.0;
  const wy1 = 2.15;
  const back = (x0: number, x1: number, y0: number, y1: number) =>
    room.part(rect([x0, y0, -D], [x1, y0, -D], [x1, y1, -D], [x0, y1, -D]), wallPaint);
  back(-W, wx0, 0, H);
  back(wx1, W, 0, H);
  back(wx0, wx1, 0, wy0);
  back(wx0, wx1, wy1, H);
  // Window reveal, 16 cm deep.
  const zr = -D - 0.16;
  room.part(rect([wx0, wy0, zr], [wx0, wy0, -D], [wx0, wy1, -D], [wx0, wy1, zr]), trim);
  room.part(rect([wx1, wy0, -D], [wx1, wy0, zr], [wx1, wy1, zr], [wx1, wy1, -D]), trim);
  room.part(rect([wx0, wy0, zr], [wx1, wy0, zr], [wx1, wy0, -D], [wx0, wy0, -D]), trim);
  room.part(rect([wx0, wy1, -D], [wx1, wy1, -D], [wx1, wy1, zr], [wx0, wy1, zr]), trim);
  // The sky seen through the window: a glowing sheet just outside.
  const sky = scene.emitter('window', room);
  room.part(
    rect(
      [wx0 - 0.1, wy0 - 0.1, zr - 0.01],
      [wx1 + 0.1, wy0 - 0.1, zr - 0.01],
      [wx1 + 0.1, wy1 + 0.1, zr - 0.01],
      [wx0 - 0.1, wy1 + 0.1, zr - 0.01],
    ),
    glow('sky', rgb(0x9fb7d9), [0.55, 0.85, 1.45], 2),
    { emitter: sky },
  );
  // Window frame: outer frame and a cross of glazing bars, sitting in the reveal.
  const fz = -D - 0.08;
  const bar = 0.045;
  const wcx = (wx0 + wx1) / 2;
  const wcy = (wy0 + wy1) / 2;
  room.part(box(wx1 - wx0, bar, 0.05), trim, { at: [wcx, wy0 + bar / 2, fz] });
  room.part(box(wx1 - wx0, bar, 0.05), trim, { at: [wcx, wy1 - bar / 2, fz] });
  room.part(box(bar, wy1 - wy0, 0.05), trim, { at: [wx0 + bar / 2, wcy, fz] });
  room.part(box(bar, wy1 - wy0, 0.05), trim, { at: [wx1 - bar / 2, wcy, fz] });
  room.part(box(bar * 0.7, wy1 - wy0, 0.035), trim, { at: [wcx, wcy, fz] });
  room.part(box(wx1 - wx0, bar * 0.7, 0.035), trim, { at: [wcx, wcy + 0.15, fz] });
  // Sill.
  room.part(roundedBox(wx1 - wx0 + 0.12, 0.03, 0.14, 0.008, 2), trim, {
    at: [wcx, wy0 - 0.015, -D + 0.05],
  });

  // Skirting boards.
  const skirt = 0.09;
  room.part(box(2 * W, skirt, 0.015), trim, { at: [0, skirt / 2, -D + 0.0075] });
  room.part(box(2 * W, skirt, 0.015), trim, { at: [0, skirt / 2, D - 0.0075] });
  room.part(box(0.015, skirt, 2 * D), trim, { at: [-W + 0.0075, skirt / 2, 0] });
  room.part(box(0.015, skirt, 2 * D), trim, { at: [W - 0.0075, skirt / 2, 0] });

  // Door on the right wall, towards the front.
  const doorZ = 1.1;
  const doorPaint = paint('door', rgb(0xd9d2c3), 1);
  room.part(box(0.03, 2.05, 0.9), doorPaint, { at: [W - 0.015, 1.025, doorZ] });
  room.part(box(0.045, 2.12, 0.07), trim, { at: [W - 0.0225, 1.06, doorZ - 0.485] });
  room.part(box(0.045, 2.12, 0.07), trim, { at: [W - 0.0225, 1.06, doorZ + 0.485] });
  room.part(box(0.045, 0.07, 1.04), trim, { at: [W - 0.0225, 2.085, doorZ] });
  for (const [py, ph] of [
    [0.55, 0.7],
    [1.45, 0.8],
  ]) {
    room.part(box(0.012, ph, 0.62), paint('door panel', rgb(0xd2cabb), 1), {
      at: [W - 0.034, py, doorZ],
    });
  }
  room.part(sphere(0.028, 16), brass, { at: [W - 0.07, 1.0, doorZ - 0.36] });

  // Rug.
  const rugW = 2.3;
  const rugD = 1.6;
  room.part(
    roundedBox(rugW, 0.012, rugD, 0.005, 1),
    rug('rug', rgb(0x8c2f2a), rgb(0x23304d), rgb(0xd9c7a0), rugW, rugD),
    { at: [-0.35, 0.006, 0.35] },
  );

  // Pictures on the walls.
  const framed = (seed: number, w: number, h: number, at: Vec3, rot: Quat, palette: number[]) => {
    const frame = 0.03;
    const q = rot;
    const put = (m: Mesh, mat: Material, local: Vec3) => {
      // Local frame: x across, y up, z out of the wall.
      const c = Math.cos(yaw(q));
      const s = Math.sin(yaw(q));
      room.part(m, mat, {
        at: [
          at[0] + local[0] * c + local[2] * s,
          at[1] + local[1],
          at[2] - local[0] * s + local[2] * c,
        ],
        rot: q,
      });
    };
    put(box(w + 2 * frame, frame, 0.03), walnut, [0, h / 2 + frame / 2, 0.015]);
    put(box(w + 2 * frame, frame, 0.03), walnut, [0, -h / 2 - frame / 2, 0.015]);
    put(box(frame, h, 0.03), walnutY, [-w / 2 - frame / 2, 0, 0.015]);
    put(box(frame, h, 0.03), walnutY, [w / 2 + frame / 2, 0, 0.015]);
    put(box(w, h, 0.01), painting('painting', seed, palette.map(rgb), w, h), [0, 0, 0.008]);
  };
  framed(
    3,
    0.9,
    0.6,
    [-W, 1.62, 0.25],
    Y(Math.PI / 2),
    [0x1f3b57, 0xe0b25c, 0xc9573c, 0xe8dcc4, 0x38635a, 0x8a4a5f, 0xf2efe6, 0x111111],
  );
  framed(
    8,
    0.5,
    0.65,
    [1.0, 1.6, -D],
    Y(0),
    [0xd96c4a, 0xf0dfc0, 0x2f4858, 0x86a873, 0xf2c14e, 0x33658a, 0xf6f2e9, 0x1b1b1b],
  );
  framed(
    12,
    0.42,
    0.42,
    [1.75, 1.72, -D],
    Y(0),
    [0x3d5a80, 0xee6c4d, 0xe0fbfc, 0x293241, 0x98c1d9, 0xf4a259, 0xfafafa, 0x222222],
  );

  // --- Bookshelf (static) against the right wall, near the back ---------------------------
  const shelfX = W - 0.16;
  const shelfZ = -0.75;
  const shelfW = 1.1; // along z
  const shelfDepth = 0.3; // along x
  const shelfH = 1.9;
  const board = 0.022;
  room.part(box(shelfDepth, shelfH, board), oakY, {
    at: [shelfX, shelfH / 2, shelfZ - shelfW / 2 + board / 2],
  });
  room.part(box(shelfDepth, shelfH, board), oakY, {
    at: [shelfX, shelfH / 2, shelfZ + shelfW / 2 - board / 2],
  });
  room.part(box(0.008, shelfH, shelfW), oakY, { at: [W - 0.006, shelfH / 2, shelfZ] });
  const shelfYs = [0.08, 0.46, 0.84, 1.22, 1.6, shelfH - board / 2];
  const boardZ = wood('oak', rgb(0xd2a56d), rgb(0x9a6a3a), 2);
  for (const y of shelfYs) {
    room.part(box(shelfDepth, board, shelfW - 2 * board), boardZ, { at: [shelfX, y, shelfZ] });
  }

  // Books on the shelves: each one its own object.
  const bookColors = [
    0x7b2d26, 0x1d3557, 0x2a6f4e, 0xd9a441, 0x5b3a6b, 0xbf5b3f, 0x2f3e46, 0xe8dcc4, 0x8d99ae,
    0x3a5a40, 0xa23e48, 0x264653, 0xe76f51, 0x6d597a,
  ];
  let bookCount = 0;
  const addBook = (at: Vec3, rot: Quat, thick: number, tall: number, deep: number): SceneObject => {
    const color = rgb(rng.pick(bookColors));
    const stripe = rgb(rng.pick([0xf2e9d8, 0xd9b44a, 0x1a1a1a, 0xf2e9d8]));
    const o = scene.object(`book ${++bookCount}`, { at, rot, dynamic: true, density: 600 });
    const cover = striped(
      'book cover',
      color,
      stripe,
      [tall * 0.78, tall * 0.74, tall * 0.16],
      0.004,
    );
    // Origin at the centre of the bottom face; pages show at the top, front and bottom.
    o.part(box(deep, tall, thick), cover, { at: [0, tall / 2, 0] });
    o.part(
      box(deep - 0.006, tall - 0.008, thick - 0.006),
      speckle('pages', rgb(0xefe8d6), 0.12, 600, 0.6),
      // The pages lie inside the cover's hull: one collision shape per book is enough.
      { at: [-0.0035, tall / 2, 0], collider: 'none' },
    );
    return o;
  };
  for (const [row, y] of shelfYs.slice(0, 4).entries()) {
    let z = shelfZ - shelfW / 2 + board + 0.012;
    const end = shelfZ + shelfW / 2 - board - (row === 1 ? 0.34 : row === 3 ? 0.28 : 0.05);
    while (z < end) {
      const thick = rng.range(0.022, 0.05);
      const tall = rng.range(0.19, 0.27);
      const deep = rng.range(0.15, 0.2);
      if (z + thick > end) break;
      // Spine faces the room (-x); the book stands on the shelf.
      addBook(
        [shelfX - shelfDepth / 2 + deep / 2 + 0.012, y + board / 2, z + thick / 2],
        Y(Math.PI),
        thick,
        tall,
        deep,
      );
      z += thick + 0.0015;
    }
  }

  // A vase and a small globe on the shelves.
  const vase = scene.object('vase', {
    at: [shelfX - 0.02, shelfYs[1] + board / 2, shelfZ + shelfW / 2 - 0.2],
    dynamic: true,
    density: 900,
  });
  vase.part(
    lathe(
      [
        [0, 0],
        [0.045, 0],
        [0.07, 0.05],
        [0.075, 0.11],
        [0.05, 0.19],
        [0.03, 0.235],
        [0.038, 0.26],
        [0.03, 0.258],
        [0.022, 0.235],
        [0, 0.23],
      ],
      28,
    ),
    ceramic('vase', rgb(0x2f6f73)),
  );
  const globe = scene.object('globe', {
    at: [shelfX - 0.02, shelfYs[3] + board / 2, shelfZ + shelfW / 2 - 0.16],
    dynamic: true,
    density: 400,
  });
  globe.part(
    lathe(
      [
        [0, 0],
        [0.06, 0],
        [0.06, 0.012],
        [0.012, 0.02],
        [0.01, 0.05],
        [0, 0.05],
      ],
      24,
    ),
    walnut,
  );
  globe.part(sphere(0.085, 28), speckle('globe', rgb(0x3f7cac), 0.5, 22, 0.6), {
    at: [0, 0.135, 0],
  });

  // --- Desk under the window ---------------------------------------------------------------
  const deskH = 0.74;
  const deskW = 1.5;
  const deskD = 0.68;
  const deskX = -1.2;
  const deskZ = -D + deskD / 2 + 0.03;
  const desk = scene.object('desk', { at: [deskX, 0, deskZ], dynamic: true, density: 350 });
  desk.part(roundedBox(deskW, 0.035, deskD, 0.006, 2), oak, { at: [0, deskH - 0.0175, 0] });
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      desk.part(box(0.05, deskH - 0.035, 0.05), oakY, {
        at: [sx * (deskW / 2 - 0.06), (deskH - 0.035) / 2, sz * (deskD / 2 - 0.06)],
      });
    }
  }
  desk.part(box(deskW - 0.17, 0.07, 0.02), oak, { at: [0, deskH - 0.07, -deskD / 2 + 0.06] });
  // Drawer unit under the right side.
  desk.part(box(0.4, 0.32, deskD - 0.14), oak, { at: [deskW / 2 - 0.3, deskH - 0.035 - 0.16, 0] });
  desk.part(box(0.36, 0.13, 0.012), walnut, {
    at: [deskW / 2 - 0.3, deskH - 0.035 - 0.085, deskD / 2 - 0.064],
  });
  desk.part(box(0.36, 0.13, 0.012), walnut, {
    at: [deskW / 2 - 0.3, deskH - 0.035 - 0.235, deskD / 2 - 0.064],
  });
  desk.part(sphere(0.012, 12), brass, {
    at: [deskW / 2 - 0.3, deskH - 0.035 - 0.085, deskD / 2 - 0.05],
  });
  desk.part(sphere(0.012, 12), brass, {
    at: [deskW / 2 - 0.3, deskH - 0.035 - 0.235, deskD / 2 - 0.05],
  });

  // Desk lamp: a metal cone on an arm, lighting the desk.
  const deskLamp = scene.object('desk lamp', {
    at: [deskX - 0.6, deskH, deskZ - 0.2],
    rot: Y(-0.6),
    dynamic: true,
    density: 1400,
  });
  const deskLight = scene.emitter('desk lamp', deskLamp);
  deskLamp.part(
    lathe(
      [
        [0, 0],
        [0.085, 0],
        [0.085, 0.012],
        [0.075, 0.02],
        [0, 0.02],
      ],
      28,
    ),
    blackMetal,
    { density: 7800 },
  );
  deskLamp.part(
    tube(
      [
        [0, 0.02, 0],
        [0, 0.34, 0],
        [0.047, 0.47, 0],
      ],
      0.009,
      10,
    ),
    brass,
  );
  // The head is a cone whose wide end opens down and forwards (along the lamp's +x).
  const headAt: Vec3 = [0.105, 0.43, 0];
  const headRot = Z(0.97);
  const shadeMetal = solid('lamp shade', rgb(0x24423f), 0.6);
  const shadeLining = solid('lamp shade lining', rgb(0xe9e4d6), 0.6);
  deskLamp.part(
    lathe(
      [
        [0.085, -0.07],
        [0.028, 0.03],
        [0.022, 0.07],
        [0, 0.07],
      ],
      28,
      3,
    ),
    shadeMetal,
    { at: headAt, rot: headRot, density: 120 },
  );
  deskLamp.part(
    lathe(
      [
        [0, 0.068],
        [0.02, 0.068],
        [0.026, 0.03],
        [0.083, -0.07],
      ],
      28,
      3,
    ),
    shadeLining,
    { at: headAt, rot: headRot, collider: 'none' },
  );
  scene.bulb(deskLight, [headAt[0] + 0.008, headAt[1] - 0.006, 0], [0.62, 0.5, 0.36], 0.016);

  // Laptop, open, with a glowing screen.
  const laptop = scene.object('laptop', {
    at: [deskX + 0.05, deskH, deskZ + 0.02],
    rot: Y(0.12),
    dynamic: true,
    density: 700,
  });
  const screenLight = scene.emitter('laptop screen', laptop);
  const aluminium = solid('aluminium', rgb(0xb9bcc0), 0.6);
  laptop.part(roundedBox(0.32, 0.014, 0.22, 0.004, 2), aluminium, { at: [0, 0.007, 0] });
  laptop.part(box(0.27, 0.001, 0.1), solid('keys', rgb(0x1e1f22), 0.6), { at: [0, 0.0146, -0.03] });
  const lid = X(-0.3);
  laptop.part(roundedBox(0.32, 0.215, 0.007, 0.003, 2), aluminium, {
    at: [0, 0.117, -0.143],
    rot: lid,
  });
  // The screen is sunk into the lid, so that only its front shows.
  laptop.part(box(0.295, 0.19, 0.002), glow('screen', rgb(0x9fb6d6), [1.5, 1.9, 2.5], 0.6), {
    at: [0, 0.11785, -0.13898],
    rot: lid,
    emitter: screenLight,
  });

  // Mug.
  const mug = scene.object('mug', {
    at: [deskX + 0.42, deskH, deskZ + 0.14],
    rot: Y(0.9),
    dynamic: true,
    density: 700,
  });
  const mugGlaze = ceramic('mug', rgb(0xc8553d));
  mug.part(
    lathe(
      [
        [0, 0],
        [0.036, 0],
        [0.04, 0.006],
        [0.041, 0.092],
        [0.039, 0.096],
        [0.036, 0.092],
        [0.035, 0.01],
        [0, 0.008],
      ],
      28,
    ),
    mugGlaze,
  );
  mug.part(
    tube(
      arc(0.027, -Math.PI / 2, Math.PI / 2, 12).map((p): Vec3 => [p[0] + 0.04, p[1] + 0.05, 0]),
      0.0055,
      8,
    ),
    mugGlaze,
  );
  mug.part(
    lathe(
      [
        [0.0352, 0.07],
        [0, 0.07],
      ],
      24,
    ),
    solid('coffee', rgb(0x3b2416), 0.6),
    { collider: 'none' },
  );

  // Pencil cup.
  const cup = scene.object('pencil cup', {
    at: [deskX + 0.62, deskH, deskZ - 0.18],
    dynamic: true,
    density: 500,
  });
  cup.part(
    lathe(
      [
        [0, 0],
        [0.035, 0],
        [0.035, 0.1],
        [0.032, 0.1],
        [0.032, 0.006],
        [0, 0.006],
      ],
      24,
    ),
    ceramic('cup', rgb(0x33415c)),
  );
  for (const [i, c] of [0xd94f30, 0xf2c14e, 0x3a7d44, 0x2e5eaa, 0x222222].entries()) {
    const a = i * 1.3;
    const lean = 0.16;
    cup.part(
      tube(
        [
          [Math.cos(a) * 0.012, 0.008, Math.sin(a) * 0.012],
          [
            Math.cos(a) * (0.012 + lean * 0.16),
            0.168 + 0.01 * i,
            Math.sin(a) * (0.012 + lean * 0.16),
          ],
        ],
        0.0037,
        6,
      ),
      solid('pencil', rgb(c), 0.5),
    );
  }

  // A stack of books on the desk, lying flat: each book's thickness axis points up.
  let stackY = deskH;
  for (const [i, thick] of [0.045, 0.03, 0.036].entries()) {
    const tall = 0.24 - i * 0.02;
    const rot = quatMul(Y(0.2 - i * 0.22), X(-Math.PI / 2));
    // `addBook` puts the origin at the centre of the book's bottom edge; place it so that
    // the middle of the book ends up over the middle of the stack.
    const centre: Vec3 = [deskX - 0.33, stackY + thick / 2, deskZ + 0.08];
    const offset = quatRotate(rot, [0, tall / 2, 0]);
    addBook(
      [centre[0] - offset[0], centre[1] - offset[1], centre[2] - offset[2]],
      rot,
      thick,
      tall,
      0.17 - i * 0.01,
    );
    stackY += thick + 0.0006;
  }

  // Chair at the desk.
  const chair = scene.object('chair', {
    at: [deskX - 0.05, 0, deskZ + 0.62],
    rot: Y(Math.PI + 0.25),
    dynamic: true,
    density: 300,
  });
  chair.part(roundedBox(0.42, 0.03, 0.42, 0.008, 2), walnut, { at: [0, 0.45, 0] });
  for (const sx of [-1, 1]) {
    chair.part(box(0.035, 0.44, 0.035), walnutY, { at: [sx * 0.18, 0.22, 0.18] });
    chair.part(box(0.035, 0.92, 0.035), walnutY, { at: [sx * 0.18, 0.46, -0.19] });
  }
  chair.part(box(0.36, 0.1, 0.02), walnut, { at: [0, 0.84, -0.19] });
  chair.part(box(0.36, 0.05, 0.02), walnut, { at: [0, 0.68, -0.19] });
  chair.part(roundedBox(0.38, 0.03, 0.38, 0.012, 2), fabric('seat pad', rgb(0x6c7a5b), 0.8), {
    at: [0, 0.48, 0.005],
  });

  // --- Sofa against the left wall, facing the room -----------------------------------------
  const sofaCloth = fabric('sofa', rgb(0x5d6f82));
  const sofa = scene.object('sofa', {
    at: [-W + 0.5, 0, 0.45],
    rot: Y(Math.PI / 2),
    dynamic: true,
    density: 120,
  });
  sofa.part(roundedBox(1.9, 0.26, 0.86, 0.03, 3), sofaCloth, { at: [0, 0.22, 0] });
  sofa.part(roundedBox(1.9, 0.52, 0.2, 0.05, 3), sofaCloth, { at: [0, 0.56, -0.33] });
  for (const sx of [-1, 1]) {
    sofa.part(roundedBox(0.2, 0.42, 0.86, 0.05, 3), sofaCloth, { at: [sx * 0.85, 0.45, 0] });
    sofa.part(roundedBox(0.72, 0.13, 0.62, 0.045, 3), fabric('cushion', rgb(0x66798d)), {
      at: [sx * 0.375, 0.41, 0.1],
    });
    for (const sz of [-1, 1]) {
      sofa.part(cylinder(0.022, 0.09, 12), walnutY, { at: [sx * 0.86, 0.045, sz * 0.36] });
    }
  }
  // Throw pillows.
  const pillow = (name: string, color: number, at: Vec3, rot: Quat) => {
    const o = scene.object(name, { at, rot, dynamic: true, density: 60 });
    o.part(roundedBox(0.4, 0.4, 0.13, 0.06, 3), fabric(name, rgb(color)), { at: [0, 0, 0] });
  };
  pillow('mustard pillow', 0xd19a2e, [-W + 0.36, 0.69, 1.02], quatMul(Y(Math.PI / 2), X(-0.28)));
  pillow(
    'rust pillow',
    0xb5523b,
    [-W + 0.38, 0.69, -0.12],
    quatMul(Y(Math.PI / 2 + 0.25), X(-0.28)),
  );

  // Side table with the table lamp.
  const sideAt: Vec3 = [-W + 0.42, 0, -0.95];
  const side = scene.object('side table', { at: sideAt, dynamic: true, density: 450 });
  side.part(
    lathe(
      [
        [0, 0],
        [0.16, 0],
        [0.16, 0.02],
        [0.03, 0.03],
        [0.025, 0.5],
        [0.05, 0.52],
        [0.24, 0.525],
        [0.24, 0.55],
        [0, 0.55],
      ],
      32,
    ),
    walnut,
  );

  const tableLamp = scene.object('table lamp', {
    at: [sideAt[0], 0.55, sideAt[2]],
    dynamic: true,
    density: 1100,
  });
  const tableLight = scene.emitter('table lamp', tableLamp);
  tableLamp.part(
    lathe(
      [
        [0, 0],
        [0.07, 0],
        [0.075, 0.01],
        [0.055, 0.04],
        [0.085, 0.12],
        [0.08, 0.19],
        [0.035, 0.25],
        [0.014, 0.27],
        [0.012, 0.36],
        [0, 0.36],
      ],
      32,
    ),
    ceramic('lamp base', rgb(0xd9d0be)),
  );
  // Fabric shade: glows from the outside, open at the top and bottom.
  const shadeGlow: Vec3 = [5.2, 3.5, 1.9];
  tableLamp.part(
    lathe(
      [
        [0.17, 0.3],
        [0.115, 0.52],
      ],
      36,
      3,
    ),
    glow('lamp shade', rgb(0xe9dcc0), shadeGlow, 0.7),
    { emitter: tableLight, density: 25 },
  );
  tableLamp.part(
    lathe(
      [
        [0.113, 0.52],
        [0.168, 0.3],
      ],
      36,
      3,
    ),
    fabric('lamp shade lining', rgb(0xf1e9d6), 0.7),
    { collider: 'none' },
  );
  scene.bulb(tableLight, [0, 0.41, 0], [1.25, 0.95, 0.62], 0.03);

  // --- Coffee table on the rug, with things on it ------------------------------------------
  const tableAt: Vec3 = [-0.2, 0.012, 0.45];
  const tableH = 0.4;
  const coffee = scene.object('coffee table', { at: tableAt, dynamic: true, density: 320 });
  coffee.part(roundedBox(1.05, 0.04, 0.58, 0.01, 2), walnut, { at: [0, tableH - 0.02, 0] });
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      coffee.part(cone(0.016, 0.024, tableH - 0.04, 12), walnutY, {
        at: [sx * 0.45, (tableH - 0.04) / 2, sz * 0.22],
      });
    }
  }
  coffee.part(box(0.9, 0.02, 0.44), walnut, { at: [0, 0.12, 0] });

  const topY = tableAt[1] + tableH;
  const plate = scene.object('plate', {
    at: [tableAt[0] - 0.24, topY, tableAt[2] + 0.02],
    dynamic: true,
    density: 900,
  });
  plate.part(
    lathe(
      [
        [0, 0],
        [0.07, 0],
        [0.13, 0.014],
        [0.132, 0.02],
        [0.07, 0.008],
        [0, 0.008],
      ],
      32,
    ),
    ceramic('plate', rgb(0xe7e2d5)),
    // A dish is hollow and its hull is not: collide as the flat middle, so fruit sits in it.
    { collider: cylinder(0.1, 0.008, 20).translated([0, 0.004, 0]) },
  );
  const fruit = (name: string, color: number, dx: number, dz: number, r: number) => {
    const o = scene.object(name, {
      at: [tableAt[0] - 0.24 + dx, topY + 0.009 + r, tableAt[2] + 0.02 + dz],
      dynamic: true,
      density: 600,
    });
    o.part(sphere(r, 20), speckle(name, rgb(color), 0.18, 160, 0.6), { collider: 'sphere' });
    o.part(cylinder(0.003, 0.012, 6), solid('stalk', rgb(0x4a3a22), 0.5), {
      at: [0, r, 0],
      collider: 'none',
    });
  };
  fruit('orange', 0xe8891d, -0.035, -0.03, 0.038);
  fruit('apple', 0xa8242b, 0.04, -0.02, 0.036);
  fruit('lemon', 0xe6c93a, 0.0, 0.045, 0.031);

  // A magazine and a candle.
  const mag = scene.object('magazine', {
    at: [tableAt[0] + 0.24, topY + 0.004, tableAt[2] - 0.05],
    rot: Y(0.35),
    dynamic: true,
    density: 500,
  });
  mag.part(
    box(0.21, 0.28, 0.008),
    painting(
      'magazine',
      21,
      [0xf2e9dc, 0xd1495b, 0x00798c, 0xedae49, 0x30638e, 0x003d5b, 0xffffff, 0x111111].map(rgb),
      0.21,
      0.28,
    ),
    { rot: X(-Math.PI / 2) },
  );

  // A tower of toy blocks on the floor, to knock over.
  const blockColors = [0xd1495b, 0xedae49, 0x00798c, 0x66a182, 0x30638e, 0xe07a3f];
  const towerAt: Vec3 = [0.95, 0, 0.95];
  const bl = 0.21;
  const bw = 0.068;
  const bh = 0.05;
  let blockCount = 0;
  for (let level = 0; level < 8; level++) {
    for (let k = -1; k <= 1; k++) {
      const along = level % 2 === 0;
      const o = scene.object(`block ${++blockCount}`, {
        at: [
          towerAt[0] + (along ? 0 : k * (bw + 0.002)),
          towerAt[1] + bh / 2 + level * (bh + 0.0004),
          towerAt[2] + (along ? k * (bw + 0.002) : 0),
        ],
        rot: Y(along ? 0 : Math.PI / 2),
        dynamic: true,
        density: 450,
      });
      o.part(
        roundedBox(bl, bh, bw, 0.004, 1),
        wood('block', rgb(rng.pick(blockColors)), rgb(0x8a5a33), 0, 0.6, 0.7),
      );
    }
  }

  // A ball: white, with a coloured cap on each of its six sides.
  const ball = scene.object('ball', {
    at: [1.35, 0.11, 0.1],
    dynamic: true,
    density: 90,
    restitution: 0.75,
  });
  ball.part(sphere(0.11, 32), solid('ball', rgb(0xf2efe6), 0.7), { collider: 'sphere' });
  const cap: [number, number][] = [];
  for (let k = 0; k <= 6; k++) {
    const fromPole = 0.5 * (1 - k / 6);
    cap.push([Math.sin(fromPole) * 0.1108, Math.cos(fromPole) * 0.1108]);
  }
  cap[cap.length - 1][0] = 0;
  const capColors = [0xd1495b, 0x30638e, 0xedae49, 0x00798c, 0xd1495b, 0x30638e];
  const capTurns = [
    X(0),
    X(Math.PI),
    X(Math.PI / 2),
    X(-Math.PI / 2),
    Z(-Math.PI / 2),
    Z(Math.PI / 2),
  ];
  for (const [i, turn] of capTurns.entries()) {
    ball.part(lathe(cap, 20, 10), solid('ball patch', rgb(capColors[i]), 0.7), {
      rot: turn,
      collider: 'none',
    });
  }

  // --- Floor lamp in the front left corner, behind the sofa arm ----------------------------
  const floorLamp = scene.object('floor lamp', {
    at: [-2.1, 0, 1.72],
    dynamic: true,
    density: 900,
  });
  const floorLight = scene.emitter('floor lamp', floorLamp);
  floorLamp.part(
    lathe(
      [
        [0, 0],
        [0.15, 0],
        [0.15, 0.02],
        [0.04, 0.035],
        [0, 0.035],
      ],
      32,
    ),
    blackMetal,
    { density: 7800 },
  );
  floorLamp.part(
    tube(
      [
        [0, 0.03, 0],
        [0, 1.42, 0],
      ],
      0.012,
      10,
    ),
    blackMetal,
  );
  floorLamp.part(
    lathe(
      [
        [0.2, 1.36],
        [0.2, 1.66],
      ],
      36,
      3,
    ),
    glow('lamp shade', rgb(0xe6d9bd), [4.4, 3.1, 1.75], 0.8),
    { emitter: floorLight, density: 20 },
  );
  floorLamp.part(
    lathe(
      [
        [0.198, 1.66],
        [0.198, 1.36],
      ],
      36,
      3,
    ),
    fabric('lamp shade lining', rgb(0xf1e9d6), 0.8),
    { collider: 'none' },
  );
  scene.bulb(floorLight, [0, 1.5, 0], [1.9, 1.5, 1.0], 0.035);

  // --- Plant by the back wall -------------------------------------------
  const plant = scene.object('plant', { at: [0.1, 0, -D + 0.32], dynamic: true, density: 500 });
  plant.part(
    lathe(
      [
        [0, 0],
        [0.12, 0],
        [0.16, 0.26],
        [0.17, 0.28],
        [0.15, 0.28],
        [0.14, 0.25],
        [0, 0.25],
      ],
      28,
    ),
    ceramic('pot', rgb(0xb4654a), 0.8),
  );
  plant.part(
    lathe(
      [
        [0.141, 0.245],
        [0, 0.245],
      ],
      20,
    ),
    speckle('soil', rgb(0x3a2a1c), 0.5, 200, 0.8),
  );
  const leafGreen = [0x2f6b3a, 0x3c7d45, 0x2a5a34, 0x4a8c4f];
  const foliage = new Mesh();
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * Math.PI * 2 + rng.range(-0.2, 0.2);
    const reach = rng.range(0.22, 0.4);
    const top = rng.range(0.55, 0.95);
    const leaf = new Mesh();
    // A leaf is a strip that rises, arches outwards and tapers to a point.
    const steps = 7;
    const half = rng.range(0.045, 0.07);
    let prev: [Vec3, Vec3] | null = null;
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const out = reach * t ** 1.6;
      const up = 0.25 + (top - 0.25) * Math.sin((t * Math.PI) / 1.7);
      const wHalf = half * Math.sin(Math.PI * Math.min(1, t * 1.05 + 0.08)) + 0.004;
      const c: Vec3 = [out, up, 0];
      const l: Vec3 = [c[0], c[1], c[2] - wHalf];
      const r: Vec3 = [c[0], c[1], c[2] + wHalf];
      if (prev) leaf.quad(prev[0], prev[1], r, l);
      prev = [l, r];
    }
    foliage.merge(leaf.doubleSided(0.002).transformed(Y(a), [0, 0, 0]));
  }
  plant.part(foliage, speckle('leaves', rgb(rng.pick(leafGreen)), 0.25, 60, 0.8));

  return scene;
}

/** Rotation angle about Y of a quaternion that only rotates about Y. */
function yaw(q: Quat): number {
  return 2 * Math.atan2(q[1], q[3]);
}
