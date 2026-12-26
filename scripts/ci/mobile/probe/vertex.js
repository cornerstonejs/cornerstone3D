// Uses WebGL 2 only, no Cornerstone. Answers whether this device reads the
// last vertex of an interleaved buffer as zeros for attributes after byte 0,
// and whether padding the buffer avoids it. The verifier reads the result.
import { upload } from '../upload';

const size = 64;
const report = (window.mobileSmoke = {
  version: 'probe',
  dpr: devicePixelRatio,
  ua: navigator.userAgent,
  shots: {},
  errors: [],
  variants: [],
  done: false,
});
window.shots = {};

// Quad corners in vtk.js order: the polygon (0, 1, 3, 2) as the triangles
// (0, 1, 3) and (0, 3, 2), six vertices of position and texture coordinate.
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

function run(gl) {
  function program(vertex) {
    const p = gl.createProgram();
    for (const [type, source] of [
      [gl.VERTEX_SHADER, vertex],
      [
        gl.FRAGMENT_SHADER,
        `#version 300 es
        precision highp float;
        in vec2 uv;
        out vec4 color;
        void main() { color = vec4(uv, 0.0, 1.0); }`,
      ],
    ]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, source);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS))
        throw Error(gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
    }
    gl.bindAttribLocation(p, 0, 'position');
    gl.bindAttribLocation(p, 1, 'tcoord');
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS))
      throw Error(gl.getProgramInfoLog(p));
    return p;
  }
  const withAttribute = program(`#version 300 es
    in vec3 position; in vec2 tcoord; out vec2 uv;
    void main() { uv = tcoord; gl_Position = vec4(position, 1.0); }`);
  const fromPosition = program(`#version 300 es
    in vec3 position; out vec2 uv;
    void main() { uv = position.xy * 0.5 + 0.5; gl_Position = vec4(position, 1.0); }`);

  function buffer(values, pad = 0) {
    const data = new Float32Array(values);
    const b = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, data.byteLength + pad, gl.STATIC_DRAW);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data);
    return b;
  }
  function attributes(positionOffset, coordinateOffset) {
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 20, positionOffset);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 20, coordinateOffset);
    gl.enableVertexAttribArray(0);
    gl.enableVertexAttribArray(1);
  }

  const variants = {
    A: [
      'position and texture coordinate interleaved, stride 20, coordinate at byte 12, buffer of exactly 120 bytes (the vtk.js layout)',
      () => {
        gl.useProgram(withAttribute);
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer(interleaved));
        attributes(0, 12);
      },
    ],
    B: [
      'as A, with 256 bytes of padding after the data',
      () => {
        gl.useProgram(withAttribute);
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer(interleaved, 256));
        attributes(0, 12);
      },
    ],
    C: [
      'position and texture coordinate in two buffers, each from byte 0',
      () => {
        gl.useProgram(withAttribute);
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer(positions));
        gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 12, 0);
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer(coordinates));
        gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 8, 0);
        gl.enableVertexAttribArray(0);
        gl.enableVertexAttribArray(1);
      },
    ],
    D: [
      'position only, buffer of exactly 120 bytes as A; the shader computes the texture coordinate from the position',
      () => {
        gl.useProgram(fromPosition);
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer(interleaved));
        gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 20, 0);
        gl.enableVertexAttribArray(0);
        gl.disableVertexAttribArray(1);
      },
    ],
    E: [
      'texture coordinate first (byte 0), position at byte 8, stride 20, exactly 120 bytes',
      () => {
        gl.useProgram(withAttribute);
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer(coordinateFirst));
        attributes(8, 0);
      },
    ],
  };

  const pixels = new Uint8Array(size * size * 4);
  for (const [name, [layout, setup]] of Object.entries(variants)) {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    setup();
    gl.viewport(0, 0, size, size);
    gl.clearColor(0, 0, 1, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    let wrong = 0;
    let wrongUpperLeft = 0;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const i = (y * size + x) * 4;
        if (
          Math.abs(pixels[i] - ((x + 0.5) / size) * 255) > 3 ||
          Math.abs(pixels[i + 1] - ((y + 0.5) / size) * 255) > 3 ||
          pixels[i + 2] > 3
        ) {
          wrong++;
          if (y > x) wrongUpperLeft++;
        }
      }
    }
    const result = {
      name,
      layout,
      ok: wrong === 0,
      wrong,
      wrongUpperLeft,
      glError: gl.getError(),
    };
    report.variants.push(result);
    const row = document.createElement('tr');
    for (const text of [
      name + ': ' + layout,
      result.ok ? 'right' : 'wrong',
      `${wrong} of ${size * size} (${wrongUpperLeft} above the diagonal)`,
    ]) {
      const cell = document.createElement('td');
      cell.textContent = text;
      row.appendChild(cell);
    }
    document.getElementById('table').appendChild(row);
    gl.bindVertexArray(null);
    gl.deleteVertexArray(vao);
  }
}

try {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const gl = canvas.getContext('webgl2', { antialias: false });
  if (!gl) throw Error('WebGL 2 unavailable');
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  report.gpu = gl.getParameter(
    info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER
  );
  document.getElementById('renderer').textContent = report.gpu;
  run(gl);
  gl.getExtension('WEBGL_lose_context')?.loseContext();
} catch (e) {
  report.errors.push(String(e?.message ?? e).slice(0, 190));
}
report.done = true;
await upload(report);
