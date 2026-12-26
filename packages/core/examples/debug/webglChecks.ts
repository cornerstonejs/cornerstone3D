/**
 * The facts of WebGL that decide how Cornerstone draws: the version, the GPU
 * that draws (once), whether it is a software rasterizer, the main limits,
 * the shader precisions and the extensions Cornerstone and vtk.js read.
 */
import type { Gl } from './gl';
import { createGl, probeGl, releaseGl } from './gl';
import { glslWords, gpuLine, webglVersionWords } from './shared/reportFormat';
import type { CheckOutcome, Row } from './types';
import { errorText, yesNo } from './util';

const SOFTWARE_RENDERER =
  /swiftshader|llvmpipe|softpipe|software|microsoft basic render/i;

type Names = {
  vendor?: string;
  renderer?: string;
  unmasked?: string;
  unmaskedVendor?: string;
  unmaskedRenderer?: string;
};

function gpuNames(gl: Gl | WebGLRenderingContext): Names {
  const debug = gl.getExtension('WEBGL_debug_renderer_info');
  const unmaskedRenderer = debug
    ? String(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL))
    : undefined;
  const unmaskedVendor = debug
    ? String(gl.getParameter(debug.UNMASKED_VENDOR_WEBGL))
    : undefined;

  return {
    vendor: gl.getParameter(gl.VENDOR),
    renderer: gl.getParameter(gl.RENDERER),
    unmasked: debug ? `${unmaskedRenderer} (${unmaskedVendor})` : undefined,
    unmaskedVendor,
    unmaskedRenderer,
  };
}

/**
 * Why the browser refuses a WebGL2 context. Its own message can name the
 * GPU's numeric IDs and the driver's state, so only whether it blocked WebGL
 * is kept.
 */
function webgl2Refusal(): string {
  const canvas = document.createElement('canvas');
  let message: string | undefined;

  canvas.addEventListener('webglcontextcreationerror', (event) => {
    message = (event as WebGLContextEvent).statusMessage ?? '';
  });

  try {
    const gl = canvas.getContext('webgl2');

    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  } catch (error) {
    return errorText(error);
  }

  if (message === undefined) {
    return 'the browser gave no reason';
  }

  return /blocked/i.test(message)
    ? 'the browser blocked WebGL'
    : 'the browser refused it';
}

/** The contexts this browser gives and the GPU behind them. */
export async function checkWebGlContexts(): Promise<CheckOutcome> {
  const rows: Row[] = [];
  const probe = createGl(4, 4);

  if (!probe) {
    const refusal = webgl2Refusal();
    let webgl1 = false;

    try {
      const gl = document.createElement('canvas').getContext('webgl');
      webgl1 = !!gl;
      gl?.getExtension('WEBGL_lose_context')?.loseContext();
    } catch {
      webgl1 = false;
    }

    return {
      status: 'failed',
      summary: 'no WebGL2 (CPU fallback)',
      rows: [
        { name: 'WebGL2', ok: false, value: `not available: ${refusal}` },
        { name: 'WebGL 1', ok: webgl1, value: yesNo(webgl1) },
      ],
      warnings: [
        `WebGL2 unavailable (${refusal}). Planar viewports use CPU; 3D viewports disabled.`,
      ],
      facts: { webgl2: false },
    };
  }

  const { gl } = probe;
  const names = gpuNames(gl);
  const software = SOFTWARE_RENDERER.test(
    `${names.unmasked ?? ''} ${names.renderer ?? ''}`
  );
  // The GPU that draws, named once and in one line: the unmasked name where
  // the browser gives it, else the name it gives in its place, as a model of
  // a known family, else its vendor (`gpuLine`). The browser's string is not
  // kept, nor numeric device IDs.
  const named = names.unmaskedRenderer ?? names.renderer;
  const renderer =
    named === undefined ? undefined : gpuLine(String(named), software);
  const version = webglVersionWords(String(gl.getParameter(gl.VERSION)));
  const glsl = glslWords(String(gl.getParameter(gl.SHADING_LANGUAGE_VERSION)));

  rows.push(
    { name: 'WebGL2', ok: true, value: version },
    { name: 'Shading language', value: glsl },
    { name: 'Renderer', value: renderer ?? 'hidden' },
    {
      name: 'Software rasterizer',
      ok: !software,
      value: software ? 'yes (slow)' : 'no',
    }
  );

  // A browser that gives no context with this flag would draw in software.
  let caveat: string;

  try {
    const strict = document
      .createElement('canvas')
      .getContext('webgl2', { failIfMajorPerformanceCaveat: true });
    caveat = strict ? 'no' : 'yes (slow GPU)';
    strict?.getExtension('WEBGL_lose_context')?.loseContext();
  } catch (error) {
    caveat = errorText(error);
  }

  rows.push({
    name: 'Major performance caveat',
    ok: caveat === 'no',
    value: caveat,
  });
  releaseGl(gl);

  const warnings = software
    ? [`WebGL uses software rendering (${renderer}); drawing will be slow.`]
    : [];

  return {
    status: software ? 'warning' : 'passed',
    summary: renderer ?? 'WebGL2',
    rows,
    warnings,
    facts: {
      webgl2: true,
      renderer,
      version,
      glsl,
      software,
    },
  };
}

/**
 * The limits that size what Cornerstone draws: textures, buffers, the
 * viewport, samples, draw buffers, and the format a readback takes.
 */
const LIMITS = [
  'MAX_TEXTURE_SIZE',
  'MAX_3D_TEXTURE_SIZE',
  'MAX_ARRAY_TEXTURE_LAYERS',
  'MAX_RENDERBUFFER_SIZE',
  'MAX_VIEWPORT_DIMS',
  'MAX_TEXTURE_IMAGE_UNITS',
  'MAX_SAMPLES',
  'MAX_DRAW_BUFFERS',
  'MAX_COLOR_ATTACHMENTS',
  'IMPLEMENTATION_COLOR_READ_FORMAT',
  'IMPLEMENTATION_COLOR_READ_TYPE',
] as const;

function format(value: unknown): string {
  if (value === null || value === undefined) {
    return 'unknown';
  }

  if (ArrayBuffer.isView(value)) {
    return Array.from(value as unknown as ArrayLike<number>).join(' x ');
  }

  return String(value);
}

/** The main limits of WebGL2. */
export async function checkWebGlLimits(): Promise<CheckOutcome> {
  const probe = probeGl();

  if (!probe) {
    return { status: 'skipped', summary: 'no WebGL2' };
  }

  const { gl } = probe;
  const values: Array<[string, string]> = LIMITS.map((name) => {
    const pname = (gl as unknown as Record<string, number>)[name];

    try {
      return [name, format(gl.getParameter(pname))];
    } catch (error) {
      return [name, errorText(error)];
    }
  });
  const byName = Object.fromEntries(values);
  const texture = Number(byName.MAX_TEXTURE_SIZE);
  const texture3d = Number(byName.MAX_3D_TEXTURE_SIZE);
  const warnings: string[] = [];

  if (texture3d && texture3d < 2048) {
    warnings.push(
      `Max 3D texture is ${texture3d} px/side; larger volumes scale down or use 2D textures.`
    );
  }

  if (texture && texture < 8192) {
    warnings.push(
      `Max 2D texture is ${texture} px/side; larger images scale down.`
    );
  }

  return {
    status: warnings.length ? 'warning' : 'passed',
    summary: `2D ${texture}, 3D ${texture3d}, layers ${byName.MAX_ARRAY_TEXTURE_LAYERS}, samples ${byName.MAX_SAMPLES}`,
    rows: values.map(([name, value]) => ({ name, value })),
    warnings,
    facts: { maxTextureSize: texture, max3DTextureSize: texture3d },
  };
}

/** The range and precision of each shader float and int type. */
export async function checkShaderPrecision(): Promise<CheckOutcome> {
  const probe = probeGl();

  if (!probe) {
    return { status: 'skipped', summary: 'no WebGL2' };
  }

  const { gl } = probe;
  const rows: Array<Array<string | number>> = [];
  let fragmentHigh = 0;

  for (const [shaderName, shader] of [
    ['vertex', gl.VERTEX_SHADER],
    ['fragment', gl.FRAGMENT_SHADER],
  ] as const) {
    for (const [typeName, type] of [
      ['high float', gl.HIGH_FLOAT],
      ['medium float', gl.MEDIUM_FLOAT],
      ['low float', gl.LOW_FLOAT],
      ['high int', gl.HIGH_INT],
      ['medium int', gl.MEDIUM_INT],
      ['low int', gl.LOW_INT],
    ] as const) {
      const value = gl.getShaderPrecisionFormat(shader, type);

      if (shader === gl.FRAGMENT_SHADER && type === gl.HIGH_FLOAT) {
        fragmentHigh = value?.precision ?? 0;
      }

      rows.push([
        `${shaderName} ${typeName}`,
        value ? `2^-${value.rangeMin} to 2^${value.rangeMax}` : 'unknown',
        value?.precision ?? 'unknown',
      ]);
    }
  }

  return {
    status: fragmentHigh >= 23 ? 'passed' : 'warning',
    summary: `fragment highp ${fragmentHigh} bits`,
    tables: [
      {
        title: 'Reported shader precision',
        header: ['Type', 'Range', 'Precision bits'],
        rows,
      },
    ],
    warnings:
      fragmentHigh >= 23
        ? []
        : [
            `Fragment highp float has ${fragmentHigh} bits; 16-bit data will lose precision.`,
          ],
    facts: { fragmentHighPrecision: fragmentHigh },
  };
}

/** The extensions Cornerstone or vtk.js reads. */
const NOTABLE_EXTENSIONS = [
  'EXT_color_buffer_float',
  'EXT_color_buffer_half_float',
  'EXT_float_blend',
  'EXT_texture_norm16',
  'OES_texture_float_linear',
  'EXT_texture_filter_anisotropic',
  'WEBGL_debug_renderer_info',
  'WEBGL_lose_context',
  'EXT_disjoint_timer_query_webgl2',
  'KHR_parallel_shader_compile',
];

/**
 * The extensions Cornerstone and vtk.js read, each asked for: the row says
 * whether it loads, not only whether the browser names it. The other
 * extensions of the browser are not listed.
 */
export async function checkExtensions(): Promise<CheckOutcome> {
  const probe = probeGl();

  if (!probe) {
    return { status: 'skipped', summary: 'no WebGL2' };
  }

  const { gl } = probe;
  const supported = new Set(gl.getSupportedExtensions() ?? []);
  const loaded = new Set(
    NOTABLE_EXTENSIONS.filter((name) => {
      try {
        return gl.getExtension(name) !== null;
      } catch {
        return false;
      }
    })
  );
  const rows: Row[] = NOTABLE_EXTENSIONS.map((name) => ({
    name,
    ok: loaded.has(name),
    value: loaded.has(name)
      ? 'loaded'
      : supported.has(name)
        ? 'listed but failed to load'
        : 'not available',
  }));
  const namedNotLoaded = NOTABLE_EXTENSIONS.filter(
    (name) => supported.has(name) && !loaded.has(name)
  );

  return {
    status: namedNotLoaded.length ? 'warning' : 'passed',
    summary: `${loaded.size}/${NOTABLE_EXTENSIONS.length} of the extensions Cornerstone reads`,
    rows,
    warnings: namedNotLoaded.length
      ? [
          `${namedNotLoaded.length} WebGL2 extensions listed but failed to load: ${namedNotLoaded.join(', ')}.`,
        ]
      : [],
    facts: { extensions: [...loaded] },
  };
}
