/**
 * The texture formats Cornerstone uses, really tried: each is created,
 * filled with a known pattern, read back through a framebuffer without
 * sampling, sampled with `texelFetch` and `texture()` into an integer target
 * and with `texture()` into an RGBA8 target (as Cornerstone's own probe
 * reads), and compared bit for bit. Linear filtering is tried between two
 * texels, and each render target is drawn into and read back. The 3D size
 * test allocates real textures up to a memory cap, which is lower on a phone.
 */
import type { Gl, ReadbackPaths, StepSaver, Target } from './gl';
import {
  NO_STEPS,
  PACK_WORD,
  cachedProgram,
  clearErrors,
  createTarget,
  createUintTarget,
  deleteTarget,
  drawFullScreen,
  floatToHalf,
  fullScreenProgram,
  glErrorName,
  glStatusName,
  list,
  probeGl,
  readPackedWords,
  readWords,
  readbackPaths,
  readbackRows,
  resetProbeState,
  roundToHalf,
  short,
  stateRow,
  wordToFloat,
} from './gl';
import type { CheckContext, CheckOutcome, Row } from './types';
import { CheckError, errorText, isPhoneLike, megabytes } from './util';

type Kind = 'float' | 'int' | 'uint';

/** How the GPU returns a stored value. */
type Decode =
  | 'unorm8'
  | 'unorm16'
  | 'snorm16'
  | 'half'
  /** Converted to half by the driver, which may round either way. */
  | 'halfFromFloat'
  | 'float'
  | 'int';

type FormatSpec = {
  name: string;
  /** What Cornerstone keeps in it. */
  use: string;
  internalFormat: (gl: Gl) => number | undefined;
  format: (gl: Gl) => number;
  type: (gl: Gl) => number;
  channels: number;
  kind: Kind;
  decode: Decode;
  /** The extension the format needs. */
  needs?: string;
  /** The extension that makes LINEAR filtering legal, if not core. */
  linearNeeds?: string;
  /** Integer formats cannot be filtered at all. */
  noLinear?: boolean;
  /** The values to store, per channel; the upload converts half floats. */
  values: number[];
  /** Also tried as a 3D texture. */
  in3d?: boolean;
};

const NORM16 = 'EXT_texture_norm16';

/** The constants of EXT_texture_norm16, which TypeScript does not name. */
const R16_EXT = 0x822a;
const RGBA16_EXT = 0x805b;
const R16_SNORM_EXT = 0x8f98;

const FORMATS: FormatSpec[] = [
  {
    name: 'R8',
    use: 'labelmaps, 8-bit',
    internalFormat: (gl) => gl.R8,
    format: (gl) => gl.RED,
    type: (gl) => gl.UNSIGNED_BYTE,
    channels: 1,
    kind: 'float',
    decode: 'unorm8',
    values: [0, 1, 64, 127, 128, 200, 254, 255],
    in3d: true,
  },
  {
    name: 'RG8',
    use: '2-channel',
    internalFormat: (gl) => gl.RG8,
    format: (gl) => gl.RG,
    type: (gl) => gl.UNSIGNED_BYTE,
    channels: 2,
    kind: 'float',
    decode: 'unorm8',
    values: [0, 255, 1, 254, 127, 128, 200, 3],
  },
  {
    name: 'RGBA8',
    use: 'color images',
    internalFormat: (gl) => gl.RGBA8,
    format: (gl) => gl.RGBA,
    type: (gl) => gl.UNSIGNED_BYTE,
    channels: 4,
    kind: 'float',
    decode: 'unorm8',
    values: [0, 64, 128, 255, 255, 1, 2, 3],
    in3d: true,
  },
  {
    name: 'R16_SNORM (norm16)',
    use: 'signed 16-bit (CT)',
    internalFormat: () => R16_SNORM_EXT,
    format: (gl) => gl.RED,
    type: (gl) => gl.SHORT,
    channels: 1,
    kind: 'float',
    decode: 'snorm16',
    needs: NORM16,
    values: [-32768, -32767, -1000, -1, 0, 1, 3071, 32767],
    in3d: true,
  },
  {
    name: 'R16 (norm16)',
    use: 'unsigned 16-bit (MR)',
    internalFormat: () => R16_EXT,
    format: (gl) => gl.RED,
    type: (gl) => gl.UNSIGNED_SHORT,
    channels: 1,
    kind: 'float',
    decode: 'unorm16',
    needs: NORM16,
    values: [0, 1, 255, 256, 4095, 32768, 65534, 65535],
    in3d: true,
  },
  {
    name: 'RGBA16 (norm16)',
    use: '16-bit color',
    internalFormat: () => RGBA16_EXT,
    format: (gl) => gl.RGBA,
    type: (gl) => gl.UNSIGNED_SHORT,
    channels: 4,
    kind: 'float',
    decode: 'unorm16',
    needs: NORM16,
    values: [0, 1000, 40000, 65535, 65535, 2, 3, 4],
  },
  {
    name: 'R16F (half float data)',
    use: '16-bit fallback',
    internalFormat: (gl) => gl.R16F,
    format: (gl) => gl.RED,
    type: (gl) => gl.HALF_FLOAT,
    channels: 1,
    kind: 'float',
    decode: 'half',
    values: [0, -1024, 3071, 0.5, 1 / 3, 65504, -65504, 0.125],
    in3d: true,
  },
  {
    name: 'R16F (float data)',
    use: '16-bit from float32',
    internalFormat: (gl) => gl.R16F,
    format: (gl) => gl.RED,
    type: (gl) => gl.FLOAT,
    channels: 1,
    kind: 'float',
    decode: 'halfFromFloat',
    values: [0, -1024, 3071, 0.5, 1 / 3, 2049, -2049, 0.125],
  },
  {
    name: 'R32F',
    use: 'float (PET/scaled)',
    internalFormat: (gl) => gl.R32F,
    format: (gl) => gl.RED,
    type: (gl) => gl.FLOAT,
    channels: 1,
    kind: 'float',
    decode: 'float',
    linearNeeds: 'OES_texture_float_linear',
    values: [0, -1024, 3071.5, 1 / 3, 1e-7, 1e6, -3e38, 16777217],
    in3d: true,
  },
  {
    name: 'RG32F',
    use: '2-channel float',
    internalFormat: (gl) => gl.RG32F,
    format: (gl) => gl.RG,
    type: (gl) => gl.FLOAT,
    channels: 2,
    kind: 'float',
    decode: 'float',
    linearNeeds: 'OES_texture_float_linear',
    values: [0, 1.5, -2.25, 1e6, 3071, -1024, 1 / 3, 7],
  },
  {
    name: 'RGBA32F',
    use: 'color float, LUTs',
    internalFormat: (gl) => gl.RGBA32F,
    format: (gl) => gl.RGBA,
    type: (gl) => gl.FLOAT,
    channels: 4,
    kind: 'float',
    decode: 'float',
    linearNeeds: 'OES_texture_float_linear',
    values: [0, 0.25, -1e5, 1, 3071, -1024, 1 / 3, 7],
  },
  {
    name: 'R16I',
    use: 'exact signed 16-bit',
    internalFormat: (gl) => gl.R16I,
    format: (gl) => gl.RED_INTEGER,
    type: (gl) => gl.SHORT,
    channels: 1,
    kind: 'int',
    decode: 'int',
    noLinear: true,
    values: [-32768, -1000, -1, 0, 1, 3071, 32766, 32767],
    in3d: true,
  },
  {
    name: 'R16UI',
    use: 'exact unsigned 16-bit',
    internalFormat: (gl) => gl.R16UI,
    format: (gl) => gl.RED_INTEGER,
    type: (gl) => gl.UNSIGNED_SHORT,
    channels: 1,
    kind: 'uint',
    decode: 'int',
    noLinear: true,
    values: [0, 1, 255, 256, 4095, 32768, 65534, 65535],
  },
];

/** The typed array of a format's upload. */
function uploadArray(spec: FormatSpec, gl: Gl, values: number[]) {
  const type = spec.type(gl);

  if (type === gl.UNSIGNED_BYTE) {
    return new Uint8Array(values);
  }

  if (type === gl.SHORT) {
    return new Int16Array(values);
  }

  if (type === gl.UNSIGNED_SHORT) {
    return new Uint16Array(values);
  }

  if (type === gl.HALF_FLOAT) {
    return new Uint16Array(values.map(floatToHalf));
  }

  return new Float32Array(values);
}

/** What `texelFetch` must return for a stored value. */
function expectedValue(decode: Decode, value: number): number {
  switch (decode) {
    case 'unorm8':
      return value / 255;
    case 'unorm16':
      return value / 65535;
    case 'snorm16':
      return Math.max(value / 32767, -1);
    case 'half':
    case 'halfFromFloat':
      return roundToHalf(value);
    case 'float':
      return Math.fround(value);
    default:
      return value;
  }
}

/** The largest error a correct GPU may make, in the units it returns. */
function tolerance(decode: Decode, expected = 0): number {
  switch (decode) {
    case 'halfFromFloat': {
      // One step of a half float at this value: rounding or truncating.
      const exponent = Math.max(
        -14,
        Math.floor(Math.log2(Math.abs(expected) || 1))
      );

      return 2 ** (exponent - 10);
    }
    case 'unorm8':
      return 0.25 / 255;
    case 'unorm16':
      return 0.25 / 65535;
    case 'snorm16':
      return 0.25 / 32767;
    default:
      return 0;
  }
}

/**
 * A texture of the given size filled with the values, clamped, with a
 * filter: immutable (`texStorage`, then `texSubImage`), or mutable with
 * `texImage` as Cornerstone's own probe uploads.
 */
function makeTexture(
  gl: Gl,
  spec: FormatSpec,
  three: boolean,
  size: [number, number, number],
  values: number[],
  filter: number,
  mutable = false
): WebGLTexture {
  const target = three ? gl.TEXTURE_3D : gl.TEXTURE_2D;
  const texture = gl.createTexture();
  const [width, height, depth] = size;

  gl.bindTexture(target, texture);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

  if (mutable && three) {
    gl.texImage3D(
      target,
      0,
      spec.internalFormat(gl),
      width,
      height,
      depth,
      0,
      spec.format(gl),
      spec.type(gl),
      uploadArray(spec, gl, values)
    );
  } else if (mutable) {
    gl.texImage2D(
      target,
      0,
      spec.internalFormat(gl),
      width,
      height,
      0,
      spec.format(gl),
      spec.type(gl),
      uploadArray(spec, gl, values)
    );
  } else if (three) {
    gl.texStorage3D(target, 1, spec.internalFormat(gl), width, height, depth);
    gl.texSubImage3D(
      target,
      0,
      0,
      0,
      0,
      width,
      height,
      depth,
      spec.format(gl),
      spec.type(gl),
      uploadArray(spec, gl, values)
    );
  } else {
    gl.texStorage2D(target, 1, spec.internalFormat(gl), width, height);
    gl.texSubImage2D(
      target,
      0,
      0,
      0,
      width,
      height,
      spec.format(gl),
      spec.type(gl),
      uploadArray(spec, gl, values)
    );
  }

  // The default again, so the next probe finds the state it expects.
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
  gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(target, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);

  return texture;
}

/** The value a word holds for a kind of sampler. */
function wordValue(kind: Kind, word: number): number {
  if (kind === 'float') {
    return wordToFloat(word);
  }

  return kind === 'int' ? word | 0 : word >>> 0;
}

type Tried = { ok: boolean; value: string; maxError?: number };

function samplerType(spec: FormatSpec, three: boolean): string {
  const prefix = { float: '', int: 'i', uint: 'u' }[spec.kind];

  return `${prefix}sampler${three ? '3D' : '2D'}`;
}

/** How a probe reads the texture: by index, NEAREST, or LINEAR between two texels. */
type Sampling = 'fetch' | 'nearest' | 'linear';
/**
 * Where it writes what it read: words in an RGBA32UI target, or one word a
 * pixel packed into the bytes of an RGBA8 target, as Cornerstone's own probe
 * reads back (a colour output, no integer target).
 */
type Output = 'uint' | 'rgba8';

/** The texels along x, and the slices of a 3D texture along z. */
type Size = [number, number, number];

function samplingShader(
  spec: FormatSpec,
  three: boolean,
  sampling: Sampling,
  output: Output,
  [width, , depth]: Size
): string {
  const channels =
    output === 'rgba8' && sampling !== 'linear' ? spec.channels : 1;
  const at = (t: string) => {
    if (sampling === 'fetch') {
      return three
        ? `texelFetch(source, ivec3(${t}, 0, p.y), 0)`
        : `texelFetch(source, ivec2(${t}, 0), 0)`;
    }

    if (sampling === 'nearest') {
      const x = `(float(${t}) + 0.5) / ${width}.0`;

      return three
        ? `texture(source, vec3(${x}, 0.5, (float(p.y) + 0.5) / ${depth}.0))`
        : `texture(source, vec2(${x}, 0.5))`;
    }

    // A quarter, half and three quarters of the way between the two texels.
    const w = `0.25 + 0.5 * float(${t} + 1) / 4.0`;

    return three
      ? `texture(source, vec3(0.5, 0.5, ${w}))`
      : `texture(source, vec2(${w}, 0.5))`;
  };
  const toWords = (texel: string) =>
    spec.kind === 'float'
      ? `floatBitsToUint(${texel})`
      : spec.kind === 'int'
        ? `uvec4(${texel})`
        : texel;
  const body =
    output === 'uint'
      ? `result = ${toWords(at('p.x'))};`
      : `uvec4 words = ${toWords(at(`p.x / ${channels}`))};
  color = packWord(words[p.x % ${channels}]);`;

  return `#version 300 es
precision highp float;
precision highp int;
uniform highp ${samplerType(spec, three)} source;
${output === 'uint' ? 'out highp uvec4 result;' : `out highp vec4 color;\n${PACK_WORD}`}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ${body}
}`;
}

/**
 * Samples a texture bound to unit 0 and returns, for each sample, the words
 * of its channels: `[sample][channel]`.
 */
function sampleWords(
  gl: Gl,
  spec: FormatSpec,
  three: boolean,
  sampling: Sampling,
  output: Output,
  size: Size
): number[][] {
  const [width, , depth] = size;
  const samples = sampling === 'linear' ? 3 : width;
  const rows = sampling === 'linear' ? 1 : three ? depth : 1;
  const channels =
    output === 'rgba8' && sampling !== 'linear' ? spec.channels : 1;
  let target: Target | undefined;

  try {
    const program = cachedProgram(
      gl,
      samplingShader(spec, three, sampling, output, size)
    );
    target =
      output === 'uint'
        ? createUintTarget(gl, samples, rows)
        : createTarget(gl, gl.RGBA8, samples * channels, rows);
    gl.useProgram(program);
    gl.uniform1i(gl.getUniformLocation(program, 'source'), 0);
    drawFullScreen(gl);

    const words =
      output === 'uint' ? readWords(gl, target) : readPackedWords(gl, target);
    const error = gl.getError();

    if (error !== gl.NO_ERROR) {
      throw new CheckError(`GL error ${glErrorName(gl, error)} at the draw`);
    }

    return Array.from({ length: samples * rows }, (_, index) =>
      output === 'uint'
        ? Array.from(words.subarray(index * 4, index * 4 + spec.channels))
        : Array.from(
            words.subarray(index * channels, index * channels + channels)
          )
    );
  } finally {
    deleteTarget(gl, target);
  }
}

/** A step of a probe: whether it read right, and what it read. */
type Step = { ok?: boolean; detail: string; mismatch?: string };

/** Compares read values with what they must be; names the first mismatches. */
function compare(
  got: number[],
  expected: number[],
  allowed: (index: number) => number
): Step {
  const wrong: number[] = [];

  got.forEach((value, index) => {
    if (!(Math.abs(value - expected[index]) <= allowed(index))) {
      if (!(Number.isNaN(value) && Number.isNaN(expected[index]))) {
        wrong.push(index);
      }
    }
  });

  if (!wrong.length) {
    return { ok: true, detail: 'right' };
  }

  const first = wrong.slice(0, 3);
  const mismatch = `read ${list(first.map((i) => got[i]))} for ${list(first.map((i) => expected[i]))}`;

  return {
    ok: false,
    detail: `${wrong.length}/${got.length} wrong: ${mismatch}`,
    mismatch,
  };
}

/** Runs a step, turning a thrown error into a step that failed with its message. */
function attempt(run: () => Step): Step {
  try {
    return run();
  } catch (error) {
    return { ok: false, detail: errorText(error), mismatch: errorText(error) };
  }
}

/** Whether a format can be a render target here, so it can be read back unsampled. */
function renderable(spec: FormatSpec, extensions: Set<string>): boolean {
  switch (spec.decode) {
    case 'snorm16':
      return false;
    case 'unorm16':
      return extensions.has(NORM16);
    case 'half':
    case 'halfFromFloat':
      return (
        extensions.has('EXT_color_buffer_float') ||
        extensions.has('EXT_color_buffer_half_float')
      );
    case 'float':
      return extensions.has('EXT_color_buffer_float');
    default:
      return true;
  }
}

/**
 * Reads the texture's own values through a framebuffer, with no sampling: a
 * wrong value here is a fault of the upload; a right one with wrong samples
 * is a fault of sampling.
 */
function readStored(
  gl: Gl,
  spec: FormatSpec,
  texture: WebGLTexture,
  three: boolean,
  [width, , depth]: Size,
  values: number[],
  extensions: Set<string>
): Step {
  if (!renderable(spec, extensions)) {
    return { detail: 'not read (not renderable)' };
  }

  const framebuffer = gl.createFramebuffer();
  const got: number[] = [];
  const expected: number[] = [];
  let lossy = false;

  clearErrors(gl);

  try {
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);

    for (let slice = 0; slice < (three ? depth : 1); slice++) {
      if (three) {
        gl.framebufferTextureLayer(
          gl.FRAMEBUFFER,
          gl.COLOR_ATTACHMENT0,
          texture,
          0,
          slice
        );
      } else {
        gl.framebufferTexture2D(
          gl.FRAMEBUFFER,
          gl.COLOR_ATTACHMENT0,
          gl.TEXTURE_2D,
          texture,
          0
        );
      }

      const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);

      if (status !== gl.FRAMEBUFFER_COMPLETE) {
        return { detail: `not read: framebuffer ${glStatusName(gl, status)}` };
      }

      let pixels: ArrayLike<number> & ArrayBufferView;

      if (spec.kind !== 'float') {
        pixels =
          spec.kind === 'int'
            ? new Int32Array(width * 4)
            : new Uint32Array(width * 4);
        gl.readPixels(
          0,
          0,
          width,
          1,
          gl.RGBA_INTEGER,
          spec.kind === 'int' ? gl.INT : gl.UNSIGNED_INT,
          pixels
        );
      } else if (spec.decode === 'unorm8') {
        pixels = new Uint8Array(width * 4);
        gl.readPixels(0, 0, width, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      } else if (spec.decode === 'unorm16') {
        pixels = new Uint16Array(width * 4);
        gl.readPixels(0, 0, width, 1, gl.RGBA, gl.UNSIGNED_SHORT, pixels);

        if (gl.getError() !== gl.NO_ERROR) {
          // Not every browser reads 16 bits a channel: 8 bits tell less.
          lossy = true;
          pixels = new Uint8Array(width * 4);
          gl.readPixels(0, 0, width, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        }
      } else {
        pixels = new Float32Array(width * 4);
        gl.readPixels(0, 0, width, 1, gl.RGBA, gl.FLOAT, pixels);
      }

      const error = gl.getError();

      if (error !== gl.NO_ERROR) {
        return { detail: `not read: ${glErrorName(gl, error)}` };
      }

      for (let texel = 0; texel < width; texel++) {
        for (let channel = 0; channel < spec.channels; channel++) {
          const stored =
            values[(slice * width + texel) * spec.channels + channel];

          got.push(pixels[texel * 4 + channel]);
          expected.push(
            spec.decode === 'unorm8' || spec.kind !== 'float'
              ? stored
              : spec.decode === 'unorm16'
                ? lossy
                  ? Math.round(stored / 257)
                  : stored
                : expectedValue(spec.decode, stored)
          );
        }
      }
    }

    const step = compare(got, expected, (index) =>
      lossy ? 1 : tolerance(spec.decode, expected[index])
    );

    return lossy ? { ...step, detail: `${step.detail} (8-bit read)` } : step;
  } finally {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(framebuffer);
  }
}

/** The values of a texture of `values` laid out as `size`, with a second slice in 3D. */
function patternOf(spec: FormatSpec, three: boolean): number[] {
  const texels = spec.values.length / spec.channels;

  // A 3D texture holds the values in slice 0 and reversed in slice 1, so a
  // GPU that reads the wrong slice is caught.
  return three
    ? [
        ...spec.values,
        ...Array.from({ length: texels }, (_, texel) =>
          spec.values.slice(
            (texels - 1 - texel) * spec.channels,
            (texels - texel) * spec.channels
          )
        ).flat(),
      ]
    : spec.values;
}

/** What each sampled word must be, and what it may be off by. */
function sampledStep(
  spec: FormatSpec,
  values: number[],
  read: number[][]
): Step {
  const got = read.flat().map((word) => wordValue(spec.kind, word));
  const expected = values.map((value) => expectedValue(spec.decode, value));

  return compare(got, expected, (index) =>
    tolerance(spec.decode, expected[index])
  );
}

type FormatTrial = {
  steps: Array<[string, Step]>;
  status: 'passed' | 'warning' | 'failed';
  /** The kind of fault, to group formats in the summary. */
  cause?: string;
  /** The numbers of the step that names the fault. */
  evidence?: string;
};

/**
 * One format, read every way: the texture's own values through a
 * framebuffer, `texelFetch` and `texture()` into the RGBA32UI target, and
 * `texture()` into an RGBA8 target (Cornerstone's way). A format fails only
 * when independent ways agree that it reads wrong; when they disagree, the
 * page cannot tell and warns. Before each read the page saves it as the
 * step that runs, as `R32F: LINEAR`.
 */
function tryFormat(
  gl: Gl,
  spec: FormatSpec,
  three: boolean,
  extensions: Set<string>,
  paths: ReadbackPaths,
  saveStep: StepSaver
): FormatTrial {
  const values = patternOf(spec, three);
  const size: Size = [spec.values.length / spec.channels, 1, three ? 2 : 1];
  const steps: Array<[string, Step]> = [];
  const step = (name: string) => saveStep(`${spec.name}: ${name}`);
  let texture: WebGLTexture | undefined;

  clearErrors(gl);

  try {
    step('upload');
    texture = makeTexture(gl, spec, three, size, values, gl.NEAREST);
    const uploadError = gl.getError();

    steps.push([
      'upload',
      uploadError === gl.NO_ERROR
        ? { ok: true, detail: 'ok' }
        : {
            ok: false,
            detail: `refused: ${glErrorName(gl, uploadError)}`,
            mismatch: `upload refused: ${glErrorName(gl, uploadError)}`,
          },
    ]);

    if (uploadError !== gl.NO_ERROR) {
      return {
        steps,
        status: 'failed',
        cause: 'upload refused',
        evidence: `${glErrorName(gl, uploadError)}`,
      };
    }

    const made = texture;

    step('stored');
    steps.push([
      'stored',
      attempt(() =>
        readStored(gl, spec, made, three, size, values, extensions)
      ),
    ]);

    for (const [name, sampling, output] of [
      ['texelFetch', 'fetch', 'uint'],
      ['texture()', 'nearest', 'uint'],
      ['via RGBA8', 'nearest', 'rgba8'],
    ] as const) {
      step(name);
      gl.bindTexture(three ? gl.TEXTURE_3D : gl.TEXTURE_2D, made);
      steps.push([
        name,
        attempt(() =>
          sampledStep(
            spec,
            values,
            sampleWords(gl, spec, three, sampling, output, size)
          )
        ),
      ]);
    }

    // The same values uploaded as Cornerstone's own probe uploads them.
    step('texImage via RGBA8');
    steps.push([
      'texImage via RGBA8',
      attempt(() => {
        const mutable = makeTexture(
          gl,
          spec,
          three,
          size,
          values,
          gl.NEAREST,
          true
        );

        try {
          const error = gl.getError();

          if (error !== gl.NO_ERROR) {
            return {
              ok: false,
              detail: `refused: ${glErrorName(gl, error)}`,
              mismatch: `texImage upload refused: ${glErrorName(gl, error)}`,
            };
          }

          return sampledStep(
            spec,
            values,
            sampleWords(gl, spec, three, 'nearest', 'rgba8', size)
          );
        } finally {
          gl.deleteTexture(mutable);
        }
      }),
    ]);
  } catch (error) {
    steps.push(['upload', { ok: false, detail: errorText(error) }]);

    return {
      steps,
      status: 'failed',
      cause: 'probe threw',
      evidence: errorText(error),
    };
  } finally {
    gl.deleteTexture(texture);
  }

  if (!spec.noLinear) {
    steps.push(...tryLinear(gl, spec, three, extensions, step));
  }

  return judge(steps, paths);
}

/** The verdict of a format from its steps; see `tryFormat`. */
function judge(
  steps: Array<[string, Step]>,
  paths: ReadbackPaths
): FormatTrial {
  const step = (name: string) => steps.find(([named]) => named === name)?.[1];
  const stored = step('stored');
  // A path that misread known words cannot judge a format.
  const uintPath = (name: string) => (paths.uint.ok ? step(name) : undefined);
  const packedPath = (name: string) =>
    paths.rgba8.ok ? step(name) : undefined;
  const known = (entry?: Step): entry is Step => entry?.ok !== undefined;
  const storage = [
    uintPath('texelFetch'),
    uintPath('texture()'),
    packedPath('via RGBA8'),
  ].filter(known);
  const image = packedPath('texImage via RGBA8');
  const values = [...storage, image].filter(known);
  const linear = [uintPath('LINEAR'), packedPath('LINEAR via RGBA8')].filter(
    (entry): entry is Step => entry?.ok !== undefined
  );
  const firstWrong = (entries: Step[]) =>
    entries.find((entry) => entry.ok === false)?.mismatch;

  if (!values.length) {
    return {
      steps,
      status: 'warning',
      cause: 'no readback path works',
    };
  }

  if (values.every((entry) => entry.ok === false)) {
    return {
      steps,
      status: 'failed',
      cause:
        stored?.ok === true
          ? 'sampling wrong, stored values right'
          : stored?.ok === false
            ? 'upload stores wrong values'
            : 'every read wrong',
      evidence:
        stored?.ok === false ? `stored ${stored.mismatch}` : firstWrong(values),
    };
  }

  // One way of uploading reads wrong, the other right.
  if (known(image) && storage.length && storage.every((entry) => !entry.ok)) {
    return {
      steps,
      status: 'warning',
      cause: 'texStorage upload reads wrong, texImage right',
      evidence: firstWrong(storage),
    };
  }

  if (known(image) && !image.ok && storage.every((entry) => entry.ok)) {
    return {
      steps,
      status: 'warning',
      cause: 'texImage upload reads wrong, texStorage right',
      evidence: image.mismatch,
    };
  }

  if (values.some((entry) => entry.ok === false)) {
    return {
      steps,
      status: 'warning',
      cause: packedPath('via RGBA8')?.ok
        ? "RGBA32UI reads wrong, RGBA8 (Cornerstone's way) right"
        : 'reads disagree, cannot tell',
      evidence: firstWrong(values),
    };
  }

  if (stored?.ok === false) {
    return {
      steps,
      status: 'warning',
      cause: 'framebuffer read wrong, sampling right',
      evidence: `stored ${stored.mismatch}`,
    };
  }

  if (linear.length && linear.every((entry) => entry.ok === false)) {
    return {
      steps,
      status: 'failed',
      cause: 'LINEAR wrong',
      evidence: firstWrong(linear),
    };
  }

  if (linear.some((entry) => entry.ok === false)) {
    return {
      steps,
      status: 'warning',
      cause: packedPath('LINEAR via RGBA8')?.ok
        ? "LINEAR via RGBA32UI wrong, via RGBA8 (Cornerstone's way) right"
        : 'LINEAR reads disagree, cannot tell',
      evidence: firstWrong(linear),
    };
  }

  return { steps, status: 'passed' };
}

/**
 * Samples between two texels with LINEAR filtering: at a quarter, the middle
 * and three quarters of the way, through both readback paths. Integer
 * formats are not filterable. Without the extension that makes LINEAR legal
 * for a format, a texture is incomplete and reads 0, which is right.
 */
function tryLinear(
  gl: Gl,
  spec: FormatSpec,
  three: boolean,
  extensions: Set<string>,
  step: (name: string) => void
): Array<[string, Step]> {
  const legal = !spec.linearNeeds || extensions.has(spec.linearNeeds);
  // Two texels with the first channel set; along x in 2D and along z in 3D,
  // since a reformat interpolates between slices.
  const [low, high] =
    spec.decode === 'snorm16'
      ? [-1000, 3071]
      : [spec.values[1], spec.values[2]];
  const pair = [low, high].flatMap((value) => [
    value,
    ...new Array(spec.channels - 1).fill(0),
  ]);
  const size: Size = three ? [1, 1, 2] : [2, 1, 1];
  const a = expectedValue(spec.decode, low);
  const b = expectedValue(spec.decode, high);
  const expected = [0.25, 0.5, 0.75].map((t) => a + (b - a) * t);
  const allowed = Math.abs(b - a) * 0.01 + 1e-6;
  let texture: WebGLTexture | undefined;

  clearErrors(gl);

  try {
    step('LINEAR');
    texture = makeTexture(gl, spec, three, size, pair, gl.LINEAR);

    return [
      ['LINEAR', 'uint'],
      ['LINEAR via RGBA8', 'rgba8'],
    ].map(([name, output]) => {
      step(name);
      gl.bindTexture(three ? gl.TEXTURE_3D : gl.TEXTURE_2D, texture);

      return [
        name,
        attempt(() => {
          const got = sampleWords(
            gl,
            spec,
            three,
            'linear',
            output as Output,
            size
          ).map((words) => wordToFloat(words[0]));
          const step = compare(got, expected, () => allowed);

          if (!legal) {
            return {
              detail: got.every((value) => value === 0)
                ? `not filterable (needs ${spec.linearNeeds}), read 0`
                : step.ok
                  ? `filters without ${spec.linearNeeds}`
                  : `${step.detail} without ${spec.linearNeeds}`,
            };
          }

          if (got.every((value) => value === 0)) {
            return {
              ok: false,
              detail: 'read 0: LINEAR refused, the texture is incomplete',
              mismatch: `read 0 for ${list(expected)}: LINEAR refused`,
            };
          }

          return step.ok
            ? { ok: true, detail: `right (mid ${short(got[1])})` }
            : step;
        }),
      ] as [string, Step];
    });
  } catch (error) {
    return [['LINEAR', { ok: false, detail: errorText(error) }]];
  } finally {
    gl.deleteTexture(texture);
  }
}

/** The extensions the probes read; no other is loaded or listed. */
const PROBE_EXTENSIONS = [
  NORM16,
  'OES_texture_float_linear',
  'EXT_color_buffer_float',
  'EXT_color_buffer_half_float',
  'EXT_float_blend',
];

/** Those of the probes' extensions that this context loads. */
function loadedExtensions(gl: Gl): Set<string> {
  return new Set(
    PROBE_EXTENSIONS.filter((name) => gl.getExtension(name) !== null)
  );
}

/** A format's name without the words in brackets that only explain it. */
const shortName = (spec: FormatSpec) =>
  spec.name.replace(' (norm16)', '').replace(' float data)', ')');

/** The steps of a format in one cell: `texelFetch right; LINEAR 3/3 wrong: ...`. */
function stepWords(steps: Array<[string, Step]>): string {
  return steps.map(([name, step]) => `${name} ${step.detail}`).join('; ');
}

/** One check of every format in 2D or in 3D. */
async function checkFormats(
  three: boolean,
  step: StepSaver = NO_STEPS
): Promise<CheckOutcome> {
  const probe = probeGl();

  if (!probe) {
    return { status: 'skipped', summary: 'no WebGL2' };
  }

  const { gl } = probe;
  const left = resetProbeState(gl);
  const paths = readbackPaths(gl, step);
  const extensions = loadedExtensions(gl);
  const rows: Row[] = [stateRow(left), ...readbackRows(paths)];
  const trials: Array<[FormatSpec, FormatTrial]> = [];
  let lost = '';

  for (const spec of FORMATS.filter((format) => !three || format.in3d)) {
    const label = `${spec.name}: ${spec.use}`;

    if (spec.needs && !extensions.has(spec.needs)) {
      rows.push({ name: label, value: `not available (no ${spec.needs})` });
      continue;
    }

    const trial = tryFormat(gl, spec, three, extensions, paths, step);

    trials.push([spec, trial]);
    rows.push({
      name: label,
      ok: trial.status === 'warning' ? undefined : trial.status === 'passed',
      warn: trial.status === 'warning' || undefined,
      value: stepWords(trial.steps),
    });

    if (gl.isContextLost()) {
      lost = spec.name;
      break;
    }
  }

  const failed = trials.filter(([, trial]) => trial.status === 'failed');
  const warned = trials.filter(([, trial]) => trial.status === 'warning');
  // A format that failed only with LINEAR reads right without filtering.
  const linearOnly = failed.filter(
    ([, trial]) => trial.cause === 'LINEAR wrong'
  );
  const unfiltered = failed.filter(
    ([, trial]) => trial.cause !== 'LINEAR wrong'
  );
  const dimension = three ? '3D' : '2D';
  // Formats with one cause share a line: the first one's numbers stand for all.
  const byCause = new Map<string, Array<[FormatSpec, FormatTrial]>>();

  for (const entry of [...failed, ...warned]) {
    const key = `${entry[1].status}: ${entry[1].cause}`;
    byCause.set(key, [...(byCause.get(key) ?? []), entry]);
  }

  // Names first, then the numbers, so a line cut short keeps them.
  const evidence = [...byCause.values()].map((entries) => {
    const [spec, trial] = entries[0];
    const names = entries.map(([format]) => shortName(format));
    const numbers = trial.evidence
      ? `; ${names.length > 1 ? `${shortName(spec)}: ` : ''}${trial.evidence}`
      : '';

    return `${names.join(', ')}: ${trial.cause}${numbers}`;
  });
  const tried = trials.length;

  if (lost) {
    evidence.push(`the WebGL context was lost during ${lost}`);
  }

  // Reported once, in the 2D check: every probe leans on these paths.
  const brokenPaths = [
    paths.uint.ok ? '' : `RGBA32UI ${paths.uint.detail}`,
    paths.rgba8.ok ? '' : `RGBA8 ${paths.rgba8.detail}`,
    !paths.float || paths.float.ok ? '' : `RGBA32F ${paths.float.detail}`,
  ].filter(Boolean);

  return {
    status:
      failed.length || lost
        ? 'failed'
        : warned.length || (brokenPaths.length && !three)
          ? 'warning'
          : 'passed',
    summary: lost
      ? `context lost during ${lost}`
      : failed.length
        ? `${failed.length}/${tried} failed: ${failed.map(([spec]) => spec.name).join(', ')}`
        : warned.length
          ? `${warned.length}/${tried} unclear: ${warned.map(([spec]) => spec.name).join(', ')}`
          : `${tried} formats ok`,
    rows,
    // What the page read, and no more: the check runs before Cornerstone
    // starts and knows nothing of what it draws.
    warnings: [
      ...(unfiltered.length
        ? [
            `${dimension} formats that fail even without filtering: ${unfiltered.map(([spec]) => spec.name).join(', ')}.`,
          ]
        : []),
      ...(linearOnly.length
        ? [
            `${dimension} formats that read right without filtering and wrong with linear filtering: ${linearOnly.map(([spec]) => spec.name).join(', ')}.`,
          ]
        : []),
      ...(warned.length
        ? [
            `${dimension} formats the page cannot judge: ${warned.map(([spec]) => spec.name).join(', ')}.`,
          ]
        : []),
      ...(brokenPaths.length && !three
        ? [
            `A readback path misreads known words (${brokenPaths.join('; ')}); the probes judge by the paths that read right.`,
          ]
        : []),
    ],
    evidence,
    facts: {
      failures: failed.map(([spec]) => spec.name),
      unclear: warned.map(([spec]) => spec.name),
      // Each format's verdict and cause, for the comparison with Cornerstone.
      verdicts: Object.fromEntries(
        trials.map(([spec, trial]) => [
          shortName(spec),
          trial.cause ? `${trial.status}: ${trial.cause}` : trial.status,
        ])
      ),
      integerOutputWithoutHighp: paths.uintDefault.detail,
    },
  };
}

export const checkTextures2d = (context?: CheckContext) =>
  checkFormats(false, context?.step);
export const checkTextures3d = (context?: CheckContext) =>
  checkFormats(true, context?.step);

type TargetSpec = {
  name: string;
  internalFormat: (gl: Gl) => number;
  kind: 'fixed' | 'float' | 'int' | 'uint';
  /** The extension that makes it renderable, if not core. */
  needs?: string;
};

const TARGETS: TargetSpec[] = [
  { name: 'RGBA8', internalFormat: (gl) => gl.RGBA8, kind: 'fixed' },
  { name: 'R8', internalFormat: (gl) => gl.R8, kind: 'fixed' },
  { name: 'RG8', internalFormat: (gl) => gl.RG8, kind: 'fixed' },
  {
    name: 'R16 (norm16)',
    internalFormat: () => R16_EXT,
    kind: 'fixed',
    needs: NORM16,
  },
  {
    name: 'R16F',
    internalFormat: (gl) => gl.R16F,
    kind: 'float',
    needs: 'EXT_color_buffer_float',
  },
  {
    name: 'RGBA16F',
    internalFormat: (gl) => gl.RGBA16F,
    kind: 'float',
    needs: 'EXT_color_buffer_float',
  },
  {
    name: 'R32F',
    internalFormat: (gl) => gl.R32F,
    kind: 'float',
    needs: 'EXT_color_buffer_float',
  },
  {
    name: 'RG32F',
    internalFormat: (gl) => gl.RG32F,
    kind: 'float',
    needs: 'EXT_color_buffer_float',
  },
  {
    name: 'RGBA32F',
    internalFormat: (gl) => gl.RGBA32F,
    kind: 'float',
    needs: 'EXT_color_buffer_float',
  },
  {
    name: 'R11F_G11F_B10F',
    internalFormat: (gl) => gl.R11F_G11F_B10F,
    kind: 'float',
    needs: 'EXT_color_buffer_float',
  },
  { name: 'R16I', internalFormat: (gl) => gl.R16I, kind: 'int' },
  { name: 'R16UI', internalFormat: (gl) => gl.R16UI, kind: 'uint' },
  { name: 'R32I', internalFormat: (gl) => gl.R32I, kind: 'int' },
  { name: 'RGBA32UI', internalFormat: (gl) => gl.RGBA32UI, kind: 'uint' },
];

/** The value a target kind is drawn with, and what reads back. */
const TARGET_VALUE = {
  fixed: { glsl: 'vec4(0.25, 0.5, 0.75, 1.0)', clear: [0.25, 0.5, 0.75, 1] },
  float: { glsl: 'vec4(1234.5, -2.0, 0.5, 1.0)', clear: [1234.5, -2, 0.5, 1] },
  int: { glsl: 'ivec4(-1234, 2, 3, 1)', clear: [-1234, 2, 3, 1] },
  uint: { glsl: 'uvec4(54321u, 2u, 3u, 1u)', clear: [54321, 2, 3, 1] },
};

/** The first channel of a pixel of the bound target, or the GL error. */
function readTargetPixel(gl: Gl, kind: TargetSpec['kind']): number | string {
  let got: number;

  if (kind === 'int') {
    const pixel = new Int32Array(4);
    gl.readPixels(1, 1, 1, 1, gl.RGBA_INTEGER, gl.INT, pixel);
    got = pixel[0];
  } else if (kind === 'uint') {
    const pixel = new Uint32Array(4);
    gl.readPixels(1, 1, 1, 1, gl.RGBA_INTEGER, gl.UNSIGNED_INT, pixel);
    got = pixel[0];
  } else if (kind === 'float') {
    const pixel = new Float32Array(4);
    gl.readPixels(1, 1, 1, 1, gl.RGBA, gl.FLOAT, pixel);
    got = pixel[0];
  } else {
    const pixel = new Uint8Array(4);
    gl.readPixels(1, 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    got = pixel[0] / 255;
  }

  const error = gl.getError();

  return error === gl.NO_ERROR
    ? got
    : `read refused: ${glErrorName(gl, error)}`;
}

/**
 * Draws one value into a 4 x 4 texture of the format and reads it back. When
 * the value comes back wrong, the target is cleared to the same value and
 * read again: a right clear points at the draw, a wrong one at the read.
 */
function tryTarget(gl: Gl, spec: TargetSpec): Tried {
  const texture = gl.createTexture();
  const framebuffer = gl.createFramebuffer();
  let program: WebGLProgram | undefined;

  clearErrors(gl);

  try {
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, spec.internalFormat(gl), 4, 4);

    const allocated = gl.getError();

    if (allocated !== gl.NO_ERROR) {
      return {
        ok: false,
        value: `allocation refused: ${glErrorName(gl, allocated)}`,
      };
    }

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
      return {
        ok: false,
        value: `not renderable: framebuffer ${glStatusName(gl, status)}`,
      };
    }

    const { glsl, clear } = TARGET_VALUE[spec.kind];
    const expected = clear[0];
    const output =
      spec.kind === 'int' ? 'ivec4' : spec.kind === 'uint' ? 'uvec4' : 'vec4';

    program = fullScreenProgram(
      gl,
      `#version 300 es
precision highp float;
precision highp int;
out highp ${output} color;
void main() { color = ${glsl}; }`
    );
    gl.viewport(0, 0, 4, 4);
    gl.useProgram(program);
    drawFullScreen(gl);

    const drawError = gl.getError();

    if (drawError !== gl.NO_ERROR) {
      return {
        ok: false,
        value: `draw failed: ${glErrorName(gl, drawError)}`,
      };
    }

    const got = readTargetPixel(gl, spec.kind);

    if (typeof got === 'string') {
      return { ok: false, value: got };
    }

    // R11F_G11F_B10F keeps 6 bits of mantissa; 8-bit targets 1/255.
    const allowed =
      spec.kind === 'fixed'
        ? 1.5 / 255
        : spec.name.startsWith('R11F')
          ? 16
          : spec.name.includes('16F')
            ? 0.5
            : 0;

    if (Math.abs(got - expected) <= allowed) {
      return { ok: true, value: `ok (${short(got)})` };
    }

    if (spec.kind === 'int') {
      gl.clearBufferiv(gl.COLOR, 0, clear);
    } else if (spec.kind === 'uint') {
      gl.clearBufferuiv(gl.COLOR, 0, clear);
    } else {
      gl.clearBufferfv(gl.COLOR, 0, clear);
    }

    const cleared = readTargetPixel(gl, spec.kind);

    return {
      ok: false,
      value: `drew ${short(expected)}, read ${short(got)}; cleared to it, read ${typeof cleared === 'string' ? cleared : short(cleared)}`,
    };
  } catch (error) {
    return { ok: false, value: errorText(error) };
  } finally {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(framebuffer);
    gl.deleteTexture(texture);
    gl.deleteProgram(program);
  }
}

/** Adds 1.5 twice with blending into a float target; 3 must come back. */
function tryFloatBlend(gl: Gl, internalFormat: number): Tried {
  const texture = gl.createTexture();
  const framebuffer = gl.createFramebuffer();
  let program: WebGLProgram | undefined;

  clearErrors(gl);

  try {
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, internalFormat, 4, 4);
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
      return {
        ok: false,
        value: `not renderable: framebuffer ${glStatusName(gl, status)}`,
      };
    }

    program = fullScreenProgram(
      gl,
      `#version 300 es
precision highp float;
out highp vec4 color;
void main() { color = vec4(1.5); }`
    );
    gl.viewport(0, 0, 4, 4);
    gl.clearBufferfv(gl.COLOR, 0, [0, 0, 0, 0]);
    gl.useProgram(program);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    drawFullScreen(gl);
    drawFullScreen(gl);
    gl.disable(gl.BLEND);

    const drawError = gl.getError();

    if (drawError !== gl.NO_ERROR) {
      return {
        ok: false,
        value: `blending refused: ${glErrorName(gl, drawError)}`,
      };
    }

    const pixel = new Float32Array(4);
    gl.readPixels(1, 1, 1, 1, gl.RGBA, gl.FLOAT, pixel);

    return pixel[0] === 3
      ? { ok: true, value: 'ok (1.5 + 1.5 = 3)' }
      : { ok: false, value: `read ${pixel[0]}, not 3` };
  } catch (error) {
    return { ok: false, value: errorText(error) };
  } finally {
    gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(framebuffer);
    gl.deleteTexture(texture);
    gl.deleteProgram(program);
  }
}

/**
 * The targets of vtk.js's translucency pass, RGBA16F and R16F colour with a
 * DEPTH_COMPONENT32F depth texture, attached together.
 */
function tryTranslucencyTargets(gl: Gl): Tried {
  const textures = [gl.createTexture(), gl.createTexture(), gl.createTexture()];
  const framebuffer = gl.createFramebuffer();

  try {
    const formats = [gl.RGBA16F, gl.R16F, gl.DEPTH_COMPONENT32F];
    textures.forEach((texture, index) => {
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texStorage2D(gl.TEXTURE_2D, 1, formats[index], 8, 8);
    });
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      textures[0],
      0
    );
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT1,
      gl.TEXTURE_2D,
      textures[1],
      0
    );
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.DEPTH_ATTACHMENT,
      gl.TEXTURE_2D,
      textures[2],
      0
    );
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);

    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);

    return status === gl.FRAMEBUFFER_COMPLETE
      ? { ok: true, value: 'complete' }
      : { ok: false, value: `framebuffer ${glStatusName(gl, status)}` };
  } catch (error) {
    return { ok: false, value: errorText(error) };
  } finally {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(framebuffer);
    textures.forEach((texture) => gl.deleteTexture(texture));
  }
}

/**
 * Every render target format: complete or not, drawn into, read back. Each
 * target is a step of the check, named as its row.
 */
export async function checkRenderTargets(
  context?: CheckContext
): Promise<CheckOutcome> {
  const probe = probeGl();

  if (!probe) {
    return { status: 'skipped', summary: 'no WebGL2' };
  }

  const { gl } = probe;
  const step = context?.step ?? NO_STEPS;
  const left = resetProbeState(gl);
  const extensions = loadedExtensions(gl);
  const rows: Row[] = TARGETS.map((spec) => {
    if (spec.needs && !extensions.has(spec.needs)) {
      return { name: spec.name, value: `not renderable without ${spec.needs}` };
    }

    step(spec.name);
    const tried = tryTarget(gl, spec);

    return { name: spec.name, ok: tried.ok, value: tried.value };
  });
  const floatTargets = extensions.has('EXT_color_buffer_float');

  if (floatTargets) {
    step('RGBA16F blend');
    const half = tryFloatBlend(gl, gl.RGBA16F);
    rows.push({
      name: 'RGBA16F blend',
      ok: half.ok,
      value: half.value,
    });

    step('RGBA32F blend');
    const full = tryFloatBlend(gl, gl.RGBA32F);
    rows.push({
      name: 'RGBA32F blend',
      ok: extensions.has('EXT_float_blend') ? full.ok : undefined,
      value: extensions.has('EXT_float_blend')
        ? full.value
        : `${full.value} (no EXT_float_blend; expected)`,
    });

    step('Translucency MRT (RGBA16F, R16F, DEPTH32F)');
    const translucency = tryTranslucencyTargets(gl);
    rows.push({
      name: 'Translucency MRT (RGBA16F, R16F, DEPTH32F)',
      ok: translucency.ok,
      value: translucency.value,
    });
  } else {
    rows.push({
      name: 'Float render targets',
      ok: false,
      value: 'EXT_color_buffer_float missing',
    });
  }

  const failed = rows.filter((row) => row.ok === false);

  rows.unshift(stateRow(left));

  return {
    status: failed.length ? 'failed' : 'passed',
    summary: failed.length
      ? `${failed.length} failed: ${failed.map((row) => row.name).join(', ')}`
      : `${rows.filter((row) => row.ok).length} targets ok`,
    rows,
    warnings: failed.length
      ? [
          `Render targets that do not take or keep a drawn value: ${failed.map((row) => row.name).join(', ')}.`,
        ]
      : [],
    evidence: failed.map((row) => `${row.name}: ${row.value}`),
  };
}

/**
 * The largest 3D texture tried: 128 MB on a phone with 2 GB or less, 256 MB
 * on other phones, 512 MB elsewhere (a CT of 600 slices of 512 x 512 needs
 * about 315 MB).
 */
function volumeCapBytes(): number {
  const memory = (navigator as Navigator & { deviceMemory?: number })
    .deviceMemory;

  if (!isPhoneLike()) {
    return 512 * 1024 * 1024;
  }

  return memory !== undefined && memory <= 2
    ? 128 * 1024 * 1024
    : 256 * 1024 * 1024;
}

/**
 * Allocates a 3D texture, writes its last slice and draws one value of it
 * back, saying which step failed: the allocation, the upload, the draw or
 * the value. A driver can accept the allocation and fail later, so the draw
 * is what counts.
 */
function tryVolume(
  gl: Gl,
  internalFormat: number,
  format: number,
  type: number,
  size: [number, number, number],
  program: WebGLProgram,
  target: Target,
  readWord: () => number
): Tried {
  const [width, height, depth] = size;
  const texture = gl.createTexture();
  const failedAt = (step: string, error: number) => ({
    ok: false,
    value: gl.isContextLost()
      ? `context lost at the ${step}`
      : `${step} failed: ${glErrorName(gl, error)}`,
  });

  clearErrors(gl);

  try {
    gl.bindTexture(gl.TEXTURE_3D, texture);
    gl.texStorage3D(gl.TEXTURE_3D, 1, internalFormat, width, height, depth);
    const allocated = gl.getError();

    if (allocated !== gl.NO_ERROR) {
      return failedAt('allocation', allocated);
    }

    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

    const slice =
      type === gl.HALF_FLOAT
        ? new Uint16Array(width * height).fill(floatToHalf(1234))
        : new Uint8Array(width * height).fill(201);
    gl.texSubImage3D(
      gl.TEXTURE_3D,
      0,
      0,
      0,
      depth - 1,
      width,
      height,
      1,
      format,
      type,
      slice
    );
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);

    const uploaded = gl.getError();

    if (uploaded !== gl.NO_ERROR) {
      return failedAt('upload', uploaded);
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
    gl.viewport(0, 0, 1, 1);
    gl.useProgram(program);
    gl.uniform1i(gl.getUniformLocation(program, 'source'), 0);
    gl.uniform3i(
      gl.getUniformLocation(program, 'at'),
      width - 1,
      height - 1,
      depth - 1
    );
    drawFullScreen(gl);

    const word = readWord();
    const drawn = gl.getError();

    if (drawn !== gl.NO_ERROR || gl.isContextLost()) {
      return failedAt('draw', drawn);
    }

    const value = wordToFloat(word);
    const expected = type === gl.HALF_FLOAT ? 1234 : 201 / 255;

    return Math.abs(value - expected) < 1e-3
      ? { ok: true, value: 'ok' }
      : { ok: false, value: `read ${short(value)}, not ${short(expected)}` };
  } catch (error) {
    return { ok: false, value: errorText(error) };
  } finally {
    gl.deleteTexture(texture);
    gl.finish();
  }
}

/**
 * Real 3D textures: two of 4 x 4 x 4 first, which tell whether the probe
 * itself reads right here, then the edge that MAX_3D_TEXTURE_SIZE promises,
 * then 2-byte volumes of growing size up to a cap (see `volumeCapBytes`),
 * stopping at the first that fails.
 */
export async function checkVolumeTextureSizes(
  context?: Pick<CheckContext, 'progress' | 'timeLeft' | 'step'>
): Promise<CheckOutcome> {
  const probe = probeGl();

  if (!probe) {
    return { status: 'skipped', summary: 'no WebGL2' };
  }

  const { gl } = probe;
  // Each size tried is a step of the check, named as its row.
  const step = context?.step ?? NO_STEPS;
  const left = resetProbeState(gl);
  const paths = readbackPaths(gl, step);
  const max3d = gl.getParameter(gl.MAX_3D_TEXTURE_SIZE) as number;
  const cap = volumeCapBytes();
  // The integer target where it reads known words right, else RGBA8 bytes.
  const uint = paths.uint.ok || !paths.rgba8.ok;
  const rows: Row[] = [
    stateRow(left),
    {
      name: 'Read through',
      value: uint ? 'RGBA32UI target' : 'RGBA8 bytes (RGBA32UI misreads)',
    },
  ];
  const program = fullScreenProgram(
    gl,
    `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler3D source;
uniform highp ivec3 at;
${
  uint
    ? 'out highp uvec4 result;'
    : `out highp vec4 color;
${PACK_WORD}`
}
void main() {
  ${uint ? 'result = floatBitsToUint(texelFetch(source, at, 0));' : 'color = packWord(floatBitsToUint(texelFetch(source, at, 0).r));'}
}`
  );
  const target = uint
    ? createUintTarget(gl, 1, 1)
    : createTarget(gl, gl.RGBA8, 1, 1);
  const readWord = () =>
    uint ? readWords(gl, target)[0] : readPackedWords(gl, target)[0];
  const r8 = [gl.R8, gl.RED, gl.UNSIGNED_BYTE] as const;
  const r16f = [gl.R16F, gl.RED, gl.HALF_FLOAT] as const;
  const controls: Array<[string, readonly [number, number, number]]> = [
    ['Control: R8 4 x 4 x 4', r8],
    ['Control: R16F 4 x 4 x 4', r16f],
  ];

  for (const [name, [internalFormat, format, type]] of controls) {
    step(name);
    const tried = tryVolume(
      gl,
      internalFormat,
      format,
      type,
      [4, 4, 4],
      program,
      target,
      readWord
    );
    rows.push({ name, ok: tried.ok, value: tried.value });
  }

  const controlFailed = rows.find((row) => row.ok === false);

  for (const [name, size] of [
    [`R8 depth ${max3d} (limit)`, [1, 1, max3d]],
    [`R8 width ${max3d} (limit)`, [max3d, 1, 1]],
  ] as Array<[string, [number, number, number]]>) {
    context?.progress(name);
    step(name);
    const tried = tryVolume(gl, ...r8, size, program, target, readWord);
    rows.push({ name, ok: tried.ok, value: tried.value });
  }

  let largest = 0;
  let stoppedAt = '';
  let stoppedWhy = '';
  const steps: Array<[number, number, number]> = [
    [256, 256, 256],
    [512, 512, 128],
    [512, 512, 256],
    [512, 512, 512],
    [512, 512, 1024],
    [512, 512, 2048],
  ];

  for (const size of steps) {
    const bytes = size[0] * size[1] * size[2] * 2;
    const label = `R16F ${size.join(' x ')} (${megabytes(bytes)})`;

    if (bytes > cap) {
      rows.push({
        name: label,
        value: `skipped (above ${megabytes(cap)} cap)`,
      });
      continue;
    }

    if (size[2] > max3d) {
      rows.push({ name: label, value: `skipped (deeper than ${max3d})` });
      continue;
    }

    if (context && context.timeLeft() < 4000) {
      rows.push({ name: label, value: 'skipped: time' });
      continue;
    }

    if (stoppedAt) {
      rows.push({ name: label, value: `skipped (after ${stoppedAt} failed)` });
      continue;
    }

    context?.progress(label);
    step(label);
    const tried = tryVolume(gl, ...r16f, size, program, target, readWord);
    rows.push({ name: label, ok: tried.ok, value: tried.value });

    if (tried.ok) {
      largest = bytes;
    } else {
      stoppedAt = megabytes(bytes);
      stoppedWhy = `${label}: ${tried.value}`;
    }

    // Lets the page breathe between large allocations.
    await new Promise((resolve) => setTimeout(resolve, 50));

    if (gl.isContextLost()) {
      break;
    }
  }

  deleteTarget(gl, target);
  gl.deleteProgram(program);

  const edgeRows = rows.filter((row) => row.name.includes('(limit)'));
  const edgeFailed = edgeRows.find((row) => row.ok === false);
  const warnings: string[] = [];
  const evidence: string[] = [];

  if (controlFailed) {
    // Even a small texture reads wrong: a failure is not about the size.
    return {
      status: 'warning',
      summary: `a 4x4x4 texture reads wrong: ${controlFailed.value}`,
      rows,
      warnings: [
        `3D texture sizes: even a 4 x 4 x 4 texture reads wrong here (${controlFailed.name.replace('Control: ', '')}: ${controlFailed.value}), so a failure is not about size and the page cannot judge the sizes; the format checks say more.`,
      ],
      evidence: rows
        .filter((row) => row.ok === false)
        .slice(0, 3)
        .map((row) => `${row.name}: ${row.value}`),
      facts: { largestBytes: largest, capBytes: cap },
    };
  }

  if (edgeFailed) {
    warnings.push(
      `A 3D texture at MAX_3D_TEXTURE_SIZE (${max3d}) fails although the GPU promises it; the 4 x 4 x 4 controls read right.`
    );
    evidence.push(`${edgeFailed.name}: ${edgeFailed.value}`);
  }

  if (stoppedAt) {
    warnings.push(
      `3D texture of ${stoppedAt} failed (largest that worked: ${megabytes(largest)}).`
    );
    evidence.push(stoppedWhy);
  }

  return {
    status: edgeFailed ? 'failed' : stoppedAt ? 'warning' : 'passed',
    summary: `max ${megabytes(largest)} (cap ${megabytes(cap)}), edge ${max3d} ${edgeFailed ? 'fail' : 'ok'}`,
    rows,
    warnings,
    evidence,
    facts: { largestBytes: largest, capBytes: cap },
  };
}

/**
 * Upload speed of 16-bit slices of 512 x 512, as a CT is uploaded: into a 2D
 * texture slice by slice, and into a 3D texture in slabs of 16 slices. Each
 * time ends with a draw that reads the texture back, so the upload is done.
 */
export async function checkUploadSpeed(): Promise<CheckOutcome> {
  const probe = probeGl();

  if (!probe) {
    return { status: 'skipped', summary: 'no WebGL2' };
  }

  const { gl } = probe;
  resetProbeState(gl);
  const norm16 = !!gl.getExtension(NORM16);
  const size = 512;
  const slices = 64;
  const slab = 16;
  const rows: Row[] = [];
  const formats: Array<[string, number, number, ArrayBufferView]> = [
    [
      'R16F',
      gl.R16F,
      gl.HALF_FLOAT,
      new Uint16Array(size * size * slab).fill(floatToHalf(1000)),
    ],
  ];

  if (norm16) {
    formats.push([
      'R16_SNORM (norm16)',
      R16_SNORM_EXT,
      gl.SHORT,
      new Int16Array(size * size * slab).fill(1000),
    ]);
  }

  const program = fullScreenProgram(
    gl,
    `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler3D source;
out highp uvec4 result;
void main() { result = floatBitsToUint(texelFetch(source, ivec3(511, 511, ${slices - 1}), 0)); }`
  );
  const target = createUintTarget(gl, 1, 1);

  for (const [name, internalFormat, type, data] of formats) {
    const texture = gl.createTexture();

    gl.bindTexture(gl.TEXTURE_3D, texture);
    gl.texStorage3D(gl.TEXTURE_3D, 1, internalFormat, size, size, slices);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

    // One slab first, so the driver has made the texture before the clock.
    gl.texSubImage3D(
      gl.TEXTURE_3D,
      0,
      0,
      0,
      0,
      size,
      size,
      slab,
      gl.RED,
      type,
      data
    );
    gl.useProgram(program);
    gl.uniform1i(gl.getUniformLocation(program, 'source'), 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
    gl.viewport(0, 0, 1, 1);
    drawFullScreen(gl);
    readWords(gl, target);

    const started = performance.now();

    for (let first = 0; first < slices; first += slab) {
      gl.texSubImage3D(
        gl.TEXTURE_3D,
        0,
        0,
        0,
        first,
        size,
        size,
        slab,
        gl.RED,
        type,
        data
      );
    }

    drawFullScreen(gl);
    readWords(gl, target);

    const ms = performance.now() - started;
    const bytes = size * size * slices * 2;

    rows.push({
      name: `3D ${name}`,
      value: `${megabytes(bytes)} in ${Math.round(ms)} ms: ${Math.round(bytes / 1e6 / (ms / 1000))} MB/s`,
    });
    gl.deleteTexture(texture);
  }

  // Slices into a 2D texture, as a stack of images is drawn.
  const texture = gl.createTexture();
  const slice = new Uint16Array(size * size).fill(floatToHalf(1000));

  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R16F, size, size);
  gl.texSubImage2D(
    gl.TEXTURE_2D,
    0,
    0,
    0,
    size,
    size,
    gl.RED,
    gl.HALF_FLOAT,
    slice
  );
  gl.finish();

  const started = performance.now();

  for (let i = 0; i < 32; i++) {
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      0,
      size,
      size,
      gl.RED,
      gl.HALF_FLOAT,
      slice
    );
  }

  const pixel = new Uint32Array(4);
  gl.readPixels(0, 0, 1, 1, gl.RGBA_INTEGER, gl.UNSIGNED_INT, pixel);
  gl.finish();

  const ms = performance.now() - started;
  const bytes = size * size * 2 * 32;

  rows.push({
    name: '2D R16F (per slice)',
    value: `${megabytes(bytes)} in ${Math.round(ms)} ms: ${Math.round(bytes / 1e6 / (ms / 1000))} MB/s`,
  });

  gl.deleteTexture(texture);
  deleteTarget(gl, target);
  gl.deleteProgram(program);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);

  return {
    status: 'passed',
    summary: rows.map((row) => String(row.value).split(': ')[1]).join(', '),
    rows,
  };
}
