/**
 * Probes of driver faults that broke or could break Cornerstone's drawing on
 * real devices. Each draws a small known case and reads the bits back.
 */
import type { Gl, Target } from './gl';
import {
  clearErrors,
  compileProgram,
  createGl,
  probeGl,
  createUintTarget,
  deleteTarget,
  drawFullScreen,
  fullScreenProgram,
  glErrorName,
  readWords,
  releaseGl,
  wordToFloat,
} from './gl';
import type { CheckOutcome, Row } from './types';
import { errorText, sleep, withTimeout } from './util';

/** Runs a probe with the shared probe context. */
async function withGl(
  probe: (gl: Gl) => Promise<CheckOutcome> | CheckOutcome
): Promise<CheckOutcome> {
  const made = probeGl();

  if (!made) {
    return { status: 'skipped', summary: 'no WebGL2' };
  }

  const { gl } = made;

  gl.bindFramebuffer(gl.FRAMEBUFFER, null);

  return probe(gl);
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

const SIZE = 64;

/**
 * The layouts of the vertex fetch probe from the Galaxy S24 investigation.
 * Layout A is how vtk.js lays out an image quad; B is A with the padding
 * Cornerstone adds to every vertex buffer; D takes the texture coordinate
 * from the position instead.
 */
const LAYOUTS: Array<[string, string]> = [
  [
    'A',
    'position and texture coordinate interleaved, stride 20, coordinate at byte 12, buffer of exactly 120 bytes (the vtk.js layout)',
  ],
  ['B', 'as A, with 256 bytes of padding after the data'],
  ['C', 'position and texture coordinate in two buffers, each from byte 0'],
  [
    'D',
    'position only, buffer of exactly 120 bytes; the shader computes the texture coordinate',
  ],
  [
    'E',
    'texture coordinate first (byte 0), position at byte 8, stride 20, exactly 120 bytes',
  ],
];

/** The words of the verdict that the device runner's verifier uses too. */
export function vertexVerdict(ok: Record<string, boolean>): string {
  const layouts = LAYOUTS.map(
    ([name]) => `${name} ${ok[name] ? 'right' : 'wrong'}`
  ).join(', ');

  if (ok.A) {
    return `${layouts}: this device reads every vertex`;
  }

  if (ok.B) {
    return `${layouts}: the device drops the last vertex; padding is enough`;
  }

  if (ok.D) {
    return `${layouts}: padding is not enough; the backup fix is needed (texture coordinate from the position)`;
  }

  return `${layouts}: a fault that neither padding nor the position avoids`;
}

/**
 * Draws one full-screen quad, two triangles of six vertices, in five vertex
 * buffer layouts and counts the pixels whose texture coordinate is wrong.
 * The Galaxy S24 (Xclipse, Samsung's ANGLE on Vulkan) reads the last vertex
 * as zeros for an attribute that does not start at byte 0, which breaks
 * layout A; padding the buffer (B) avoids it.
 */
export async function checkLastVertex(): Promise<CheckOutcome> {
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
        throw new Error(gl.getProgramInfoLog(program) ?? 'link failed');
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
          ? 'right'
          : `${wrong} of ${SIZE * SIZE} pixels wrong (${upperLeft} above the diagonal)`,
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
        ? 'reads every vertex'
        : ok.B
          ? 'drops the last vertex; padding is enough'
          : 'drops the last vertex; padding is not enough',
      rows,
      warnings: ok.A
        ? []
        : [
            ok.B
              ? 'This GPU reads the last vertex of an interleaved vertex buffer as zeros (the Galaxy S24 fault). Padding the buffer avoids it, and Cornerstone pads its buffers.'
              : `This GPU reads the last vertex of an interleaved vertex buffer as zeros, and padding does not avoid it: ${verdict}.`,
          ],
      facts: { verdict, layouts: ok },
    };
  });
}

/**
 * The precision a fragment shader really computes with: the smallest step
 * that changes 1.0 in highp and in mediump, and a product that needs all 24
 * bits of a float.
 */
export async function checkShaderMath(): Promise<CheckOutcome> {
  return withGl((gl) => {
    const words = drawWords(
      gl,
      `#version 300 es
precision highp float;
uniform highp float one;
uniform mediump float oneMedium;
uniform highp float a;
uniform highp float b;
out uvec4 result;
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
      (program) => {
        gl.uniform1f(gl.getUniformLocation(program, 'one'), 1);
        gl.uniform1f(gl.getUniformLocation(program, 'oneMedium'), 1);
        gl.uniform1f(gl.getUniformLocation(program, 'a'), 4095);
        gl.uniform1f(gl.getUniformLocation(program, 'b'), 4097);
      }
    );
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
    const rows: Row[] = [
      {
        name: 'highp float, smallest step that changes 1.0',
        ok: highBits >= 23,
        value: `2^-${highBits} (${highBits + 1} bits of precision)`,
      },
      {
        name: 'mediump float, the same',
        value: `2^-${mediumBits} (${mediumBits + 1} bits${mediumBits < 23 ? ': mediump is computed at lower precision' : ''})`,
      },
      {
        name: 'highp 4095 x 4097 = 16777215',
        ok: productRight,
        value: productRight ? 'exact' : `got ${product}`,
      },
    ];
    const fine = highBits >= 23 && productRight;

    return {
      status: fine ? 'passed' : 'failed',
      summary: `highp ${highBits + 1} bits, mediump ${mediumBits + 1} bits`,
      rows,
      warnings: fine
        ? []
        : [
            `The fragment shader computes highp floats with ${highBits + 1} bits, not 24: 16-bit data and coordinates lose precision.`,
          ],
    };
  });
}

/** NaN and infinity made in a shader, stored, sampled; small floats kept. */
export async function checkNanInf(): Promise<CheckOutcome> {
  return withGl((gl) => {
    const rows: Row[] = [];
    const words = drawWords(
      gl,
      `#version 300 es
precision highp float;
uniform highp float zero;
out uvec4 result;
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
        name: '0 / 0 in a shader',
        value: Number.isNaN(nan) ? 'NaN' : `${nan} (GLSL may skip NaN)`,
      },
      {
        name: '1 / 0 in a shader',
        value: inf === Infinity ? '+Infinity' : String(inf),
      },
      { name: 'isnan of it', value: words[2] ? 'true' : 'false' },
      { name: 'isinf of it', value: words[3] ? 'true' : 'false' }
    );

    // Values stored in float textures and read back exactly.
    const stored = (
      internalFormat: number,
      type: number,
      data: ArrayBufferView,
      expected: number[]
    ) => {
      const texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texStorage2D(gl.TEXTURE_2D, 1, internalFormat, expected.length, 1);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texSubImage2D(
        gl.TEXTURE_2D,
        0,
        0,
        0,
        expected.length,
        1,
        gl.RED,
        type,
        data
      );
      useNearest(gl);

      try {
        const read = drawWords(
          gl,
          `#version 300 es
precision highp float;
uniform highp sampler2D source;
out uvec4 result;
void main() { result = floatBitsToUint(texelFetch(source, ivec2(gl_FragCoord.xy), 0)); }`,
          expected.length,
          1
        );

        return expected.map((_, index) => wordToFloat(read[index * 4]));
      } finally {
        gl.deleteTexture(texture);
      }
    };
    const fromFloat = stored(
      gl.R32F,
      gl.FLOAT,
      new Float32Array([NaN, Infinity, -Infinity, 1e-40]),
      [NaN, Infinity, -Infinity, 1e-40]
    );
    const fromHalf = stored(
      gl.R16F,
      gl.HALF_FLOAT,
      new Uint16Array([0x0001, 0x03ff, 0x7c00, 0x7e00]),
      [2 ** -24, 1023 * 2 ** -24, Infinity, NaN]
    );

    rows.push(
      {
        name: 'R32F texture keeps NaN and infinities',
        ok:
          Number.isNaN(fromFloat[0]) &&
          fromFloat[1] === Infinity &&
          fromFloat[2] === -Infinity,
        value: fromFloat.slice(0, 3).join(', '),
      },
      {
        name: 'R32F texture keeps a denormal (1e-40)',
        value:
          fromFloat[3] === 0 ? 'no: flushed to 0' : `yes (${fromFloat[3]})`,
      },
      {
        name: 'R16F texture keeps half subnormals',
        value:
          fromHalf[0] === 2 ** -24 && fromHalf[1] === 1023 * 2 ** -24
            ? 'yes'
            : `no: ${fromHalf[0]}, ${fromHalf[1]}`,
      },
      {
        name: 'R16F texture keeps infinity and NaN',
        ok: fromHalf[2] === Infinity && Number.isNaN(fromHalf[3]),
        value: `${fromHalf[2]}, ${fromHalf[3]}`,
      }
    );

    if (gl.getExtension('EXT_color_buffer_float')) {
      const texture = gl.createTexture();
      const framebuffer = gl.createFramebuffer();
      const program = fullScreenProgram(
        gl,
        `#version 300 es
precision highp float;
uniform highp float zero;
out vec4 color;
void main() { color = vec4(zero / zero, 1.0 / zero, -1.0 / zero, 1.0); }`
      );

      try {
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, 1, 1);
        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
        gl.framebufferTexture2D(
          gl.FRAMEBUFFER,
          gl.COLOR_ATTACHMENT0,
          gl.TEXTURE_2D,
          texture,
          0
        );
        gl.viewport(0, 0, 1, 1);
        gl.useProgram(program);
        gl.uniform1f(gl.getUniformLocation(program, 'zero'), 0);
        drawFullScreen(gl);
        const pixel = new Float32Array(4);
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.FLOAT, pixel);
        rows.push({
          name: 'NaN and infinities written to an RGBA32F target',
          value: Array.from(pixel.slice(0, 3)).join(', '),
        });
      } finally {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.deleteFramebuffer(framebuffer);
        gl.deleteTexture(texture);
        gl.deleteProgram(program);
      }
    }

    const storedRight = rows
      .filter((row) => row.ok !== undefined)
      .every((row) => row.ok);

    return {
      status: storedRight ? 'passed' : 'warning',
      summary: `shader 0/0 ${Number.isNaN(nan) ? 'NaN' : String(nan)}; textures keep NaN ${storedRight ? 'yes' : 'no'}`,
      rows,
      warnings: storedRight
        ? []
        : [
            'Float textures change NaN or infinite values: float data with such values draws differently here.',
          ],
    };
  });
}

/**
 * `gl_FragCoord` at every pixel of a wide target must be the pixel centre,
 * x + 0.5, exactly; low precision shifts or bands large canvases.
 */
export async function checkFragCoord(): Promise<CheckOutcome> {
  return withGl((gl) => {
    const limits = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array;
    const width = Math.min(
      limits[0],
      gl.getParameter(gl.MAX_TEXTURE_SIZE) as number,
      16384
    );
    const words = drawWords(
      gl,
      `#version 300 es
precision highp float;
out uvec4 result;
void main() { result = uvec4(floatBitsToUint(gl_FragCoord.x), floatBitsToUint(gl_FragCoord.y), 0u, 0u); }`,
      width,
      1
    );
    let wrong = 0;
    let first = '';

    for (let x = 0; x < width; x++) {
      const got = wordToFloat(words[x * 4]);

      if (got !== x + 0.5) {
        wrong++;
        first ||= `pixel ${x} has ${got}`;
      }
    }

    const y = wordToFloat(words[1]);

    return {
      status: wrong ? 'failed' : 'passed',
      summary: wrong
        ? `${wrong} of ${width} pixels off`
        : `exact across ${width} pixels`,
      rows: [
        {
          name: `gl_FragCoord.x across ${width} pixels`,
          ok: !wrong,
          value: wrong ? `${wrong} wrong; ${first}` : 'every centre exact',
        },
        { name: 'gl_FragCoord.y of the first row', ok: y === 0.5, value: y },
      ],
      warnings: wrong
        ? [
            `gl_FragCoord loses precision across a ${width}-pixel target: shaders that read it place pixels wrong on large canvases.`,
          ]
        : [],
    };
  });
}

/**
 * Derivatives taken after a discard in the same quad. GLSL leaves them
 * undefined there; most GPUs keep the discarded pixels running as helpers,
 * some do not, and code that relies on it draws seams.
 */
export async function checkDerivativesAfterDiscard(): Promise<CheckOutcome> {
  return withGl((gl) => {
    const width = 64;
    const height = 8;
    const words = drawWords(
      gl,
      `#version 300 es
precision highp float;
uniform highp float scale;
out uvec4 result;
void main() {
  vec2 uv = gl_FragCoord.xy * scale;
  if (mod(floor(gl_FragCoord.x), 4.0) == 0.0) {
    discard;
  }
  result = uvec4(floatBitsToUint(dFdx(uv.x)), floatBitsToUint(dFdy(uv.y)), 1u, 0u);
}`,
      width,
      height,
      (program) => gl.uniform1f(gl.getUniformLocation(program, 'scale'), 1 / 64)
    );
    let kept = 0;
    let wrong = 0;

    for (let index = 0; index < width * height; index++) {
      if (words[index * 4 + 2] !== 1) {
        continue;
      }

      kept++;

      if (
        Math.abs(wordToFloat(words[index * 4]) - 1 / 64) > 1e-6 ||
        Math.abs(wordToFloat(words[index * 4 + 1]) - 1 / 64) > 1e-6
      ) {
        wrong++;
      }
    }

    return {
      status: wrong ? 'warning' : 'passed',
      summary: wrong ? `${wrong} of ${kept} pixels wrong` : 'right',
      rows: [
        {
          name: 'dFdx and dFdy next to discarded pixels',
          ok: !wrong,
          value: wrong
            ? `${wrong} of ${kept} drawn pixels have a wrong derivative`
            : `right in all ${kept} drawn pixels`,
        },
      ],
      warnings: wrong
        ? [
            'Derivatives after a discard are wrong here: a shader that discards before dFdx or dFdy (for example smoothed edges) draws seams.',
          ]
        : [],
    };
  });
}

/** Rows of odd widths uploaded with alignments 1, 2 and 4. */
export async function checkUnpackAlignment(): Promise<CheckOutcome> {
  return withGl((gl) => {
    const rows: Row[] = [];
    const cases: Array<{
      name: string;
      width: number;
      bytesPerTexel: number;
      alignment: number;
      internalFormat: number;
      format: number;
      type: number;
      integer: boolean;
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
          integer: true,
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
        integer: true,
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
      integer: true,
    });

    const height = 3;

    for (const test of cases) {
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
          continue;
        }

        const words = drawWords(
          gl,
          `#version 300 es
precision highp float;
uniform highp usampler2D source;
out uvec4 result;
void main() { result = texelFetch(source, ivec2(gl_FragCoord.xy), 0); }`,
          test.width,
          height
        );
        let wrong = 0;

        for (let y = 0; y < height; y++) {
          for (let x = 0; x < test.width; x++) {
            for (let channel = 0; channel < channels; channel++) {
              if (
                words[(y * test.width + x) * 4 + channel] !==
                expected[(y * test.width + x) * channels + channel]
              ) {
                wrong++;
              }
            }
          }
        }

        rows.push({
          name: test.name,
          ok: !wrong,
          value: wrong ? `${wrong} values wrong` : 'right',
        });
      } catch (error) {
        rows.push({ name: test.name, ok: false, value: errorText(error) });
      } finally {
        gl.deleteTexture(texture);
      }
    }

    const failed = rows.filter((row) => row.ok === false);

    return {
      status: failed.length ? 'failed' : 'passed',
      summary: failed.length
        ? `${failed.length} of ${rows.length} wrong`
        : `${rows.length} cases right`,
      rows,
      warnings: failed.length
        ? [
            `Uploads of rows with odd widths go wrong (${failed.map((row) => row.name).join('; ')}): images of such widths draw sheared.`,
          ]
        : [],
    };
  });
}

/**
 * Large float values kept exactly, and the precision of LINEAR filtering:
 * between two texels 0 and 65536 apart, 1024 fractions are sampled and the
 * largest error says how many bits the GPU gives the filter weight.
 */
export async function checkFloatTextures(): Promise<CheckOutcome> {
  return withGl((gl) => {
    const rows: Row[] = [];
    const values = [65504, 65520, 1e6, 16777216, 3.4e38, -3071.75];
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

    const read = drawWords(
      gl,
      `#version 300 es
precision highp float;
uniform highp sampler2D source;
out uvec4 result;
void main() { result = floatBitsToUint(texelFetch(source, ivec2(gl_FragCoord.xy), 0)); }`,
      values.length,
      1
    );
    gl.deleteTexture(texture);

    const back = values.map((_, index) => wordToFloat(read[index * 4]));
    const exact = back.every(
      (value, index) => value === Math.fround(values[index])
    );

    rows.push({
      name: 'R32F keeps large values exactly',
      ok: exact,
      value: exact ? values.join(', ') : back.join(', '),
    });

    const floatLinear = !!gl.getExtension('OES_texture_float_linear');
    const span = floatLinear ? 65536 : 2048;
    const steps = 1024;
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

    const sampled = drawWords(
      gl,
      `#version 300 es
precision highp float;
uniform highp sampler2D source;
out uvec4 result;
void main() {
  float t = floor(gl_FragCoord.x) / ${steps}.0;
  result = floatBitsToUint(texture(source, vec2(0.25 + 0.5 * t, 0.5)));
}`,
      steps,
      1
    );
    gl.deleteTexture(pair);

    let maxError = 0;

    for (let index = 0; index < steps; index++) {
      const got = wordToFloat(sampled[index * 4]);
      maxError = Math.max(maxError, Math.abs(got - (index / steps) * span));
    }

    // An error of e between two texels `span` apart is a weight of
    // log2(span / e) - 1 bits, as the error of rounding is half a step.
    const bits = maxError > 0 ? Math.floor(Math.log2(span / maxError) - 1) : 23;

    rows.push({
      name: `LINEAR weight precision (${floatLinear ? 'R32F' : 'R16F'}, ${steps} fractions)`,
      ok: bits >= 8,
      value: `about ${bits} bits; largest error ${maxError.toPrecision(3)} between 0 and ${span}`,
    });

    return {
      status: exact && bits >= 8 ? 'passed' : 'warning',
      summary: `large values ${exact ? 'exact' : 'changed'}; filter weights about ${bits} bits`,
      rows,
      warnings:
        bits >= 8
          ? []
          : [
              `Linear filtering here has about ${bits} bits of weight: interpolated images show steps.`,
            ],
      facts: { filterBits: bits },
    };
  });
}

/**
 * Loses a context of its own with WEBGL_lose_context, restores it, draws
 * again and reads the drawing back.
 */
export async function checkRawContextLoss(): Promise<CheckOutcome> {
  const made = createGl(8, 8);

  if (!made) {
    return { status: 'skipped', summary: 'no WebGL2' };
  }

  const { gl, canvas } = made;

  try {
    return await lossAndRestore(gl, canvas);
  } finally {
    releaseGl(gl);
  }
}

async function lossAndRestore(
  gl: Gl,
  canvas: HTMLCanvasElement
): Promise<CheckOutcome> {
  const lose = gl.getExtension('WEBGL_lose_context');

  if (!lose) {
    return { status: 'skipped', summary: 'WEBGL_lose_context is missing' };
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
  const rows: Row[] = [
    { name: 'Draws before', ok: drawGreen(), value: 'cleared to green' },
  ];
  const started = performance.now();

  try {
    const lost = event('webglcontextlost', 3000);
    lose.loseContext();
    await lost;
    rows.push({
      name: 'Lost',
      ok: gl.isContextLost(),
      value: `event after ${Math.round(performance.now() - started)} ms`,
    });
    await sleep(300);

    const restoredAt = performance.now();
    const restored = event('webglcontextrestored', 5000);
    lose.restoreContext();
    await restored;
    rows.push({
      name: 'Restored',
      ok: !gl.isContextLost(),
      value: `event after ${Math.round(performance.now() - restoredAt)} ms`,
    });

    // A restored context has lost every object: make a program again.
    compileProgram(
      gl,
      '#version 300 es\nvoid main() { gl_Position = vec4(0.0); }',
      '#version 300 es\nprecision highp float; out vec4 c; void main() { c = vec4(1.0); }'
    );
    rows.push({
      name: 'Draws after',
      ok: drawGreen(),
      value: 'cleared to green',
    });
  } catch (error) {
    rows.push({
      name: 'Loss and restore',
      ok: false,
      value: errorText(error),
    });
  }

  const failed = rows.filter((row) => row.ok === false);

  return {
    status: failed.length ? 'failed' : 'passed',
    summary: failed.length
      ? `failed at: ${failed.map((row) => row.name).join(', ')}`
      : 'lost, restored and drew again',
    rows,
    warnings: failed.length
      ? [
          'A WebGL context that is lost does not come back here: after a GPU reset the page must be reloaded.',
        ]
      : [],
  };
}
