/**
 * A camera that orbits a point: drag to turn, wheel or pinch to zoom, second button or two
 * fingers to pan.
 */
import {
  add,
  cross,
  type Mat4,
  mat4LookAt,
  mat4Perspective,
  normalize,
  scale,
  sub,
  type Vec3,
} from '../math/vec.ts';
import type { View } from '../render/renderer.ts';

export class OrbitCamera {
  target: Vec3 = [0, 1, 0];
  /** Radians; yaw 0 looks along -Z, pitch > 0 looks down. */
  yaw = 0;
  pitch = 0.3;
  distance = 4;
  fov = (55 * Math.PI) / 180;
  near = 0.05;
  far = 60;
  minDistance = 0.3;
  maxDistance = 14;

  get eye(): Vec3 {
    const cp = Math.cos(this.pitch);
    return [
      this.target[0] + this.distance * cp * Math.sin(this.yaw),
      this.target[1] + this.distance * Math.sin(this.pitch),
      this.target[2] + this.distance * cp * Math.cos(this.yaw),
    ];
  }

  view(aspect: number): View {
    const eye = this.eye;
    const view: Mat4 = mat4LookAt(eye, this.target, [0, 1, 0]);
    const proj: Mat4 = mat4Perspective(this.fov, aspect, this.near, this.far);
    return { view, proj, eye };
  }

  rotate(dx: number, dy: number): void {
    this.yaw -= dx;
    this.pitch = Math.max(-1.5, Math.min(1.5, this.pitch + dy));
  }

  zoom(factor: number): void {
    this.distance = Math.max(this.minDistance, Math.min(this.maxDistance, this.distance * factor));
  }

  /** Moves the target in the camera's plane by a fraction of the view height. */
  pan(dx: number, dy: number): void {
    const forward = normalize(sub(this.target, this.eye));
    const right = normalize(cross(forward, [0, 1, 0]));
    const up = cross(right, forward);
    const k = this.distance * Math.tan(this.fov / 2) * 2;
    this.target = add(this.target, add(scale(right, -dx * k), scale(up, dy * k)));
  }

  /** Unit direction of the ray through a point of the canvas, x and y in [0, 1] from top left. */
  ray(x: number, y: number, aspect: number): { origin: Vec3; direction: Vec3 } {
    const eye = this.eye;
    const forward = normalize(sub(this.target, eye));
    const right = normalize(cross(forward, [0, 1, 0]));
    const up = cross(right, forward);
    const t = Math.tan(this.fov / 2);
    const dir = add(
      forward,
      add(scale(right, (x * 2 - 1) * t * aspect), scale(up, (1 - y * 2) * t)),
    );
    return { origin: eye, direction: normalize(dir) };
  }
}
