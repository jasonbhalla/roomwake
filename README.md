# Roomwake

**Wake up your room.** Film your room and get a 3D scan where everything works: carry the lamp and the light and shadows follow, knock the mug off the desk, move the sofa.

> **Status: early.** The light already works, on a built-in test room. Picking things up, real scans and headsets are next. This page says plainly what runs today and what does not.

## The idea

A 3D scan of a room today is a frozen picture. The light that was in the room when you filmed it is baked into every surface, and the whole room is one fused shell: you cannot pick up the mug, and if you could, its shadow would stay on the desk.

Roomwake turns a scan into a room that behaves like one:

- **Light that moves.** Lamps in the scan become real lights. Carry one across the room and the light and shadows follow; switch it off and the room goes dark.
- **Things that move.** Furniture and objects become separate things with weight. Push them, stack them, knock them over.
- **Runs where you are.** In a browser tab on any computer or phone, and on AR/VR headsets through WebXR.
- **Scriptable.** A programming interface and a command-line tool, so that programs and coding agents can load a room, move things and lights, and build on it.

## What works today

- **A renderer for scanned rooms**, written for this project in WebGL2 with no engine underneath. A room is a cloud of surfels (small oriented disks, the same kind of data a Gaussian-splat scan holds) and is drawn by surface splatting.
- **Lamps are live lights.** Every bulb casts soft shadows, redrawn each frame from the surfels themselves.
- **Bounced light is live too.** The glow a lamp throws on the ceiling, the colour a rug reflects onto a wall: Roomwake works out once how light travels between all parts of the room, then re-solves the bounces on the GPU every frame.
- **A switch between the scan and the woken room**: the colours as captured, or the same room lit live.
- **A test room with known answers.** `npm run room` models a furnished study, covers it in surfels and lights it with a path tracer. It stands in for a scan, with the advantage that the true surface colours, objects and lamps are known, so every step can be checked against them.

## What does not work yet

- **Moving things by hand.** Physics and grabbing are being built now.
- **Waking a scan by itself.** The test room's file still carries its true surface colours, objects and lamps from the generator. Recovering them from the captured colours alone is the centre of the project and is not built yet.
- **Real scans**, **headsets**, and the **programming interface**.

## Try it

You need [Node.js](https://nodejs.org) 22.18 or newer and a browser with WebGL2.

```bash
git clone https://github.com/jasonbhalla/roomwake.git
cd roomwake
npm install
npm run room   # builds the test room, about 15 seconds
npm run dev    # then open http://localhost:4100/?wake=1
```

Drag to look around, scroll to zoom. `?wake=0` shows the room as captured, `?wake=1` the room lit live.

## How it works

[docs/how-it-works.md](docs/how-it-works.md) explains the renderer, the shadows, the bounced light and the test room, with the formulas. [docs/room-format.md](docs/room-format.md) describes the `.rwk` room file.

## Roadmap

1. **Hands on the test room**: carry a lamp, watch light and shadows follow, knock things over. _(light done; physics and grabbing in progress)_
2. **Wake a scan by itself**: recover surface colours, lamps, objects and collision shapes from captured colours alone, and measure the result against the test room's known answers.
3. **Real scans**: import Gaussian-splat scans of real rooms.
4. **Headsets**: WebXR, with your hands.
5. **For programs and agents**: a JavaScript API, a command-line tool and an MCP server.
6. **From phone video to a working room.**

## Contributing

Contributions are welcome from the start: code, ideas, test scans, bug reports, and pointers to related work. The project is young, which means the interesting decisions are still open. [CONTRIBUTING.md](CONTRIBUTING.md) gets you building in a few minutes and lists where help is wanted.

## License

[MIT](LICENSE)
