/**
 * WebGL2 helpers for the probes of the debug page. A probe draws with no
 * vertex buffer (the corners come from `gl_VertexID`), so a driver that
 * misreads vertex buffers cannot spoil the other probes, and it reads back
 * 32-bit words from an integer target, so it compares exact bits and not
 * colours. Every fragment shader of a probe declares `precision highp int`:
 * the default int precision of a fragment shader is mediump, which a GPU
 * with 16-bit integers (Adreno) keeps to 16 bits, so a word written to an
 * output without highp loses its upper half there.
 */
import type { Row } from './types';
import { CheckError, errorText } from './util';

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

/**
 * Compiles and links two shaders; throws with the stage that failed. The
 * driver's log is not read: it can name the GPU's driver and its paths.
 */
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
      throw new CheckError(
        type === gl.VERTEX_SHADER
          ? 'the vertex shader did not compile'
          : 'the fragment shader did not compile'
      );
    }

    gl.attachShader(program, shader);
  }

  gl.linkProgram(program);

  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new CheckError('the program did not link');
  }

  return program;
}

/** A program that draws the full-screen triangle with this fragment shader. */
export function fullScreenProgram(gl: Gl, fragmentSource: string) {
  return compileProgram(gl, FULL_SCREEN_VERTEX, fragmentSource);
}

const programsByContext = new WeakMap<Gl, Map<string, WebGLProgram>>();

/**
 * A program compiled once per context and kept: the format probes draw the
 * same few shaders many times, and a phone compiles slowly. A failed compile
 * throws each time, with the stage that failed.
 */
export function cachedProgram(gl: Gl, fragmentSource: string): WebGLProgram {
  const programs = programsByContext.get(gl) ?? new Map();
  let program = programs.get(fragmentSource);

  if (!program) {
    program = fullScreenProgram(gl, fragmentSource);
    programs.set(fragmentSource, program);
    programsByContext.set(gl, programs);
  }

  return program;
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
    throw new CheckError('the RGBA32UI target is not complete');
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

/** The name of a framebuffer status. */
export function glStatusName(gl: Gl, status: number): string {
  const names: Record<number, string> = {
    [gl.FRAMEBUFFER_COMPLETE]: 'complete',
    [gl.FRAMEBUFFER_INCOMPLETE_ATTACHMENT]: 'INCOMPLETE_ATTACHMENT',
    [gl.FRAMEBUFFER_INCOMPLETE_MISSING_ATTACHMENT]:
      'INCOMPLETE_MISSING_ATTACHMENT',
    [gl.FRAMEBUFFER_INCOMPLETE_DIMENSIONS]: 'INCOMPLETE_DIMENSIONS',
    [gl.FRAMEBUFFER_UNSUPPORTED]: 'UNSUPPORTED',
    [gl.FRAMEBUFFER_INCOMPLETE_MULTISAMPLE]: 'INCOMPLETE_MULTISAMPLE',
  };

  return names[status] ?? `0x${status.toString(16)}`;
}

/** A word as eight hex digits. */
export const hex = (word: number) =>
  `0x${(word >>> 0).toString(16).toUpperCase().padStart(8, '0')}`;

/** A number in a few characters: whole numbers whole, others to 5 digits. */
export function short(value: number): string {
  if (Number.isNaN(value)) {
    return 'NaN';
  }

  if (!Number.isFinite(value)) {
    return value > 0 ? 'Inf' : '-Inf';
  }

  return Number.isInteger(value) && Math.abs(value) < 1e9
    ? String(value)
    : value.toPrecision(5).replace(/\.?0+(e|$)/, '$1');
}

/** Numbers as a short list: `[0.25, 0.5]`. */
export const list = (values: ArrayLike<number>) =>
  `[${Array.from(values, short).join(', ')}]`;

const CAPABILITIES = [
  'BLEND',
  'CULL_FACE',
  'DEPTH_TEST',
  'POLYGON_OFFSET_FILL',
  'RASTERIZER_DISCARD',
  'SAMPLE_ALPHA_TO_COVERAGE',
  'SAMPLE_COVERAGE',
  'SCISSOR_TEST',
  'STENCIL_TEST',
] as const;

/** The pixel store values a probe needs, which are WebGL's defaults. */
const PIXEL_STORE = {
  PACK_ALIGNMENT: 4,
  PACK_ROW_LENGTH: 0,
  PACK_SKIP_PIXELS: 0,
  PACK_SKIP_ROWS: 0,
  UNPACK_ALIGNMENT: 4,
  UNPACK_ROW_LENGTH: 0,
  UNPACK_IMAGE_HEIGHT: 0,
  UNPACK_SKIP_PIXELS: 0,
  UNPACK_SKIP_ROWS: 0,
  UNPACK_SKIP_IMAGES: 0,
  UNPACK_FLIP_Y_WEBGL: false,
  UNPACK_PREMULTIPLY_ALPHA_WEBGL: false,
} as const;

/**
 * Sets the state a probe relies on (the state Cornerstone's own probe sets)
 * and returns what an earlier check had left otherwise, as evidence: a probe
 * that reads wrong after another left a sampler object or a pixel store value
 * is a fault of the page, not of the device.
 */
export function resetProbeState(gl: Gl): string[] {
  const left: string[] = [];
  const names = gl as unknown as Record<string, number>;
  const units = Math.min(
    32,
    Number(gl.getParameter(gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS)) || 0
  );

  if (gl.getParameter(gl.ACTIVE_TEXTURE) !== gl.TEXTURE0) {
    left.push('active texture unit');
  }

  for (let unit = 0; unit < units; unit++) {
    gl.activeTexture(gl.TEXTURE0 + unit);

    if (gl.getParameter(gl.SAMPLER_BINDING)) {
      left.push(`sampler on unit ${unit}`);
    }

    gl.bindSampler(unit, null);
  }

  gl.activeTexture(gl.TEXTURE0);

  for (const [name, binding] of [
    ['program', gl.CURRENT_PROGRAM],
    ['framebuffer', gl.FRAMEBUFFER_BINDING],
    ['vertex array', gl.VERTEX_ARRAY_BINDING],
    ['unpack buffer', gl.PIXEL_UNPACK_BUFFER_BINDING],
    ['pack buffer', gl.PIXEL_PACK_BUFFER_BINDING],
  ] as const) {
    if (gl.getParameter(binding)) {
      left.push(name);
    }
  }

  gl.useProgram(null);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.bindVertexArray(null);
  gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, null);
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);

  for (const name of CAPABILITIES) {
    if (gl.isEnabled(names[name])) {
      left.push(name);
    }

    gl.disable(names[name]);
  }

  // Dithering is on by default and could move a byte of an RGBA8 target.
  gl.disable(gl.DITHER);

  const mask = gl.getParameter(gl.COLOR_WRITEMASK) as boolean[];

  if (mask?.some((on) => !on)) {
    left.push('colour mask');
  }

  gl.colorMask(true, true, true, true);

  for (const [name, value] of Object.entries(PIXEL_STORE)) {
    const now = gl.getParameter(names[name]);

    if (now !== value) {
      left.push(`${name} ${String(now)}`);
    }

    gl.pixelStorei(names[name], Number(value));
  }

  return left;
}

/** Packs a word into the four bytes of an RGBA8 pixel; needs highp int. */
export const PACK_WORD = `vec4 packWord(highp uint bits) {
  return vec4(float(bits >> 24u), float((bits >> 16u) & 255u), float((bits >> 8u) & 255u), float(bits & 255u)) / 255.0;
}`;

/** A render target of any colour format, with its framebuffer bound. */
export function createTarget(
  gl: Gl,
  internalFormat: number,
  width: number,
  height: number
): Target {
  const sampled = gl.getParameter(gl.TEXTURE_BINDING_2D);
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texStorage2D(gl.TEXTURE_2D, 1, internalFormat, width, height);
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

  const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);

  if (status !== gl.FRAMEBUFFER_COMPLETE) {
    deleteTarget(gl, { framebuffer, texture, width, height });
    throw new CheckError(
      `the target is not complete: ${glStatusName(gl, status)}`
    );
  }

  gl.viewport(0, 0, width, height);

  return { framebuffer, texture, width, height };
}

/** The words packed into the bytes of the bound RGBA8 target. */
export function readPackedWords(gl: Gl, target: Target): Uint32Array {
  const bytes = new Uint8Array(target.width * target.height * 4);
  gl.readPixels(
    0,
    0,
    target.width,
    target.height,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    bytes
  );

  return Uint32Array.from(
    { length: target.width * target.height },
    (_, i) =>
      ((bytes[i * 4] << 24) |
        (bytes[i * 4 + 1] << 16) |
        (bytes[i * 4 + 2] << 8) |
        bytes[i * 4 + 3]) >>>
      0
  );
}

/** The four floats of every pixel of the bound RGBA32F target. */
export function readFloats(gl: Gl, target: Target): Float32Array {
  const values = new Float32Array(target.width * target.height * 4);
  gl.readPixels(0, 0, target.width, target.height, gl.RGBA, gl.FLOAT, values);

  return values;
}

/** How one way of reading a shader's result back did with known words. */
export type PathCheck = { ok: boolean; detail: string };

export type ReadbackPaths = {
  /** An RGBA32UI target and a highp output: the path of every probe. */
  uint: PathCheck;
  /** The same target with the default int precision of a fragment shader. */
  uintDefault: PathCheck & { bits?: 32 | 16 | 'clamped' };
  /** Words packed into an RGBA8 target, as Cornerstone's own probe reads. */
  rgba8: PathCheck;
  /** An RGBA32F target, where float targets are renderable. */
  float?: PathCheck;
};

const WORDS = [0x3f800000, 0xdeadbeef, 0xfffffffe, 0x00012345];
const pathsByContext = new WeakMap<Gl, ReadbackPaths>();

function drawProgram(gl: Gl, source: string, target: () => Target) {
  let program: WebGLProgram | undefined;
  let made: Target | undefined;

  try {
    program = fullScreenProgram(gl, source);
    made = target();
    gl.useProgram(program);
    drawFullScreen(gl);

    return made;
  } finally {
    gl.deleteProgram(program);
  }
}

function wordsCheck(read: ArrayLike<number>, error: number, gl: Gl) {
  const ok =
    error === gl.NO_ERROR && WORDS.every((word, i) => read[i] === word);

  return {
    ok,
    detail: ok
      ? 'right'
      : error !== gl.NO_ERROR
        ? `GL error ${glErrorName(gl, error)}`
        : `drew ${Array.from(WORDS, hex).join(' ')}, read ${Array.from(read, hex).join(' ')}`,
  };
}

/**
 * Saves the step a probe starts in the run the page keeps, so a reload
 * during it names it (`CheckContext.step`): the probes' own words only.
 */
export type StepSaver = (words: string) => void;

/** A probe run on its own, as in a test, saves no step. */
export const NO_STEPS: StepSaver = () => undefined;

/**
 * Draws known values through each readback path once per context: a probe
 * whose path fails here cannot judge the device, and the default precision
 * row shows what an output without highp keeps on this GPU. Each path is a
 * step of the probe that draws it first, named as its row.
 */
export function readbackPaths(
  gl: Gl,
  step: StepSaver = NO_STEPS
): ReadbackPaths {
  const known = pathsByContext.get(gl);

  if (known) {
    return known;
  }

  const constant = `uvec4(${WORDS.map((word) => `${word}u`).join(', ')})`;
  const attempt = (run: () => PathCheck): PathCheck => {
    clearErrors(gl);

    try {
      return run();
    } catch (error) {
      return { ok: false, detail: errorText(error) };
    } finally {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
  };
  const uintPath = (declaration: string) =>
    attempt(() => {
      const target = drawProgram(
        gl,
        `#version 300 es
precision highp float;
${declaration}
void main() { result = ${constant}; }`,
        () => createUintTarget(gl, 1, 1)
      );
      const read = readWords(gl, target);
      const checked = wordsCheck(read, gl.getError(), gl);
      deleteTarget(gl, target);

      return { ...checked, read };
    });
  step('Readback: RGBA32UI target, highp output');
  const uint = uintPath('precision highp int;\nout highp uvec4 result;');
  step('Integer output without highp');
  const fallback = uintPath('out uvec4 result;') as PathCheck & {
    read?: Uint32Array;
  };
  const read = fallback.read;
  const bits = !read
    ? undefined
    : WORDS.every((word, i) => read[i] === word)
      ? 32
      : WORDS.every((word, i) => read[i] === (word & 0xffff))
        ? 16
        : WORDS.every((word, i) => read[i] === Math.min(word, 0xffff))
          ? 'clamped'
          : undefined;
  step('Readback: RGBA8 target, bytes packed');
  const rgba8 = attempt(() => {
    const target = drawProgram(
      gl,
      `#version 300 es
precision highp float;
precision highp int;
out highp vec4 color;
${PACK_WORD}
void main() {
  uvec4 words = ${constant};
  int i = int(gl_FragCoord.x);
  color = packWord(i == 0 ? words.x : i == 1 ? words.y : i == 2 ? words.z : words.w);
}`,
      () => createTarget(gl, gl.RGBA8, 4, 1)
    );
    const words = readPackedWords(gl, target);
    const checked = wordsCheck(words, gl.getError(), gl);
    deleteTarget(gl, target);

    return checked;
  });
  const paths: ReadbackPaths = {
    uint: { ok: uint.ok, detail: uint.detail },
    uintDefault: {
      ok: fallback.ok,
      detail:
        bits === 32
          ? 'keeps all 32 bits'
          : bits === 16
            ? 'keeps the low 16 bits'
            : bits === 'clamped'
              ? 'clamps to 0xFFFF'
              : fallback.detail,
      bits,
    },
    rgba8,
  };

  if (gl.getExtension('EXT_color_buffer_float')) {
    step('Readback: RGBA32F target');
    paths.float = attempt(() => {
      const target = drawProgram(
        gl,
        `#version 300 es
precision highp float;
out highp vec4 color;
void main() { color = vec4(1234.5, -2.0, 0.333333343, 3.0e38); }`,
        () => createTarget(gl, gl.RGBA32F, 1, 1)
      );
      const values = readFloats(gl, target);
      const expected = [
        1234.5,
        -2,
        Math.fround(0.333333343),
        Math.fround(3e38),
      ];
      const error = gl.getError();
      const ok =
        error === gl.NO_ERROR &&
        expected.every((value, i) => values[i] === value);
      deleteTarget(gl, target);

      return {
        ok,
        detail: ok
          ? 'right'
          : error !== gl.NO_ERROR
            ? `GL error ${glErrorName(gl, error)}`
            : `drew ${list(expected)}, read ${list(values)}`,
      };
    });
  }

  pathsByContext.set(gl, paths);

  return paths;
}

/** A row of the state a probe found and reset. */
export function stateRow(left: string[]): Row {
  return {
    name: 'State before the probe',
    value: left.length ? `reset: ${left.join(', ')}` : 'clean',
  };
}

/** The rows of the readback check, for a probe's table. */
export function readbackRows(paths: ReadbackPaths): Row[] {
  return [
    {
      name: 'Readback: RGBA32UI target, highp output',
      ok: paths.uint.ok,
      value: paths.uint.detail,
    },
    {
      name: 'Readback: RGBA8 target, bytes packed',
      ok: paths.rgba8.ok,
      value: paths.rgba8.detail,
    },
    ...(paths.float
      ? [
          {
            name: 'Readback: RGBA32F target',
            ok: paths.float.ok,
            value: paths.float.detail,
          },
        ]
      : []),
    {
      name: 'Integer output without highp',
      value: paths.uintDefault.detail,
    },
  ];
}
