# Contributing to Roomwake

Thank you for looking. Roomwake is young and help is welcome in every part of it: code, ideas, test data, bug reports, questions, and pointers to work we should know about.

## Get it running

You need [Node.js](https://nodejs.org) 22.18 or newer. Nothing else: no build tools to install globally, no GPU drivers, no accounts.

```bash
git clone https://github.com/jasonbhalla/roomwake.git
cd roomwake
npm install
npm run room   # builds the test room into demo/public/rooms/ (about 40 seconds)
npm run dev    # serves the demo at http://localhost:4100/
```

Before you send a change, run everything that continuous integration runs:

```bash
npm run check   # type check, lint, tests
npm run format  # fixes formatting and import order
```

## Where things are

| Folder        | What is in it                                                                                    |
| ------------- | ------------------------------------------------------------------------------------------------ |
| `src/math`    | Vectors, quaternions, matrices, random numbers                                                   |
| `src/scan`    | The room data model and the `.rwk` file format                                                   |
| `src/render`  | The WebGL2 renderer: splatting, shadows, the radiosity passes                                    |
| `src/light`   | Patches and form factors: how light travels between parts of the room                            |
| `src/trace`   | Ray tracing on the CPU: BVHs and the light simulation that lights the test room                  |
| `src/scene`   | Building test rooms: meshes, materials, surfel sampling                                          |
| `src/wake`    | From a scan to a room: the light at capture, hidden lamps, scoring                               |
| `src/physics` | Rigid bodies, picking and holding, on Jolt Physics                                               |
| `src/runtime` | `LiveRoom` (everything running together), mouse and touch, the camera                            |
| `demo`        | The demo page                                                                                    |
| `scripts`     | Command-line scripts: build a room, wake it, measure its light, take a screenshot, record a clip |
| `test`        | Tests                                                                                            |
| `docs`        | How it works                                                                                     |

[docs/how-it-works.md](docs/how-it-works.md) is the place to start reading.

## Where help is wanted

Open an issue to say what you would like to take on, or just send the pull request. Some places to start:

- **Try it and tell us what breaks.** Browsers, phones, graphics cards. Screenshots of things that look wrong are valuable.
- **Test rooms.** A second room made with the tools in `src/scene` (a kitchen, a workshop, a bedroom) widens what every change is tested against.
- **Scans.** If you have a Gaussian-splat scan of a room that you are willing to share under a free licence, open an issue.
- **Rendering.** Faster shadows, better splat filtering, support for weaker phones.
- **Physics and hands.** How carrying feels: turning things, two-handed moves, snapping a lamp upright, sound on impact.
- **Light transport.** Better patch layout, fewer rays for the same accuracy, glossy surfaces.
- **Waking a scan.** `npm run wake` prints a score, so every idea can be measured. Open problems with numbers attached: the smallest hidden lamp comes out at half its strength; walls come out slightly mottled; nothing yet handles highlights that a camera clipped, noisy surfel positions, or holes. [docs/how-it-works.md](docs/how-it-works.md#how-close-it-gets) has the details.
- **Objects from surfels.** Grouping the surfels of a scan into things that move together is the next large piece, and it is open how best to do it.
- **Headsets.** If you own one, WebXR testing will need you.
- **Docs.** If something in the docs did not make sense, the fix is welcome, and so is the question.

Issues labelled `good first issue` are small and self-contained.

## How changes are made

- Keep a pull request to one subject. Small ones are reviewed quickly.
- Add or update a test when you change behaviour that can be tested without a GPU. Rendering changes should come with before and after screenshots (`node scripts/shot.ts` takes them).
- Say in the description what you changed and how you checked it.
- New dependencies need a licence that fits an MIT project, and a reason. The renderer and the light transport have none, on purpose. Anything that ends up in the browser bundle is listed in `THIRD_PARTY_NOTICES.md`.

## Code style

TypeScript, formatted and linted by [Biome](https://biomejs.dev) (`npm run format`). Beyond what the tools check:

- Imports carry the `.ts` extension, so that Node runs the sources directly with no build step.
- No enums, namespaces or constructor parameter properties (`erasableSyntaxOnly`): the code must stay valid when types are simply erased.
- Units are metres, kilograms, seconds; +Y is up; the coordinate system is right-handed. Colours are linear RGB.
- Comments say why. When code implements a formula, the comment gives the formula.
- Inner loops over surfels avoid allocation. Clarity wins everywhere else.

## Conduct

Be kind and assume good faith. The [code of conduct](CODE_OF_CONDUCT.md) applies everywhere in the project.

## Licence of contributions

Roomwake is under the [MIT licence](LICENSE). By contributing you agree that your contribution is licensed under the same terms.
