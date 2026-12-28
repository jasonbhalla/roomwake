# The room file (`.rwk`)

One binary file holding a room: its surfels, objects, lamps and collision shapes. Version 1. The reader and writer are in [`src/scan/file.ts`](../src/scan/file.ts).

The format is young and may change between commits until the first release. The version number in the header will change when it does.

## Layout

All numbers are little-endian.

| Bytes | Content                                                                                  |
| ----- | ---------------------------------------------------------------------------------------- |
| 0–3   | The ASCII characters `RWK1`                                                              |
| 4–7   | Length of the header in bytes, unsigned 32-bit                                           |
| 8…    | The header: UTF-8 JSON, padded with spaces so that the data starts on an 8-byte boundary |
| …     | The data: arrays, each starting on an 8-byte boundary                                    |

## Header

```jsonc
{
  "format": "roomwake.room",
  "version": 1,
  "name": "study",
  "surfels": 379860, // number of surfels
  "objects": [
    {
      "name": "room", // object 0 is the room itself and never moves
      "dynamic": false,
      "density": 0, // kg/m³
      "position": [0, 0, 0], // pose at capture: metres, +Y up
      "rotation": [0, 0, 0, 1], // quaternion x, y, z, w
      "first": 0, // the object's surfels are [first, first + count)
      "count": 80211,
      "hulls": [[0, 24]], // collision shape: convex hulls as [first float, float count] into "hulls"
      // Optional, for objects that need them:
      "hullDensity": [7800], // kg/m³ per hull, when parts differ (a lamp's iron foot, its paper shade)
      "spheres": [{ "centre": [0, 0.11, 0], "radius": 0.11 }], // round parts: they roll, hulls do not
      "friction": 0.6, // coefficient of friction (0.6 when absent)
      "restitution": 0.1 // share of its speed kept in a bounce (0.1 when absent)
    }
  ],
  "emitters": [
    {
      "name": "desk lamp",
      "object": 14, // the object the light is attached to
      "bulb": { "position": [0, 0.41, 0.2], "intensity": [9, 7.5, 5.4], "radius": 0.03 }
    }
  ],
  "meta": { "source": "synthetic" }, // free-form: how the room was made
  "arrays": {
    "position": { "type": "f32", "length": 702552, "offset": 0 }
    // one entry per array: element type, number of elements, byte offset into the data
  }
}
```

A bulb's position is in the frame of its object. `intensity` is radiant intensity per colour channel: a surface facing the bulb at distance `d` metres receives irradiance `intensity / d²`.

## Arrays

Element types are `f32`, `u32`, `u16`, `i16` and `u8`. A reader should ignore arrays it does not know.

| Name        | Type  | Per surfel | Meaning                                                                                                                                                |
| ----------- | ----- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `position`  | `f32` | 3          | Centre, in the frame of the surfel's object                                                                                                            |
| `normal`    | `i16` | 2          | Unit normal, octahedral encoding (below), same frame                                                                                                   |
| `radius`    | `f32` | 1          | Disk radius in metres                                                                                                                                  |
| `color`     | `u16` | 3          | Colour as captured: radiance, linear RGB, IEEE half floats                                                                                             |
| `albedo`    | `u8`  | 3          | Diffuse reflectance, linear RGB in [0, 1], stored as `round(255 · √value)`                                                                             |
| `emission`  | `u16` | 3          | Radiance emitted at full power, linear RGB, half floats                                                                                                |
| `object`    | `u16` | 1          | Index of the surfel's object                                                                                                                           |
| `emitter`   | `u8`  | 1          | 0 if the surfel does not glow, else its emitter's index plus one                                                                                       |
| `bulbShare` | `u8`  | 3          | Optional. Of the light that fell on the surfel when captured, the share that came straight from the room's bulbs, per channel, as `round(255 · share)` |
| `hulls`     | `f32` | –          | Collision hull vertices (xyz), in object frames; indexed by the objects' `hulls` ranges                                                                |
| `shell`     | `f32` | –          | Collision triangles of the room itself, 9 floats each, world frame                                                                                     |

Surfels are sorted by object, so each object owns one contiguous range.

`bulbShare` is what lets the live light be matched to the captured light ([how it works](how-it-works.md#light-that-bounces)): the rest of a surfel's captured light came from other surfaces, and that is the part the bounced light has to reproduce. A room without the array still works; its bounced light is used as computed. A room with no bulbs needs none, since all of its light came from surfaces.

### Octahedral normals

A unit vector `n` is projected onto the octahedron `|x| + |y| + |z| = 1` and unfolded onto a square:

    p = n.xy / (|n.x| + |n.y| + |n.z|)
    if n.z < 0:  p = (1 − |p.yx|) · sign(p)

Both components of `p` are in [−1, 1] and are stored as `round(32767 · p)`. To decode:

    z = 1 − |p.x| − |p.y|
    if z < 0:  p = (1 − |p.yx|) · sign(p)
    n = normalize(p.x, p.y, z)

The exact code is `packNormals` and `unpackNormals` in [`src/scan/encode.ts`](../src/scan/encode.ts).

## Validation

`decodeRoom` checks a file before returning it: array sizes match the surfel count, objects cover the surfels without gaps, and every index points at something that exists. A file that fails is rejected with a message naming the first problem.
