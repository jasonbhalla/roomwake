/**
 * Smooths a per-point quantity over neighbouring points of the same surface that face the
 * same way. Bounced light varies slowly across a surface, so averaging it over a few
 * centimetres removes Monte Carlo noise without blurring anything visible.
 *
 * `surface` says which surface each point is on: points are only averaged with points of
 * their own. `radius` gives each point's averaging radius (rgb values, 3 per point). Two
 * points are averaged only when each is within the other's radius, so a point whose light
 * changes quickly (small radius) neither spreads its value nor takes on its neighbours'.
 */
export function smoothOverSurface(
  position: Float32Array,
  normal: Float32Array,
  surface: ArrayLike<number>,
  values: Float32Array,
  radius: Float32Array,
): Float32Array {
  const n = radius.length;
  let largest = 0;
  for (let i = 0; i < n; i++) if (radius[i] > largest) largest = radius[i];
  const out = new Float32Array(values.length);
  if (largest <= 0) {
    out.set(values);
    return out;
  }
  // Cells of half the largest radius: most points have a smaller one and look at few cells.
  const cell = largest / 2;
  const inv = 1 / cell;
  const bits = Math.max(10, Math.min(24, Math.ceil(Math.log2(Math.max(2, n))) + 1));
  const mask = (1 << bits) - 1;
  const head = new Int32Array(1 << bits).fill(-1);
  const next = new Int32Array(n);
  const cx = new Int32Array(n);
  const cy = new Int32Array(n);
  const cz = new Int32Array(n);
  const bucket = (ix: number, iy: number, iz: number) =>
    (Math.imul(ix, 73856093) ^ Math.imul(iy, 19349663) ^ Math.imul(iz, 83492791)) & mask;
  for (let i = 0; i < n; i++) {
    cx[i] = Math.floor(position[i * 3] * inv);
    cy[i] = Math.floor(position[i * 3 + 1] * inv);
    cz[i] = Math.floor(position[i * 3 + 2] * inv);
    const b = bucket(cx[i], cy[i], cz[i]);
    next[i] = head[b];
    head[b] = i;
  }
  for (let i = 0; i < n; i++) {
    const x = position[i * 3];
    const y = position[i * 3 + 1];
    const z = position[i * 3 + 2];
    const nx = normal[i * 3];
    const ny = normal[i * 3 + 1];
    const nz = normal[i * 3 + 2];
    const h = radius[i];
    const h2 = h * h;
    let r = values[i * 3];
    let g = values[i * 3 + 1];
    let b = values[i * 3 + 2];
    let wsum = 1;
    if (h > 0) {
      const reach = Math.ceil(h * inv);
      for (let ix = cx[i] - reach; ix <= cx[i] + reach; ix++) {
        for (let iy = cy[i] - reach; iy <= cy[i] + reach; iy++) {
          for (let iz = cz[i] - reach; iz <= cz[i] + reach; iz++) {
            for (let j = head[bucket(ix, iy, iz)]; j >= 0; j = next[j]) {
              // Other cells share the bucket: take only the points of this one.
              if (cx[j] !== ix || cy[j] !== iy || cz[j] !== iz) continue;
              if (j === i || surface[j] !== surface[i]) continue;
              const ex = position[j * 3] - x;
              const ey = position[j * 3 + 1] - y;
              const ez = position[j * 3 + 2] - z;
              const d2 = ex * ex + ey * ey + ez * ez;
              if (d2 > h2 || d2 > radius[j] * radius[j]) continue;
              const cos = normal[j * 3] * nx + normal[j * 3 + 1] * ny + normal[j * 3 + 2] * nz;
              if (cos < 0.9) continue;
              // Stay on the surface: skip points off the tangent plane (the other side of
              // a thin board).
              const off = ex * nx + ey * ny + ez * nz;
              if (off * off > 0.04 * h2) continue;
              const w = Math.exp((-3 * d2) / h2);
              r += values[j * 3] * w;
              g += values[j * 3 + 1] * w;
              b += values[j * 3 + 2] * w;
              wsum += w;
            }
          }
        }
      }
    }
    out[i * 3] = r / wsum;
    out[i * 3 + 1] = g / wsum;
    out[i * 3 + 2] = b / wsum;
  }
  return out;
}
