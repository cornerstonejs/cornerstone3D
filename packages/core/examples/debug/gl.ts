/**
 * WebGL2 helpers for the probes of the debug page. A probe draws with no
 * vertex buffer (the corners come from `gl_VertexID`), so a driver that
 * misreads vertex buffers cannot spoil the other probes, and it reads back
 * 32-bit words from an integer target, so it compares exact bits and not
 * colours.
 */
export type Gl = WebGL2RenderingContext;

export type GlProbe = { canvas: HTMLCanvasElement; gl: Gl };

/** A WebGL2 context of its own, or undefined where the browser refuses one. */
export function createGl(
  width = 16,
  height = 16,
  attributes: WebGLContextAttributes = {}
): GlProbe | undefined {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;

  let gl: Gl | null = null;

  try {
    gl = canvas.getContext('webgl2', {
      antialias: false,
      preserveDrawingBuffer: true,
      ...attributes,
    }) as Gl | null;
  } catch {
    gl = null;
  }

  return gl ? { canvas, gl } : undefined;
}

let shared: GlProbe | undefined;

/**
 * The one context that the probes share, 64 x 64. A browser counts a
 * context until it is collected, even after `loseContext`, and Safari loses
 * the oldest past 16, so a context per probe would cost Cornerstone its own.
 * A probe leaves it as it found it: nothing bound, blending off.
 */
export function probeGl(): GlProbe | undefined {
  if (shared?.gl.isContextLost()) {
    shared = undefined;
  }

  shared ??= createGl(64, 64);

  return shared;
}

/** Gives the shared context back, at the end of a run. */
export function releaseProbeGl(): void {
  releaseGl(shared?.gl);
  shared = undefined;
}

/** Gives a context back at once: a phone allows only a few. */
export function releaseGl(gl: Gl | undefined): void {
  try {
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  } catch {
    // A context that is gone already needs nothing.
  }
}

/** A full-screen triangle from `gl_VertexID`, with no vertex buffer. */
export const FULL_SCREEN_VERTEX = `#version 300 es
void main() {
  vec2 corner = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
}`;

/** Compiles and links two shaders; throws with the driver's log. */
export function compileProgram(
  gl: Gl,
  vertexSource: string,
  fragmentSource: string
): WebGLProgram {
  const program = gl.createProgram();

  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertexSource],
    [gl.FRAGMENT_SHADER, fragmentSource],
  ] as const) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);

    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      throw new Error(
        `shader: ${(gl.getShaderInfoLog(shader) ?? '').trim().slice(0, 200)}`
      );
    }

    gl.attachShader(program, shader);
  }

  gl.linkProgram(program);

  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(
      `link: ${(gl.getProgramInfoLog(program) ?? '').trim().slice(0, 200)}`
    );
  }

  return program;
}

/** A program that draws the full-screen triangle with this fragment shader. */
export function fullScreenProgram(gl: Gl, fragmentSource: string) {
  return compileProgram(gl, FULL_SCREEN_VERTEX, fragmentSource);
}

/** Draws the full-screen triangle of the program in use. */
export function drawFullScreen(gl: Gl): void {
  gl.drawArrays(gl.TRIANGLES, 0, 3);
}

export type Target = {
  framebuffer: WebGLFramebuffer;
  texture: WebGLTexture;
  width: number;
  height: number;
};

/**
 * An RGBA32UI render target: what a probe shader writes there is read back
 * word for word.
 */
export function createUintTarget(gl: Gl, width: number, height: number) {
  // The 2D texture that a probe samples stays bound.
  const sampled = gl.getParameter(gl.TEXTURE_BINDING_2D);
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32UI, width, height);
  gl.bindTexture(gl.TEXTURE_2D, sampled);
  const framebuffer = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  gl.framebufferTexture2D(
    gl.FRAMEBUFFER,
    gl.COLOR_ATTACHMENT0,
    gl.TEXTURE_2D,
    texture,
    0
  );

  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
    throw new Error('the RGBA32UI target is not complete');
  }

  gl.viewport(0, 0, width, height);

  return { framebuffer, texture, width, height } as Target;
}

/** The four words of every pixel of the bound RGBA32UI target. */
export function readWords(gl: Gl, target: Target): Uint32Array {
  const words = new Uint32Array(target.width * target.height * 4);
  gl.readPixels(
    0,
    0,
    target.width,
    target.height,
    gl.RGBA_INTEGER,
    gl.UNSIGNED_INT,
    words
  );

  return words;
}

export function deleteTarget(gl: Gl, target: Target | undefined): void {
  if (target) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(target.framebuffer);
    gl.deleteTexture(target.texture);
  }
}

/** The word as the float it holds. */
export function wordToFloat(word: number): number {
  const view = new DataView(new ArrayBuffer(4));
  view.setUint32(0, word);

  return view.getFloat32(0);
}

/** The bits of a 32-bit float. */
export function floatToWord(value: number): number {
  const view = new DataView(new ArrayBuffer(4));
  view.setFloat32(0, value);

  return view.getUint32(0);
}

/** The half float nearest to a value (round to nearest even), as a number. */
export function roundToHalf(value: number): number {
  return halfToFloat(floatToHalf(value));
}

/** The 16 bits of the half float nearest to a value. */
export function floatToHalf(value: number): number {
  const word = floatToWord(value);
  const sign = (word >>> 16) & 0x8000;
  const exponent = (word >>> 23) & 0xff;
  let mantissa = word & 0x7fffff;

  if (exponent === 0xff) {
    return sign | 0x7c00 | (mantissa ? 0x200 : 0);
  }

  let halfExponent = exponent - 127 + 15;

  if (halfExponent >= 0x1f) {
    return sign | 0x7c00;
  }

  if (halfExponent <= 0) {
    if (halfExponent < -10) {
      return sign;
    }

    mantissa |= 0x800000;
    const shift = 14 - halfExponent;
    const half = mantissa >>> shift;
    const rest = mantissa & ((1 << shift) - 1);
    const middle = 1 << (shift - 1);
    const rounded =
      rest > middle || (rest === middle && half & 1) ? half + 1 : half;

    return sign | rounded;
  }

  let half = (halfExponent << 10) | (mantissa >>> 13);
  const rest = mantissa & 0x1fff;

  if (rest > 0x1000 || (rest === 0x1000 && half & 1)) {
    half++;
  }

  halfExponent = half >>> 10;

  return sign | (halfExponent >= 0x1f ? 0x7c00 : half);
}

export function halfToFloat(half: number): number {
  const sign = half & 0x8000 ? -1 : 1;
  const exponent = (half >>> 10) & 0x1f;
  const mantissa = half & 0x3ff;

  if (exponent === 0) {
    return sign * mantissa * 2 ** -24;
  }

  if (exponent === 0x1f) {
    return mantissa ? NaN : sign * Infinity;
  }

  return sign * (1 + mantissa / 1024) * 2 ** (exponent - 15);
}

/** The GL error names a probe reports. */
export function glErrorName(gl: Gl, error: number): string {
  const names: Record<number, string> = {
    [gl.NO_ERROR]: 'none',
    [gl.INVALID_ENUM]: 'INVALID_ENUM',
    [gl.INVALID_VALUE]: 'INVALID_VALUE',
    [gl.INVALID_OPERATION]: 'INVALID_OPERATION',
    [gl.INVALID_FRAMEBUFFER_OPERATION]: 'INVALID_FRAMEBUFFER_OPERATION',
    [gl.OUT_OF_MEMORY]: 'OUT_OF_MEMORY',
    [gl.CONTEXT_LOST_WEBGL]: 'CONTEXT_LOST',
  };

  return names[error] ?? `0x${error.toString(16)}`;
}

/** Clears the error queue, so the next `getError` belongs to the next call. */
export function clearErrors(gl: Gl): void {
  for (let i = 0; i < 8 && gl.getError() !== gl.NO_ERROR; i++) {
    // Drain.
  }
}
