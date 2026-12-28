/**
 * Thin helpers over WebGL2: programs with cached uniform locations, textures and framebuffers.
 */

export type GL = WebGL2RenderingContext;

export class Program {
  readonly gl: GL;
  readonly handle: WebGLProgram;
  private readonly uniforms = new Map<string, WebGLUniformLocation | null>();

  constructor(gl: GL, vertex: string, fragment: string, label = 'program') {
    this.gl = gl;
    const vs = compile(gl, gl.VERTEX_SHADER, vertex, `${label} (vertex)`);
    const fs = compile(gl, gl.FRAGMENT_SHADER, fragment, `${label} (fragment)`);
    const program = gl.createProgram();
    if (!program) throw new Error('WebGL: could not create a program.');
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(`WebGL: linking ${label} failed: ${gl.getProgramInfoLog(program)}`);
    }
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    this.handle = program;
  }

  use(): this {
    this.gl.useProgram(this.handle);
    return this;
  }

  loc(name: string): WebGLUniformLocation | null {
    let l = this.uniforms.get(name);
    if (l === undefined) {
      l = this.gl.getUniformLocation(this.handle, name);
      this.uniforms.set(name, l);
    }
    return l;
  }

  f(name: string, x: number): this {
    this.gl.uniform1f(this.loc(name), x);
    return this;
  }
  i(name: string, x: number): this {
    this.gl.uniform1i(this.loc(name), x);
    return this;
  }
  v2(name: string, x: number, y: number): this {
    this.gl.uniform2f(this.loc(name), x, y);
    return this;
  }
  v3(name: string, x: number, y: number, z: number): this {
    this.gl.uniform3f(this.loc(name), x, y, z);
    return this;
  }
  v4(name: string, x: number, y: number, z: number, w: number): this {
    this.gl.uniform4f(this.loc(name), x, y, z, w);
    return this;
  }
  fv3(name: string, v: Float32Array): this {
    this.gl.uniform3fv(this.loc(name), v);
    return this;
  }
  fv4(name: string, v: Float32Array): this {
    this.gl.uniform4fv(this.loc(name), v);
    return this;
  }
  m4(name: string, m: Float32Array): this {
    this.gl.uniformMatrix4fv(this.loc(name), false, m);
    return this;
  }
  /** Binds a texture to a unit and points the sampler uniform at it. */
  tex(
    name: string,
    unit: number,
    texture: WebGLTexture | null,
    target: number = this.gl.TEXTURE_2D,
  ): this {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(target, texture);
    gl.uniform1i(this.loc(name), unit);
    return this;
  }
}

function compile(gl: GL, type: number, source: string, label: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('WebGL: could not create a shader.');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) ?? '';
    const numbered = source
      .split('\n')
      .map((line, i) => `${String(i + 1).padStart(4)}: ${line}`)
      .join('\n');
    throw new Error(`WebGL: compiling ${label} failed:\n${log}\n${numbered}`);
  }
  return shader;
}

export interface TextureSpec {
  width: number;
  height: number;
  internalFormat: number;
  format: number;
  type: number;
  filter?: number;
  wrap?: number;
  data?: ArrayBufferView | null;
}

export function createTexture(gl: GL, spec: TextureSpec): WebGLTexture {
  const texture = gl.createTexture();
  if (!texture) throw new Error('WebGL: could not create a texture.');
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    spec.internalFormat,
    spec.width,
    spec.height,
    0,
    spec.format,
    spec.type,
    spec.data ?? null,
  );
  const filter = spec.filter ?? gl.NEAREST;
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  const wrap = spec.wrap ?? gl.CLAMP_TO_EDGE;
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
  return texture;
}

export function createFramebuffer(
  gl: GL,
  colors: WebGLTexture[],
  depth?: WebGLTexture | null,
): WebGLFramebuffer {
  const fbo = gl.createFramebuffer();
  if (!fbo) throw new Error('WebGL: could not create a framebuffer.');
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  colors.forEach((t, i) => {
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0);
  });
  if (depth) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth, 0);
  gl.drawBuffers(colors.length ? colors.map((_, i) => gl.COLOR_ATTACHMENT0 + i) : [gl.NONE]);
  const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
  if (status !== gl.FRAMEBUFFER_COMPLETE) {
    throw new Error(`WebGL: framebuffer incomplete (status 0x${status.toString(16)}).`);
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return fbo;
}
