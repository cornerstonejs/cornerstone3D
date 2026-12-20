/**
 * The facts of WebGL: the contexts, the GPU name, every limit, the shader
 * precisions and every extension, each one asked for with `getExtension`
 * and marked loaded or not.
 */
import type { Gl } from './gl';
import { createGl, probeGl, releaseGl } from './gl';
import type { CheckOutcome, Row, Table } from './types';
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

/** The graphics APIs ANGLE draws with, as its renderer string names them. */
const ANGLE_BACKENDS: Array<[RegExp, string]> = [
  [/vulkan/i, 'Vulkan'],
  [/metal/i, 'Metal'],
  [/direct3d11|d3d11/i, 'Direct3D 11'],
  [/direct3d9|d3d9/i, 'Direct3D 9'],
  [/opengl es/i, 'OpenGL ES'],
  [/opengl/i, 'OpenGL'],
];

/**
 * The parts of an ANGLE renderer string, `ANGLE (vendor, device, backend)`:
 * which GPU, and which graphics API of the system ANGLE draws with. A
 * renderer that is not ANGLE (Safari names only "Apple GPU") gives nothing.
 */
export function angleParts(renderer?: string) {
  const match = /^ANGLE \((.*)\)(.*)$/.exec(renderer ?? '');

  if (!match) {
    return undefined;
  }

  // Commas inside brackets belong to a part: "Vulkan 1.3 (Adreno (TM) 740)".
  const parts: string[] = [];
  let depth = 0;
  let part = '';

  for (const char of match[1]) {
    depth += char === '(' ? 1 : char === ')' ? -1 : 0;

    if (char === ',' && depth === 0) {
      parts.push(part.trim());
      part = '';
    } else {
      part += char;
    }
  }

  parts.push(part.trim());

  const backend =
    ANGLE_BACKENDS.find(([pattern]) => pattern.test(renderer ?? ''))?.[1] ??
    'not named';

  return {
    vendor: parts[0],
    device: parts.length > 2 ? parts[1] : parts[0],
    backend,
    backendText: `${parts.slice(2).join(', ')}${match[2]}`.trim() || backend,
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
  const attributes = gl.getContextAttributes();
  const software = SOFTWARE_RENDERER.test(
    `${names.unmasked ?? ''} ${names.renderer ?? ''}`
  );

  const angle = angleParts(names.unmaskedRenderer ?? names.renderer);
  const version = String(gl.getParameter(gl.VERSION));
  const glsl = String(gl.getParameter(gl.SHADING_LANGUAGE_VERSION));

  rows.push(
    { name: 'WebGL2', ok: true, value: version },
    { name: 'Shading language', value: glsl },
    { name: 'Vendor', value: names.vendor },
    { name: 'Renderer', value: names.renderer },
    {
      name: 'Unmasked vendor',
      ok: !!names.unmaskedVendor,
      value: names.unmaskedVendor ?? 'hidden',
    },
    {
      name: 'Unmasked renderer',
      ok: !!names.unmaskedRenderer,
      value: names.unmaskedRenderer ?? 'hidden',
    },
    {
      name: 'ANGLE backend',
      value: angle
        ? `${angle.backend} (${angle.backendText}); GPU ${angle.device} by ${angle.vendor}`
        : 'not ANGLE, or not named',
    },
    {
      name: 'Software rasterizer',
      ok: !software,
      value: software ? 'yes (slow)' : 'no',
    },
    {
      name: 'Context attributes',
      value: Object.entries(attributes ?? {})
        .map(([key, value]) => `${key} ${value}`)
        .join(', '),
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

  let highPerformance = 'not tried';

  try {
    const fast = createGl(4, 4, { powerPreference: 'high-performance' });

    if (fast) {
      const fastNames = gpuNames(fast.gl);
      highPerformance =
        fastNames.unmasked && fastNames.unmasked !== names.unmasked
          ? `other GPU: ${fastNames.unmasked}`
          : 'same GPU';
      releaseGl(fast.gl);
    }
  } catch (error) {
    highPerformance = errorText(error);
  }

  rows.push({ name: 'High-performance context', value: highPerformance });

  let wideColour = 'no';

  try {
    const colourGl = gl as Gl & { drawingBufferColorSpace?: string };

    if ('drawingBufferColorSpace' in colourGl) {
      colourGl.drawingBufferColorSpace = 'display-p3';
      wideColour =
        colourGl.drawingBufferColorSpace === 'display-p3' ? 'yes' : 'no';
      colourGl.drawingBufferColorSpace = 'srgb';
    }
  } catch {
    wideColour = 'no';
  }

  const colourSpaces = gl as Gl & {
    drawingBufferColorSpace?: string;
    unpackColorSpace?: string;
    drawingBufferFormat?: number;
  };

  rows.push(
    { name: 'Display P3 buffer', value: wideColour },
    {
      name: 'Drawing buffer colour space',
      value: colourSpaces.drawingBufferColorSpace ?? 'not given',
    },
    {
      name: 'Unpack colour space',
      value: colourSpaces.unpackColorSpace ?? 'not given',
    },
    {
      name: 'Drawing buffer format',
      value:
        colourSpaces.drawingBufferFormat === undefined
          ? 'not given'
          : `0x${colourSpaces.drawingBufferFormat.toString(16)}`,
    }
  );

  let webgl1 = 'no';

  try {
    const gl1 = document.createElement('canvas').getContext('webgl');

    if (gl1) {
      webgl1 = gl1.getParameter(gl1.VERSION);
      gl1.getExtension('WEBGL_lose_context')?.loseContext();
    }
  } catch (error) {
    webgl1 = errorText(error);
  }

  rows.push({ name: 'WebGL 1', ok: webgl1 !== 'no', value: webgl1 });
  releaseGl(gl);

  const warnings = software
    ? [
        `WebGL uses software rendering (${names.unmasked ?? names.renderer}); drawing will be slow.`,
      ]
    : [];

  return {
    status: software ? 'warning' : 'passed',
    summary: names.unmasked ?? names.renderer ?? 'WebGL2',
    rows,
    warnings,
    facts: {
      webgl2: true,
      vendor: names.vendor,
      renderer: names.renderer,
      unmasked: names.unmasked,
      unmaskedVendor: names.unmaskedVendor,
      unmaskedRenderer: names.unmaskedRenderer,
      angle,
      version,
      glsl,
      software,
    },
  };
}

/** Every limit of a WebGL2 context. */
const LIMITS = [
  'MAX_TEXTURE_SIZE',
  'MAX_3D_TEXTURE_SIZE',
  'MAX_ARRAY_TEXTURE_LAYERS',
  'MAX_CUBE_MAP_TEXTURE_SIZE',
  'MAX_RENDERBUFFER_SIZE',
  'MAX_VIEWPORT_DIMS',
  'MAX_TEXTURE_IMAGE_UNITS',
  'MAX_VERTEX_TEXTURE_IMAGE_UNITS',
  'MAX_COMBINED_TEXTURE_IMAGE_UNITS',
  'MAX_VERTEX_ATTRIBS',
  'MAX_VERTEX_UNIFORM_VECTORS',
  'MAX_FRAGMENT_UNIFORM_VECTORS',
  'MAX_VARYING_VECTORS',
  'MAX_VERTEX_UNIFORM_COMPONENTS',
  'MAX_FRAGMENT_UNIFORM_COMPONENTS',
  'MAX_VERTEX_OUTPUT_COMPONENTS',
  'MAX_FRAGMENT_INPUT_COMPONENTS',
  'MAX_VARYING_COMPONENTS',
  'MAX_UNIFORM_BUFFER_BINDINGS',
  'MAX_UNIFORM_BLOCK_SIZE',
  'MAX_VERTEX_UNIFORM_BLOCKS',
  'MAX_FRAGMENT_UNIFORM_BLOCKS',
  'MAX_COMBINED_UNIFORM_BLOCKS',
  'MAX_COMBINED_VERTEX_UNIFORM_COMPONENTS',
  'MAX_COMBINED_FRAGMENT_UNIFORM_COMPONENTS',
  'UNIFORM_BUFFER_OFFSET_ALIGNMENT',
  'MAX_TRANSFORM_FEEDBACK_INTERLEAVED_COMPONENTS',
  'MAX_TRANSFORM_FEEDBACK_SEPARATE_ATTRIBS',
  'MAX_TRANSFORM_FEEDBACK_SEPARATE_COMPONENTS',
  'MAX_SAMPLES',
  'MAX_DRAW_BUFFERS',
  'MAX_COLOR_ATTACHMENTS',
  'MAX_ELEMENTS_INDICES',
  'MAX_ELEMENTS_VERTICES',
  'MAX_ELEMENT_INDEX',
  'MAX_SERVER_WAIT_TIMEOUT',
  'MAX_TEXTURE_LOD_BIAS',
  'MIN_PROGRAM_TEXEL_OFFSET',
  'MAX_PROGRAM_TEXEL_OFFSET',
  'ALIASED_LINE_WIDTH_RANGE',
  'ALIASED_POINT_SIZE_RANGE',
  'SUBPIXEL_BITS',
  'SAMPLES',
  'RED_BITS',
  'GREEN_BITS',
  'BLUE_BITS',
  'ALPHA_BITS',
  'DEPTH_BITS',
  'STENCIL_BITS',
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

/** Every limit of WebGL2, and the anisotropy and wait limits of extensions. */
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
  const anisotropic =
    gl.getExtension('EXT_texture_filter_anisotropic') ??
    gl.getExtension('WEBKIT_EXT_texture_filter_anisotropic');

  if (anisotropic) {
    values.push([
      'MAX_TEXTURE_MAX_ANISOTROPY_EXT',
      format(gl.getParameter(anisotropic.MAX_TEXTURE_MAX_ANISOTROPY_EXT)),
    ]);
  }

  values.push([
    'MAX_CLIENT_WAIT_TIMEOUT_WEBGL',
    format(gl.getParameter(gl.MAX_CLIENT_WAIT_TIMEOUT_WEBGL)),
  ]);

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

  const tables: Table[] = [
    {
      title: `WebGL2 limits (${values.length})`,
      header: ['Limit', 'Value'],
      rows: values.map(([name, value]) => [name, value]),
      fold: true,
    },
  ];

  return {
    status: warnings.length ? 'warning' : 'passed',
    summary: `2D ${texture}, 3D ${texture3d}, layers ${byName.MAX_ARRAY_TEXTURE_LAYERS}, samples ${byName.MAX_SAMPLES}`,
    rows: [
      { name: 'MAX_TEXTURE_SIZE', value: byName.MAX_TEXTURE_SIZE },
      { name: 'MAX_3D_TEXTURE_SIZE', value: byName.MAX_3D_TEXTURE_SIZE },
      {
        name: 'MAX_ARRAY_TEXTURE_LAYERS',
        value: byName.MAX_ARRAY_TEXTURE_LAYERS,
      },
      { name: 'MAX_RENDERBUFFER_SIZE', value: byName.MAX_RENDERBUFFER_SIZE },
      { name: 'MAX_VIEWPORT_DIMS', value: byName.MAX_VIEWPORT_DIMS },
      {
        name: 'MAX_TEXTURE_IMAGE_UNITS',
        value: byName.MAX_TEXTURE_IMAGE_UNITS,
      },
    ],
    tables,
    warnings,
    facts: {
      maxTextureSize: texture,
      max3DTextureSize: texture3d,
      limits: byName,
    },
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

/** The extensions Cornerstone or vtk.js reads, named first in the report. */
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

function extensionRows(gl: Gl | WebGLRenderingContext) {
  const supported = gl.getSupportedExtensions() ?? [];

  return supported.sort().map((name) => {
    let loaded = false;

    try {
      loaded = gl.getExtension(name) !== null;
    } catch {
      loaded = false;
    }

    return { name, loaded };
  });
}

/** Every extension, asked for: the list says what loads, not what is named. */
export async function checkExtensions(): Promise<CheckOutcome> {
  const probe = probeGl();

  if (!probe) {
    return { status: 'skipped', summary: 'no WebGL2' };
  }

  const webgl2 = extensionRows(probe.gl);

  let webgl1: Array<{ name: string; loaded: boolean }> = [];

  try {
    const gl1 = document.createElement('canvas').getContext('webgl');

    if (gl1) {
      webgl1 = extensionRows(gl1);
      gl1.getExtension('WEBGL_lose_context')?.loseContext();
    }
  } catch {
    webgl1 = [];
  }

  const loaded = new Set(
    webgl2.filter((entry) => entry.loaded).map((entry) => entry.name)
  );
  const rows: Row[] = NOTABLE_EXTENSIONS.map((name) => ({
    name,
    ok: loaded.has(name),
    value: loaded.has(name)
      ? 'loaded'
      : webgl2.some((entry) => entry.name === name)
        ? 'listed but failed to load'
        : 'not available',
  }));
  const namedNotLoaded = webgl2.filter((entry) => !entry.loaded);
  const tables: Table[] = [
    {
      title: `WebGL2 extensions (${loaded.size}/${webgl2.length} loaded)`,
      header: ['Extension', 'Loaded'],
      rows: webgl2.map((entry) => [entry.name, entry.loaded ? '✓' : '✗']),
      fold: true,
    },
  ];

  if (webgl1.length) {
    tables.push({
      title: `WebGL 1 extensions (${webgl1.filter((entry) => entry.loaded).length}/${webgl1.length} loaded)`,
      header: ['Extension', 'Loaded'],
      rows: webgl1.map((entry) => [entry.name, entry.loaded ? '✓' : '✗']),
      fold: true,
    });
  }

  const warnings = namedNotLoaded.length
    ? [
        `${namedNotLoaded.length} WebGL2 extensions listed but failed to load: ${namedNotLoaded.map((entry) => entry.name).join(', ')}.`,
      ]
    : [];

  return {
    status: namedNotLoaded.length ? 'warning' : 'passed',
    summary: `${loaded.size}/${webgl2.length} WebGL2 extensions`,
    rows,
    tables,
    warnings,
    facts: { extensions: [...loaded] },
  };
}
