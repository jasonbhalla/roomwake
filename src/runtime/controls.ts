/**
 * Mouse, touch and keyboard for a live room.
 *
 * - Drag a thing to carry it; let go while moving to throw it.
 * - While carrying: wheel (or a second finger, up and down) lifts and lowers, Q and E turn.
 * - Click a lamp to switch it.
 * - Drag empty space to look around; wheel or pinch to zoom; second button, or two
 *   fingers, to pan.
 */
import type { LiveRoom } from './live-room.ts';

export interface ControlsOptions {
  /** Called when the pointer moves over a different object, or off all of them (-1). */
  onHover?: (object: number) => void;
}

interface Pointer {
  id: number;
  x: number;
  y: number;
}

type Mode = 'idle' | 'maybe' | 'carry' | 'orbit' | 'pan' | 'pinch';

/** Pixels a press may move and still count as a click. */
const CLICK_SLOP = 5;

export class Controls {
  private readonly live: LiveRoom;
  private readonly canvas: HTMLCanvasElement;
  private readonly opts: ControlsOptions;
  private readonly pointers = new Map<number, Pointer>();
  private mode: Mode = 'idle';
  private pressed = { x: 0, y: 0, object: -1, time: 0 };
  private pinch = { distance: 0, x: 0, y: 0 };
  private hovered = -1;
  private readonly undo: (() => void)[] = [];

  constructor(live: LiveRoom, opts: ControlsOptions = {}) {
    this.live = live;
    this.canvas = live.canvas;
    this.opts = opts;
    const c = this.canvas;
    c.style.touchAction = 'none';
    this.listen(c, 'pointerdown', (e) => this.down(e));
    this.listen(c, 'pointermove', (e) => this.move(e));
    this.listen(c, 'pointerup', (e) => this.up(e));
    this.listen(c, 'pointercancel', (e) => this.up(e));
    this.listen(c, 'wheel', (e) => this.wheel(e), { passive: false });
    this.listen(c, 'contextmenu', (e) => e.preventDefault());
    this.listen(window, 'keydown', (e) => this.key(e));
  }

  dispose(): void {
    for (const off of this.undo) off();
    this.undo.length = 0;
  }

  private listen<K extends keyof GlobalEventHandlersEventMap>(
    target: EventTarget,
    type: K,
    handler: (event: GlobalEventHandlersEventMap[K]) => void,
    options?: AddEventListenerOptions,
  ): void {
    target.addEventListener(type, handler as EventListener, options);
    this.undo.push(() => target.removeEventListener(type, handler as EventListener, options));
  }

  private at(e: { clientX: number; clientY: number }): [number, number] {
    const r = this.canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  private down(e: PointerEvent): void {
    const [x, y] = this.at(e);
    this.canvas.setPointerCapture(e.pointerId);
    this.pointers.set(e.pointerId, { id: e.pointerId, x, y });

    if (this.pointers.size === 2) {
      // A second finger: lift what is carried, or pinch and pan the view.
      if (this.mode === 'maybe') this.mode = 'orbit';
      if (this.mode !== 'carry') {
        this.mode = 'pinch';
        this.pinch = this.pinchState();
      }
      return;
    }
    if (this.pointers.size > 2) return;

    if (e.button === 2 || e.button === 1 || e.shiftKey) {
      this.mode = 'pan';
      return;
    }
    const hit = this.live.pick(x, y);
    const object = hit && this.live.movable(hit.object) ? hit.object : -1;
    this.pressed = { x, y, object, time: performance.now() };
    this.mode = object >= 0 ? 'maybe' : 'orbit';
  }

  private move(e: PointerEvent): void {
    const [x, y] = this.at(e);
    const p = this.pointers.get(e.pointerId);
    if (!p) {
      this.hover(x, y);
      return;
    }
    const dx = x - p.x;
    const dy = y - p.y;
    p.x = x;
    p.y = y;
    const h = this.canvas.clientHeight || 1;

    if (this.pointers.size === 2 && this.mode === 'carry') {
      // The finger that is not carrying lifts and lowers.
      const first = this.pointers.keys().next().value;
      if (e.pointerId !== first) this.live.raise(-dy * 0.004);
      else this.live.drag(x, y);
      return;
    }

    switch (this.mode) {
      case 'maybe':
        if (Math.hypot(x - this.pressed.x, y - this.pressed.y) > CLICK_SLOP) {
          // The press became a drag: take hold where the press began.
          if (this.live.grab(this.pressed.x, this.pressed.y) >= 0) {
            this.mode = 'carry';
            this.canvas.style.cursor = 'grabbing';
            this.live.drag(x, y);
          } else {
            this.mode = 'orbit';
          }
        }
        break;
      case 'carry':
        this.live.drag(x, y);
        break;
      case 'orbit':
        this.live.camera.rotate(dx * 0.005, dy * 0.005);
        break;
      case 'pan':
        this.live.camera.pan(dx / h, dy / h);
        break;
      case 'pinch': {
        const now = this.pinchState();
        if (this.pinch.distance > 0 && now.distance > 0) {
          this.live.camera.zoom(this.pinch.distance / now.distance);
        }
        this.live.camera.pan((now.x - this.pinch.x) / h, (now.y - this.pinch.y) / h);
        this.pinch = now;
        break;
      }
    }
  }

  private up(e: PointerEvent): void {
    const [x, y] = this.at(e);
    if (!this.pointers.delete(e.pointerId)) return;
    if (this.pointers.size > 0) {
      // One finger of two lifted: carry on with what the other was doing.
      if (this.mode === 'pinch') this.mode = 'orbit';
      return;
    }
    if (this.mode === 'carry') {
      this.live.release();
    } else if (this.mode === 'maybe') {
      // A click on a thing: lamps switch.
      const light = this.live.lightOf(this.pressed.object);
      if (light) this.live.toggleLight(light.index);
    }
    this.mode = 'idle';
    this.hover(x, y);
  }

  private wheel(e: WheelEvent): void {
    e.preventDefault();
    const delta = e.deltaMode === 1 ? e.deltaY * 30 : e.deltaY;
    if (this.live.holding >= 0) this.live.raise(-delta * 0.0012);
    else this.live.camera.zoom(Math.exp(delta * 0.0012));
  }

  private key(e: KeyboardEvent): void {
    if (e.target instanceof HTMLInputElement || e.metaKey || e.ctrlKey) return;
    const k = e.key.toLowerCase();
    if (this.live.holding >= 0) {
      if (k === 'q') this.live.turn(0.26);
      else if (k === 'e') this.live.turn(-0.26);
    }
  }

  private hover(x: number, y: number): void {
    const hit = this.live.pick(x, y);
    const object = hit && this.live.movable(hit.object) ? hit.object : -1;
    this.canvas.style.cursor = object >= 0 ? 'grab' : 'default';
    if (object !== this.hovered) {
      this.hovered = object;
      this.opts.onHover?.(object);
    }
  }

  private pinchState(): { distance: number; x: number; y: number } {
    const [a, b] = [...this.pointers.values()];
    if (!a || !b) return { distance: 0, x: 0, y: 0 };
    return {
      distance: Math.hypot(a.x - b.x, a.y - b.y),
      x: (a.x + b.x) / 2,
      y: (a.y + b.y) / 2,
    };
  }
}
