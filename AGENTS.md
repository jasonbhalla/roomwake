# Instructions for coding agents

Roomwake turns 3D scans of rooms into rooms with live light and movable objects, in the browser. This file is for agents working on the code. `README.md` says what works today; `docs/how-it-works.md` explains the design.

## Setup and checks

```bash
npm install
npm run room      # builds the test room into demo/public/rooms/study.rwk (needed by the demo)
npm run check     # type check + lint + tests: run before every commit
npm run format    # fix formatting and import order
npm run build     # production build of the demo into dist/
npm run dev       # demo at http://localhost:4100/  (?wake=1 for live light)
```

Node 22.18 or newer. TypeScript sources run directly in Node (`node scripts/make-room.ts`); there is no compile step for scripts or tests.

## Seeing what you changed

The renderer needs a GPU, so tests cannot cover it. Take screenshots instead, with the Chrome installed on the machine:

```bash
npm run dev &
node scripts/shot.ts --url "http://localhost:4100/?wake=1" --out out/shot.png --wait 8000
```

`--eval "<js>"` runs code in the page first. The page exposes `globalThis.roomwake` (`renderer`, `camera`, `room`, `patches`, `transport`) for this purpose. `renderer.debugView` selects what is drawn: 0 final image, 1 surface colour, 2 normals, 3 direct light, 4 bounced light. Look at the image you made before you report on a rendering change.

## Layout

- `src/math` vectors, quaternions, matrices, random numbers
- `src/scan` room data model (`room.ts`), `.rwk` file format (`file.ts`), packing (`encode.ts`)
- `src/render` WebGL2 renderer (`renderer.ts`), all GLSL (`shaders.ts`)
- `src/light` patches (`patches.ts`), form factors (`transport.ts`), worker pool (`light-transport.ts`)
- `src/trace` BVHs (`bvh.ts`), path tracer (`irradiance.ts`), multi-threaded bake (`bake.ts`)
- `src/scene` test-room construction: meshes, materials, sampling, `rooms/study.ts`
- `src/runtime` camera, interaction
- `demo` the demo page; `scripts` command-line tools; `test` Vitest tests

## Conventions that the tools do not enforce

- Imports include the `.ts` extension.
- Only erasable TypeScript: no enums, namespaces or constructor parameter properties.
- Right-handed, +Y up, metres. Matrices are column-major `Float32Array(16)`. Quaternions are `[x, y, z, w]`.
- Light units: a bulb of radiant intensity `I` gives irradiance `I / d²` at distance `d`; a diffuse surface of albedo `ρ` under irradiance `E` has radiance `ρ E / π`. Colours are linear RGB.
- `src/render`, `src/light`, `src/scan` and `src/math` must run in the browser: no Node imports there. `src/scene/build.ts`, `src/trace/bake.ts` and `scripts/` are Node only.
- Code in `src/trace` and the workers shares data between threads as plain typed arrays; keep it that way.
- Do not add a runtime dependency without a strong reason; state its licence in the pull request.

## Honesty in docs

`README.md` lists what works and what does not. When a change moves something between those lists, update the README and `CHANGELOG.md` in the same pull request. Do not describe planned features as existing.
