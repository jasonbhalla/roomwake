# How Roomwake works

This page explains what is built today, with the formulas. Sections marked _planned_ describe the design of parts that do not exist yet.

## A room is a cloud of surfels

A **surfel** is a small disk lying on a surface: a position, a normal, a radius and a colour. A Gaussian-splat scan of a room is the same kind of data, with flattened ellipsoids in place of disks, which is why surfels are the working representation here.

A _scan_ knows one colour per surfel: the light that left that spot of the surface towards the camera while the room was being filmed. For a matte surface this is

    L = ρ · E / π

where `ρ` is the surface's own colour (its **albedo**, the fraction of light it reflects) and `E` is the **irradiance**, the light arriving at the spot. The scan stores the product. The lamp and the paint are fused.

A _woken room_ stores them apart. Each surfel also has its albedo, the object it belongs to, and whether it glows; the room lists its objects (with collision shapes) and its lamps (with bulb positions). Once the paint and the light are apart, the light can change. The data model is in [`src/scan/room.ts`](../src/scan/room.ts), the file format in [room-format.md](room-format.md).

## Drawing surfels

The renderer ([`src/render`](../src/render)) is written directly on WebGL2. It draws every surfel as a small quad facing along its normal and blends overlapping surfels smoothly (**surface splatting**), in three passes:

1. **Visibility.** All surfels are drawn into the depth buffer only, each pushed away from the camera by about half its radius. This records, per pixel, how far the nearest surface is, plus a tolerance. The tolerance is a trade: with too little, neighbouring surfels of one curved surface stop blending and show seams; with too much, a surface lying just behind shows through, such as the floor through a rug.
2. **Accumulation.** All surfels are drawn again with additive blending and no depth writes. A surfel fragment passes the depth test only if it lies within the tolerance of the nearest surface, so surfaces behind are rejected. Each fragment adds its attributes (albedo, normal, position, light) multiplied by a Gaussian weight that falls off from the disk's centre, and adds the weight itself.
3. **Resolve and light.** A full-screen pass divides the sums by the summed weight, giving a smooth surface with one albedo, normal and position per pixel, and lights it.

Because the result of pass 2 is a set of per-pixel surface attributes (a G-buffer) and not final colours, the lights are evaluated once per pixel, not once per surfel. Surfels are stored in chunks with a bounding box each, and chunks outside the view are skipped.

## Light straight from the lamps

A lamp's bulb is a small sphere. At a surface point at distance `d`, with `θ` the angle between the surface normal and the direction to the bulb,

    E_direct = I · cos θ / d² · V

where `I` is the bulb's radiant intensity and `V` is the fraction of the bulb that the point can see.

`V` comes from **shadow maps**. For each bulb the room is drawn six times from the bulb's position, once per face of a cube, storing depth. All faces of all bulbs live in one depth texture. The shadow maps are drawn from the same surfels as the picture, so anything that is in the scan casts a shadow, and when an object or a lamp moves the shadows follow with no extra data.

Soft edges use the bulb's size (**percentage-closer soft shadows**): a first set of samples around the point's position in the shadow map estimates how far in front the blockers are; the farther the blocker is from the surface relative to the bulb, the wider the area a second set of samples averages over. A shadow is sharp where the object touches the floor and soft far from it.

## Light that bounces

Most of the light in a lamp-lit room has bounced at least once. The ceiling glows above a lamp, and that glow lights the rest of the room. Roomwake recomputes this every frame with **radiosity**.

**Patches.** Surfels are grouped into patches, roughly 30 cm across, each a piece of one object facing one way ([`src/light/patches.ts`](../src/light/patches.ts)). Light is exchanged between patches, and each surfel takes its bounced light from the three nearest patches of its own object.

**Form factors.** For a receiving patch `i` and a sending patch `j`,

    F(i, j) = A_j · cos θ_i · cos θ_j / (π r² + A_j) · V(i, j)

where `r` is the distance between the patch centres, the angles are measured from each patch's normal to the line joining them, `A_j` is the sender's area and `V` is 1 if the centres can see each other, 0 if something is in the way. Visibility is found by casting a ray through a bounding-volume hierarchy of the room's surfels. The whole matrix is computed in web workers when the room loads ([`src/light/transport.ts`](../src/light/transport.ts)).

In a closed room the factors of each row sum to 1: all the light a patch could receive comes from somewhere. The tests check this.

**Solving.** With `B_j` the radiosity of patch `j` (the light leaving it, per unit area) and `E_i` the irradiance arriving at patch `i`,

    E_i = E_direct,i + Σ_j F(i, j) · B_j
    B_i = emitted_i + ρ_i · E_i

This runs on the GPU, with patches as texels and the matrix as a texture: one pass computes each patch's direct light from the bulbs using the shadow maps, and a second pass does the sum. Each frame performs one more bounce on top of the previous frame's result, so the solution settles within a few frames after a change and costs the same whether one lamp moved or five.

**When things move.** A lamp that moves or dims changes only `E_direct` and `emitted`: the matrix stays valid, and the bounced light follows at full frame rate. An object that moves changes the matrix: the rows and columns of its own patches are recomputed by the workers while it moves, and the rest of the matrix, where the object may now block or unblock light between other patches, is refreshed when it comes to rest.

## Things that move

Every object in a woken room is a rigid body ([`src/physics`](../src/physics)). The simulation is [Jolt Physics](https://github.com/jrouwe/JoltPhysics.js) compiled to WebAssembly, the one dependency Roomwake has at run time.

**Shapes.** A room file gives each object a collision shape made of parts: convex hulls, and spheres for the parts that should roll (a ball, an apple). Each part has a density, so a floor lamp with an iron foot and a paper shade has its weight where a real one does and stands as firmly. Hulls with many points are thinned to at most 96 by keeping the points that reach farthest along evenly spread directions, which keeps the outline and drops what lies inside it. The walls, floor and built-in parts of the room are one static triangle mesh.

**At rest until touched.** Bodies start asleep, so a room that has just been loaded is exactly the room that was captured, and costs nothing to simulate until something is disturbed. The simulation runs in fixed steps of 1/120 s, however long a frame takes. Small things use swept collision, so that a thrown pencil does not pass through a table top between two steps.

**Hands.** A held object is not teleported to the pointer. The point where it was grabbed is driven towards the hand by setting the body's velocity, with a speed limit that falls with mass. Three things follow from that one choice: a carried object pushes whatever is in its way and never passes through it; a sofa lags behind the hand and slides where a mug follows at once; and an object let go keeps the velocity it had, which is all that throwing is. The hand moves in a horizontal plane at the height where it took hold, so dragging across the picture slides things across the room and not towards the eye; scrolling raises and lowers that plane.

**Light follows.** After each step, every object that moved hands its new pose to the renderer. Its surfels are placed by that pose in the vertex shader, so moving a thing uploads sixteen numbers and no geometry. The shadow maps are redrawn with the surfels where they now are, which is why shadows follow in the same frame. Bounced light follows as described above: the moved object's own exchange with the room is recomputed while it moves, and the rest once everything has come to rest.

**The test room is at rest when it is captured.** Before the test room is covered in surfels, the simulation is run on it until nothing moves, and the poses it settles into are the ones captured: pillows sink into the sofa, books lean on their neighbours. A test wakes every object of the settled room again and checks that nothing travels further than a few millimetres.

## Scan and woken room, side by side

The renderer has one number, `wake`, from 0 to 1. At 0 every surfel shows the colour it was captured with: the room exactly as scanned, light baked in. At 1 the captured colour is ignored and the surfel shows its albedo under the live lights. In between the two are mixed, which makes the comparison between the scan and the live room a direct one.

## The test room

Checking a system like this against real scans alone is hard, because for a real room nobody knows the true albedo of the sofa. So Roomwake builds its own rooms with known answers ([`src/scene`](../src/scene), [`src/trace`](../src/trace)):

1. A furnished room is modelled from simple shapes with procedural materials.
2. Its surfaces are covered evenly in surfels (Poisson-disk sampling: no two closer than a set spacing). Thin things and tightly curved ones, such as the pole of a lamp or the rounded edge of a cushion, get smaller surfels, down to a quarter of the spacing, so that no disk is much wider than the thing it lies on.
3. A **light simulation** works out the light arriving at every surfel, including all bounces, and stores `ρ · E / π` as the captured colour, exactly what a scan would hold.

The simulation ([`src/trace/irradiance.ts`](../src/trace/irradiance.ts)) traces rays against the modelled triangles on the CPU, in three passes over the surfels:

- **Direct light.** Bulbs are sampled with shadow rays. Glowing surfaces (the window, the screen, the lampshades) are cut into small triangles, and every surfel adds up all of them: one shadow ray decides whether a piece is seen, and a seen piece gives exactly what a triangle of its shape gives (Lambert's formula for a polygon). Surfaces that a bulb lights very strongly, such as the lining of a lampshade, are treated the same way, as lights, after solving how they light each other.
- **A first estimate of the bounced light**, by random walks. A walk does not sample the lights where it lands. It reads the direct light of the nearest surfel, which the first pass already worked out, and goes on until it is absorbed, so no bounce is cut off.
- **A final gathering.** Rays from every surfel read the direct and bounced light of the surfel nearest to where they land. The result is averaged over neighbouring surfels of the same surface, but only as far as the light stays even: a fifth of the distance to what the surfel sees. In the open that is several centimetres; in a corner or under a table it is next to nothing, and those surfels get more rays instead.

What comes out is a converged solution: the light every surfel sends out is the light the other surfels receive from it, as in a real room. Two tests hold it to exact answers: inside a glowing box every surfel must receive `π · L / (1 − ρ)`, and a closed room must absorb exactly the power its bulb gives off.

The simulation is independent of the live renderer: different code, a different method (rays against triangles, not patches and shadow maps), run on the CPU. Where the live picture at `wake = 1` matches the simulated capture at `wake = 0`, two unrelated computations agree. Today the live bounced light comes out weaker than the simulated one: redoing the live patch solve on the CPU and comparing it with the captured light gives 84% of the bounced light over the whole test room (87% on the ceiling and on the movable things, 78% on the floor, 77% on the walls).

The room file also keeps the true albedo, objects, collision shapes and lamps. Today the live room uses those directly.

One way the test room is kinder than a scan: it has surfels everywhere, also under the sofa and on the back of the bookcase, where a camera never looks. Move the sofa in a real scan and there is a hole in the floor. Filling what was never seen is part of waking a scan.

## Waking a scan _(planned)_

The step that is not built yet is recovering the albedo, the lamps and the objects from the captured colours alone. The design:

- **Lamps.** Surfels far brighter than anything a lit matte surface could be are light sources. Clusters of them become emitters.
- **Paint from light.** The same form-factor matrix that carries light forwards can be run on the captured colours. Captured radiance leaving each patch is, by definition, the patch's radiosity `B`; gathering it with the matrix gives the irradiance `E` that was arriving at every surfel during capture; and the albedo is then `ρ = π L / E`. No guess about the surface colours is needed to get the light, because the scan already recorded what every surface sent out.
- **Objects.** Grouping surfels into things that move together, filling the sides the camera never saw, and fitting collision shapes.

The test room gives the true answer for each of these, so each can be measured as it is built.
