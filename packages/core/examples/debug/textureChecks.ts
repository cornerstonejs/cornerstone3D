/**
 * The texture formats Cornerstone uses, really tried: each is created,
 * filled with a known pattern, drawn with `texelFetch`, read back as exact
 * bits and compared. Linear filtering is tried between two texels, and each
 * render target is drawn into and read back. The 3D size test allocates real
 * textures up to a memory cap, which is lower on a phone.
 */
import type { Gl, Target } from './gl';
import {
  clearErrors,
  createUintTarget,
  deleteTarget,
  drawFullScreen,
  floatToHalf,
  fullScreenProgram,
  glErrorName,
  probeGl,
  readWords,
  roundToHalf,
  wordToFloat,
} from './gl';
import type { CheckOutcome, Row } from './types';
import { errorText, isPhoneLike, megabytes } from './util';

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
    use: 'labelmaps and 8-bit images',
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
    use: 'two-channel data',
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
    use: 'colour images and canvases',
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
    use: 'signed 16-bit data such as CT',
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
    use: 'unsigned 16-bit data such as MR',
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
    use: '16-bit colour data',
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
    use: '16-bit data where norm16 is missing',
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
    use: 'the same, filled from 32-bit floats',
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
    use: 'float data such as PET (SUV) and scaled images',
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
    use: 'two-channel float data',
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
    use: 'colour float data and lookup tables',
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
    use: 'signed 16-bit integers read exactly',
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
    use: 'unsigned 16-bit integers read exactly',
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

function samplerType(spec: FormatSpec, three: boolean): string {
  const prefix = { float: '', int: 'i', uint: 'u' }[spec.kind];

  return `${prefix}sampler${three ? '3D' : '2D'}`;
}

function fetchShader(spec: FormatSpec, three: boolean, rows: number): string {
  const texel = three
    ? `texelFetch(source, ivec3(p.x, p.y % ${rows}, p.y / ${rows}), 0)`
    : 'texelFetch(source, p, 0)';
  const toWords =
    spec.kind === 'float'
      ? `floatBitsToUint(${texel})`
      : spec.kind === 'int'
        ? `uvec4(${texel})`
        : texel;

  return `#version 300 es
precision highp float;
precision highp int;
uniform highp ${samplerType(spec, three)} source;
out uvec4 result;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  result = ${toWords};
}`;
}

/** A texture of the given size filled with the values, NEAREST, clamped. */
function makeTexture(
  gl: Gl,
  spec: FormatSpec,
  three: boolean,
  size: [number, number, number],
  values: number[],
  filter: number
): WebGLTexture {
  const target = three ? gl.TEXTURE_3D : gl.TEXTURE_2D;
  const texture = gl.createTexture();
  const [width, height, depth] = size;

  gl.bindTexture(target, texture);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

  if (three) {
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

/** Draws every texel of a texture and compares it with what it must be. */
function tryExact(gl: Gl, spec: FormatSpec, three: boolean): Tried {
  const texels = spec.values.length / spec.channels;
  // A 3D texture holds the values in slice 0 and reversed in slice 1, so a
  // GPU that reads the wrong slice is caught.
  const depth = three ? 2 : 1;
  const values = three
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
  let texture: WebGLTexture | undefined;
  let target: Target | undefined;
  let program: WebGLProgram | undefined;

  clearErrors(gl);

  try {
    texture = makeTexture(
      gl,
      spec,
      three,
      [texels, 1, depth],
      values,
      gl.NEAREST
    );
    const uploadError = gl.getError();

    if (uploadError !== gl.NO_ERROR) {
      return {
        ok: false,
        value: `upload refused: ${glErrorName(gl, uploadError)}`,
      };
    }

    program = fullScreenProgram(gl, fetchShader(spec, three, 1));
    target = createUintTarget(gl, texels, depth);
    gl.useProgram(program);
    gl.uniform1i(gl.getUniformLocation(program, 'source'), 0);
    drawFullScreen(gl);

    const words = readWords(gl, target);
    let maxError = 0;
    let wrong = 0;
    let firstWrong = '';

    for (let slice = 0; slice < depth; slice++) {
      for (let texel = 0; texel < texels; texel++) {
        for (let channel = 0; channel < spec.channels; channel++) {
          const stored =
            values[(slice * texels + texel) * spec.channels + channel];
          const expected = expectedValue(spec.decode, stored);
          const got = wordValue(
            spec.kind,
            words[(slice * texels + texel) * 4 + channel]
          );
          const error = Math.abs(got - expected);

          if (!(error <= tolerance(spec.decode, expected))) {
            wrong++;
            firstWrong ||= `${stored} read as ${got}, not ${expected}`;
          }

          if (Number.isFinite(error)) {
            maxError = Math.max(maxError, error);
          }
        }
      }
    }

    const drawError = gl.getError();

    if (drawError !== gl.NO_ERROR) {
      return { ok: false, value: `draw failed: ${glErrorName(gl, drawError)}` };
    }

    return wrong
      ? { ok: false, value: `${wrong} values wrong; ${firstWrong}`, maxError }
      : {
          ok: true,
          value: maxError
            ? `right (largest error ${maxError.toExponential(1)})`
            : 'exact',
          maxError,
        };
  } catch (error) {
    return { ok: false, value: errorText(error) };
  } finally {
    deleteTarget(gl, target);
    gl.deleteTexture(texture);
    gl.deleteProgram(program);
  }
}

/**
 * Samples between two texels with LINEAR filtering: at a quarter, the middle
 * and three quarters of the way. Integer formats are not filterable.
 */
function tryLinear(
  gl: Gl,
  spec: FormatSpec,
  three: boolean,
  extensions: Set<string>
): Tried {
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
  const size: [number, number, number] = three ? [1, 1, 2] : [2, 1, 1];
  const coordinate = three
    ? 'vec3(0.5, 0.5, 0.25 + 0.5 * (float(p.x) + 1.0) / 4.0)'
    : 'vec2(0.25 + 0.5 * (float(p.x) + 1.0) / 4.0, 0.5)';
  let texture: WebGLTexture | undefined;
  let target: Target | undefined;
  let program: WebGLProgram | undefined;

  clearErrors(gl);

  try {
    texture = makeTexture(gl, spec, three, size, pair, gl.LINEAR);
    program = fullScreenProgram(
      gl,
      `#version 300 es
precision highp float;
uniform highp ${samplerType(spec, three)} source;
out uvec4 result;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  result = floatBitsToUint(texture(source, ${coordinate}));
}`
    );
    target = createUintTarget(gl, 3, 1);
    gl.useProgram(program);
    gl.uniform1i(gl.getUniformLocation(program, 'source'), 0);
    drawFullScreen(gl);

    const words = readWords(gl, target);
    const a = expectedValue(spec.decode, low);
    const b = expectedValue(spec.decode, high);
    const got = [0, 1, 2].map((index) => wordToFloat(words[index * 4]));
    const expected = [0.25, 0.5, 0.75].map((t) => a + (b - a) * t);
    const allowed = Math.abs(b - a) * 0.01 + 1e-6;
    const right = got.every(
      (value, index) => Math.abs(value - expected[index]) <= allowed
    );
    const unfiltered = got.every((value) => value === 0);

    if (!legal) {
      return unfiltered
        ? {
            ok: true,
            value: `not filterable without ${spec.linearNeeds}, as the GPU says`,
          }
        : {
            ok: right,
            value: right
              ? `filters although ${spec.linearNeeds} is missing`
              : `gives ${got.map((value) => value.toPrecision(5)).join(', ')} without ${spec.linearNeeds}`,
          };
    }

    return right
      ? { ok: true, value: `right (middle ${got[1].toPrecision(6)})` }
      : {
          ok: false,
          value: unfiltered
            ? 'returns 0: the texture is incomplete, so LINEAR is refused'
            : `wrong: ${got.map((value) => value.toPrecision(5)).join(', ')} for ${expected.map((value) => value.toPrecision(5)).join(', ')}`,
        };
  } catch (error) {
    return { ok: false, value: errorText(error) };
  } finally {
    deleteTarget(gl, target);
    gl.deleteTexture(texture);
    gl.deleteProgram(program);
  }
}

function loadedExtensions(gl: Gl): Set<string> {
  return new Set(
    (gl.getSupportedExtensions() ?? []).filter(
      (name) => gl.getExtension(name) !== null
    )
  );
}

/** One check of every format in 2D or in 3D. */
async function checkFormats(three: boolean): Promise<CheckOutcome> {
  const probe = probeGl();

  if (!probe) {
    return { status: 'skipped', summary: 'no WebGL2' };
  }

  const { gl } = probe;
  const extensions = loadedExtensions(gl);
  const rows: Row[] = [];
  const failures: string[] = [];

  for (const spec of FORMATS.filter((format) => !three || format.in3d)) {
    const label = `${spec.name}: ${spec.use}`;

    if (spec.needs && !extensions.has(spec.needs)) {
      rows.push({ name: label, value: `not available (no ${spec.needs})` });
      continue;
    }

    const exact = tryExact(gl, spec, three);
    const linear = spec.noLinear
      ? undefined
      : tryLinear(gl, spec, three, extensions);
    const ok = exact.ok && (linear?.ok ?? true);

    if (!ok) {
      failures.push(spec.name);
    }

    rows.push({
      name: label,
      ok,
      value: `values ${exact.value}${linear ? `; linear ${linear.value}` : ''}`,
    });

    if (gl.isContextLost()) {
      failures.push('the context was lost');
      break;
    }
  }

  const tried = rows.filter((row) => row.ok !== undefined).length;

  return {
    status: failures.length ? 'failed' : 'passed',
    summary: failures.length
      ? `${failures.length} of ${tried} wrong: ${failures.join(', ')}`
      : `${tried} formats drawn right`,
    rows,
    warnings: failures.map(
      (name) =>
        `The GPU draws ${three ? '3D' : '2D'} textures of ${name} wrong: data of that kind is drawn wrong or not at all.`
    ),
    facts: { failures },
  };
}

export const checkTextures2d = () => checkFormats(false);
export const checkTextures3d = () => checkFormats(true);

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
  fixed: { glsl: 'vec4(0.25, 0.5, 0.75, 1.0)', expected: 0.25 },
  float: { glsl: 'vec4(1234.5, -2.0, 0.5, 1.0)', expected: 1234.5 },
  int: { glsl: 'ivec4(-1234, 2, 3, 1)', expected: -1234 },
  uint: { glsl: 'uvec4(54321u, 2u, 3u, 1u)', expected: 54321 },
};

/** Draws one value into a 4 x 4 texture of the format and reads it back. */
function tryTarget(gl: Gl, spec: TargetSpec): Tried {
  const texture = gl.createTexture();
  const framebuffer = gl.createFramebuffer();
  let program: WebGLProgram | undefined;

  clearErrors(gl);

  try {
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, spec.internalFormat(gl), 4, 4);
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
        value: `not renderable (status 0x${status.toString(16)})`,
      };
    }

    const { glsl, expected } = TARGET_VALUE[spec.kind];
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

    let got: number;

    if (spec.kind === 'int') {
      const pixel = new Int32Array(4);
      gl.readPixels(1, 1, 1, 1, gl.RGBA_INTEGER, gl.INT, pixel);
      got = pixel[0];
    } else if (spec.kind === 'uint') {
      const pixel = new Uint32Array(4);
      gl.readPixels(1, 1, 1, 1, gl.RGBA_INTEGER, gl.UNSIGNED_INT, pixel);
      got = pixel[0];
    } else if (spec.kind === 'float') {
      const pixel = new Float32Array(4);
      gl.readPixels(1, 1, 1, 1, gl.RGBA, gl.FLOAT, pixel);
      got = pixel[0];
    } else {
      const pixel = new Uint8Array(4);
      gl.readPixels(1, 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      got = pixel[0] / 255;
    }

    const error = gl.getError();

    if (error !== gl.NO_ERROR) {
      return {
        ok: false,
        value: `read back failed: ${glErrorName(gl, error)}`,
      };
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
    const right = Math.abs(got - expected) <= allowed;

    return {
      ok: right,
      value: right
        ? `drawn and read back (${got})`
        : `read ${got}, not ${expected}`,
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

    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      return { ok: false, value: 'not renderable' };
    }

    program = fullScreenProgram(
      gl,
      `#version 300 es
precision highp float;
out vec4 color;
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
      ? { ok: true, value: 'blends (1.5 + 1.5 = 3)' }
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
      : { ok: false, value: `incomplete (status 0x${status.toString(16)})` };
  } catch (error) {
    return { ok: false, value: errorText(error) };
  } finally {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(framebuffer);
    textures.forEach((texture) => gl.deleteTexture(texture));
  }
}

/** Every render target format: complete or not, drawn into, read back. */
export async function checkRenderTargets(): Promise<CheckOutcome> {
  const probe = probeGl();

  if (!probe) {
    return { status: 'skipped', summary: 'no WebGL2' };
  }

  const { gl } = probe;
  const extensions = loadedExtensions(gl);
  const rows: Row[] = TARGETS.map((spec) => {
    if (spec.needs && !extensions.has(spec.needs)) {
      return { name: spec.name, value: `not renderable without ${spec.needs}` };
    }

    const tried = tryTarget(gl, spec);

    return { name: spec.name, ok: tried.ok, value: tried.value };
  });
  const floatTargets = extensions.has('EXT_color_buffer_float');

  if (floatTargets) {
    const half = tryFloatBlend(gl, gl.RGBA16F);
    rows.push({
      name: 'Blending into RGBA16F',
      ok: half.ok,
      value: half.value,
    });

    const full = tryFloatBlend(gl, gl.RGBA32F);
    rows.push({
      name: 'Blending into RGBA32F',
      ok: extensions.has('EXT_float_blend') ? full.ok : undefined,
      value: extensions.has('EXT_float_blend')
        ? full.value
        : `${full.value} (EXT_float_blend is missing, so a refusal is right)`,
    });

    const translucency = tryTranslucencyTargets(gl);
    rows.push({
      name: 'Translucency pass targets (RGBA16F, R16F, DEPTH32F)',
      ok: translucency.ok,
      value: translucency.value,
    });
  } else {
    rows.push({
      name: 'Float render targets',
      ok: false,
      value: 'EXT_color_buffer_float is missing',
    });
  }

  const failed = rows.filter((row) => row.ok === false);

  return {
    status: failed.length ? 'failed' : 'passed',
    summary: failed.length
      ? `${failed.length} failed: ${failed.map((row) => row.name).join(', ')}`
      : `${rows.filter((row) => row.ok).length} targets work`,
    rows,
    warnings: failed.length
      ? [
          `Render targets that fail: ${failed.map((row) => `${row.name} (${row.value})`).join('; ')}.`,
        ]
      : [],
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
 * back. A driver can accept the allocation and fail later, so the draw is
 * what counts.
 */
function tryVolume(
  gl: Gl,
  internalFormat: number,
  format: number,
  type: number,
  size: [number, number, number],
  program: WebGLProgram,
  target: Target
): Tried {
  const [width, height, depth] = size;
  const texture = gl.createTexture();

  clearErrors(gl);

  try {
    gl.bindTexture(gl.TEXTURE_3D, texture);
    gl.texStorage3D(gl.TEXTURE_3D, 1, internalFormat, width, height, depth);
    const allocated = gl.getError();

    if (allocated !== gl.NO_ERROR) {
      return { ok: false, value: `refused: ${glErrorName(gl, allocated)}` };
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

    const word = readWords(gl, target)[0];
    const error = gl.getError();

    if (error !== gl.NO_ERROR || gl.isContextLost()) {
      return {
        ok: false,
        value: gl.isContextLost()
          ? 'the context was lost'
          : `failed: ${glErrorName(gl, error)}`,
      };
    }

    const value = wordToFloat(word);
    const expected = type === gl.HALF_FLOAT ? 1234 : 201 / 255;

    return Math.abs(value - expected) < 1e-3
      ? { ok: true, value: 'allocated, written, drawn back' }
      : { ok: false, value: `drew back ${value}, not ${expected}` };
  } catch (error) {
    return { ok: false, value: errorText(error) };
  } finally {
    gl.deleteTexture(texture);
    gl.finish();
  }
}

/**
 * Real 3D textures: the edge that MAX_3D_TEXTURE_SIZE promises, then 2-byte
 * volumes of growing size up to a cap (see `volumeCapBytes`),
 * stopping at the first that fails.
 */
export async function checkVolumeTextureSizes(context?: {
  progress: (text: string) => void;
  timeLeft: () => number;
}): Promise<CheckOutcome> {
  const probe = probeGl();

  if (!probe) {
    return { status: 'skipped', summary: 'no WebGL2' };
  }

  const { gl } = probe;
  const max3d = gl.getParameter(gl.MAX_3D_TEXTURE_SIZE) as number;
  const cap = volumeCapBytes();
  const rows: Row[] = [];
  const program = fullScreenProgram(
    gl,
    `#version 300 es
precision highp float;
uniform highp sampler3D source;
uniform ivec3 at;
out uvec4 result;
void main() { result = floatBitsToUint(texelFetch(source, at, 0)); }`
  );
  const target = createUintTarget(gl, 1, 1);

  for (const [name, size] of [
    [`R8, depth ${max3d} (the limit)`, [1, 1, max3d]],
    [`R8, width ${max3d} (the limit)`, [max3d, 1, 1]],
  ] as Array<[string, [number, number, number]]>) {
    context?.progress(name);
    const tried = tryVolume(
      gl,
      gl.R8,
      gl.RED,
      gl.UNSIGNED_BYTE,
      size,
      program,
      target
    );
    rows.push({ name, ok: tried.ok, value: tried.value });
  }

  let largest = 0;
  let stoppedAt = '';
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
        value: `not tried: above the cap of ${megabytes(cap)}`,
      });
      continue;
    }

    if (size[2] > max3d) {
      rows.push({ name: label, value: `not tried: deeper than ${max3d}` });
      continue;
    }

    if (context && context.timeLeft() < 4000) {
      rows.push({ name: label, value: 'skipped: time' });
      continue;
    }

    if (stoppedAt) {
      rows.push({ name: label, value: `not tried after ${stoppedAt} failed` });
      continue;
    }

    context?.progress(label);
    const tried = tryVolume(
      gl,
      gl.R16F,
      gl.RED,
      gl.HALF_FLOAT,
      size,
      program,
      target
    );
    rows.push({ name: label, ok: tried.ok, value: tried.value });

    if (tried.ok) {
      largest = bytes;
    } else {
      stoppedAt = megabytes(bytes);
    }

    // Lets the page breathe between large allocations.
    await new Promise((resolve) => setTimeout(resolve, 50));

    if (gl.isContextLost()) {
      break;
    }
  }

  deleteTarget(gl, target);
  gl.deleteProgram(program);

  const edgeFailed = rows.slice(0, 2).some((row) => row.ok === false);
  const warnings: string[] = [];

  if (edgeFailed) {
    warnings.push(
      `A 3D texture at MAX_3D_TEXTURE_SIZE (${max3d}) fails although the GPU promises it.`
    );
  }

  if (stoppedAt) {
    warnings.push(
      `A 3D texture of ${stoppedAt} failed; the largest that worked was ${megabytes(largest)}.`
    );
  }

  return {
    status: edgeFailed ? 'failed' : stoppedAt ? 'warning' : 'passed',
    summary: `largest ${megabytes(largest)} (cap ${megabytes(cap)}), edge ${max3d}${edgeFailed ? ' fails' : ' works'}`,
    rows,
    warnings,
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
  const norm16 = !!gl.getExtension(NORM16);
  const size = 512;
  const slices = 64;
  const slab = 16;
  const rows: Row[] = [];
  const formats: Array<[string, number, number, ArrayBufferView]> = [
    [
      'R16F (half floats)',
      gl.R16F,
      gl.HALF_FLOAT,
      new Uint16Array(size * size * slab).fill(floatToHalf(1000)),
    ],
  ];

  if (norm16) {
    formats.push([
      'R16_SNORM (norm16, as Cornerstone uploads a CT)',
      R16_SNORM_EXT,
      gl.SHORT,
      new Int16Array(size * size * slab).fill(1000),
    ]);
  }

  const program = fullScreenProgram(
    gl,
    `#version 300 es
precision highp float;
uniform highp sampler3D source;
out uvec4 result;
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
      name: `3D texture, ${name}`,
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
    name: '2D texture, R16F slice by slice',
    value: `${megabytes(bytes)} in ${Math.round(ms)} ms: ${Math.round(bytes / 1e6 / (ms / 1000))} MB/s`,
  });

  gl.deleteTexture(texture);
  deleteTarget(gl, target);
  gl.deleteProgram(program);

  return {
    status: 'passed',
    summary: rows.map((row) => String(row.value).split(': ')[1]).join(', '),
    rows,
  };
}
