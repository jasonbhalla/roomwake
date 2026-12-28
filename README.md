# Roomwake

**Wake up your room.** Film your room and get a 3D scan where everything works: carry the lamp and the light and shadows follow, knock the mug off the desk, move the sofa.

![A furnished room seen from above. A floor lamp is picked up and carried across it; the light on the walls, the shadows and the glow on the ceiling move with the lamp.](docs/media/carry.gif)

> **Status: early.** On the built-in test room you can already carry a lamp and watch the light and shadows follow, throw a ball at a tower of blocks, and push the furniture around. Real scans and headsets are next. This page says plainly what runs today and what does not. The room in the pictures is that test room, not a scan of a real one.

## The idea

A 3D scan of a room today is a frozen picture. The light that was in the room when you filmed it is baked into every surface, and the whole room is one fused shell: you cannot pick up the mug, and if you could, its shadow would stay on the desk.

![The same room twice, with the floor lamp carried to the middle. Left, as a scan: the wall where the lamp used to stand is still lit. Right, woken: the light has moved with the lamp.](docs/media/scan-and-woken.jpg)

Roomwake turns a scan into a room that behaves like one:

- **Light that moves.** Lamps in the scan become real lights. Carry one across the room and the light and shadows follow; switch it off and the room goes dark.
- **Things that move.** Furniture and objects become separate things with weight. Push them, stack them, knock them over.
- **Runs where you are.** In a browser tab on any computer or phone, and on AR/VR headsets through WebXR.
- **Scriptable.** A programming interface and a command-line tool, so that programs and coding agents can load a room, move things and lights, and build on it.

## What works today

- **A renderer for scanned rooms**, written for this project in WebGL2 with no engine underneath. A room is a cloud of surfels (small oriented disks, the same kind of data a Gaussian-splat scan holds) and is drawn by surface splatting.
- **Lamps are live lights.** Every bulb casts soft shadows, redrawn each frame from the surfels themselves. Click a lamp to switch it, or dim it from the panel.
- **Bounced light is live too.** The glow a lamp throws on the ceiling, the colour a rug reflects onto a wall: Roomwake works out once how light travels between all parts of the room, then re-solves the bounces on the GPU every frame. The result is matched to the scan's own light, so a room looks the same the moment it wakes (on the test room the two pictures differ by 3.5 of 255 per colour channel on average) and changes only when something is moved or switched.
- **Everything can be picked up.** All 136 things in the test room, from the sofa to the pencils, have weight and a shape. Drag one to carry it, let go while moving to throw it. Carry a lamp and its light, its shadows and its glow on the ceiling go with it.
- **A switch between the scan and the woken room**: the colours as captured, or the same room lit live.
- **Waking a scan, first stage: the light.** `npm run wake` takes a room as a scan holds it (where the surfaces are and what colour each had when captured, nothing else) and works out the light of the capture. It finds the lamps that the scan does not show, such as a bulb inside a shade, tells which surfaces glow, and takes the light out of the colours. On the test room it finds all three hidden bulbs within about a centimetre and gets the surface colours within 6% (median, on the surfaces that had light on them). Open the result in the demo and switch off lamps that were found from the captured colours alone. [The numbers, and where it falls short](docs/how-it-works.md#how-close-it-gets).

  ![Left: the room as captured. Right: the same room after waking it from the captured colours alone, with two of the lamps that were found switched off; it is lit by the window, the desk lamp and the laptop screen.](docs/media/lamps-found.jpg)

- **Waking a scan, second stage: the things.** The same command then finds which surfels move together, with no learned model, builds a collision shape for each thing out of convex pieces, and tests the result against one fact about every scan: the room was at rest. Each thing is let go in the physics engine; one that falls was not a thing by itself and is fastened to what it touches. From the test room's scan alone, 66 of its 136 movable objects come out whole, among them all the furniture but the chair and half the books, and when everything in the woken room is let go at once, nothing falls over and nothing is thrown. Open it and carry the floor lamp: a lamp that was found, with a bulb that was found, in a room whose floor and walls were found. [How, the numbers, and what fails](docs/how-it-works.md#the-things-in-it).

- **A test room with known answers.** `npm run room` models a furnished study, lets it settle under gravity, covers it in surfels and simulates the light in it with ray tracing, following every bounce until it is absorbed. It stands in for a scan, with the advantage that the true surface colours, objects and lamps are known, so every step can be checked against them.

## What does not work yet

- **Waking a scan, the rest.** Half the test room's objects do not come out whole: a tower of blocks is one thing, and books of one colour standing side by side are one book. Some things that are separate get fastened to a neighbour, and things shift by a few centimetres when they are first disturbed (the bookcase creeps 5 cm with its books). Where a thing stood, the floor is dark, because no camera saw it. The demo's main room therefore still takes its objects, collision shapes, colours and lamps from the generator of the test room; the woken one is a second room to open (see "Try it").
- **Real scans.** No importer yet. A real scan also has holes where the camera never looked (under the sofa, behind the bookcase), which the test room does not.
- **Headsets**, and the **programming interface**: there is a page global for scripts (see [AGENTS.md](AGENTS.md)) but no stable API, command-line tool or MCP server yet.

Known limits of what is there: the wake has only been run on test rooms, which are ideal scans (no holes, no noise, no clipped highlights), and it gets the smallest of the three hidden lamps at half its strength; bounced light takes a few seconds to catch up with a thing that has been moved; surfaces are matte only (no mirrors, no gloss); the bounced light needs about 60 MB of GPU memory and has not been tried on phones yet.

## Try it

You need [Node.js](https://nodejs.org) 22.18 or newer and a browser with WebGL2.

```bash
git clone https://github.com/jasonbhalla/roomwake.git
cd roomwake
npm install
npm run room   # builds the test room: about 40 seconds, or `npm run room -- --quality good` for a finer one
npm run dev    # then open http://localhost:4100/
```

To wake the test room from its captured colours alone, and see how close that comes to the truth:

```bash
npm run wake   # about 2 minutes; writes demo/public/rooms/study-woken.rwk and prints the scores
```

Then open `http://localhost:4100/?room=./rooms/study-woken.rwk`. Its lights, its things and their shapes are the ones that were found.

| To               | Mouse                               | Touch                        |
| ---------------- | ----------------------------------- | ---------------------------- |
| Carry a thing    | Drag it                             | Drag it                      |
| Throw it         | Let go while moving                 | Let go while moving          |
| Lift or lower it | Scroll while carrying               | Second finger up or down     |
| Turn it          | `Q` and `E` while carrying          |                              |
| Switch a lamp    | Click it                            | Tap it                       |
| Look around      | Drag the background                 | Drag the background          |
| Zoom, pan        | Scroll; drag with the second button | Pinch; drag with two fingers |

**Scan** shows the room as captured, with the light baked in, the way scans are today: move the lamp there and its light stays behind. **Woken** shows the same room lit live.

## How it works

[docs/how-it-works.md](docs/how-it-works.md) explains the renderer, the shadows, the bounced light, the test room and waking a scan, with the formulas and the measurements. [docs/room-format.md](docs/room-format.md) describes the `.rwk` room file.

## Roadmap

1. **Hands on the test room**: carry a lamp, watch light and shadows follow, knock things over. _(done)_
2. **Wake a scan by itself**: recover surface colours, lamps, objects and collision shapes from captured colours alone, and measure the result against the test room's known answers. _(Built end to end: the light, the things, their shapes. Next: more of the objects whole, and the surfaces no camera saw.)_
3. **Real scans**: import Gaussian-splat scans of real rooms.
4. **Headsets**: WebXR, with your hands.
5. **For programs and agents**: a JavaScript API, a command-line tool and an MCP server.
6. **From phone video to a working room.**

## Contributing

Contributions are welcome from the start: code, ideas, test scans, bug reports, and pointers to related work. The project is young, which means the interesting decisions are still open. [CONTRIBUTING.md](CONTRIBUTING.md) gets you building in a few minutes and lists where help is wanted.

## Built on

The renderer, the light transport, the reference light simulation, the wake pipeline and the room format are written for this project. The rigid-body simulation is [Jolt Physics](https://github.com/jrouwe/JoltPhysics) by Jorrit Rouwe, through its [WebAssembly build](https://github.com/jrouwe/JoltPhysics.js). [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) has the licences of what is bundled.

## License

[MIT](LICENSE)
