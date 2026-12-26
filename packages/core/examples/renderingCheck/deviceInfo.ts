/**
 * What the page can learn about the device without any permission. Each
 * field says what it is for in the design (DESIGN.md, "Benchmark data").
 * A browser that hides a value gives undefined, never a guess.
 */
export type WebGLInfo = {
  available: boolean;
  vendor?: string;
  renderer?: string;
  /** The GPU name, where the browser exposes it (not in Firefox or Safari). */
  unmaskedVendor?: string;
  unmaskedRenderer?: string;
  version?: string;
  shadingLanguageVersion?: string;
  maxTextureSize?: number;
  max3DTextureSize?: number;
  maxArrayTextureLayers?: number;
  maxRenderbufferSize?: number;
  maxViewportDims?: number[];
  maxTextureImageUnits?: number;
  maxCombinedTextureImageUnits?: number;
  maxSamples?: number;
  /** Bits of precision of a high float in a fragment shader. */
  fragmentHighFloatPrecision?: number;
  extensions?: string[];
  /** Linear filtering of 32-bit float textures. */
  floatLinear?: boolean;
  /** Rendering into float textures. */
  colorBufferFloat?: boolean;
  /** 16-bit normalized textures, which Cornerstone uses for CT data. */
  norm16?: boolean;
};

export type DeviceInfo = {
  userAgent: string;
  userAgentData?: Record<string, unknown>;
  platform?: string;
  language?: string;
  hardwareConcurrency?: number;
  /** Browser-rounded memory estimate. Limits vary by browser and platform. */
  deviceMemoryGB?: number;
  screen: Record<string, unknown>;
  touchPoints: number;
  connection?: Record<string, unknown>;
  crossOriginIsolated: boolean;
  storage?: { quotaMB?: number; usageMB?: number };
  webgl2: WebGLInfo;
  webgpu?: Record<string, unknown>;
};

/**
 * The device as the device check's download (`/debug`) names it, from its
 * cleaned report: the browser and system in words, a model code, the
 * processors and memory the browser reports, the pixel ratio and the GPU.
 * No user agent string and no screen or window size.
 */
export type DeviceSummary = {
  browser?: string;
  system?: string;
  model?: string;
  /** The logical processors the browser reports, as a bucket. */
  logicalProcessors?: string;
  deviceMemoryGB?: number;
  pixelRatio?: number;
  webgl2: {
    available: boolean;
    renderer?: string;
    maxTextureSize?: number;
    max3DTextureSize?: number;
  };
};

/** True for the device of a device check's download. */
export function isDeviceSummary(
  device: DeviceInfo | DeviceSummary
): device is DeviceSummary {
  return !('userAgent' in device);
}

/** Reads the WebGL2 limits and the GPU name from a context of its own. */
export function readWebGLInfo(): WebGLInfo {
  let gl: WebGL2RenderingContext | null = null;

  try {
    gl = document.createElement('canvas').getContext('webgl2');
  } catch {
    gl = null;
  }

  if (!gl) {
    return { available: false };
  }

  const debug = gl.getExtension('WEBGL_debug_renderer_info');
  const extensions = gl.getSupportedExtensions() ?? [];
  const highFloat = gl.getShaderPrecisionFormat(
    gl.FRAGMENT_SHADER,
    gl.HIGH_FLOAT
  );
  const info: WebGLInfo = {
    available: true,
    vendor: gl.getParameter(gl.VENDOR),
    renderer: gl.getParameter(gl.RENDERER),
    unmaskedVendor: debug
      ? gl.getParameter(debug.UNMASKED_VENDOR_WEBGL)
      : undefined,
    unmaskedRenderer: debug
      ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)
      : undefined,
    version: gl.getParameter(gl.VERSION),
    shadingLanguageVersion: gl.getParameter(gl.SHADING_LANGUAGE_VERSION),
    maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE),
    max3DTextureSize: gl.getParameter(gl.MAX_3D_TEXTURE_SIZE),
    maxArrayTextureLayers: gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS),
    maxRenderbufferSize: gl.getParameter(gl.MAX_RENDERBUFFER_SIZE),
    maxViewportDims: Array.from(
      gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array
    ),
    maxTextureImageUnits: gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS),
    maxCombinedTextureImageUnits: gl.getParameter(
      gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS
    ),
    maxSamples: gl.getParameter(gl.MAX_SAMPLES),
    fragmentHighFloatPrecision: highFloat?.precision,
    extensions,
    floatLinear: extensions.includes('OES_texture_float_linear'),
    colorBufferFloat: extensions.includes('EXT_color_buffer_float'),
    norm16: extensions.includes('EXT_texture_norm16'),
  };

  // Give the context back at once: a phone allows only a few.
  gl.getExtension('WEBGL_lose_context')?.loseContext();

  return info;
}

/** Resolves undefined after `ms`, so a slow browser API cannot hold the page. */
function withTimeout<T>(
  promise: Promise<T>,
  ms: number
): Promise<T | undefined> {
  return Promise.race([
    promise.catch(() => undefined),
    new Promise<undefined>((resolve) =>
      setTimeout(() => resolve(undefined), ms)
    ),
  ]);
}

type NavigatorExtras = Navigator & {
  deviceMemory?: number;
  connection?: {
    effectiveType?: string;
    downlink?: number;
    rtt?: number;
    saveData?: boolean;
    type?: string;
  };
  userAgentData?: {
    brands?: unknown;
    mobile?: boolean;
    platform?: string;
    getHighEntropyValues?: (
      hints: string[]
    ) => Promise<Record<string, unknown>>;
  };
};

/** WebGPU as some browsers expose it; older Chromium has `requestAdapterInfo`. */
type WebGPUAdapter = {
  info?: Record<string, unknown>;
  requestAdapterInfo?: () => Promise<Record<string, unknown>>;
};

async function readWebGPUInfo(
  nav: NavigatorExtras
): Promise<Record<string, unknown> | undefined> {
  const gpu = (
    nav as unknown as {
      gpu?: { requestAdapter: () => Promise<WebGPUAdapter | null> };
    }
  ).gpu;

  if (!gpu) {
    return { available: false };
  }

  const adapter = await withTimeout(gpu.requestAdapter(), 2000);

  if (!adapter) {
    return { available: false };
  }

  const info =
    adapter.info ?? (await withTimeout(adapter.requestAdapterInfo?.(), 2000));

  return {
    available: true,
    vendor: info?.vendor,
    architecture: info?.architecture,
    device: info?.device,
    description: info?.description,
  };
}

/** Collects the device facts. Takes up to a few seconds where APIs are slow. */
export async function collectDeviceInfo(): Promise<DeviceInfo> {
  const nav = navigator as NavigatorExtras;
  const highEntropy = await withTimeout(
    nav.userAgentData?.getHighEntropyValues?.([
      'architecture',
      'model',
      'platformVersion',
      'fullVersionList',
    ]) ?? Promise.resolve(undefined),
    2000
  );
  const estimate = await withTimeout(
    navigator.storage?.estimate?.() ?? Promise.resolve(undefined),
    2000
  );

  return {
    userAgent: navigator.userAgent,
    userAgentData: nav.userAgentData
      ? {
          brands: nav.userAgentData.brands,
          mobile: nav.userAgentData.mobile,
          platform: nav.userAgentData.platform,
          ...highEntropy,
        }
      : undefined,
    platform: navigator.platform,
    language: navigator.language,
    hardwareConcurrency: navigator.hardwareConcurrency,
    deviceMemoryGB: nav.deviceMemory,
    screen: {
      width: screen.width,
      height: screen.height,
      availWidth: screen.availWidth,
      availHeight: screen.availHeight,
      colorDepth: screen.colorDepth,
      devicePixelRatio: window.devicePixelRatio,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      orientation: screen.orientation?.type,
    },
    touchPoints: navigator.maxTouchPoints ?? 0,
    connection: nav.connection
      ? {
          effectiveType: nav.connection.effectiveType,
          downlinkMbps: nav.connection.downlink,
          rttMs: nav.connection.rtt,
          saveData: nav.connection.saveData,
          type: nav.connection.type,
        }
      : undefined,
    crossOriginIsolated: window.crossOriginIsolated === true,
    storage: estimate
      ? {
          quotaMB: estimate.quota && Math.round(estimate.quota / 1e6),
          usageMB: estimate.usage && Math.round(estimate.usage / 1e6),
        }
      : undefined,
    webgl2: readWebGLInfo(),
    webgpu: await readWebGPUInfo(nav),
  };
}

/**
 * True on a phone: Chromium says the device is mobile, or a touch screen is
 * under 600 CSS px on its short side. A tablet is not a phone.
 */
export function isPhone(): boolean {
  const nav = navigator as NavigatorExtras;
  const smallTouchScreen =
    navigator.maxTouchPoints > 0 && Math.min(screen.width, screen.height) < 600;

  return nav.userAgentData?.mobile === true || smallTouchScreen;
}

/**
 * True on a phone, or on a connection that asks to save data: the heavy
 * scenarios start unticked there.
 */
export function prefersLightRun(): boolean {
  const nav = navigator as NavigatorExtras;
  const slowOrMetered =
    nav.connection?.saveData === true ||
    ['slow-2g', '2g', '3g'].includes(nav.connection?.effectiveType ?? '') ||
    nav.connection?.type === 'cellular';

  return isPhone() || slowOrMetered;
}

/** A one-line name of the device for the report summary. */
export function describeDevice(info: DeviceInfo | DeviceSummary): string {
  if (isDeviceSummary(info)) {
    return [
      info.model,
      info.browser,
      info.system,
      info.webgl2.renderer ?? 'no WebGL2',
      info.pixelRatio && `at ${info.pixelRatio}x`,
    ]
      .filter(Boolean)
      .join(', ');
  }

  const gpu =
    info.webgl2.unmaskedRenderer || info.webgl2.renderer || 'no WebGL2';
  const model = info.userAgentData?.model
    ? `${info.userAgentData.model}, `
    : '';
  const browser = describeBrowser(info.userAgent);

  return `${model}${browser}, ${gpu}, ${info.screen.width}x${info.screen.height} at ${info.screen.devicePixelRatio}x`;
}

const UNKNOWN_BROWSER = 'an unknown browser';

/**
 * A short tag of the device for a file name, such as `macos-chrome-147`,
 * `iphone-safari-18` or, where Chromium names the phone, `pixel-7-chrome-131`.
 */
export function deviceTag(info?: DeviceInfo | DeviceSummary): string {
  if (!info) {
    return 'unknown-device';
  }

  if (isDeviceSummary(info)) {
    return 'device-check';
  }

  const model = info.userAgentData?.model;
  const browser = describeBrowser(info.userAgent);
  const words = [
    typeof model === 'string' && model ? model : systemOf(info),
    browser === UNKNOWN_BROWSER ? 'browser' : browser.replace(' on iOS', ''),
  ].join(' ');

  return words
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);
}

/** The system from the user agent string; an iPad asks for desktop pages. */
function systemOf(info: DeviceInfo): string {
  const systems: Array<[RegExp, string]> = [
    [/iPhone/, 'iphone'],
    [/iPad/, 'ipad'],
    [/Android/, 'android'],
    [/CrOS/, 'chromeos'],
    [/Windows/, 'windows'],
    [/Macintosh/, info.touchPoints > 1 ? 'ipad' : 'macos'],
    [/Linux/, 'linux'],
  ];
  const system = systems.find(([pattern]) => pattern.test(info.userAgent));

  return system ? system[1] : 'device';
}

/** The browser and its major version from the user agent string. */
export function describeBrowser(userAgent: string): string {
  const patterns: Array<[RegExp, string]> = [
    [/Edg\/(\d+)/, 'Edge'],
    [/OPR\/(\d+)/, 'Opera'],
    [/Firefox\/(\d+)/, 'Firefox'],
    [/CriOS\/(\d+)/, 'Chrome on iOS'],
    [/Chrome\/(\d+)/, 'Chrome'],
    [/Version\/(\d+)[.\d]* (Mobile\/\S+ )?Safari/, 'Safari'],
  ];

  for (const [pattern, name] of patterns) {
    const match = pattern.exec(userAgent);

    if (match) {
      return `${name} ${match[1]}`;
    }
  }

  return UNKNOWN_BROWSER;
}
