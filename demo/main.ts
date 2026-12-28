import { LightTransport } from '../src/light/light-transport.ts';
import { buildPatches } from '../src/light/patches.ts';
import { Renderer } from '../src/render/renderer.ts';
import { OrbitCamera } from '../src/runtime/camera.ts';
import { decodeRoom } from '../src/scan/file.ts';

const canvas = document.getElementById('view') as HTMLCanvasElement;
const status = document.getElementById('status') as HTMLElement;
const params = new URLSearchParams(location.search);

async function main() {
  const renderer = new Renderer(canvas);
  const response = await fetch(params.get('room') ?? './rooms/study.rwk');
  if (!response.ok)
    throw new Error(`Could not load the room (${response.status}). Run "npm run room" first.`);
  const room = decodeRoom(new Uint8Array(await response.arrayBuffer()));
  const patches = buildPatches(room);
  renderer.setRoom(room, patches);
  const transport = new LightTransport(room, patches, renderer);
  transport.onProgress = (f) => {
    status.textContent =
      f < 1
        ? `Working out how light travels in the room: ${(f * 100).toFixed(0)}%`
        : `${room.name}: ${room.surfels.count.toLocaleString('en')} surfels, ${patches.count} patches`;
  };
  transport.refreshAll();
  renderer.wake = Number(params.get('wake') ?? 0);
  renderer.exposure = Number(params.get('exposure') ?? 1.6);

  const camera = new OrbitCamera();
  camera.target = [-0.2, 0.9, -0.1];
  camera.yaw = 0.75;
  camera.pitch = 0.32;
  camera.distance = 4.6;

  let dragging = false;
  canvas.addEventListener('pointerdown', (e) => {
    dragging = true;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointerup', () => (dragging = false));
  canvas.addEventListener('pointermove', (e) => {
    if (dragging) camera.rotate(e.movementX * 0.005, e.movementY * 0.005);
  });
  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      camera.zoom(Math.exp(e.deltaY * 0.001));
    },
    { passive: false },
  );

  const frame = () => {
    renderer.render(camera.view(canvas.clientWidth / canvas.clientHeight));
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  status.textContent = `${room.name}: ${room.surfels.count.toLocaleString('en')} surfels`;
  Object.assign(globalThis, { roomwake: { renderer, camera, room, patches, transport } });
}

main().catch((error) => {
  status.textContent = String(error.message ?? error);
  console.error(error);
});
