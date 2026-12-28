import { Controls } from '../src/runtime/controls.ts';
import { LiveRoom } from '../src/runtime/live-room.ts';
import { decodeRoom } from '../src/scan/file.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>('view');
const status = $('status');
const params = new URLSearchParams(location.search);

async function main() {
  const response = await fetch(params.get('room') ?? './rooms/study.rwk');
  if (!response.ok) {
    throw new Error(`Could not load the room (${response.status}). Run "npm run room" first.`);
  }
  const room = decodeRoom(new Uint8Array(await response.arrayBuffer()));
  const live = await LiveRoom.create(canvas, room, { bounce: params.get('bounce') !== '0' });
  const controls = new Controls(live);

  // Options in the address: ?wake=0 starts on the scan, ?exposure=2 brightens,
  // ?ui=0 shows only the room.
  if (params.has('wake')) {
    live.wake = Number(params.get('wake'));
    live.renderer.wake = live.wake;
  }
  live.renderer.exposure = Number(params.get('exposure') ?? 1.6);
  if (params.get('ui') === '0') document.body.classList.add('bare');

  $('room-name').textContent = room.name;
  const summary = () =>
    `${room.surfels.count.toLocaleString('en')} surfels · ${room.objects.length - 1} objects · ${room.emitters.length} lights`;
  const showProgress = () => {
    const f = live.transport?.progress ?? 1;
    status.textContent =
      f < 1 ? `Working out how light travels in the room… ${(f * 100).toFixed(0)}%` : summary();
  };
  live.on('transport', showProgress);
  showProgress();

  // Scan / Woken.
  const scan = $<HTMLButtonElement>('show-scan');
  const woken = $<HTMLButtonElement>('show-woken');
  const showWake = () => {
    scan.setAttribute('aria-pressed', String(live.wake < 0.5));
    woken.setAttribute('aria-pressed', String(live.wake >= 0.5));
  };
  scan.onclick = () => (live.wake = 0);
  woken.onclick = () => (live.wake = 1);
  live.on('wake', showWake);
  showWake();

  // One row per light: a switch and a dimmer.
  const list = $('lights');
  const rows = live.lights.map((light) => {
    const li = document.createElement('li');
    const bulb = document.createElement('button');
    bulb.type = 'button';
    bulb.className = 'bulb';
    bulb.title = `Switch the ${light.name}`;
    bulb.setAttribute('aria-label', `Switch the ${light.name}`);
    bulb.onclick = () => live.toggleLight(light.index);
    const name = document.createElement('span');
    name.className = 'light-name';
    name.textContent = light.name;
    const dimmer = document.createElement('input');
    dimmer.type = 'range';
    dimmer.min = '0';
    dimmer.max = '2';
    dimmer.step = '0.01';
    dimmer.setAttribute('aria-label', `Brightness of the ${light.name}`);
    dimmer.oninput = () => live.setLight(light.index, Number(dimmer.value));
    li.append(bulb, name, dimmer);
    list.append(li);
    return { bulb, dimmer };
  });
  const showLights = () => {
    for (const [i, light] of live.lights.entries()) {
      rows[i].bulb.setAttribute('aria-pressed', String(light.power > 0));
      if (document.activeElement !== rows[i].dimmer) rows[i].dimmer.value = String(light.power);
    }
  };
  live.on('lights', showLights);
  showLights();

  $('reset').onclick = () => live.reset();

  // The hint goes away once something has been picked up.
  live.on('hold', () => $('hint').classList.add('gone'));

  live.start();
  // For the console, and for scripts that drive the page.
  Object.assign(globalThis, { roomwake: { live, controls, room } });
}

main().catch((error) => {
  status.textContent = String(error.message ?? error);
  console.error(error);
});
