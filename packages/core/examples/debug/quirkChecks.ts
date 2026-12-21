/**
 * Probes of driver faults that broke or could break Cornerstone's drawing on
 * real devices. Each draws a small known case and reads the bits back, from
 * a state it resets first, and reads its result a second way (an RGBA32F
 * target, or bytes packed into RGBA8 where float targets are not
 * renderable): a fault both ways is the device's, a difference between them
 * is a fault of one way that the page cannot pin down, and says so.
 */
import type { Gl, ReadbackPaths, StepSaver, Target } from './gl';
import {
  NO_STEPS,
  PACK_WORD,
  clearErrors,
  compileProgram,
  createGl,
  createTarget,
  createUintTarget,
  deleteTarget,
  drawFullScreen,
  fullScreenProgram,
  glErrorName,
  glStatusName,
  list,
  probeGl,
  readFloats,
  readPackedWords,
  readWords,
  readbackPaths,
  releaseGl,
  resetProbeState,
  short,
  stateRow,
  wordToFloat,
} from './gl';
import type { CheckContext, CheckOutcome, Row } from './types';
import { CheckError, errorText, sleep, withTimeout } from './util';

/** Runs a probe with the shared probe context, from a state it resets. */
async function withGl(
  probe: (gl: Gl) => Promise<CheckOutcome> | CheckOutcome
): Promise<CheckOutcome> {
  const made = probeGl();

  if (!made) {
    return { status: 'skipped', summary: 'no WebGL2' };
  }

  const { gl } = made;
  const left = resetProbeState(gl);
  const outcome = await probe(gl);

  return { ...outcome, rows: [stateRow(left), ...(outcome.rows ?? [])] };
}

/**
 * NEAREST filtering without mipmaps: a texture read with `texelFetch` must
 * be complete, and float or integer formats are not complete with the
 * default mipmap filter.
 */
function useNearest(gl: Gl): void {
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
}

/** Draws a fragment shader into a uint target and returns its words. */
function drawWords(
  gl: Gl,
  fragmentSource: string,
  width: number,
  height: number,
  setUniforms?: (program: WebGLProgram) => void
): Uint32Array {
  let target: Target | undefined;
  let program: WebGLProgram | undefined;

  try {
    program = fullScreenProgram(gl, fragmentSource);
    target = createUintTarget(gl, width, height);
    gl.useProgram(program);
    setUniforms?.(program);
    drawFullScreen(gl);

    return readWords(gl, target);
  } finally {
    deleteTarget(gl, target);
    gl.deleteProgram(program);
  }
}

/**
 * Where a probe writes four floats: their bits to the RGBA32UI target
 * (`uint`, the probes' own way), the floats to an RGBA32F target (`float`),
 * or the bits of the first packed into an RGBA8 pixel (`rgba8`).
 */
type Way = 'uint' | 'float' | 'rgba8';

/** The second way to read a probe: RGBA32F where it reads right, else RGBA8. */
function secondWay(paths: ReadbackPaths): Way {
  return paths.float?.ok ? 'float' : 'rgba8';
}

const WAY_NAME: Record<Way, string> = {
  uint: 'RGBA32UI',
  float: 'RGBA32F',
  rgba8: 'RGBA8 bytes',
};

/** The output of a probe shader for a way, and the line that writes `values`. */
function outputOf(way: Way) {
  if (way === 'uint') {
    return {
      declare: 'out highp uvec4 result;',
      write: (values: string) => `result = floatBitsToUint(${values});`,
    };
  }

  if (way === 'float') {
    return {
      declare: 'out highp vec4 color;',
      write: (values: string) => `color = ${values};`,
    };
  }

  return {
    declare: `out highp vec4 color;\n${PACK_WORD}`,
    write: (values: string) =>
      `color = packWord(floatBitsToUint((${values}).x));`,
  };
}

/**
 * Draws a probe shader (`body` sets `vec4 values`) with an output of a way and
 * returns a reader of its floats: four a pixel, or one (the first) in RGBA8.
 */
function drawValues(
  gl: Gl,
  way: Way,
  declarations: string,
  body: string,
  width: number,
  height: number,
  setUniforms?: (program: WebGLProgram) => void
): (pixel: number, channel?: number) => number {
  const output = outputOf(way);
  const source = `#version 300 es
precision highp float;
precision highp int;
${declarations}
${output.declare}
void main() {
  vec4 values;
  ${body}
  ${output.write('values')}
}`;
  let target: Target | undefined;
  let program: WebGLProgram | undefined;

  try {
    program = fullScreenProgram(gl, source);
    target =
      way === 'uint'
        ? createUintTarget(gl, width, height)
        : createTarget(
            gl,
            way === 'float' ? gl.RGBA32F : gl.RGBA8,
            width,
            height
          );
    gl.useProgram(program);
    setUniforms?.(program);
    drawFullScreen(gl);

    if (way === 'float') {
      const values = readFloats(gl, target);

      return (pixel, channel = 0) => values[pixel * 4 + channel];
    }

    if (way === 'rgba8') {
      const words = readPackedWords(gl, target);

      return (pixel, channel = 0) =>
        channel === 0 ? wordToFloat(words[pixel]) : NaN;
    }

    const words = readWords(gl, target);

    return (pixel, channel = 0) => wordToFloat(words[pixel * 4 + channel]);
  } finally {
    deleteTarget(gl, target);
    gl.deleteProgram(program);
  }
}

/** The readback check in one row, for a probe that leans on it. */
function readbackRow(paths: ReadbackPaths): Row {
  return {
    name: 'Readback check (known words)',
    ok: paths.uint.ok && paths.rgba8.ok,
    value: `RGBA32UI ${paths.uint.detail}; RGBA8 ${paths.rgba8.detail}${paths.float ? `; RGBA32F ${paths.float.detail}` : ''}`,
  };
}

/** Whether a way read known words right in the readback check. */
function trusted(paths: ReadbackPaths, way: Way): boolean {
  return way === 'uint'
    ? paths.uint.ok
    : way === 'float'
      ? !!paths.float?.ok
      : paths.rgba8.ok;
}

/**
 * A result read two ways, judged only by the ways whose readback check read
 * known words right: `right` or `wrong` both ways, `unclear` when they
 * disagree, `unread` when neither way can be trusted.
 */
function judged(
  paths: ReadbackPaths,
  way: Way,
  firstRight: boolean,
  secondRight: boolean
): 'right' | 'wrong' | 'unclear' | 'unread' {
  const results = [
    trusted(paths, 'uint') ? firstRight : undefined,
    trusted(paths, way) ? secondRight : undefined,
  ].filter((result) => result !== undefined);

  if (!results.length) {
    return 'unread';
  }

  return results.every(Boolean)
    ? 'right'
    : results.every((result) => !result)
      ? 'wrong'
      : 'unclear';
}

/** The words of a result the page cannot judge, by why. */
function unjudged(verdict: 'unclear' | 'unread', what: string): string {
  return verdict === 'unread'
    ? `No readback path read known words right, so the page cannot judge ${what}.`
    : `${what} reads right one way and wrong the other, so the page cannot tell which is at fault.`;
}

/** Values that differ from what they must be, as `x 0: read 0, not 0.5`. */
function misses(
  got: number[],
  expected: number[],
  label: (index: number) => string,
  allowed = 0
): { count: number; words: string } {
  const wrong = got
    .map((value, index) => index)
    .filter(
      (index) =>
        !(
          Math.abs(got[index] - expected[index]) <= allowed ||
          (Number.isNaN(got[index]) && Number.isNaN(expected[index])) ||
          got[index] === expected[index]
        )
    );

  return {
    count: wrong.length,
    words: wrong
      .slice(0, 3)
      .map(
        (index) =>
          `${label(index)}: read ${short(got[index])}, not ${short(expected[index])}`
      )
      .join('; '),
  };
}

const SIZE = 64;

/**
 * The layouts of the vertex fetch probe from the Galaxy S24 investigation.
 * Layout A is how vtk.js lays out an image quad; B is A with the padding
 * Cornerstone adds to every vertex buffer; D takes the texture coordinate
 * from the position instead.
 */
const LAYOUTS: Array<[string, string]> = [
  ['A', 'interleaved pos+uv, stride 20, uv @12, 120 B (vtk.js)'],
  ['B', 'A + 256 B padding'],
  ['C', 'separate pos and uv buffers (@0)'],
  ['D', 'pos only (120 B), uv from shader'],
  ['E', 'interleaved uv+pos, uv @0, pos @8, stride 20, 120 B'],
];

/** The words of the verdict that the device runner's verifier uses too. */
export function vertexVerdict(ok: Record<string, boolean>): string {
  const layouts = LAYOUTS.map(
    ([name]) => `${name} ${ok[name] ? 'ok' : 'fail'}`
  ).join(', ');

  if (ok.A) {
    return `${layouts}: reads all vertices`;
  }

  if (ok.B) {
    return `${layouts}: drops last vertex; padding fixes it`;
  }

  if (ok.D) {
    return `${layouts}: padding not enough; needs uv from position`;
  }

  return `${layouts}: fails even with padding or shader uv`;
}

/**
 * Draws one full-screen quad, two triangles of six vertices, in five vertex
 * buffer layouts and counts the pixels whose texture coordinate is wrong.
 * The Galaxy S24 (Xclipse, Samsung's ANGLE on Vulkan) reads the last vertex
 * as zeros for an attribute that does not start at byte 0, which breaks
 * layout A; padding the buffer (B) avoids it.
 */
export async function checkLastVertex(
  context?: CheckContext
): Promise<CheckOutcome> {
  const step: StepSaver = context?.step ?? NO_STEPS;

  return withGl((gl) => {
    const corners = [
      [-1, -1, 0, 0],
      [1, -1, 1, 0],
      [-1, 1, 0, 1],
      [1, 1, 1, 1],
    ];
    const order = [0, 1, 3, 0, 3, 2];
    const positions = order.flatMap((i) => [corners[i][0], corners[i][1], 0]);
    const coordinates = order.flatMap((i) => [corners[i][2], corners[i][3]]);
    const interleaved = order.flatMap((i) => [
      corners[i][0],
      corners[i][1],
      0,
      corners[i][2],
      corners[i][3],
    ]);
    const coordinateFirst = order.flatMap((i) => [
      corners[i][2],
      corners[i][3],
      corners[i][0],
      corners[i][1],
      0,
    ]);
    const fragment = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 color;
void main() { color = vec4(uv, 0.0, 1.0); }`;
    const link = (vertex: string) => {
      const program = gl.createProgram();
      const shaders = [
        [gl.VERTEX_SHADER, vertex],
        [gl.FRAGMENT_SHADER, fragment],
      ] as const;

      for (const [type, source] of shaders) {
        const shader = gl.createShader(type);
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        gl.attachShader(program, shader);
      }

      gl.bindAttribLocation(program, 0, 'position');
      gl.bindAttribLocation(program, 1, 'tcoord');
      gl.linkProgram(program);

      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        // The driver's log is not read: it can name the driver and paths.
        throw new CheckError('the program did not link');
      }

      return program;
    };
    const withAttribute = link(`#version 300 es
in vec3 position; in vec2 tcoord; out vec2 uv;
void main() { uv = tcoord; gl_Position = vec4(position, 1.0); }`);
    const fromPosition = link(`#version 300 es
in vec3 position; out vec2 uv;
void main() { uv = position.xy * 0.5 + 0.5; gl_Position = vec4(position, 1.0); }`);
    const buffers: WebGLBuffer[] = [];
    const buffer = (values: number[], pad = 0) => {
      const data = new Float32Array(values);
      const made = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, made);
      gl.bufferData(gl.ARRAY_BUFFER, data.byteLength + pad, gl.STATIC_DRAW);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, data);
      buffers.push(made);

      return made;
    };
    const attributes = (positionOffset: number, coordinateOffset: number) => {
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 20, positionOffset);
      gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 20, coordinateOffset);
      gl.enableVertexAttribArray(0);
      gl.enableVertexAttribArray(1);
    };
    const setups: Record<string, () => void> = {
      A: () => {
        gl.useProgram(withAttribute);
        buffer(interleaved);
        attributes(0, 12);
      },
      B: () => {
        gl.useProgram(withAttribute);
        buffer(interleaved, 256);
        attributes(0, 12);
      },
      C: () => {
        gl.useProgram(withAttribute);
        buffer(positions);
        gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 12, 0);
        buffer(coordinates);
        gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 8, 0);
        gl.enableVertexAttribArray(0);
        gl.enableVertexAttribArray(1);
      },
      D: () => {
        gl.useProgram(fromPosition);
        buffer(interleaved);
        gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 20, 0);
        gl.enableVertexAttribArray(0);
        gl.disableVertexAttribArray(1);
      },
      E: () => {
        gl.useProgram(withAttribute);
        buffer(coordinateFirst);
        attributes(8, 0);
      },
    };
    const pixels = new Uint8Array(SIZE * SIZE * 4);
    const ok: Record<string, boolean> = {};
    const rows: Row[] = [];

    for (const [name, layout] of LAYOUTS) {
      // Each layout is a step, named as its row.
      step(`${name}: ${layout}`);
      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      setups[name]();
      gl.viewport(0, 0, SIZE, SIZE);
      gl.clearColor(0, 0, 1, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      gl.readPixels(0, 0, SIZE, SIZE, gl.RGBA, gl.UNSIGNED_BYTE, pixels);

      let wrong = 0;
      let upperLeft = 0;

      for (let y = 0; y < SIZE; y++) {
        for (let x = 0; x < SIZE; x++) {
          const i = (y * SIZE + x) * 4;

          if (
            Math.abs(pixels[i] - ((x + 0.5) / SIZE) * 255) > 3 ||
            Math.abs(pixels[i + 1] - ((y + 0.5) / SIZE) * 255) > 3 ||
            pixels[i + 2] > 3
          ) {
            wrong++;

            if (y > x) {
              upperLeft++;
            }
          }
        }
      }

      ok[name] = wrong === 0;
      rows.push({
        name: `${name}: ${layout}`,
        ok: ok[name],
        value: ok[name]
          ? 'ok'
          : `${wrong}/${SIZE * SIZE} px wrong (${upperLeft} above diagonal)`,
      });
      gl.bindVertexArray(null);
      gl.deleteVertexArray(vao);
    }

    buffers.forEach((made) => gl.deleteBuffer(made));
    gl.deleteProgram(withAttribute);
    gl.deleteProgram(fromPosition);

    const verdict = vertexVerdict(ok);
    rows.push({ name: 'Verdict', value: verdict });

    return {
      status: ok.A ? 'passed' : ok.B ? 'warning' : 'failed',
      summary: ok.A
        ? 'reads all vertices'
        : ok.B
          ? 'drops last vertex; padding fixes it'
          : 'drops last vertex; padding not enough',
      rows,
      warnings: ok.A
        ? []
        : [
            ok.B
              ? 'GPU drops the last vertex of interleaved buffers (Galaxy S24 bug). Padding avoids it; Cornerstone pads its buffers.'
              : `GPU drops the last vertex of interleaved buffers and padding does not fix it: ${verdict}.`,
          ],
      evidence: ok.A
        ? []
        : rows
            .filter((row) => row.ok === false)
            .slice(0, 2)
            .map((row) => `${row.name.split(':')[0]}: ${row.value}`),
      facts: { verdict, layouts: ok },
    };
  });
}

/**
 * The precision a fragment shader really computes with: the smallest step
 * that changes 1.0 in highp and in mediump, and a product that needs all 24
 * bits of a float, read two ways. The message names the condition that
 * failed, with the values read.
 */
export async function checkShaderMath(
  context?: CheckContext
): Promise<CheckOutcome> {
  const step: StepSaver = context?.step ?? NO_STEPS;

  return withGl((gl) => {
    const paths = readbackPaths(gl, step);
    const uniforms = (program: WebGLProgram) => {
      gl.uniform1f(gl.getUniformLocation(program, 'one'), 1);
      gl.uniform1f(gl.getUniformLocation(program, 'oneMedium'), 1);
      gl.uniform1f(gl.getUniformLocation(program, 'a'), 4095);
      gl.uniform1f(gl.getUniformLocation(program, 'b'), 4097);
    };
    step('highp smallest step at 1.0');
    const words = drawWords(
      gl,
      `#version 300 es
precision highp float;
precision highp int;
uniform highp float one;
uniform mediump float oneMedium;
uniform highp float a;
uniform highp float b;
out highp uvec4 result;
void main() {
  float k = floor(gl_FragCoord.x);
  highp float high = one + exp2(-k);
  mediump float step = exp2(-k);
  mediump float medium = oneMedium + step;
  highp float product = a * b;
  result = uvec4(high != one ? 1u : 0u, medium != oneMedium ? 1u : 0u, floatBitsToUint(product), 0u);
}`,
      32,
      1,
      uniforms
    );
    const way = secondWay(paths);
    step(`highp 4095 x 4097 = 16777215 (${WAY_NAME[way]})`);
    const product2 = drawValues(
      gl,
      way,
      'uniform highp float one;\nuniform mediump float oneMedium;\nuniform highp float a;\nuniform highp float b;',
      'values = vec4(a * b, one, oneMedium, 1.0);',
      1,
      1,
      uniforms
    )(0);
    let highBits = 0;
    let mediumBits = 0;

    for (let k = 0; k < 32; k++) {
      if (words[k * 4]) {
        highBits = k;
      }

      if (words[k * 4 + 1]) {
        mediumBits = k;
      }
    }

    const product = wordToFloat(words[2]);
    const productRight = product === 16777215;
    const product2Right = product2 === 16777215;
    const bitsRight = highBits >= 23;
    const rows: Row[] = [
      {
        name: 'highp smallest step at 1.0',
        ok: bitsRight,
        value: `2^-${highBits} (${highBits + 1} bits)`,
      },
      {
        name: 'mediump smallest step at 1.0',
        value: `2^-${mediumBits} (${mediumBits + 1} bits${mediumBits < 23 ? ', lower precision' : ''})`,
      },
      {
        name: 'highp 4095 x 4097 = 16777215 (RGBA32UI)',
        ok: productRight,
        value: productRight ? 'exact' : `read ${short(product)}`,
      },
      {
        name: `highp 4095 x 4097 = 16777215 (${WAY_NAME[way]})`,
        ok: product2Right,
        value: product2Right ? 'exact' : `read ${short(product2)}`,
      },
      readbackRow(paths),
    ];
    const productWords = `4095 x 4097 read ${short(product)} through RGBA32UI and ${short(product2)} through ${WAY_NAME[way]}, not 16777215`;
    const warnings: string[] = [];
    const evidence: string[] = [];
    let status: CheckOutcome['status'] = 'passed';

    if (!bitsRight) {
      status = 'failed';
      warnings.push(
        `Fragment highp float changes 1.0 only by 2^-${highBits} or more (${highBits + 1} bits, not 24): 16-bit data and coordinates lose precision.`
      );
      evidence.push(
        `highp 1.0 + 2^-k differs from 1.0 up to k = ${highBits}; mediump up to k = ${mediumBits}`
      );
    }

    const productVerdict = judged(paths, way, productRight, product2Right);

    if (productVerdict === 'wrong') {
      status = 'failed';
      warnings.push(
        'A highp product of two exact floats comes out wrong: highp math loses precision.'
      );
      evidence.push(productWords);
    } else if (productVerdict !== 'right') {
      status = status === 'failed' ? status : 'warning';
      warnings.push(unjudged(productVerdict, 'The 4095 x 4097 product'));
      evidence.push(productWords);
    }

    return {
      status,
      summary: `highp ${highBits + 1} bits, mediump ${mediumBits + 1} bits; product ${productVerdict === 'right' ? 'exact' : productVerdict}`,
      rows,
      warnings,
      evidence,
      facts: { highBits: highBits + 1, mediumBits: mediumBits + 1 },
    };
  });
}

/** Special values that changed: `NaN reads as 0`. */
function changedSpecials(
  got: number[],
  expected: number[],
  labels: string[]
): string[] {
  return expected
    .map((value, index) =>
      Object.is(got[index], value) ||
      (Number.isNaN(got[index]) && Number.isNaN(value))
        ? ''
        : `${labels[index]} reads as ${short(got[index])}`
    )
    .filter(Boolean);
}

/**
 * NaN and infinity made in a shader, stored in float textures and sampled,
 * each read two ways; small floats kept. The message names the values that
 * changed and the way they were read.
 */
export async function checkNanInf(
  context?: CheckContext
): Promise<CheckOutcome> {
  const step: StepSaver = context?.step ?? NO_STEPS;

  return withGl((gl) => {
    const paths = readbackPaths(gl, step);
    const way = secondWay(paths);
    const rows: Row[] = [];

    step('Shader 0 / 0');
    const words = drawWords(
      gl,
      `#version 300 es
precision highp float;
precision highp int;
uniform highp float zero;
out highp uvec4 result;
void main() {
  float nan = zero / zero;
  float inf = 1.0 / zero;
  result = uvec4(floatBitsToUint(nan), floatBitsToUint(inf), isnan(nan) ? 1u : 0u, isinf(inf) ? 1u : 0u);
}`,
      1,
      1,
      (program) => gl.uniform1f(gl.getUniformLocation(program, 'zero'), 0)
    );
    const nan = wordToFloat(words[0]);
    const inf = wordToFloat(words[1]);

    rows.push(
      {
        name: 'Shader 0 / 0',
        value: Number.isNaN(nan) ? 'NaN' : `${short(nan)} (NaN not supported)`,
      },
      {
        name: 'Shader 1 / 0',
        value: inf === Infinity ? '+Infinity' : short(inf),
      },
      { name: 'isnan(0/0)', value: words[2] ? 'true' : 'false' },
      { name: 'isinf(1/0)', value: words[3] ? 'true' : 'false' }
    );

    // Values stored in a float texture and read back exactly, both ways:
    // each way a step, named as its row (`label`).
    const stored = (
      label: string,
      internalFormat: number,
      type: number,
      data: ArrayBufferView,
      count: number
    ) => {
      step(`${label} (${WAY_NAME.uint})`);
      const texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texStorage2D(gl.TEXTURE_2D, 1, internalFormat, count, 1);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, count, 1, gl.RED, type, data);
      useNearest(gl);

      try {
        return (['uint', way] as Way[]).map((readWay) => {
          step(`${label} (${WAY_NAME[readWay]})`);
          gl.bindTexture(gl.TEXTURE_2D, texture);
          const read = drawValues(
            gl,
            readWay,
            'uniform highp sampler2D source;',
            'values = texelFetch(source, ivec2(gl_FragCoord.xy), 0);',
            count,
            1
          );

          return Array.from({ length: count }, (_, index) => read(index));
        });
      } finally {
        gl.deleteTexture(texture);
      }
    };
    const [fromFloat, fromFloat2] = stored(
      'R32F NaN and infinities',
      gl.R32F,
      gl.FLOAT,
      new Float32Array([NaN, Infinity, -Infinity, 1e-40]),
      4
    );
    const [fromHalf, fromHalf2] = stored(
      'R16F infinity and NaN',
      gl.R16F,
      gl.HALF_FLOAT,
      new Uint16Array([0x0001, 0x03ff, 0x7c00, 0x7e00]),
      4
    );
    const floatLabels = ['NaN', '+Inf', '-Inf'];
    const halfLabels = ['+Inf', 'NaN'];
    const floatChanged = changedSpecials(
      fromFloat.slice(0, 3),
      [NaN, Infinity, -Infinity],
      floatLabels
    );
    const floatChanged2 = changedSpecials(
      fromFloat2.slice(0, 3),
      [NaN, Infinity, -Infinity],
      floatLabels
    );
    const halfChanged = changedSpecials(
      fromHalf.slice(2),
      [Infinity, NaN],
      halfLabels
    );
    const halfChanged2 = changedSpecials(
      fromHalf2.slice(2),
      [Infinity, NaN],
      halfLabels
    );

    rows.push(
      {
        name: 'R32F NaN and infinities (RGBA32UI)',
        ok: !floatChanged.length,
        value: list(fromFloat.slice(0, 3)),
      },
      {
        name: `R32F NaN and infinities (${WAY_NAME[way]})`,
        ok: !floatChanged2.length,
        value: list(fromFloat2.slice(0, 3)),
      },
      {
        name: 'R32F denormal (1e-40)',
        value:
          fromFloat[3] === 0
            ? 'no (flushed to 0)'
            : `yes (${short(fromFloat[3])})`,
      },
      {
        name: 'R16F half subnormals',
        value:
          fromHalf[0] === 2 ** -24 && fromHalf[1] === 1023 * 2 ** -24
            ? 'yes'
            : `no (${short(fromHalf[0])}, ${short(fromHalf[1])})`,
      },
      {
        name: 'R16F infinity and NaN (RGBA32UI)',
        ok: !halfChanged.length,
        value: list(fromHalf.slice(2)),
      },
      {
        name: `R16F infinity and NaN (${WAY_NAME[way]})`,
        ok: !halfChanged2.length,
        value: list(fromHalf2.slice(2)),
      }
    );

    if (gl.getExtension('EXT_color_buffer_float')) {
      step('RGBA32F target NaN/inf');
      const target = drawValues(
        gl,
        'float',
        'uniform highp float zero;',
        'values = vec4(zero / zero, 1.0 / zero, -1.0 / zero, 1.0);',
        1,
        1,
        (program) => gl.uniform1f(gl.getUniformLocation(program, 'zero'), 0)
      );

      rows.push({
        name: 'RGBA32F target NaN/inf',
        value: list([target(0, 0), target(0, 1), target(0, 2)]),
      });
    }

    rows.push(readbackRow(paths));

    const secondChanged = [...floatChanged2, ...halfChanged2];
    const firstChanged = [...floatChanged, ...halfChanged];
    const verdict = judged(
      paths,
      way,
      !firstChanged.length,
      !secondChanged.length
    );
    const named = [
      floatChanged.length ? `R32F ${floatChanged.join(', ')}` : '',
      halfChanged.length ? `R16F ${halfChanged.join(', ')}` : '',
    ]
      .filter(Boolean)
      .join('; ');
    const named2 = secondChanged.length
      ? `${WAY_NAME[way]}: ${secondChanged.join(', ')}`
      : `${WAY_NAME[way]}: right`;
    const changed = verdict !== 'right';

    return {
      status: changed ? 'warning' : 'passed',
      summary: `0/0 ${Number.isNaN(nan) ? 'NaN' : short(nan)}; textures keep NaN ${verdict === 'right' ? 'yes' : verdict === 'wrong' ? 'no' : verdict}`,
      rows,
      warnings: !changed
        ? []
        : verdict === 'wrong'
          ? [
              `Float textures change NaN or infinity (${named || named2}): float data with such values draws differently.`,
            ]
          : [unjudged(verdict, 'NaN and infinity in float textures')],
      evidence: changed ? [`RGBA32UI: ${named || 'right'}; ${named2}`] : [],
    };
  });
}

/**
 * `gl_FragCoord` at every pixel of a wide target must be the pixel centre,
 * x + 0.5, exactly; low precision shifts or bands large canvases. Read two
 * ways, with the first mismatches named.
 */
export async function checkFragCoord(
  context?: CheckContext
): Promise<CheckOutcome> {
  const step: StepSaver = context?.step ?? NO_STEPS;

  return withGl((gl) => {
    const paths = readbackPaths(gl, step);
    const way = secondWay(paths);
    const limits = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array;
    const width = Math.min(
      limits[0],
      gl.getParameter(gl.MAX_TEXTURE_SIZE) as number,
      16384
    );
    const expected = Array.from({ length: width }, (_, x) => x + 0.5);
    const read = (readWay: Way) => {
      step(`gl_FragCoord.x (${width} px, ${WAY_NAME[readWay]})`);

      return drawValues(
        gl,
        readWay,
        '',
        'values = vec4(gl_FragCoord.xy, 0.0, 1.0);',
        width,
        1
      );
    };
    const first = read('uint');
    const second = read(way);
    const x1 = misses(
      expected.map((_, x) => first(x)),
      expected,
      (x) => `x ${x}`
    );
    const x2 = misses(
      expected.map((_, x) => second(x)),
      expected,
      (x) => `x ${x}`
    );
    const y = first(0, 1);
    const rows: Row[] = [
      {
        name: `gl_FragCoord.x (${width} px, RGBA32UI)`,
        ok: !x1.count,
        value: x1.count ? `${x1.count} wrong; ${x1.words}` : 'exact',
      },
      {
        name: `gl_FragCoord.x (${width} px, ${WAY_NAME[way]})`,
        ok: !x2.count,
        value: x2.count ? `${x2.count} wrong; ${x2.words}` : 'exact',
      },
      { name: 'gl_FragCoord.y (row 0)', ok: y === 0.5, value: short(y) },
      readbackRow(paths),
    ];
    const verdict = judged(paths, way, !x1.count, !x2.count);
    const off = trusted(paths, 'uint') ? x1.count : x2.count;

    return {
      status:
        verdict === 'wrong'
          ? 'failed'
          : verdict === 'right'
            ? 'passed'
            : 'warning',
      summary:
        verdict === 'wrong'
          ? `${off}/${width} px off`
          : verdict === 'right'
            ? `exact across ${width} px`
            : `${verdict}: the readbacks disagree`,
      rows,
      warnings:
        verdict === 'wrong'
          ? [
              `gl_FragCoord.x is off at ${off} of ${width} pixels: shaders that read it place pixels wrong on large canvases.`,
            ]
          : verdict === 'right'
            ? []
            : [unjudged(verdict, 'gl_FragCoord')],
      evidence:
        verdict !== 'right'
          ? [
              `RGBA32UI: ${x1.count ? `${x1.count} wrong; ${x1.words}` : 'exact'}`,
              `${WAY_NAME[way]}: ${x2.count ? `${x2.count} wrong; ${x2.words}` : 'exact'}`,
            ]
          : [],
    };
  });
}

/**
 * Derivatives taken after a discard in the same quad. GLSL leaves them
 * undefined there; most GPUs keep the discarded pixels running as helpers,
 * some do not, and code that relies on it draws seams. The same shader
 * without the discard tells a fault of the discard from one of derivatives.
 */
export async function checkDerivativesAfterDiscard(
  context?: CheckContext
): Promise<CheckOutcome> {
  const saveStep: StepSaver = context?.step ?? NO_STEPS;

  return withGl((gl) => {
    const paths = readbackPaths(gl, saveStep);
    const way = secondWay(paths);
    const width = 64;
    const height = 8;
    const step = 1 / 64;
    const read = (readWay: Way, discard: boolean) => {
      saveStep(
        discard
          ? `dFdx/dFdy after discard (${WAY_NAME[readWay]})`
          : `dFdx/dFdy, no discard (${WAY_NAME[readWay]})`
      );
      const values = drawValues(
        gl,
        readWay,
        'uniform highp float scale;',
        `vec2 uv = gl_FragCoord.xy * scale;
  ${discard ? 'if (mod(floor(gl_FragCoord.x), 4.0) == 0.0) { discard; }' : ''}
  values = vec4(dFdx(uv.x), dFdy(uv.y), 1.0, 1.0);`,
        width,
        height,
        (program) => gl.uniform1f(gl.getUniformLocation(program, 'scale'), step)
      );
      const kept: number[] = [];

      for (let index = 0; index < width * height; index++) {
        if (!discard || (index % width) % 4 !== 0) {
          kept.push(index);
        }
      }

      const wrong = kept.filter(
        (index) =>
          Math.abs(values(index, 0) - step) > 1e-6 ||
          (readWay !== 'rgba8' && Math.abs(values(index, 1) - step) > 1e-6)
      );
      const first = wrong[0];

      return {
        kept: kept.length,
        wrong: wrong.length,
        words:
          first === undefined
            ? ''
            : `pixel (${first % width}, ${Math.floor(first / width)}): dFdx ${short(values(first, 0))}${readWay !== 'rgba8' ? `, dFdy ${short(values(first, 1))}` : ''}, not ${short(step)}`,
      };
    };
    const after = read('uint', true);
    const after2 = read(way, true);
    // The control without a discard, read the way that reads known words right.
    const plainWay: Way = trusted(paths, 'uint') ? 'uint' : way;
    const plain = read(plainWay, false);
    const words = (entry: typeof after) =>
      entry.wrong
        ? `${entry.wrong}/${entry.kept} px wrong; ${entry.words}`
        : `ok (${entry.kept} drawn px)`;
    const rows: Row[] = [
      {
        name: 'dFdx/dFdy after discard (RGBA32UI)',
        ok: !after.wrong,
        value: words(after),
      },
      {
        name: `dFdx/dFdy after discard (${WAY_NAME[way]})`,
        ok: !after2.wrong,
        value: words(after2),
      },
      {
        name: `dFdx/dFdy, no discard (${WAY_NAME[plainWay]})`,
        ok: !plain.wrong,
        value: words(plain),
      },
      readbackRow(paths),
    ];
    const verdict = judged(paths, way, !after.wrong, !after2.wrong);
    let warning = '';

    if (verdict === 'wrong' && !plain.wrong) {
      warning =
        'Derivatives next to discarded pixels are wrong, and right without the discard: shaders using dFdx/dFdy after discard (smooth edges) may draw seams.';
    } else if (verdict === 'wrong') {
      warning =
        'dFdx/dFdy are wrong even without a discard: shaders that use derivatives draw wrong here.';
    } else if (verdict !== 'right') {
      warning = unjudged(verdict, 'Derivatives after discard');
    }

    return {
      status: warning ? 'warning' : 'passed',
      summary:
        verdict === 'right'
          ? 'ok'
          : verdict === 'wrong'
            ? `${after.wrong || after2.wrong}/${after.kept} px wrong`
            : verdict,
      rows,
      warnings: warning ? [warning] : [],
      evidence: warning
        ? [
            `after discard: RGBA32UI ${words(after)}; ${WAY_NAME[way]} ${words(after2)}`,
            `no discard: ${words(plain)}`,
          ]
        : [],
    };
  });
}

/**
 * Reads an integer texture's values through a framebuffer, with no
 * sampling; undefined where the format is not renderable (RGB8UI).
 */
function storedIntegers(
  gl: Gl,
  texture: WebGLTexture,
  width: number,
  height: number
): Uint32Array | string {
  const framebuffer = gl.createFramebuffer();

  try {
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
      return `not read (framebuffer ${glStatusName(gl, status)})`;
    }

    const words = new Uint32Array(width * height * 4);
    gl.readPixels(0, 0, width, height, gl.RGBA_INTEGER, gl.UNSIGNED_INT, words);

    const error = gl.getError();

    return error === gl.NO_ERROR
      ? words
      : `not read (${glErrorName(gl, error)})`;
  } finally {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(framebuffer);
  }
}

/**
 * Rows of odd widths uploaded with alignments 1, 2 and 4. A case that reads
 * wrong is read again through a framebuffer, without sampling, to tell a
 * fault of the upload from one of sampling.
 */
export async function checkUnpackAlignment(
  context?: CheckContext
): Promise<CheckOutcome> {
  const step: StepSaver = context?.step ?? NO_STEPS;

  return withGl((gl) => {
    const rows: Row[] = [];
    const evidence: string[] = [];
    const causes = new Set<string>();
    const cases: Array<{
      name: string;
      width: number;
      bytesPerTexel: number;
      alignment: number;
      internalFormat: number;
      format: number;
      type: number;
    }> = [];

    for (const width of [1, 3, 5, 255]) {
      for (const alignment of [1, 4]) {
        cases.push({
          name: `R8, width ${width}, alignment ${alignment}`,
          width,
          bytesPerTexel: 1,
          alignment,
          internalFormat: gl.R8UI,
          format: gl.RED_INTEGER,
          type: gl.UNSIGNED_BYTE,
        });
      }
    }

    for (const alignment of [2, 4]) {
      cases.push({
        name: `R16, width 3, alignment ${alignment}`,
        width: 3,
        bytesPerTexel: 2,
        alignment,
        internalFormat: gl.R16UI,
        format: gl.RED_INTEGER,
        type: gl.UNSIGNED_SHORT,
      });
    }

    cases.push({
      name: 'RGB8, width 5, alignment 1',
      width: 5,
      bytesPerTexel: 3,
      alignment: 1,
      internalFormat: gl.RGB8UI,
      format: gl.RGB_INTEGER,
      type: gl.UNSIGNED_BYTE,
    });

    const height = 3;

    for (const test of cases) {
      // Each case is a step, named as its row.
      step(test.name);
      const channels = test.format === gl.RGB_INTEGER ? 3 : 1;
      const elementBytes = test.bytesPerTexel / channels;
      const rowBytes = test.width * test.bytesPerTexel;
      const stride = Math.ceil(rowBytes / test.alignment) * test.alignment;
      const elementsPerRow = stride / elementBytes;
      const data =
        elementBytes === 2
          ? new Uint16Array(elementsPerRow * height)
          : new Uint8Array(elementsPerRow * height);
      const expected: number[] = [];

      for (let y = 0; y < height; y++) {
        for (let x = 0; x < test.width * channels; x++) {
          const value =
            (y * 37 + x * 11 + 1) % (elementBytes === 2 ? 60000 : 250);
          data[y * elementsPerRow + x] = value;
          expected.push(value);
        }
      }

      const texture = gl.createTexture();
      clearErrors(gl);

      try {
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texStorage2D(
          gl.TEXTURE_2D,
          1,
          test.internalFormat,
          test.width,
          height
        );
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, test.alignment);
        gl.texSubImage2D(
          gl.TEXTURE_2D,
          0,
          0,
          0,
          test.width,
          height,
          test.format,
          test.type,
          data
        );
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
        useNearest(gl);

        const error = gl.getError();

        if (error !== gl.NO_ERROR) {
          rows.push({
            name: test.name,
            ok: false,
            value: `upload refused: ${glErrorName(gl, error)}`,
          });
          causes.add('an upload is refused');
          evidence.push(
            `${test.name}: upload refused: ${glErrorName(gl, error)}`
          );
          continue;
        }

        const words = drawWords(
          gl,
          `#version 300 es
precision highp float;
precision highp int;
uniform highp usampler2D source;
out highp uvec4 result;
void main() { result = texelFetch(source, ivec2(gl_FragCoord.xy), 0); }`,
          test.width,
          height
        );
        const got: number[] = [];

        for (let y = 0; y < height; y++) {
          for (let x = 0; x < test.width; x++) {
            for (let channel = 0; channel < channels; channel++) {
              got.push(words[(y * test.width + x) * 4 + channel]);
            }
          }
        }

        const sampled = misses(got, expected, (index) => {
          const texel = Math.floor(index / channels);

          return `(${texel % test.width}, ${Math.floor(texel / test.width)})`;
        });

        if (!sampled.count) {
          rows.push({ name: test.name, ok: true, value: 'ok' });
          continue;
        }

        const stored = storedIntegers(gl, texture, test.width, height);
        let storedWords = typeof stored === 'string' ? stored : '';

        if (typeof stored !== 'string') {
          const back: number[] = [];

          for (let texel = 0; texel < test.width * height; texel++) {
            for (let channel = 0; channel < channels; channel++) {
              back.push(stored[texel * 4 + channel]);
            }
          }

          const storedMisses = misses(back, expected, (index) => `${index}`);

          storedWords = storedMisses.count
            ? 'the texture holds wrong values'
            : 'the texture holds the right values';
          causes.add(
            storedMisses.count
              ? 'the upload stores wrong values'
              : 'sampling reads wrong values; the texture holds the right ones'
          );
        } else {
          causes.add('the values read wrong');
        }

        rows.push({
          name: test.name,
          ok: false,
          value: `${sampled.count} values wrong; ${sampled.words}; ${storedWords}`,
        });
        evidence.push(`${test.name}: ${sampled.words}; ${storedWords}`);
      } catch (error) {
        rows.push({ name: test.name, ok: false, value: errorText(error) });
        causes.add('the probe threw');
        evidence.push(`${test.name}: ${errorText(error)}`);
      } finally {
        gl.deleteTexture(texture);
      }
    }

    const failed = rows.filter((row) => row.ok === false);

    return {
      status: failed.length ? 'failed' : 'passed',
      summary: failed.length
        ? `${failed.length}/${rows.length} failed`
        : `${rows.length} cases ok`,
      rows,
      warnings: failed.length
        ? [
            `Odd-width uploads read wrong (${failed.map((row) => row.name).join('; ')}): ${[...causes].join('; ')}. Images of such widths may draw sheared.`,
          ]
        : [],
      evidence: evidence.slice(0, 3),
    };
  });
}

/**
 * Large float values kept exactly, and the precision of LINEAR filtering:
 * between two texels 0 and 65536 apart, 1024 fractions are sampled and the
 * largest error says how many bits the GPU gives the filter weight. Both
 * are read two ways.
 */
export async function checkFloatTextures(
  context?: CheckContext
): Promise<CheckOutcome> {
  const step: StepSaver = context?.step ?? NO_STEPS;

  return withGl((gl) => {
    const paths = readbackPaths(gl, step);
    const way = secondWay(paths);
    const rows: Row[] = [];
    const values = [65504, 65520, 1e6, 16777216, 3.4e38, -3071.75];
    const expectedValues = values.map((value) => Math.fround(value));

    step(`R32F large values (${WAY_NAME.uint})`);
    const texture = gl.createTexture();

    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R32F, values.length, 1);
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      0,
      values.length,
      1,
      gl.RED,
      gl.FLOAT,
      new Float32Array(values)
    );
    useNearest(gl);

    const large = (['uint', way] as Way[]).map((readWay) => {
      step(`R32F large values (${WAY_NAME[readWay]})`);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      const read = drawValues(
        gl,
        readWay,
        'uniform highp sampler2D source;',
        'values = texelFetch(source, ivec2(gl_FragCoord.xy), 0);',
        values.length,
        1
      );

      return values.map((_, index) => read(index));
    });
    gl.deleteTexture(texture);

    const largeMisses = large.map((back) =>
      misses(back, expectedValues, (index) => short(expectedValues[index]))
    );

    rows.push(
      {
        name: 'R32F large values (RGBA32UI)',
        ok: !largeMisses[0].count,
        value: largeMisses[0].count ? largeMisses[0].words : 'exact',
      },
      {
        name: `R32F large values (${WAY_NAME[way]})`,
        ok: !largeMisses[1].count,
        value: largeMisses[1].count ? largeMisses[1].words : 'exact',
      }
    );

    const floatLinear = !!gl.getExtension('OES_texture_float_linear');
    const span = floatLinear ? 65536 : 2048;
    const steps = 1024;
    // Each way of the filter weight is a step, named as its row.
    const filterStep = (readWay: Way) =>
      step(
        readWay === 'uint'
          ? `LINEAR weight bits (${floatLinear ? 'R32F' : 'R16F'}, ${steps} steps, RGBA32UI)`
          : `LINEAR weight bits (${WAY_NAME[readWay]})`
      );

    filterStep('uint');
    const pair = gl.createTexture();

    gl.bindTexture(gl.TEXTURE_2D, pair);
    gl.texStorage2D(gl.TEXTURE_2D, 1, floatLinear ? gl.R32F : gl.R16F, 2, 1);
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      0,
      2,
      1,
      gl.RED,
      gl.FLOAT,
      new Float32Array([0, span])
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    const filters = (['uint', way] as Way[]).map((readWay) => {
      filterStep(readWay);
      gl.bindTexture(gl.TEXTURE_2D, pair);
      const read = drawValues(
        gl,
        readWay,
        'uniform highp sampler2D source;',
        `float t = floor(gl_FragCoord.x) / ${steps}.0;
  values = texture(source, vec2(0.25 + 0.5 * t, 0.5));`,
        steps,
        1
      );
      let maxError = 0;
      let worst = 0;

      for (let index = 0; index < steps; index++) {
        const error = Math.abs(read(index) - (index / steps) * span);

        if (!(error <= maxError)) {
          maxError = Number.isNaN(error) ? Infinity : error;
          worst = index;
        }
      }

      // An error of e between two texels `span` apart is a weight of
      // log2(span / e) - 1 bits, as the error of rounding is half a step.
      const bits =
        maxError > 0 ? Math.floor(Math.log2(span / maxError) - 1) : 23;

      return {
        bits,
        words: `~${bits} bits (max err ${short(maxError)} over 0..${span}, at t ${short(worst / steps)}: read ${short(read(worst))}, not ${short((worst / steps) * span)})`,
      };
    });
    gl.deleteTexture(pair);

    rows.push(
      {
        name: `LINEAR weight bits (${floatLinear ? 'R32F' : 'R16F'}, ${steps} steps, RGBA32UI)`,
        ok: filters[0].bits >= 8,
        value: filters[0].words,
      },
      {
        name: `LINEAR weight bits (${WAY_NAME[way]})`,
        ok: filters[1].bits >= 8,
        value: filters[1].words,
      },
      readbackRow(paths)
    );

    const warnings: string[] = [];
    const evidence: string[] = [];
    const largeVerdict = judged(
      paths,
      way,
      !largeMisses[0].count,
      !largeMisses[1].count
    );
    const linearVerdict = judged(
      paths,
      way,
      filters[0].bits >= 8,
      filters[1].bits >= 8
    );
    // The bits of the way that reads known words right.
    const bits = trusted(paths, 'uint') ? filters[0].bits : filters[1].bits;

    if (largeVerdict === 'wrong') {
      warnings.push(
        `R32F textures change large values (${largeMisses[0].words || largeMisses[1].words}): such float data draws wrong.`
      );
    } else if (largeVerdict !== 'right') {
      warnings.push(unjudged(largeVerdict, 'Large R32F values'));
    }

    if (largeVerdict !== 'right') {
      evidence.push(
        `large values: RGBA32UI ${largeMisses[0].words || 'exact'}; ${WAY_NAME[way]} ${largeMisses[1].words || 'exact'}`
      );
    }

    if (linearVerdict === 'wrong') {
      warnings.push(
        `Linear filtering keeps about ${bits} bits of weight: interpolated images may show steps.`
      );
    } else if (linearVerdict !== 'right') {
      warnings.push(unjudged(linearVerdict, 'The linear filter weight'));
    }

    if (linearVerdict !== 'right') {
      evidence.push(
        `LINEAR: RGBA32UI ${filters[0].words}; ${WAY_NAME[way]} ${filters[1].words}`
      );
    }

    return {
      status: warnings.length ? 'warning' : 'passed',
      summary: `large values ${largeVerdict === 'right' ? 'exact' : largeVerdict === 'wrong' ? 'changed' : largeVerdict}; filter ~${bits} bits`,
      rows,
      warnings,
      evidence,
      facts: { filterBits: bits },
    };
  });
}

/**
 * Loses a context of its own with WEBGL_lose_context, restores it, draws
 * again and reads the drawing back.
 */
export async function checkRawContextLoss(
  context?: CheckContext
): Promise<CheckOutcome> {
  const made = createGl(8, 8);

  if (!made) {
    return { status: 'skipped', summary: 'no WebGL2' };
  }

  const { gl, canvas } = made;

  try {
    return await lossAndRestore(gl, canvas, context?.step ?? NO_STEPS);
  } finally {
    releaseGl(gl);
  }
}

/** Each part is a step of the check, named as its row. */
async function lossAndRestore(
  gl: Gl,
  canvas: HTMLCanvasElement,
  step: StepSaver
): Promise<CheckOutcome> {
  const lose = gl.getExtension('WEBGL_lose_context');

  if (!lose) {
    return { status: 'skipped', summary: 'WEBGL_lose_context unavailable' };
  }

  const drawGreen = () => {
    gl.viewport(0, 0, 8, 8);
    gl.clearColor(0, 1, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const pixel = new Uint8Array(4);
    gl.readPixels(4, 4, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);

    return pixel[1] === 255;
  };
  const event = (type: string, ms: number) =>
    withTimeout(
      new Promise<void>((resolve) =>
        canvas.addEventListener(
          type,
          (lost) => {
            // Without this the browser never restores the context.
            lost.preventDefault();
            resolve();
          },
          { once: true }
        )
      ),
      ms,
      type
    );
  step('Draws before');
  const rows: Row[] = [{ name: 'Draws before', ok: drawGreen(), value: 'ok' }];
  const started = performance.now();

  try {
    step('Lost');
    const lost = event('webglcontextlost', 3000);
    lose.loseContext();
    await lost;
    rows.push({
      name: 'Lost',
      ok: gl.isContextLost(),
      value: `${Math.round(performance.now() - started)} ms`,
    });
    await sleep(300);

    step('Restored');
    const restoredAt = performance.now();
    const restored = event('webglcontextrestored', 5000);
    lose.restoreContext();
    await restored;
    rows.push({
      name: 'Restored',
      ok: !gl.isContextLost(),
      value: `${Math.round(performance.now() - restoredAt)} ms`,
    });

    // A restored context has lost every object: make a program again.
    step('Draws after');
    compileProgram(
      gl,
      '#version 300 es\nvoid main() { gl_Position = vec4(0.0); }',
      '#version 300 es\nprecision highp float; out vec4 c; void main() { c = vec4(1.0); }'
    );
    rows.push({
      name: 'Draws after',
      ok: drawGreen(),
      value: 'ok',
    });
  } catch (error) {
    rows.push({
      name: 'Loss and restore',
      ok: false,
      value: errorText(error),
    });
  }

  const failed = rows.filter((row) => row.ok === false);
  // What each step failing means; a thrown wait names what did not come.
  const meaning: Record<string, string> = {
    'Draws before': 'the new context does not draw',
    Lost: 'the context was not lost when asked',
    Restored:
      'a lost context does not come back, so after a GPU reset the page must be reloaded',
    'Draws after': 'the restored context does not draw',
  };

  return {
    status: failed.length ? 'failed' : 'passed',
    summary: failed.length
      ? `failed at: ${failed.map((row) => row.name).join(', ')}`
      : 'lost, restored, redrew',
    rows,
    warnings: failed.length
      ? [
          `WebGL context loss: ${failed.map((row) => meaning[row.name] ?? `${row.name.toLowerCase()} failed: ${row.value}`).join('; ')}.`,
        ]
      : [],
    evidence: failed.map((row) => `${row.name}: ${row.value}`),
  };
}
