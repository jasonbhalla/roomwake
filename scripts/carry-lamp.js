// For scripts/clip.ts (--each): the floor lamp is picked up, carried across the room and
// put down. `t` is the time in seconds.
const { live, room } = roomwake;
const id = room.objects.findIndex((o) => o.name === 'floor lamp');
const s = (window.clipState ??= { grabbed: false, start: [...live.physics.position(id)] });
const from = 0.6,
  to = 4.0;
if (t >= from && t < to) {
  if (!s.grabbed) {
    live.grabObject(id);
    s.grabbed = true;
  }
  const u = (t - from) / (to - from);
  const e = u * u * (3 - 2 * u);
  live.moveHand([
    s.start[0] + (0.75 - s.start[0]) * e,
    0.04 + 0.22 * Math.sin(Math.PI * e),
    s.start[2] + (1.15 - s.start[2]) * e,
  ]);
}
if (t >= to && s.grabbed) {
  live.release();
  s.grabbed = false;
}
