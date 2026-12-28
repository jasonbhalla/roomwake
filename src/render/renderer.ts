/**
 * WebGL2 renderer for a room of surfels with live light.
 *
 * Per frame:
 *   1. Shadow maps: for every bulb, the surfels' depth is drawn into six tiles of an atlas.
 *   2. Patch light: one texel per patch gathers bulb light and bounced light (radiosity).
 *   3. Surface splatting into a G-buffer (albedo, normal, depth, pre-lit light).
 *   4. A full-screen pass adds per-pixel bulb light with soft shadows and tone-maps.
 */
import { Rng } from '../math/random.ts';
import {
  type Mat4,
  mat4Invert,
  mat4Multiply,
  type Quat,
  type Vec3,
  writePoseRows,
} from '../math/vec.ts';
import { toHalf } from '../scan/encode.ts';
import type { Room } from '../scan/room.ts';
import { createFramebuffer, createTexture, type GL, Program } from './gl.ts';
import {
  fullscreenVertex,
  lightingFragment,
  MAX_EMITTERS,
  MAX_LIGHTS,
  PATCH_SAMPLES,
  patchBounceFragment,
  patchDirectFragment,
  surfelAccumFragment,
  surfelAccumVertex,
  surfelDepthFragment,
  surfelDepthVertex,
} from './shaders.ts';

const STRIDE = 44;
/**
 * In the picture a disk is cut a little past the rim of its surface (in radii), so that no
 * crack shows where two surfaces meet. Shadow maps cut at the rim itself: there it is the
 * width of the opening that counts.
 */
const RIM_SLACK = 0.12;
const CHUNK = 4096;

export interface View {
  view: Mat4;
  proj: Mat4;
  /** Eye position in world space. */
  eye: Vec3;
}

/** Patches for bounced light: what the renderer needs from `src/light`. */
export interface PatchData {
  count: number;
  /** Per patch: centre xyz in the object's frame. */
  position: Float32Array;
  normal: Float32Array;
  /** Radius of a disk with the patch's area. */
  radius: Float32Array;
  object: Uint16Array;
  albedo: Float32Array;
  /** Emitted radiance at full power, rgb. */
  emission: Float32Array;
  /** Emitter index + 1, or 0. */
  emitter: Uint8Array;
  /** Per surfel: three patch indices and two 8-bit weights (the third is the remainder). */
  surfelPatches: Uint16Array;
  surfelWeights: Uint8Array;
  /**
   * Up to `PATCH_SAMPLES` points of each patch's surface, in the object's frame: the light
   * that bulbs give a patch is the mean over them. Without it, the patch's centre is used.
   */
  samples?: { count: Uint8Array; position: Float32Array; normal: Float32Array };
}

interface Chunk {
  vao: WebGLVertexArrayObject;
  count: number;
  object: number;
  /** Bounding sphere in the object's frame. */
  centre: Vec3;
  radius: number;
}

export interface RendererOptions {
  /** Edge of one shadow-map face in pixels. */
  shadowSize?: number;
  /** Upper bound for the device pixel ratio used. */
  maxPixelRatio?: number;
}

export type DebugView = 'final' | 'albedo' | 'normals' | 'direct' | 'indirect';

export class Renderer {
  readonly gl: GL;
  readonly canvas: HTMLCanvasElement;

  /** 0 shows the scan as captured, 1 the room with live light. Values between blend. */
  wake = 1;
  exposure = 1;
  background: Vec3 = [0.012, 0.013, 0.016];
  debugView: DebugView = 'final';
  /**
   * How far behind the nearest surface a surfel may lie and still be blended into the
   * pixel, in surfel radii. Too small and neighbouring surfels of one curved surface stop
   * blending (seams); too large and a surface just behind shows through (the floor
   * through a rug).
   */
  blendDepth = 0.45;
  /** Power of each emitter as an rgb multiplier (1 = as captured, 0 = off). */
  emitterPower = new Float32Array(MAX_EMITTERS * 3).fill(1);
  /** Set when lights or objects moved, so that shadow maps are drawn again. */
  shadowsDirty = true;

  private room: Room | null = null;
  private chunks: Chunk[] = [];
  private instanceBuffer: WebGLBuffer | null = null;
  private rimBuffer: WebGLBuffer | null = null;
  /** The surfel drawn at each place of the buffers. */
  private order = new Uint32Array(0);
  private cornerBuffer: WebGLBuffer;
  private objectTexture: WebGLTexture | null = null;
  private objectMatrices = new Float32Array(0);
  private objectsDirty = true;

  private readonly depthProgram: Program;
  private readonly accumProgram: Program;
  private readonly lightingProgram: Program;
  private readonly patchDirectProgram: Program;
  private readonly patchBounceProgram: Program;

  private gbuffer: {
    width: number;
    height: number;
    fbo: WebGLFramebuffer;
    albedo: WebGLTexture;
    normalDepth: WebGLTexture;
    light: WebGLTexture;
    depth: WebGLTexture;
  } | null = null;

  private readonly shadowSize: number;
  private shadow: {
    fbo: WebGLFramebuffer;
    texture: WebGLTexture;
    width: number;
    height: number;
    lights: number;
  } | null = null;
  private readonly shadowCompare: WebGLSampler;
  private readonly shadowRaw: WebGLSampler;
  private readonly shadowNear = 0.012;
  private readonly shadowFar = 16;
  private readonly shadowTan = 1.06;

  private patches: {
    count: number;
    width: number;
    height: number;
    position: WebGLTexture;
    normal: WebGLTexture;
    albedo: WebGLTexture;
    emission: WebGLTexture;
    /** Sample points of the patches: `PATCH_SAMPLES` texels in a row per patch. */
    samplePosition: WebGLTexture;
    sampleNormal: WebGLTexture;
    /** What each patch gathers is multiplied by this (rgb): see `src/light/calibrate.ts`. */
    gain: WebGLTexture;
    gainValues: Float32Array;
    gainDirty: boolean;
    formFactors: WebGLTexture;
    direct: WebGLTexture;
    directFbo: WebGLFramebuffer;
    indirect: [WebGLTexture, WebGLTexture];
    radiosity: [WebGLTexture, WebGLTexture];
    fbo: [WebGLFramebuffer, WebGLFramebuffer];
    flip: number;
  } | null = null;
  private readonly blackTexture: WebGLTexture;
  private readonly floatBlend: boolean;
  private readonly maxPixelRatio: number;

  /** Bulbs in world space, refreshed from object poses each frame. */
  private lightPos = new Float32Array(MAX_LIGHTS * 4);
  private lightColor = new Float32Array(MAX_LIGHTS * 4);
  private lightCount = 0;
  private lightEmitter: number[] = [];

  /** Counters from the last frame, for diagnostics. */
  stats = { surfelsDrawn: 0, chunksDrawn: 0, shadowSurfels: 0 };

  constructor(canvas: HTMLCanvasElement, opts: RendererOptions = {}) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', {
      antialias: false,
      alpha: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    });
    if (!gl) throw new Error('Roomwake needs WebGL2, which this browser does not provide.');
    this.gl = gl;
    if (!gl.getExtension('EXT_color_buffer_float')) {
      throw new Error('Roomwake needs the EXT_color_buffer_float WebGL extension.');
    }
    this.floatBlend = !!gl.getExtension('EXT_float_blend');
    this.shadowSize = opts.shadowSize ?? 768;
    this.maxPixelRatio = opts.maxPixelRatio ?? 2;

    this.depthProgram = new Program(gl, surfelDepthVertex, surfelDepthFragment, 'surfel depth');
    this.accumProgram = new Program(
      gl,
      surfelAccumVertex,
      surfelAccumFragment,
      'surfel attributes',
    );
    this.lightingProgram = new Program(gl, fullscreenVertex, lightingFragment, 'lighting');
    this.patchDirectProgram = new Program(
      gl,
      fullscreenVertex,
      patchDirectFragment,
      'patch direct',
    );
    this.patchBounceProgram = new Program(
      gl,
      fullscreenVertex,
      patchBounceFragment,
      'patch bounce',
    );

    const corners = gl.createBuffer();
    if (!corners) throw new Error('WebGL: could not create a buffer.');
    this.cornerBuffer = corners;
    gl.bindBuffer(gl.ARRAY_BUFFER, corners);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

    this.blackTexture = createTexture(gl, {
      width: 1,
      height: 1,
      internalFormat: gl.RGBA16F,
      format: gl.RGBA,
      type: gl.HALF_FLOAT,
      data: new Uint16Array(4),
    });

    const compare = gl.createSampler();
    const raw = gl.createSampler();
    if (!compare || !raw) throw new Error('WebGL: could not create a sampler.');
    for (const s of [compare, raw]) {
      gl.samplerParameteri(s, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.samplerParameteri(s, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
    gl.samplerParameteri(compare, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.samplerParameteri(compare, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.samplerParameteri(compare, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
    gl.samplerParameteri(compare, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
    gl.samplerParameteri(raw, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.samplerParameteri(raw, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    this.shadowCompare = compare;
    this.shadowRaw = raw;
  }

  /** Loads a room onto the GPU. `patches` enables bounced light. */
  setRoom(room: Room, patches: PatchData | null = null): void {
    const gl = this.gl;
    this.room = room;
    const s = room.surfels;
    const n = s.count;

    // Chunks: runs of surfels of one object, shuffled inside so that any prefix of a chunk
    // is an even subsample of it (used for cheaper shadow passes).
    const order = new Uint32Array(n);
    const chunkRanges: { first: number; count: number; object: number }[] = [];
    const rng = new Rng(7);
    for (const [id, o] of room.objects.entries()) {
      for (let first = o.first; first < o.first + o.count; first += CHUNK) {
        const count = Math.min(CHUNK, o.first + o.count - first);
        for (let i = 0; i < count; i++) order[first + i] = first + i;
        for (let i = count - 1; i > 0; i--) {
          const j = rng.int(i + 1);
          const tmp = order[first + i];
          order[first + i] = order[first + j];
          order[first + j] = tmp;
        }
        chunkRanges.push({ first, count, object: id });
      }
    }

    const buffer = new ArrayBuffer(n * STRIDE);
    const view = new DataView(buffer);
    for (let k = 0; k < n; k++) {
      const i = order[k];
      const o = k * STRIDE;
      view.setFloat32(o, s.position[i * 3], true);
      view.setFloat32(o + 4, s.position[i * 3 + 1], true);
      view.setFloat32(o + 8, s.position[i * 3 + 2], true);
      // Octahedral normal, two signed shorts.
      const nx = s.normal[i * 3];
      const ny = s.normal[i * 3 + 1];
      const nz = s.normal[i * 3 + 2];
      const l = Math.abs(nx) + Math.abs(ny) + Math.abs(nz) || 1;
      let u = nx / l;
      let v = ny / l;
      if (nz < 0) {
        const ou = u;
        u = (1 - Math.abs(v)) * (ou >= 0 ? 1 : -1);
        v = (1 - Math.abs(ou)) * (v >= 0 ? 1 : -1);
      }
      view.setInt16(o + 12, Math.round(u * 32767), true);
      view.setInt16(o + 14, Math.round(v * 32767), true);
      view.setUint16(o + 16, toHalf(s.color[i * 3]), true);
      view.setUint16(o + 18, toHalf(s.color[i * 3 + 1]), true);
      view.setUint16(o + 20, toHalf(s.color[i * 3 + 2]), true);
      view.setUint16(o + 22, toHalf(s.radius[i]), true);
      view.setUint8(o + 24, Math.round(Math.sqrt(Math.min(1, Math.max(0, s.albedo[i * 3]))) * 255));
      view.setUint8(
        o + 25,
        Math.round(Math.sqrt(Math.min(1, Math.max(0, s.albedo[i * 3 + 1]))) * 255),
      );
      view.setUint8(
        o + 26,
        Math.round(Math.sqrt(Math.min(1, Math.max(0, s.albedo[i * 3 + 2]))) * 255),
      );
      view.setUint8(o + 27, s.emitter[i]);
      // Emission as RGBE: 8-bit mantissas and a shared power-of-two exponent.
      const er = s.emission[i * 3];
      const eg = s.emission[i * 3 + 1];
      const eb = s.emission[i * 3 + 2];
      const m = Math.max(er, eg, eb);
      if (m > 0) {
        const e = Math.ceil(Math.log2(m));
        const k2 = 255 / 2 ** e;
        view.setUint8(o + 28, Math.min(255, Math.round(er * k2)));
        view.setUint8(o + 29, Math.min(255, Math.round(eg * k2)));
        view.setUint8(o + 30, Math.min(255, Math.round(eb * k2)));
        view.setUint8(o + 31, e + 128);
      }
      view.setUint16(o + 32, s.object[i], true);
      view.setUint16(o + 34, 0, true);
      if (patches) {
        view.setUint16(o + 36, patches.surfelPatches[i * 3], true);
        view.setUint16(o + 38, patches.surfelPatches[i * 3 + 1], true);
        view.setUint16(o + 40, patches.surfelPatches[i * 3 + 2], true);
        view.setUint16(
          o + 42,
          patches.surfelWeights[i * 2] | (patches.surfelWeights[i * 2 + 1] << 8),
          true,
        );
      }
    }

    // Rims come later (`setRims`); until then no disk is cut.
    this.order = order;
    const noRims = new Int8Array(n * 8);
    for (let k = 0; k < n * 2; k++) noRims[k * 4 + 3] = 127;
    if (this.rimBuffer) gl.deleteBuffer(this.rimBuffer);
    this.rimBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.rimBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, noRims, gl.STATIC_DRAW);

    if (this.instanceBuffer) gl.deleteBuffer(this.instanceBuffer);
    for (const c of this.chunks) gl.deleteVertexArray(c.vao);
    this.instanceBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, buffer, gl.STATIC_DRAW);

    this.chunks = chunkRanges.map(({ first, count, object }) => {
      const vao = gl.createVertexArray();
      if (!vao) throw new Error('WebGL: could not create a vertex array.');
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.cornerBuffer);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuffer);
      const base = first * STRIDE;
      const attr = (
        index: number,
        size: number,
        type: number,
        normalized: boolean,
        offset: number,
      ) => {
        gl.enableVertexAttribArray(index);
        gl.vertexAttribPointer(index, size, type, normalized, STRIDE, base + offset);
        gl.vertexAttribDivisor(index, 1);
      };
      attr(1, 3, gl.FLOAT, false, 0);
      attr(2, 2, gl.SHORT, true, 12);
      attr(3, 4, gl.HALF_FLOAT, false, 16);
      attr(4, 4, gl.UNSIGNED_BYTE, true, 24);
      attr(5, 4, gl.UNSIGNED_BYTE, true, 28);
      gl.enableVertexAttribArray(6);
      gl.vertexAttribIPointer(6, 2, gl.UNSIGNED_SHORT, STRIDE, base + 32);
      gl.vertexAttribDivisor(6, 1);
      gl.enableVertexAttribArray(7);
      gl.vertexAttribIPointer(7, 4, gl.UNSIGNED_SHORT, STRIDE, base + 36);
      gl.vertexAttribDivisor(7, 1);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.rimBuffer);
      for (const [index, offset] of [
        [8, 0],
        [9, 4],
      ]) {
        gl.enableVertexAttribArray(index);
        gl.vertexAttribPointer(index, 4, gl.BYTE, true, 8, first * 8 + offset);
        gl.vertexAttribDivisor(index, 1);
      }

      // Bounding sphere around the chunk, in the object's frame.
      let cx = 0;
      let cy = 0;
      let cz = 0;
      for (let k = first; k < first + count; k++) {
        const i = order[k];
        cx += s.position[i * 3];
        cy += s.position[i * 3 + 1];
        cz += s.position[i * 3 + 2];
      }
      cx /= count;
      cy /= count;
      cz /= count;
      let r = 0;
      for (let k = first; k < first + count; k++) {
        const i = order[k];
        r = Math.max(
          r,
          Math.hypot(
            s.position[i * 3] - cx,
            s.position[i * 3 + 1] - cy,
            s.position[i * 3 + 2] - cz,
          ) + s.radius[i],
        );
      }
      return { vao, count, object, centre: [cx, cy, cz] as Vec3, radius: r };
    });
    gl.bindVertexArray(null);

    // Object poses: three rows of a 3x4 matrix per object, plus a spare texel.
    this.objectMatrices = new Float32Array(room.objects.length * 16);
    for (const [i, o] of room.objects.entries()) this.setObjectPose(i, o.position, o.rotation);
    if (this.objectTexture) gl.deleteTexture(this.objectTexture);
    this.objectTexture = createTexture(gl, {
      width: 4,
      height: room.objects.length,
      internalFormat: gl.RGBA32F,
      format: gl.RGBA,
      type: gl.FLOAT,
      data: this.objectMatrices,
    });
    this.objectsDirty = false;

    // Bulbs.
    this.lightEmitter = [];
    for (const [i, e] of room.emitters.entries()) {
      if (e.bulb && this.lightEmitter.length < MAX_LIGHTS) this.lightEmitter.push(i);
    }
    this.lightCount = this.lightEmitter.length;
    this.setupShadows(this.lightCount);
    this.setupPatches(patches);
    this.shadowsDirty = true;
  }

  /**
   * Cuts every disk off where its surface ends, in the picture and in the shadow maps, so
   * that disks do not hang over edges and narrow the openings light passes through. `rims`
   * holds eight signed bytes per surfel as `packRims` makes them; null cuts nothing.
   */
  setRims(rims: Int8Array | null): void {
    const gl = this.gl;
    const n = this.order.length;
    if (!this.rimBuffer || (rims && rims.length !== n * 8)) return;
    const data = new Int8Array(n * 8);
    for (let k = 0; k < n; k++) {
      if (rims) {
        data.set(rims.subarray(this.order[k] * 8, this.order[k] * 8 + 8), k * 8);
      } else {
        data[k * 8 + 3] = 127;
        data[k * 8 + 7] = 127;
      }
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.rimBuffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data);
    this.shadowsDirty = true;
  }

  /** Moves an object. Position and rotation are the object's pose in the world. */
  setObjectPose(index: number, position: ArrayLike<number>, rotation: ArrayLike<number>): void {
    writePoseRows(this.objectMatrices, index * 16, position, rotation);
    this.objectsDirty = true;
    this.shadowsDirty = true;
  }

  /** Sets the power of an emitter: 1 as captured, 0 off. A colour tints it. */
  setEmitterPower(index: number, power: number, tint: Vec3 = [1, 1, 1]): void {
    this.emitterPower[index * 3] = power * tint[0];
    this.emitterPower[index * 3 + 1] = power * tint[1];
    this.emitterPower[index * 3 + 2] = power * tint[2];
    this.shadowsDirty = true;
  }

  /** Object poses as the renderer holds them: 16 floats per object, three matrix rows first. */
  get poses(): Float32Array {
    return this.objectMatrices;
  }

  /** Number of patches exchanging light, or 0 without bounced light. */
  get patchCount(): number {
    return this.patches?.count ?? 0;
  }

  /** Sets the factor (rgb) by which what patch `patch` gathers is multiplied; 1 at first. */
  setPatchGain(patch: number, r: number, g: number, b: number): void {
    const p = this.patches;
    if (!p || patch >= p.count) return;
    p.gainValues[patch * 4] = r;
    p.gainValues[patch * 4 + 1] = g;
    p.gainValues[patch * 4 + 2] = b;
    p.gainDirty = true;
  }

  /** Uploads one row of form factors: what patch `row` receives from every patch. */
  setFormFactorRow(row: number, values: Float32Array): void {
    const p = this.patches;
    if (!p) return;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, p.formFactors);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, row, p.count, 1, gl.RED, gl.FLOAT, values);
  }

  /** Uploads one column of form factors: what every patch receives from patch `column`. */
  setFormFactorColumn(column: number, values: Float32Array): void {
    const p = this.patches;
    if (!p) return;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, p.formFactors);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, column, 0, 1, p.count, gl.RED, gl.FLOAT, values);
  }

  private setupPatches(data: PatchData | null): void {
    const gl = this.gl;
    if (this.patches) {
      const p = this.patches;
      for (const t of [
        p.position,
        p.normal,
        p.albedo,
        p.emission,
        p.samplePosition,
        p.sampleNormal,
        p.gain,
        p.formFactors,
        p.direct,
        ...p.indirect,
        ...p.radiosity,
      ])
        gl.deleteTexture(t);
      for (const f of [p.directFbo, ...p.fbo]) gl.deleteFramebuffer(f);
      this.patches = null;
    }
    if (!data || data.count === 0) return;
    const width = 64;
    const height = Math.ceil(data.count / width);
    const texels = width * height;
    const pos = new Float32Array(texels * 4);
    const nor = new Float32Array(texels * 4);
    const alb = new Float32Array(texels * 4);
    const emi = new Float32Array(texels * 4);
    const gain = new Float32Array(texels * 4).fill(1);
    for (let i = 0; i < data.count; i++) {
      pos.set(data.position.subarray(i * 3, i * 3 + 3), i * 4);
      pos[i * 4 + 3] = data.object[i];
      nor.set(data.normal.subarray(i * 3, i * 3 + 3), i * 4);
      nor[i * 4 + 3] = data.radius[i];
      alb.set(data.albedo.subarray(i * 3, i * 3 + 3), i * 4);
      alb[i * 4 + 3] = data.emitter[i];
      emi.set(data.emission.subarray(i * 3, i * 3 + 3), i * 4);
    }
    // Sample points: xyz and 1 where there is one.
    const K = PATCH_SAMPLES;
    const samplePos = new Float32Array(texels * K * 4);
    const sampleNor = new Float32Array(texels * K * 4);
    for (let i = 0; i < data.count; i++) {
      const n = data.samples ? Math.min(K, data.samples.count[i]) : 1;
      for (let k = 0; k < n; k++) {
        const to = (i * K + k) * 4;
        if (data.samples) {
          const from = (i * K + k) * 3;
          samplePos.set(data.samples.position.subarray(from, from + 3), to);
          sampleNor.set(data.samples.normal.subarray(from, from + 3), to);
        } else {
          samplePos.set(data.position.subarray(i * 3, i * 3 + 3), to);
          sampleNor.set(data.normal.subarray(i * 3, i * 3 + 3), to);
        }
        samplePos[to + 3] = 1;
      }
    }
    const sampleTexture = (d: Float32Array) =>
      createTexture(gl, {
        width: width * K,
        height,
        internalFormat: gl.RGBA32F,
        format: gl.RGBA,
        type: gl.FLOAT,
        data: d,
      });
    const f32 = (d: Float32Array) =>
      createTexture(gl, {
        width,
        height,
        internalFormat: gl.RGBA32F,
        format: gl.RGBA,
        type: gl.FLOAT,
        data: d,
      });
    const target = () =>
      createTexture(gl, {
        width,
        height,
        internalFormat: gl.RGBA16F,
        format: gl.RGBA,
        type: gl.HALF_FLOAT,
      });
    // Half floats are enough here: the smallest factors that matter are around 1e-6, and
    // half-float steps near zero are 6e-8.
    const formFactors = createTexture(gl, {
      width: data.count,
      height: data.count,
      internalFormat: gl.R16F,
      format: gl.RED,
      type: gl.FLOAT,
      data: null,
    });
    // Start with no transport until form factors arrive.
    gl.bindTexture(gl.TEXTURE_2D, formFactors);
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      0,
      data.count,
      data.count,
      gl.RED,
      gl.FLOAT,
      new Float32Array(data.count * data.count),
    );
    const direct = target();
    const indirect: [WebGLTexture, WebGLTexture] = [target(), target()];
    const radiosity: [WebGLTexture, WebGLTexture] = [target(), target()];
    this.patches = {
      count: data.count,
      width,
      height,
      position: f32(pos),
      normal: f32(nor),
      albedo: f32(alb),
      emission: f32(emi),
      samplePosition: sampleTexture(samplePos),
      sampleNormal: sampleTexture(sampleNor),
      gain: f32(gain),
      gainValues: gain,
      gainDirty: false,
      formFactors,
      direct,
      directFbo: createFramebuffer(gl, [direct]),
      indirect,
      radiosity,
      fbo: [
        createFramebuffer(gl, [indirect[0], radiosity[0]]),
        createFramebuffer(gl, [indirect[1], radiosity[1]]),
      ],
      flip: 0,
    };
    for (const fbo of [this.patches.directFbo, ...this.patches.fbo]) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  private setupShadows(lights: number): void {
    const gl = this.gl;
    if (this.shadow) {
      gl.deleteTexture(this.shadow.texture);
      gl.deleteFramebuffer(this.shadow.fbo);
      this.shadow = null;
    }
    const n = Math.max(1, lights);
    const width = this.shadowSize * 3;
    const height = this.shadowSize * 2 * n;
    const texture = createTexture(gl, {
      width,
      height,
      internalFormat: gl.DEPTH_COMPONENT32F,
      format: gl.DEPTH_COMPONENT,
      type: gl.FLOAT,
    });
    const fbo = createFramebuffer(gl, [], texture);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.clearDepth(1);
    gl.depthMask(true);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.shadow = { fbo, texture, width, height, lights: n };
  }

  private resize(): void {
    const gl = this.gl;
    const dpr = Math.min(this.maxPixelRatio, globalThis.devicePixelRatio || 1);
    const width = Math.max(1, Math.round(this.canvas.clientWidth * dpr));
    const height = Math.max(1, Math.round(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    if (this.gbuffer && this.gbuffer.width === width && this.gbuffer.height === height) return;
    if (this.gbuffer) {
      const g = this.gbuffer;
      for (const t of [g.albedo, g.normalDepth, g.light, g.depth]) gl.deleteTexture(t);
      gl.deleteFramebuffer(g.fbo);
    }
    const color = (float32: boolean) =>
      createTexture(gl, {
        width,
        height,
        internalFormat: float32 ? gl.RGBA32F : gl.RGBA16F,
        format: gl.RGBA,
        type: float32 ? gl.FLOAT : gl.HALF_FLOAT,
      });
    const albedo = color(false);
    // Depth sums need more precision than half floats when the extension allows blending.
    const normalDepth = color(this.floatBlend);
    const light = color(false);
    const depth = createTexture(gl, {
      width,
      height,
      internalFormat: gl.DEPTH_COMPONENT24,
      format: gl.DEPTH_COMPONENT,
      type: gl.UNSIGNED_INT,
    });
    this.gbuffer = {
      width,
      height,
      albedo,
      normalDepth,
      light,
      depth,
      fbo: createFramebuffer(gl, [albedo, normalDepth, light], depth),
    };
  }

  /** World-space position and radius of chunk bounding spheres, tested against planes. */
  private drawChunks(program: Program, planes: Float32Array | null, fraction: number): number {
    const gl = this.gl;
    const m = this.objectMatrices;
    let drawn = 0;
    for (const c of this.chunks) {
      if (planes) {
        const o = c.object * 16;
        const x = m[o] * c.centre[0] + m[o + 1] * c.centre[1] + m[o + 2] * c.centre[2] + m[o + 3];
        const y =
          m[o + 4] * c.centre[0] + m[o + 5] * c.centre[1] + m[o + 6] * c.centre[2] + m[o + 7];
        const z =
          m[o + 8] * c.centre[0] + m[o + 9] * c.centre[1] + m[o + 10] * c.centre[2] + m[o + 11];
        let outside = false;
        for (let p = 0; p < 24; p += 4) {
          if (planes[p] * x + planes[p + 1] * y + planes[p + 2] * z + planes[p + 3] < -c.radius) {
            outside = true;
            break;
          }
        }
        if (outside) continue;
      }
      const count = fraction >= 1 ? c.count : Math.max(1, Math.ceil(c.count * fraction));
      gl.bindVertexArray(c.vao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
      drawn += count;
    }
    void program;
    return drawn;
  }

  private updateLights(): void {
    const room = this.room;
    if (!room) return;
    const m = this.objectMatrices;
    for (let i = 0; i < this.lightCount; i++) {
      const e = room.emitters[this.lightEmitter[i]];
      const bulb = e.bulb!;
      const o = e.object * 16;
      const p = bulb.position;
      this.lightPos[i * 4] = m[o] * p[0] + m[o + 1] * p[1] + m[o + 2] * p[2] + m[o + 3];
      this.lightPos[i * 4 + 1] = m[o + 4] * p[0] + m[o + 5] * p[1] + m[o + 6] * p[2] + m[o + 7];
      this.lightPos[i * 4 + 2] = m[o + 8] * p[0] + m[o + 9] * p[1] + m[o + 10] * p[2] + m[o + 11];
      this.lightPos[i * 4 + 3] = bulb.radius;
      const k = this.lightEmitter[i] * 3;
      this.lightColor[i * 4] = bulb.intensity[0] * this.emitterPower[k];
      this.lightColor[i * 4 + 1] = bulb.intensity[1] * this.emitterPower[k + 1];
      this.lightColor[i * 4 + 2] = bulb.intensity[2] * this.emitterPower[k + 2];
    }
  }

  private renderShadows(): void {
    const gl = this.gl;
    const shadow = this.shadow;
    if (!shadow || this.lightCount === 0) return;
    const S = this.shadowSize;
    const near = this.shadowNear;
    const far = this.shadowFar;
    const t = this.shadowTan;
    const proj = new Float32Array(16);
    proj[0] = 1 / t;
    proj[5] = 1 / t;
    proj[10] = (far + near) / (near - far);
    proj[11] = -1;
    proj[14] = (2 * far * near) / (near - far);

    gl.bindFramebuffer(gl.FRAMEBUFFER, shadow.fbo);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LESS);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.enable(gl.SCISSOR_TEST);
    gl.colorMask(false, false, false, false);
    const prog = this.depthProgram.use();
    prog.tex('uObjects', 0, this.objectTexture);
    prog.m4('uProj', proj).f('uCullBack', 0).f('uDepthPush', 0).f('uRadiusScale', 1);
    prog.f('uRimSlack', 0);

    // Face axes: [u, v, forward], matching the lookup in the shader.
    const faces: [Vec3, Vec3, Vec3][] = [
      [
        [0, 0, 1],
        [0, 1, 0],
        [1, 0, 0],
      ],
      [
        [0, 0, -1],
        [0, 1, 0],
        [-1, 0, 0],
      ],
      [
        [1, 0, 0],
        [0, 0, 1],
        [0, 1, 0],
      ],
      [
        [1, 0, 0],
        [0, 0, -1],
        [0, -1, 0],
      ],
      [
        [-1, 0, 0],
        [0, 1, 0],
        [0, 0, 1],
      ],
      [
        [1, 0, 0],
        [0, 1, 0],
        [0, 0, -1],
      ],
    ];
    const view = new Float32Array(16);
    const viewProj = new Float32Array(16);
    const planes = new Float32Array(24);
    let drawn = 0;
    for (let i = 0; i < this.lightCount; i++) {
      const px = this.lightPos[i * 4];
      const py = this.lightPos[i * 4 + 1];
      const pz = this.lightPos[i * 4 + 2];
      const lit =
        this.lightColor[i * 4] + this.lightColor[i * 4 + 1] + this.lightColor[i * 4 + 2] > 0;
      for (let f = 0; f < 6; f++) {
        const x0 = (f % 3) * S;
        const y0 = (i * 2 + Math.floor(f / 3)) * S;
        gl.viewport(x0, y0, S, S);
        gl.scissor(x0, y0, S, S);
        gl.clear(gl.DEPTH_BUFFER_BIT);
        if (!lit) continue;
        const [u, v, fw] = faces[f];
        view[0] = u[0];
        view[4] = u[1];
        view[8] = u[2];
        view[12] = -(u[0] * px + u[1] * py + u[2] * pz);
        view[1] = v[0];
        view[5] = v[1];
        view[9] = v[2];
        view[13] = -(v[0] * px + v[1] * py + v[2] * pz);
        view[2] = -fw[0];
        view[6] = -fw[1];
        view[10] = -fw[2];
        view[14] = fw[0] * px + fw[1] * py + fw[2] * pz;
        view[3] = 0;
        view[7] = 0;
        view[11] = 0;
        view[15] = 1;
        mat4Multiply(proj, view, viewProj);
        frustumPlanes(viewProj, planes);
        prog.m4('uView', view).v3('uEye', px, py, pz);
        drawn += this.drawChunks(prog, planes, 1);
      }
    }
    this.stats.shadowSurfels = drawn;
    gl.disable(gl.SCISSOR_TEST);
    gl.colorMask(true, true, true, true);
    gl.bindVertexArray(null);
  }

  private bindShadowUniforms(prog: Program, unit: number): void {
    const gl = this.gl;
    const shadow = this.shadow!;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, shadow.texture);
    gl.bindSampler(unit, this.shadowCompare);
    gl.uniform1i(prog.loc('uShadow'), unit);
    gl.activeTexture(gl.TEXTURE0 + unit + 1);
    gl.bindTexture(gl.TEXTURE_2D, shadow.texture);
    gl.bindSampler(unit + 1, this.shadowRaw);
    gl.uniform1i(prog.loc('uShadowDepth'), unit + 1);
    prog.i('uLightCount', this.lightCount);
    gl.uniform4fv(prog.loc('uLightPos'), this.lightPos);
    gl.uniform4fv(prog.loc('uLightColor'), this.lightColor);
    prog.v4('uShadowInfo', this.shadowNear, this.shadowFar, this.shadowTan, this.shadowSize);
    prog.v2('uAtlasSize', shadow.width, shadow.height);
  }

  private unbindShadowSamplers(unit: number): void {
    this.gl.bindSampler(unit, null);
    this.gl.bindSampler(unit + 1, null);
  }

  private renderPatches(): void {
    const gl = this.gl;
    const p = this.patches;
    if (!p) return;
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.viewport(0, 0, p.width, p.height);

    gl.bindFramebuffer(gl.FRAMEBUFFER, p.directFbo);
    let prog = this.patchDirectProgram.use();
    prog
      .tex('uPatchPos', 0, p.position)
      .tex('uSamplePos', 1, p.samplePosition)
      .tex('uSampleNormal', 2, p.sampleNormal)
      .tex('uObjects', 3, this.objectTexture);
    this.bindShadowUniforms(prog, 4);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this.unbindShadowSamplers(4);

    if (p.gainDirty) {
      gl.bindTexture(gl.TEXTURE_2D, p.gain);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, p.width, p.height, gl.RGBA, gl.FLOAT, p.gainValues);
      p.gainDirty = false;
    }
    const src = p.flip;
    const dst = 1 - src;
    gl.bindFramebuffer(gl.FRAMEBUFFER, p.fbo[dst]);
    prog = this.patchBounceProgram.use();
    prog
      .tex('uFormFactors', 0, p.formFactors)
      .tex('uRadiosity', 1, p.radiosity[src])
      .tex('uDirect', 2, p.direct)
      .tex('uPatchAlbedo', 3, p.albedo)
      .tex('uPatchEmission', 4, p.emission)
      .tex('uPatchGain', 5, p.gain);
    prog.i('uPatchCount', p.count).i('uPatchWidth', p.width);
    gl.uniform3fv(prog.loc('uEmitterPower'), this.emitterPower);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    p.flip = dst;
  }

  /**
   * Reads the light of every patch back from the GPU, as of the last frame: what falls on
   * it straight from the bulbs, what it gathers from other surfaces, and what it sends out
   * (rgb per patch; irradiance for the first two, radiosity for the third). For
   * measurements and tests; it stalls the pipeline, so not for every frame.
   */
  readPatchLight(): { direct: Float32Array; gathered: Float32Array; sent: Float32Array } | null {
    const gl = this.gl;
    const p = this.patches;
    if (!p) return null;
    const texels = new Float32Array(p.width * p.height * 4);
    const read = (fbo: WebGLFramebuffer, attachment: number) => {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fbo);
      gl.readBuffer(gl.COLOR_ATTACHMENT0 + attachment);
      gl.readPixels(0, 0, p.width, p.height, gl.RGBA, gl.FLOAT, texels);
      const out = new Float32Array(p.count * 3);
      for (let i = 0; i < p.count; i++) {
        out[i * 3] = texels[i * 4];
        out[i * 3 + 1] = texels[i * 4 + 1];
        out[i * 3 + 2] = texels[i * 4 + 2];
      }
      return out;
    };
    const direct = read(p.directFbo, 0);
    const gathered = read(p.fbo[p.flip], 0);
    const sent = read(p.fbo[p.flip], 1);
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    return { direct, gathered, sent };
  }

  /** Draws one frame. */
  render(v: View): void {
    const gl = this.gl;
    if (!this.room) return;
    this.resize();
    const g = this.gbuffer!;

    if (this.objectsDirty) {
      gl.bindTexture(gl.TEXTURE_2D, this.objectTexture);
      gl.texSubImage2D(
        gl.TEXTURE_2D,
        0,
        0,
        0,
        4,
        this.room.objects.length,
        gl.RGBA,
        gl.FLOAT,
        this.objectMatrices,
      );
      this.objectsDirty = false;
    }
    this.updateLights();

    const live = this.wake > 0;
    if (live && this.shadowsDirty) {
      this.renderShadows();
      this.shadowsDirty = false;
    }
    if (live) this.renderPatches();

    const viewProj = mat4Multiply(v.proj, v.view, new Float32Array(16));
    const planes = frustumPlanes(viewProj, new Float32Array(24));

    // 1. Nearest surface per pixel, pushed back a little so that step 2 can blend around it.
    gl.bindFramebuffer(gl.FRAMEBUFFER, g.fbo);
    gl.viewport(0, 0, g.width, g.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clearDepth(1);
    gl.depthMask(true);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LESS);
    gl.disable(gl.BLEND);
    gl.colorMask(false, false, false, false);
    let prog = this.depthProgram.use();
    prog.tex('uObjects', 0, this.objectTexture);
    prog.m4('uView', v.view).m4('uProj', v.proj).v3('uEye', v.eye[0], v.eye[1], v.eye[2]);
    prog.f('uCullBack', 1).f('uDepthPush', this.blendDepth).f('uRadiusScale', 1);
    prog.f('uRimSlack', RIM_SLACK);
    this.stats.surfelsDrawn = this.drawChunks(prog, planes, 1);

    // 2. Blend the attributes of everything within the pushed-back depth.
    gl.colorMask(true, true, true, true);
    gl.depthMask(false);
    gl.depthFunc(gl.LEQUAL);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    prog = this.accumProgram.use();
    prog.tex('uObjects', 0, this.objectTexture);
    const p = this.patches;
    prog.tex('uPatchLight', 1, p ? p.indirect[p.flip] : this.blackTexture);
    prog.i('uPatchWidth', p ? p.width : 1);
    gl.uniform3fv(prog.loc('uEmitterPower'), this.emitterPower);
    prog.m4('uView', v.view).m4('uProj', v.proj).v3('uEye', v.eye[0], v.eye[1], v.eye[2]);
    prog.f('uCullBack', 1).f('uDepthPush', 0).f('uRadiusScale', 1).f('uWake', this.wake);
    prog.f('uRimSlack', RIM_SLACK);
    this.drawChunks(prog, planes, 1);
    gl.bindVertexArray(null);
    gl.disable(gl.BLEND);
    gl.depthMask(true);
    gl.disable(gl.DEPTH_TEST);

    // 3. Resolve and light.
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    prog = this.lightingProgram.use();
    prog
      .tex('uAlbedo', 0, g.albedo)
      .tex('uNormalDepth', 1, g.normalDepth)
      .tex('uLight', 2, g.light);
    const invView = mat4Invert(v.view) ?? new Float32Array(16);
    prog.m4('uInvView', invView);
    prog.v4('uProjInfo', 1 / v.proj[0], 1 / v.proj[5], v.proj[8], v.proj[9]);
    prog.f('uWake', this.wake).f('uExposure', this.exposure);
    prog.v3('uBackground', this.background[0], this.background[1], this.background[2]);
    prog.i('uDebug', ['final', 'albedo', 'normals', 'direct', 'indirect'].indexOf(this.debugView));
    this.bindShadowUniforms(prog, 3);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this.unbindShadowSamplers(3);
  }

  /** World position of a bulb, by emitter index, or null when the emitter has no bulb. */
  bulbPosition(emitter: number): Vec3 | null {
    const i = this.lightEmitter.indexOf(emitter);
    if (i < 0) return null;
    this.updateLights();
    return [this.lightPos[i * 4], this.lightPos[i * 4 + 1], this.lightPos[i * 4 + 2]];
  }
}

/** Six frustum planes (inside is positive) from a view-projection matrix. */
export function frustumPlanes(m: Mat4, out: Float32Array): Float32Array {
  const row = (r: number, c: number) => m[c * 4 + r];
  const set = (i: number, a: number, b: number, c: number, d: number) => {
    const l = Math.hypot(a, b, c) || 1;
    out[i * 4] = a / l;
    out[i * 4 + 1] = b / l;
    out[i * 4 + 2] = c / l;
    out[i * 4 + 3] = d / l;
  };
  for (let s = 0; s < 3; s++) {
    set(
      s * 2,
      row(3, 0) + row(s, 0),
      row(3, 1) + row(s, 1),
      row(3, 2) + row(s, 2),
      row(3, 3) + row(s, 3),
    );
    set(
      s * 2 + 1,
      row(3, 0) - row(s, 0),
      row(3, 1) - row(s, 1),
      row(3, 2) - row(s, 2),
      row(3, 3) - row(s, 3),
    );
  }
  return out;
}

export type { Quat };
