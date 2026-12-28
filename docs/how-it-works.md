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

**Where surfaces end.** A disk is wider than the piece of surface it stands for, so at the edge of a table or the lip of a lampshade it hangs over by up to its radius. That makes edges ragged, and it narrows every opening that light passes through. The overhang is cut off ([`src/light/rims.ts`](../src/light/rims.ts)). For each surfel, take its neighbours on the same surface, laid out in its plane, and the smallest convex outline around them. In the middle of a surface the outline lies far out on every side; at a rim one side of it runs past the surfel, along the outermost row of surfels, and no surface was seen beyond that line. The disk is cut there, a fifth of the surfel spacing further out. Of the sides that pass through a disk, the one or two that together cut off the most are kept, which at a corner are the two edges. Measured on a flat plate with known edges, the cut lands 0.07 radii past the true edge on average, between 0.17 radii short and 0.2 past. It takes about two seconds for 400,000 surfels, in a worker after the room is on screen, and each surfel carries its cuts to the GPU as eight bytes. Surfaces that something lies on are cut where their cover ends, so that the dark patch of wall behind a picture does not show around the frame.

## Light straight from the lamps

A lamp's bulb is a small sphere. At a surface point at distance `d`, with `θ` the angle between the surface normal and the direction to the bulb,

    E_direct = I · cos θ / d² · V

where `I` is the bulb's radiant intensity and `V` is the fraction of the bulb that the point can see.

`V` comes from **shadow maps**. For each bulb the room is drawn six times from the bulb's position, once per face of a cube, storing depth. All faces of all bulbs live in one depth texture. The shadow maps are drawn from the same surfels as the picture, cut off at the rims of their surfaces in the same way, so anything that is in the scan casts a shadow, an opening lets through the light it should, and when an object or a lamp moves the shadows follow with no extra data.

Soft edges use the bulb's size (**percentage-closer soft shadows**): a first set of samples around the point's position in the shadow map estimates how far in front the blockers are; the farther the blocker is from the surface relative to the bulb, the wider the area a second set of samples averages over. A shadow is sharp where the object touches the floor and soft far from it.

## Light that bounces

Most of the light in a lamp-lit room has bounced at least once. The ceiling glows above a lamp, and that glow lights the rest of the room. Roomwake recomputes this every frame with **radiosity**.

**Patches.** Surfels are grouped into patches, roughly 30 cm across, each a piece of one object facing one way ([`src/light/patches.ts`](../src/light/patches.ts)). Light is exchanged between patches, and each surfel takes its bounced light from the three nearest patches of its own object.

**Form factors.** `F(i, j)` says how much of the light that patch `j` sends out arrives at patch `i`. How it is found depends on how far apart the two patches are, measured against their sizes ([`src/light/transport.ts`](../src/light/transport.ts)):

- _Far apart_, which is most pairs: between the two centres,

      F(i, j) = A_j · cos θ_i · cos θ_j / (π r² + A_j) · V(i, j)

  where `r` is the distance between the centres, the angles are measured from each patch's normal to the line joining them, `A_j` is the sender's area and `V` is 1 if the centres can see each other, 0 if something is in the way. Visibility is one ray through a bounding-volume hierarchy of the room's surfels.
- _A few sizes apart_: the same formula between four surfels of each patch, with a ray for every pair, so that a sender that is half hidden gives about half.
- _Neighbours_, and a patch with itself where its surface curves: the formula fails here (two patches that meet in a corner are closer than they are wide), so there is none. 256 rays leave surfels of the receiving patch, spread as a matte surface receives light, and the share of them that lands on patch `j` first is `F(i, j)`. Each patch always casts the same rays, so light does not flicker when a row is computed again.

A patch's area is the sum of the areas its surfels stand for, and those come from how densely the surfels lie on their surface, not from their radii, since disks overlap by amounts that vary ([`src/light/area.ts`](../src/light/area.ts)). The whole matrix is computed in web workers when the room loads.

In a closed room the factors of each row sum to 1: all the light a patch could receive comes from somewhere. The tests check this, with the formula alone and with the rays, and check two squares that meet at a right angle against the exact answer (0.2).

**Covered surfaces.** The floor under a rug and the wall behind a picture hold surfels too, and they must stay out of the light until the rug or the picture is moved. A point of a surface counts as covered when something lies within a few centimetres in front of it, or when it is inside something solid: looking out from it, straight ahead and to four sides, the first thing met is each time the back of a surface ([`src/light/cover.ts`](../src/light/cover.ts)). One back is not enough, or the floor under a table whose underside the scan never saw would count as buried. Covered surfels get patches of their own, which receive and send nothing; they are looked at again whenever something moves, so the floor lights up when the rug is pulled away.

**Solving.** With `B_j` the radiosity of patch `j` (the light leaving it, per unit area) and `E_i` the irradiance arriving at patch `i`,

    E_i = E_direct,i + Σ_j F(i, j) · B_j
    B_i = emitted_i + ρ_i · E_i

This runs on the GPU, with patches as texels and the matrix as a texture: one pass computes each patch's direct light from the bulbs, as the mean over up to sixteen of its own surfels looked up in the shadow maps, and a second pass does the sum. Each frame performs one more bounce on top of the previous frame's result, so the solution settles within a few frames after a change and costs the same whether one lamp moved or five.

**When things move.** A lamp that moves or dims changes only `E_direct` and `emitted`: the matrix stays valid, and the bounced light follows at full frame rate. An object that moves changes the matrix: the rows and columns of its own patches are recomputed by the workers while it moves, and the rest of the matrix, where the object may now block or unblock light between other patches, is refreshed when it comes to rest.

**Matching the capture.** All of this is approximate: one value per patch, one ray for most pairs, areas estimated from the surfels. Patch by patch, the live room gathers a little more or less light than the room did when it was captured, and waking a scan should not change how it looks. A room file can say, for every surfel, how much of its captured light came straight from the bulbs (`bulbShare`). From that, each patch knows what it sent out when captured (`B_captured`) and what it gathered from other surfaces (`G_captured`). With the form factors of the room as it was captured,

    gain(i) = G_captured,i / Σ_j F(i, j) · B_captured,j

is what row `i` of the matrix is off by, and the renderer multiplies what patch `i` gathers by it ([`src/light/calibrate.ts`](../src/light/calibrate.ts)). With nothing moved and every light as it was, the live light then settles exactly at the captured light of every patch. When things move or lights change, `F` and `B` change and the gain stays: it corrects how a patch sums up its surroundings, not what is in them. It is kept between ½ and 2, and covered patches keep a gain of 1.

There is no such correction per surfel, on purpose. It would make the woken room match the scan pixel for pixel, and it would freeze the shadows and glows of the capture into the surfaces, to stay behind as ghosts when the lamp is carried off.

Measured on the draft test room (4,619 patches) with everything where it was captured, by `node scripts/light.ts`, which redoes the patch light on the CPU and compares it with the room file, over all surfaces that can be seen:

| Bounced light, live ÷ captured | Everything | Floor | Ceiling | Walls | Things |
| ------------------------------ | ---------- | ----- | ------- | ----- | ------ |
| Form factors as computed       | 0.88       | 0.87  | 0.91    | 0.90  | 0.84   |
| Matched to the capture         | 0.99       | 0.98  | 1.00    | 0.99  | 0.99   |

The colour a surfel sends out is then off by 7% on average (11% without the gain), which is what one value per 30 cm patch cannot follow. In the browser, from the viewpoint of the README's pictures, the woken room and the scan differ by 3.5 of 255 per colour channel on average, and the woken picture has 98% of the scan's brightness (the same in the finer "good" room; before the matching and the rays it was 76%, and the pictures differed by 20 of 255). A room woken from its captured colours alone by `npm run wake`, whose lamps and whose `bulbShare` are the wake's own findings, differs from its scan by 4.3 of 255.

Light straight from the bulbs, read back from the GPU at the patches (`Renderer.readPatchLight()`), is within 2% of the captured light on the walls, ceiling and floor of the draft room, and within 4% on its things; in the good room the floor gets 8% too little and the rest is within 3%. Before disks were cut off at rims, the walls, ceiling and floor got 8 to 21% too little: the disks at the lip of a lampshade hung over its opening and narrowed the cone of light that leaves it.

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

The simulation is independent of the live renderer: different code, a different method (rays against triangles, not patches and shadow maps), run on the CPU. Where the live picture at `wake = 1` matches the simulated capture at `wake = 0`, two unrelated computations agree. How closely they do is measured under "Matching the capture" above.

The room file also keeps the true albedo, objects, collision shapes and lamps. The demo uses those directly; `npm run wake` ignores them and works them out again (see below).

One way the test room is kinder than a scan: it has surfels everywhere, also under the sofa and on the back of the bookcase, where a camera never looks. Move the sofa in a real scan and there is a hole in the floor. Filling what was never seen is part of waking a scan.

## Waking a scan

A scan holds where the surfaces are and what colour each had when it was captured. Waking it means recovering what a room is made of: the surface colours without the light, the lamps, and the separate things. Two stages are built ([`src/wake`](../src/wake), `npm run wake`): the light, and the things, which are found, given shapes and tested at rest. The first stage is the light. Its input is a room stripped down to what a scan holds (`toScan`): surfel positions, normals, sizes and captured colours, in one piece.

### The light at capture

For a matte surface, the captured colour is the radiance `L` it sends out, the same in every direction. So the scan has already measured what every surface sent into the room, and the irradiance at a surfel is an integral over what it sees:

```
S(i) = ∫ L(what i sees in direction ω) · cos θ dω
```

Every bounce is in it, because the light a wall bounced onto the floor is in the wall's captured colour, and no surface colour needs to be known to compute it. This is the diffuse case of inverse global illumination (Yu, Debevec, Malik and Hawkins, [SIGGRAPH 1999](https://www.pauldebevec.com/Research/IGI/)), which recovered reflectance from calibrated photographs, a geometric model of the scene and known direct light.

Here there is no model: the surfels are the only geometry, and the integral is taken by casting rays against their disks ([`gather.ts`](../src/wake/gather.ts)). Three things make that work:

- **Disks are wider than the surface they stand for.** A ray that starts on a table near its edge meets the back of the disks of the table's side. Rays therefore pass through backs: a solid thing that really is in the way shows a front first. And disks that hang over the rim of their surface are cut off along the rim, as they are for drawing ([`surfelRims`](../src/light/rims.ts)).
- **Small bright surfaces are aimed at.** Most rays are spread over the hemisphere and bring back the colour of what they meet. A lampshade seen from across the room would be met by one ray in a thousand, so surfels far brighter than the average are sampled on purpose: one is picked in proportion to its power, then a point on its disk, and a ray is sent that way. The ray counts with the weight `L · cos θ / p`, where `p` is how likely its direction was. `p` is summed over every bright disk the ray passes through, so overlapping disks and surfaces that lie in layers are counted once, and the area a surfel stands for never has to be estimated.
- **The two kinds of ray share what both can reach.** Aiming alone fails right next to a bright surface, such as inside a lampshade or behind a glowing panel: the few rays aimed at the nearest disks weigh thousands of times more than the others, and the sum is noise. So a ray of either kind that meets a bright surfel is weighted by the density of both kinds together (the balance heuristic of multiple importance sampling: Veach and Guibas, [SIGGRAPH 1995](https://dl.acm.org/doi/10.1145/218380.218498)), which leaves the sum right and bounds what one ray can add.
- **The result is averaged only as far as the light stays even**: over neighbouring surfels within a fifth of the distance to what the surfel sees.

### Lamps the scan does not show

A bulb inside a shade is not in the scan, and the light it throws on the floor has no source there. Such lamps are found in three steps ([`lamps.ts`](../src/wake/lamps.ts)):

1. **Where.** A bulb sits inside what it lights most strongly. Clusters of very bright surfels that wrap around their own centre are shades, and the centre is where a bulb would be.
2. **How strong.** With `G_k(i)` the light a lamp of unit intensity throws on surfel `i`, the light at capture was `E = S + Σ x_k · G_k`, and `π / ρ = S / L + Σ x_k · G_k / L` is linear in the unknown intensities `x`. Two pieces of the same stretch of surface mostly have the same colour `ρ`, so each such pair gives one linear equation. The surfaces are cut into tiles of 25 cm, neighbouring tiles and random tiles of the same stretch are paired, and the equations are solved for `x ≥ 0` with a loss that stops the many pairs that do not share a colour (a rug and its border) from counting.
3. **Whether.** No surface reflects more light than it receives. The inside of a real lamp's shade is so bright that, without the bulb, it would have to; the pool of light under another lamp is not. This gives every lamp a least intensity, and a candidate whose own cluster does not need it is dropped.

### Surface colour, and what glows

With the light known, the surface colour is one division: `ρ = π · L / E`. A surfel that sends out more than 1.3 times what it receives, and is brighter than the room on average, glows; clusters of such surfels become lights with a switch (those around a found lamp share the lamp's switch), unless they give less than a thousandth of the room's light. A surface that glows shows nothing of its own colour, so it gets a neutral one, and what it sends out beyond that is its glow.

Surfels that got next to no light (the floor under a rug, the back of a book against the wall) say nothing about their colour. They are given the colour of the nearest surfels facing the same way.

### How close it gets

`npm run wake` wakes the test room from its captured colours alone and scores the result against the true answers in the file. On the draft test room (380,000 surfels, about 30 seconds on a 12-core desktop):

|                                        | Woken | Captured colour, scaled as well as one number can |
| -------------------------------------- | ----- | ------------------------------------------------- |
| Surface colour, mean error (of 0 to 1) | 0.041 | 0.178                                             |
| Surface colour, median relative error  | 5%    | 52%                                               |
| Surfels within 10% of the true colour  | 70%   | 7%                                                |
| Surfels within 20%                     | 84%   | 22%                                               |

These are the 55% of surfels that had light on them. The filled-in rest is a guess (median error 67%).

| Hidden bulb | Found      | Intensity found, of the true |
| ----------- | ---------- | ---------------------------- |
| Floor lamp  | 1.1 cm off | 93%                          |
| Table lamp  | 0.8 cm off | 96%                          |
| Desk lamp   | 0.1 cm off | 50%                          |

No lamp is found where there is none. Of the surfels that truly glow, 99% are found, and all of those marked do; the two lights that are not hidden bulbs (the window and the laptop screen) each come out as one light, and nothing else does.

The gathered light itself, with the true bulbs added, is within 2% of the true light on the floor around the floor lamp, ring by ring out to 2.4 m. It is worst in cracks and corners, where the disks are a poor stand-in for the surface.

What this does not show:

- **The small lamp is half as strong as it should be.** The desk lamp lights the desk mostly by way of its shade, which the scan shows, so the bulb's own share is small and the equations above barely feel it; what is left is the least intensity its shade needs.
- **The test room is an ideal scan.** Every surface is there, every colour is the exact radiance however bright, and every surfel lies exactly on its surface. A real scan has holes, noise, and highlights the camera clipped. None of that has been tried yet.
- **Matte surfaces only.** A glossy table that mirrors the window breaks the first equation of this section.
- **A lamp is found by its bright shade** and taken to be a small sphere that shines evenly. A bulb in a dark metal hood has no bright cluster around it.
- **Walls come out slightly mottled**, because the light from bright surfaces is noisy per surfel.

Among recent methods that recover materials and lights of indoor scenes, Factorized Inverse Path Tracing (Wu et al., [ICCV 2023](https://openaccess.thecvf.com/content/ICCV2023/html/Wu_Factorized_Inverse_Path_Tracing_for_Efficient_and_Accurate_Material-Lighting_Estimation_ICCV_2023_paper.html)) estimates them from photographs and a mesh with a path tracer and a factored form of light transport, and handles glossy materials. What is built here is narrower, matte surfaces only, and works on the surfels of the scan directly, with a division where those methods optimise.

### The things in it

The second stage finds which surfels move together ([`segment`](../src/wake/segment.ts)). It uses the positions and normals of the surfels and the surface colours of the first stage, and no learned model. It is built and measured, but its result is not yet used: see "Still to build".

**What a camera saw.** The test room has surfels on every surface, also where no camera could have looked: under the sofa, on the underside of every book. Those are set aside first ([`hidden.ts`](../src/wake/hidden.ts)): a surfel that lies face on face with another surface, or from which no line of sight runs free for 0.75 m, and the rest is judged as a real scan would be.

**Pairs.** Every two neighbouring surfels are compared ([`parts.ts`](../src/wake/parts.ts)). They are one smooth surface of one colour; one smooth surface of two colours; an outward edge, as between two faces of a box; an inward edge, as between a box and the floor it stands on; face on face; back to back, as the two sides of a sheet; a small step; or merely near each other. Solid things are mostly convex and meet their neighbours in creases that are not, which is the observation behind locally convex connected patches (Stein et al., "Object Partitioning using Local Convexity", CVPR 2014). The two surfels alone do not tell an outward edge from an inward one: the floor under a table leg and the lowest surfel of the leg look like the bottom edge of a box. What tells them apart is where each surface goes from there, so the test is made with the piece of surface around each surfel.

**Parts.** Surfels of one smooth surface of one colour form a face. Two faces are joined into a part when more of the pairs between them are outward edges than inward ones. The vote matters: joining on single pairs lets one misjudged pair in a hundred thousand make one thing of a desk and the laptop on it.

**Things.** Parts are cut too fine: a table is a top and four legs, a rug a field and its dots, a lamp a foot, a pole and a shade. Five rules, each of which says why two parts cannot be two things, put them together ([`objects.ts`](../src/wake/objects.ts)):

- _Paint._ Two parts that meet only within one smooth surface, with no crease or step between them anywhere, are a pattern.
- _Sheets._ A part that lies back to back with another is the other side of a thin sheet.
- _Crumbs._ A part too small to pick up belongs to what it touches most.
- _Pillars._ A part that carries another at its very top, on a top that does not show, and is slender, much smaller than its load or of the same colour, is a leg.
- _Gravity._ The room was at rest when it was scanned. A part that nothing holds up, or whose middle is not over what holds it up, would have fallen, so it is fastened to what it touches most: a picture to its wall, a shade to its lamp, a shelf to the sides of its bookcase.

What holds a thing up is mostly out of sight: no camera sees the underside of a book or the shelf under it. So a thing is taken to rest wherever it could: where it was seen to touch a surface that faces up; where its side stands straight over the side of something whose top does not show; and anywhere under it where, going straight down, the first surface met is not one that faces up (which would mean air). Reasoning about support and stability to segment indoor scenes goes back to Silberman et al., "Indoor Segmentation and Support Inference from RGBD Images" (ECCV 2012) and Jia et al., "3D-Based Reasoning with Blocks, Support, and Stability" (CVPR 2013).

Whatever is larger than 2.5 m, or fastened to something that is, is the room itself. The surfels that were set aside are then given to the thing whose surface they continue.

On the draft test room this takes about 30 seconds on one core, most of it the lines of sight. `npm run wake` prints the score against the true objects, counting an object as whole when one thing overlaps it by 75% or more (area in both over area in either), on the surface a camera can have seen:

|                                    | Came out whole |
| ---------------------------------- | -------------- |
| Furniture, lamps and single things | 19 of 22       |
| Books                              | 47 of 90       |
| Blocks of the tower                | 0 of 24        |
| All movable objects                | 66 of 136      |

Whole are the sofa, the desk, both tables, the floor lamp and the desk lamp, the laptop, mug, pencil cup, vase, globe, plate, the three fruits, the magazine, the ball and both pillows. Of the surface that does not move, 82% comes out as the room; the rest is the bookcase, the rug and the window, which come out as things of their own. With the surfels no camera saw counted too, 60 of the 136 are whole.

What this does not do:

- **Things of one colour that lie flush are one thing.** The tower of blocks comes out as a single thing: the rounded edges between the blocks are 3 mm, the surfels on their faces 14 mm apart, and the colours of the few surfels on those edges run into each other. Books of one colour or one height standing side by side come out as one book.
- **The chair comes out in three pieces**, the table lamp in two (its stem stands on its base the way a vase stands on a table) and the plant in three. The test at rest, below, puts the plant together again.
- **A window set into a wall comes out as a thing**: seen from the room it sits in its opening as a book sits on a shelf. The test at rest gives it back to the room.
- **The surfels no camera saw are attached by simpler rules** than the rest: along the surface they continue, then around an outward edge, then to what lies behind them. Some end up with the wrong thing, which is why fewer objects are whole when they are counted.
- **Ideal scan**, as above: exact positions and normals. Noise has not been tried.

### Shapes to collide with

A physics engine wants solids, and wants them convex. A thing found in a scan is a set of surfels: its surface, as far as a camera saw it. [`assemble`](../src/wake/assemble.ts) builds the room that holds the things: each gets its surfels in one run, a frame of its own, a shape, a weight, and the lamps that are part of it.

**Convex pieces from surfels** ([`pieces.ts`](../src/wake/pieces.ts)). The smallest convex solid around a thing (its convex hull) is right for a book and wrong for a sofa, whose hull fills the place where one sits. The surfels say where a hull is wrong. In front of a surfel there is air: that is how the camera saw it. So a surfel that lies deep inside the hull with air in front of it is the floor of a hollow that the hull has filled.

1. Start from the parts of the thing, which end at inward edges and are mostly convex already.
2. For every surfel of a piece, measure how deep the hull fills the air in front of it. Where that is more than 3 cm, cut the piece along the plane of the deepest surfel (the seat of the sofa) and take what is still connected on either side as new pieces. The largest piece is cut first.
3. A piece can be all skin: the outside of a bookcase is a top, two sides and a back that look outward, and none of its surfels knows that the hull around them is full of books. Surfels of other things do: one that lies inside the hull with air in front of it shows that the hull is wrong there. Such a piece is taken apart into its faces, and a face that is still wrong is halved until it is not.
4. Put pieces back together wherever the hull around both fills no hollow.

The hull is never built as a mesh. A convex solid is known by how far it reaches in every direction (its support function); here that is taken in 96 directions spread over the sphere and along the piece's own faces. The points that reach furthest are the corners given to the physics engine, with the points where a surfel's disk meets the rim of its surface among them, since the centres of the outermost surfels lie inside the rim. A piece that is a ball (found by a least-squares fit) becomes a sphere, so that it rolls. A piece seen from one side only, such as the top of a rug, is given 8 mm of thickness away from the side it was seen from.

Cutting shapes at their hollows until the pieces are nearly convex is approximate convex decomposition (Lien and Amato, [2007](https://doi.org/10.1016/j.comgeo.2006.01.002); Mamou and Ghorbel, [HACD, 2009](https://doi.org/10.1109/ICIP.2009.5414068); Wei et al., [CoACD, 2022](https://doi.org/10.1145/3528223.3530103)). Those methods work on closed meshes. This one works on what a scan has: oriented points, with the hidden sides missing, and other things' surfels as witnesses.

**The room itself** is mostly flat: floor, walls, ceiling, sills. Each flat stretch is laid out on a 5 cm grid in its own plane and covered with as few rectangles as a greedy sweep finds, with their edges pulled in to where the surface ends. Holes in a floor that are closed all round are covered too: what stood there hid the floor from the camera and still needs something under it. What is not flat gets convex pieces that stay where they are. Not every surfel of the room bounds the room: the back of a cupboard that stands against a wall lies on the wall and looks out of the room, with nothing beyond. Such surfels are left out.

**Weights** are a guess from thickness alone: a piece thinner than 6 cm is taken to be solid (600 kg/m³, a board or a book), one thicker than 20 cm mostly air (120 kg/m³, the body of a sofa). On the test room the sofa comes out at about 100 kg, the bookcase at 55 kg and the desk at just under 40 kg.

**Solids at rest do not overlap** ([`apart.ts`](../src/wake/apart.ts)). Each piece is a little wrong: a surfel given to the wrong thing, a rim a few millimetres too far out, a hollow filled. Two pieces that overlap by a few millimetres look harmless, but a physics engine pushes them apart the moment they are woken, and a shelf of books bursts. Two convex solids overlap exactly if there is no direction along which one ends before the other begins. Among straight up and the faces of both, the direction along which they overlap least is where they are taken apart: each is cut back to the plane halfway through the overlap, exactly (the corners beyond the plane are replaced by the points where the plane crosses the lines to them). A ball keeps its shape, and so does the room. Cutting only makes solids smaller, so one pass over all pairs is enough. On the draft test room about 500 pairs of pieces overlap before this step, the deepest by 16 cm.

### What was at rest stays at rest

A scan shows a room at one moment, and at that moment nothing in it was falling. That can be tested ([`rest.ts`](../src/wake/rest.ts)): every thing is let go in turn in the physics engine, with everything else held where it is, and watched for two seconds. A thing that ends up more than 5 cm away, turned more than 20 degrees or still moving was never a thing by itself. Settling is staying: a book that tips a few degrees until it leans on the next one has stayed.

- **A heavy foot first.** A thing that tips over may only be top-heavy because its weight was guessed. So it is tried again with its weight in the pieces it stands on (iron below, a hollow shell above). The desk lamp of the test room stands that way.
- **Fastened otherwise**, to the thing it shares the most neighbouring surfels with, or to the room if it touches nothing. In the test room the window goes back to the room, and the three parts of the plant become one plant.
- **Carrying.** A thing may stand by itself and still not carry what stands on it: the top of the side table, found apart from its foot, balances on the foot until the lamp on it is let go as well. So each thing is also let go together with everything that rests on it (touches it with its underside), and if anything falls, the carrier is fastened to what is under it, or to its load if the load is much the larger (then it was the load's foot).

This is repeated until nothing fails, which takes a few rounds. On the draft test room, in the run these numbers are from: of the 106 things found, 15 do not stay and are fastened to a neighbour (some of them to each other) and 3 get a heavy foot, which leaves 92 things. Finding the things, their shapes and the test at rest take about 70 seconds together.

`npm run wake` then lets go of all of them at once for three seconds, a test the true shapes of the test room pass with nothing moving at all. In the woken room nothing falls over and nothing is thrown, where before the pieces were taken apart the same test threw the books across the room. But only 36 of the 92 things stay within 2 cm and 5 degrees:

- **The bookcase creeps.** It is found as a thing that can be moved, and it stands on its pieces unevenly: one of them ends 4 mm above the floor. Let go, it leans by 0.7 degrees and creeps 5 cm while the books on its shelves settle, and takes them along. Those books are most of the things that do not stay.
- **With the bookcase held still, 12 things move more than 2 cm.** The two pillows sink 7 and 9 cm into the sofa, an orange rolls 20 cm, and the rest shift by 2 to 6 cm.

Open the result (`?room=./rooms/study-woken.rwk`): the floor lamp, found as a thing with a bulb inside it from the captured colours alone, can be picked up and carried, and its light goes with it.

What this does not do:

- **It errs on the side of a room that holds together.** A thing whose shape came out badly is fastened although it is a thing of its own, and can then no longer be picked up by itself: in the test room the pencil cup is fastened to the desk and the globe to the bookcase.
- **It does not mend what it cannot test.** The chair stays in three parts, each of which stands by itself, and the base of the table lamp stays apart from its stem.
- **Things shift when they are first disturbed**, as measured above. Shapes that are a few millimetres out leave a thing standing unevenly or with a gap under it, and it settles the first time something touches it. Closing those gaps, so that the room is at rest on the shapes found, is the next step.
- **Where a thing stood, nothing was seen.** Pick up the lamp and the floor under its foot is dark: no camera saw it, and its colour is a guess. In a real scan there is a hole. Filling such places is not built.
- **Many pieces.** 486 convex pieces for the 106 things found, more than fifty each for the sofa and the bookcase, where a person modelling them would use ten.
- **Weights are guesses**, and so is everything about what a thing is made of.
- **Ideal scan**, as above.

### Still to build

- **A room at rest on the shapes found**: no gaps under things, so that nothing shifts when it is first touched.
- **The sides no camera saw.** Surfaces for the places that come into view when a thing is moved: the floor under it, its own underside, the wall behind it.
- **Real scans**, with their noise and holes.

The test room gives the true answer for each of these, so each can be measured as it is built.
