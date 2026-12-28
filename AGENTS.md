# Instructions for coding agents

Roomwake turns 3D scans of rooms into rooms with live light and movable objects, in the browser. This file is for agents working on the code. `README.md` says what works today; `docs/how-it-works.md` explains the design.

## Setup and checks

```bash
npm install
npm run room      # builds the test room into demo/public/rooms/study.rwk (needed by the demo)
npm run wake      # wakes that room from its captured colours alone, scores it against the truth, writes study-woken.rwk
npm run check     # type check + lint + tests: run before every commit
npm run format    # fix formatting and import order
npm run build     # production build of the demo into dist/
npm run dev       # demo at http://localhost:4100/  (?wake=0 starts on the scan as captured, ?ui=0 hides the panel,
                  # ?room=./rooms/study-woken.rwk loads another room file)
```

Node 22.18 or newer. TypeScript sources run directly in Node (`node scripts/make-room.ts`); there is no compile step for scripts or tests.

## Seeing what you changed

The renderer needs a GPU, so tests cannot cover it. Take screenshots instead, with the Chrome installed on the machine:

```bash
npm run dev &
node scripts/shot.ts --url "http://localhost:4100/" --out out/shot.png --wait 8000
```

`--eval "<js>"` runs code in the page before the picture is taken (it may be `async`), and `--after <ms>` waits again afterwards. Look at the image you made before you report on a rendering change.

`node scripts/clip.ts` records an animated GIF the same way, stepping the room frame by frame (`--each "<js>"` runs before every frame with the time `t`). `node scripts/media.ts` remakes the pictures in the README; its header says which room files it needs.

Light can be measured as well as looked at. `node scripts/light.ts [room.rwk]` needs no GPU: it redoes the bounced light on the CPU with everything where it was captured and prints how close it comes to the captured light, by region. In the page, `roomwake.live.renderer.readPatchLight()` returns what every patch receives from the bulbs, gathers from other surfaces and sends out, as the GPU has it in the current frame (`roomwake.live.patches` says where each patch is and what it gathered when captured).

## Driving a room from a script

The page exposes `globalThis.roomwake = { live, controls, room }`. `live` is a `LiveRoom` ([`src/runtime/live-room.ts`](src/runtime/live-room.ts)), and everything a person can do with the mouse a script can do through it:

```js
const { live, room } = roomwake;
const lamp = room.objects.findIndex((o) => o.name === 'floor lamp');
live.grabObject(lamp); // take hold (at a world point, or at the object's origin)
live.moveHand([0.6, 0.05, 1.1]); // the hand goes there; the lamp follows over the next frames
live.release(); // let go; it keeps its speed
live.toggleLight(live.lightOf(lamp).index);
live.setLight(0, 0.3); // dim light 0 to 30 %
live.wake = 0; // show the scan as captured; 1 is the woken room
live.place(lamp, [0, 0, 0]); // put an object somewhere, at rest
live.reset(); // everything back as captured
live.pick(640, 400); // what is under a point of the canvas: { object, point, normal, distance }
live.physics.position(lamp); // also rotation, velocity, mass, setVelocity, push, moving
```

Movement takes time: after `moveHand`, wait (`await new Promise((r) => setTimeout(r, 2000))`) or poll `live.physics.moving` before you look. `live.renderer.debugView` selects what is drawn: `'final'`, `'albedo'`, `'normals'`, `'direct'` (light straight from the lamps) or `'indirect'` (bounced light). This page global is for testing and may change; a stable API is on the roadmap.

## Layout

- `src/math` vectors, quaternions, matrices, random numbers
- `src/scan` room data model (`room.ts`), `.rwk` file format (`file.ts`), packing (`encode.ts`)
- `src/render` WebGL2 renderer (`renderer.ts`), all GLSL (`shaders.ts`)
- `src/light` patches (`patches.ts`), form factors (`transport.ts`), worker pool (`light-transport.ts`), surfel areas (`area.ts`), where surfaces end (`rims.ts`), covered surfaces (`cover.ts`), matching the live light to the capture (`calibrate.ts`), the same light redone on the CPU (`reference.ts`)
- `src/trace` BVHs (`bvh.ts`), reference light simulation (`irradiance.ts`), its multi-threaded passes (`bake.ts`)
- `src/scene` test-room construction: meshes, materials, sampling, `rooms/study.ts`
- `src/wake` from a scan to a room: the light at capture (`gather.ts`), hidden lamps (`lamps.ts`), the pipeline (`wake.ts`); the things in a scan (`segment.ts`, which runs `near.ts`, `hidden.ts`, `parts.ts`, `objects.ts`); the room built from them (`things.ts`, which runs `segment.ts`, then `assemble.ts` with `pieces.ts` and `apart.ts`, then `rest.ts` with `fasten.ts`); scoring against the truth (`measure.ts`)
- `src/node` helpers that need Node (worker threads)
- `src/physics` rigid bodies, ray picking, holding (`physics.ts`, on Jolt Physics)
- `src/runtime` `LiveRoom` (renderer + physics + light + camera in one object), pointer `Controls`, the orbit camera
- `demo` the demo page; `scripts` command-line tools; `test` Vitest tests

## Conventions that the tools do not enforce

- Imports include the `.ts` extension.
- Only erasable TypeScript: no enums, namespaces or constructor parameter properties.
- Right-handed, +Y up, metres. Matrices are column-major `Float32Array(16)`. Quaternions are `[x, y, z, w]`.
- Light units: a bulb of radiant intensity `I` gives irradiance `I / d²` at distance `d`; a diffuse surface of albedo `ρ` under irradiance `E` has radiance `ρ E / π`. Colours are linear RGB.
- `src/render`, `src/light`, `src/scan`, `src/math`, `src/physics` and `src/runtime` must run in the browser: no Node imports there. `src/physics` must also run in Node, where the tests and the room builder use it. `src/wake` runs in both, except `threads.ts` and `wake-worker.ts`. `src/scene/build.ts`, `src/trace/bake.ts`, `src/node` and `scripts/` are Node only.
- Code in `src/trace` and the workers shares data between threads as plain typed arrays; keep it that way.
- Do not add a runtime dependency without a strong reason; state its licence in the pull request.

## Honesty in docs

`README.md` lists what works and what does not. When a change moves something between those lists, update the README and `CHANGELOG.md` in the same pull request. Do not describe planned features as existing.
