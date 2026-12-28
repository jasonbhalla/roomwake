# Changelog

Notable changes to Roomwake. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions will follow [Semantic Versioning](https://semver.org/) from the first release.

## Unreleased

### Changed

- Surfel disks are cut off where their surface ends, in the picture and in the shadow maps (`src/light/rims.ts`, `Renderer.setRims`). Edges of tables, frames and shades are straight where they were ragged, and openings let through the light they should: light straight from the bulbs onto the walls, ceiling and floor of the draft test room is now within 2% of the captured light, where 8 to 21% was missing. The rim is found from the convex outline of each surfel's neighbours, to within a fifth of a disk radius (the estimate it replaces was about half a radius out), with two cuts at corners and on narrow strips. It runs in a worker after the room is on screen.
- Fixed the wake's gathering of light from bright surfaces. A ray aimed at a part of a bright disk that is cut off at a rim was still sent, and counted as if aimed at whatever it met, which could add thousands of times too much light next to something bright. And rays aimed at bright surfaces now share their weight with the rays spread over the hemisphere (the balance heuristic), so that no single ray can dominate right next to a bright surface. On the draft test room 70% of lit surfels now come out within 10% of their true colour (65% before), and every surfel marked as glowing truly glows (97% before).
- Patches left as slivers where the grid cuts a corner off a surface join their neighbour (`least` in `buildPatches`): the draft test room has 4,619 patches where it had 6,346, and its light is ready in about 2 seconds after loading.
- Waking a room no longer changes how it looks. The live bounced light is matched to the light of the capture, patch by patch (`src/light/calibrate.ts`), so with nothing moved the woken room settles at the scan's own light: on the draft test room the picture now differs from the scan by 4 of 255 per colour channel on average, where it differed by 20 and was a quarter darker. Room files gain an optional array for it, `bulbShare`: how much of each surfel's captured light came straight from bulbs. `npm run room` and `npm run wake` both write it.
- Light between neighbouring patches is found with rays (256 per patch) where it was a formula between patch centres, which lost light wherever two surfaces meet; patches a few sizes apart use four surfels each. A patch's light from the bulbs is the mean over sixteen of its own surfels, where it was four points on a disk that could lie inside a neighbouring thing.
- Surfaces that something lies on, or that are inside something solid (the floor under a rug or a chest), are found by one rule (`src/light/cover.ts`) and neither receive nor send light until they are uncovered. Each remembers what lay on it, and gets its light as soon as that thing is moved; it used to stay dark until everything had come to rest.
- Surfel areas hold where finely and coarsely sampled parts of a surface meet, and no longer count a rug and the floor a centimetre under it as one surface.
- The test room's light is now a converged solution: bounces are followed until the light is absorbed (they were cut off after four to six), glowing surfaces are summed exactly piece by piece, and bounced light is averaged only within one surface and only as far as it stays even. Rooms come out brighter, and thin things lying on others (the rug) are no longer darkened by the hidden surface under them. Two new tests hold the simulation to exact answers: a glowing box, and a closed room that must absorb exactly what its bulb gives off.
- The test room covers thin and tightly curved things with smaller surfels, down to a quarter of the spacing. A lamp's pole used to be drawn with disks wider than itself, which blocked light that should have passed it. The draft room now has about 380,000 surfels (it had 234,000) and takes about 40 seconds to build.
- Patch areas for the live bounced light are measured from how densely the surfels lie, with a correction at the rims of surfaces, not assumed from their radius.

### Added

- The wake builds a room out of the things it finds (`wakeThings` in `src/wake/things.ts`; `npm run wake` now writes that room). Each thing gets a collision shape of convex pieces made from its surfels, cut where the hull around them fills a hollow (`pieces.ts`); the room gets rectangles over its flat surfaces (`assemble.ts`); pieces of different things that overlap are cut apart (`apart.ts`). Then every thing is let go in the physics engine with all else held still, and what does not stay put gets a heavy foot or is fastened to what it touches (`rest.ts`, `fasten.ts`). On the draft test room the woken room has 92 things that can be picked up; when all are let go at once none falls over or is thrown, 36 stay within 2 cm, and the rest shift by up to 9 cm. `stir` measures that; `npm run wake` prints it. See "Shapes to collide with" and "What was at rest stays at rest" in `docs/how-it-works.md`.
- `Physics.fix` holds an object where it is, as if it were part of the room, and lets it go again. Objects that do not move may have hulls, which become static bodies.
- Surfels no camera saw get their thing by better rules: a label passes along a surface, then around an outward edge with one solid behind it, and only then to what lies behind; scraps of a few surfels pass nothing on at first. With those surfels counted, 60 of the test room's 136 objects come out whole (53 before).

- The wake finds the things in a scan: which surfels move together (`segment` in `src/wake/segment.ts`). It sets aside what no camera can have seen, sorts every pair of neighbouring surfels into one surface, an outward edge, an inward edge and so on, groups the surfels into parts, and joins the parts that cannot be two things by five rules, one of which is gravity: what would have fallen is fastened to something. `npm run wake` prints how many of the true objects came out whole (`scoreThings`): 66 of 136 on the draft test room. See "The things in it" in `docs/how-it-works.md`.

- Waking a scan, first stage (`src/wake`, `npm run wake`): from surfel positions and captured colours alone, the light that was arriving at every surfel during capture, the lamps the scan does not show, the surfaces that glow, and the surface colours with the light taken out. The result is a room file whose lights can be switched and dimmed in the demo, and a score against the true answers of the test room.
- Pictures and a clip in the README, and the scripts that make them from the running demo: `scripts/media.ts` (stills) and `scripts/clip.ts` (an animated GIF, stepped frame by frame so that it comes out the same on any machine).
- `toScan`, which strips a room down to what a scan holds, and `scoreWake`, which compares a woken room with the truth.
- `node scripts/light.ts`, which measures how close the live light is to the captured light without a GPU (`src/light/reference.ts` redoes the patch light on the CPU), and `Renderer.readPatchLight()`, which reads it back from the GPU.
- A WebGL2 surface-splatting renderer for rooms made of surfels.
- Live direct light: bulbs with soft shadows from cube shadow maps drawn from the surfels.
- Live bounced light: patches, form factors computed in web workers, and a radiosity solve on the GPU each frame.
- A blend between the scan as captured and the room lit live.
- The `.rwk` room file format.
- A test room ("study") built procedurally and lit by a ray-traced light simulation, with `npm run room`.
- Physics for every object of a room (Jolt Physics): compound shapes of convex hulls and spheres, a density per part, bodies asleep until touched.
- Hands: pick with a ray, carry, lift, turn, throw; lamps switch with a click. Mouse and touch.
- `LiveRoom`, which ties renderer, physics, light transport and camera together, and `Controls` for pointer input.
- Light follows moved objects: shadows in the same frame, bounced light recomputed for the moved object while it moves and for the whole room when it rests.
- The test room is settled under gravity before it is captured.
- Optional `friction`, `restitution`, `hullDensity` and `spheres` on objects in room files.
- `npm run room` builds the quick draft room by default; `--quality good` and `final` are finer.
- The demo page with a light panel, a headless screenshot script, tests and continuous integration.
