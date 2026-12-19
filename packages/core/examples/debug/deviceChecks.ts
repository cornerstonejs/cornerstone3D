/**
 * The checks of the device, the browser, JavaScript, WebAssembly and WebGPU.
 * Each reads what the browser gives without a permission prompt: no check
 * asks for the location, the camera, a persistent storage grant or anything
 * the user would have to answer.
 */
import { describeBrowser } from '../renderingCheck/deviceInfo';
import type { CheckOutcome, Row, Table } from './types';
import {
  code,
  errorText,
  firstMatch,
  matches,
  megabytes,
  settle,
  withTimeout,
  yesNo,
} from './util';
import { WASM_FEATURES, hasWasmFeature } from './wasmFeatures';

type Battery = {
  level: number;
  charging: boolean;
  chargingTime: number;
  dischargingTime: number;
};

type NavigatorExtras = Navigator & {
  deviceMemory?: number;
  getBattery?: () => Promise<Battery>;
  connection?: {
    type?: string;
    effectiveType?: string;
    downlink?: number;
    downlinkMax?: number;
    rtt?: number;
    saveData?: boolean;
  };
  userAgentData?: {
    brands?: Array<{ brand: string; version: string }>;
    mobile?: boolean;
    platform?: string;
    getHighEntropyValues?: (
      hints: string[]
    ) => Promise<Record<string, unknown>>;
  };
  gpu?: {
    requestAdapter: (options?: unknown) => Promise<GpuAdapter | null>;
    getPreferredCanvasFormat?: () => string;
    wgslLanguageFeatures?: Iterable<string>;
  };
  wakeLock?: unknown;
};

type GpuAdapter = {
  info?: Record<string, unknown>;
  requestAdapterInfo?: () => Promise<Record<string, unknown>>;
  features: Iterable<string>;
  limits: Record<string, number>;
  isFallbackAdapter?: boolean;
  requestDevice: () => Promise<{ destroy: () => void }>;
};

const nav = () => navigator as NavigatorExtras;

/** Brands as `Chromium 159.0.8154.109`, without the made-up "Not A Brand". */
function brandWords(brands?: Array<{ brand: string; version: string }>) {
  return (brands ?? [])
    .filter(({ brand }) => !/not.?a.?brand/i.test(brand))
    .map(({ brand, version }) => `${brand} ${version}`)
    .join(', ');
}

/** The battery as the browser gives it without a prompt (Chromium only). */
async function batteryWords(): Promise<string | undefined> {
  const battery = await settle(nav().getBattery?.(), 1000);

  if (!battery) {
    return undefined;
  }

  const time = (seconds: number) =>
    Number.isFinite(seconds) && seconds > 0
      ? `${Math.round(seconds / 60)} min`
      : undefined;
  const until = battery.charging
    ? time(battery.chargingTime) && `full in ${time(battery.chargingTime)}`
    : time(battery.dischargingTime) &&
      `empty in ${time(battery.dischargingTime)}`;

  return [
    `${Math.round(battery.level * 100)}%`,
    battery.charging ? 'charging' : 'not charging',
    until,
  ]
    .filter(Boolean)
    .join(', ');
}

/** The browser, the system and the device as the browser names them. */
export async function checkBrowser(): Promise<CheckOutcome> {
  const navigatorExtras = nav();
  const data = navigatorExtras.userAgentData;
  // Every high-entropy hint: the browser answers without a prompt.
  const hints = await settle(
    data?.getHighEntropyValues?.([
      'architecture',
      'bitness',
      'model',
      'platformVersion',
      'fullVersionList',
      'wow64',
      'formFactors',
    ]),
    2000
  );
  const fullVersions = brandWords(
    hints?.fullVersionList as Array<{ brand: string; version: string }>
  );
  const heapLimit = (
    performance as Performance & { memory?: { jsHeapSizeLimit: number } }
  ).memory?.jsHeapSizeLimit;
  const battery = await batteryWords();
  const formFactors = Array.isArray(hints?.formFactors)
    ? (hints.formFactors as string[]).join(', ') || 'none'
    : undefined;
  const rows: Row[] = [
    { name: 'Browser', value: describeBrowser(navigator.userAgent) },
    { name: 'User agent', value: code(navigator.userAgent) },
    {
      name: 'Client hints',
      ok: !!data,
      value: data ? 'available' : 'not supported',
    },
  ];

  if (data) {
    rows.push(
      { name: 'Brands', value: brandWords(data.brands) || 'none' },
      { name: 'Full version list', value: fullVersions || 'not given' },
      { name: 'Mobile', value: yesNo(data.mobile) },
      { name: 'Platform', value: data.platform || 'unknown' },
      {
        name: 'Platform version',
        value: (hints?.platformVersion as string) || 'not given',
      },
      {
        name: 'Model',
        value: (hints?.model as string) || 'not reported',
      },
      {
        name: 'Architecture',
        value: (hints?.architecture as string) || 'not given',
      },
      {
        name: 'Bitness',
        value: hints?.bitness ? `${hints.bitness}-bit` : 'not given',
      },
      { name: 'WoW64', value: yesNo(hints?.wow64) },
      { name: 'Form factors', value: formFactors ?? 'not given' }
    );
  }

  rows.push(
    { name: 'Legacy platform string', value: navigator.platform || 'empty' },
    { name: 'CPU cores', value: navigator.hardwareConcurrency ?? 'unknown' },
    {
      name: 'Device memory',
      value: navigatorExtras.deviceMemory
        ? `${navigatorExtras.deviceMemory} GB (browser rounded)`
        : 'not reported',
    },
    {
      name: 'JS heap limit',
      value: heapLimit ? megabytes(heapLimit) : 'not reported',
    },
    { name: 'Battery', value: battery ?? 'not reported' },
    { name: 'Automated browser', value: yesNo(navigator.webdriver) }
  );

  return {
    status: 'passed',
    summary: [
      describeBrowser(navigator.userAgent),
      hints?.model,
      `${navigator.hardwareConcurrency ?? '?'} cores`,
      navigatorExtras.deviceMemory && `${navigatorExtras.deviceMemory} GB`,
    ]
      .filter(Boolean)
      .join(', '),
    rows,
    facts: {
      userAgent: navigator.userAgent,
      model: hints?.model,
      platform: data?.platform,
      platformVersion: hints?.platformVersion,
      mobile: data?.mobile,
      fullVersions: fullVersions || brandWords(data?.brands),
      architecture: hints?.architecture,
      bitness: hints?.bitness,
      wow64: hints?.wow64,
      formFactors,
      legacyPlatform: navigator.platform,
      cores: navigator.hardwareConcurrency,
      deviceMemoryGB: navigatorExtras.deviceMemory,
      heapLimitBytes: heapLimit,
      battery,
    },
  };
}

/** The screen, its colours, and the ways to point at it. */
export async function checkScreen(): Promise<CheckOutcome> {
  const gamut = firstMatch('color-gamut', ['rec2020', 'p3', 'srgb']);
  const pointer = [
    matches('(pointer: coarse)') && 'coarse',
    matches('(pointer: fine)') && 'fine',
    matches('(pointer: none)') && 'none',
  ]
    .filter(Boolean)
    .join(', ');
  const anyPointer = [
    matches('(any-pointer: coarse)') && 'coarse',
    matches('(any-pointer: fine)') && 'fine',
  ]
    .filter(Boolean)
    .join(', ');
  const rows: Row[] = [
    { name: 'Screen', value: `${screen.width} x ${screen.height} CSS px` },
    {
      name: 'Available screen',
      value: `${screen.availWidth} x ${screen.availHeight}`,
    },
    { name: 'Window', value: `${innerWidth} x ${innerHeight}` },
    { name: 'Pixel ratio', value: devicePixelRatio },
    {
      name: 'Physical pixels',
      value: `${Math.round(screen.width * devicePixelRatio)} x ${Math.round(screen.height * devicePixelRatio)}`,
    },
    { name: 'Color depth', value: `${screen.colorDepth} bits` },
    { name: 'Orientation', value: screen.orientation?.type ?? 'unknown' },
    { name: 'Color gamut', value: gamut ?? 'unknown' },
    {
      name: 'HDR',
      ok: matches('(dynamic-range: high)'),
      value: yesNo(matches('(dynamic-range: high)')),
    },
    {
      name: 'HDR video',
      ok: matches('(video-dynamic-range: high)'),
      value: yesNo(matches('(video-dynamic-range: high)')),
    },
    { name: 'Touch points', value: navigator.maxTouchPoints ?? 0 },
    { name: 'Primary pointer', value: pointer || 'unknown' },
    { name: 'Any pointer', value: anyPointer || 'unknown' },
    { name: 'Hover', value: yesNo(matches('(hover: hover)')) },
    {
      name: 'Reduced motion',
      value: yesNo(matches('(prefers-reduced-motion: reduce)')),
    },
    {
      name: 'More contrast',
      value: yesNo(matches('(prefers-contrast: more)')),
    },
    {
      name: 'Forced colors',
      value: yesNo(matches('(forced-colors: active)')),
    },
  ];

  return {
    status: 'passed',
    summary: `${screen.width}x${screen.height} at ${devicePixelRatio}x, ${gamut ?? 'unknown gamut'}, ${navigator.maxTouchPoints ?? 0} touch`,
    rows,
    facts: {
      screen: `${screen.width}x${screen.height}`,
      window: `${innerWidth}x${innerHeight}`,
      devicePixelRatio,
      gamut,
      hdr: matches('(dynamic-range: high)'),
      colorDepth: screen.colorDepth,
      touchPoints: navigator.maxTouchPoints ?? 0,
    },
  };
}

/** The network as the browser reports it, and the storage of this site. */
export async function checkNetworkAndStorage(): Promise<CheckOutcome> {
  const connection = nav().connection;
  const estimate = await settle(navigator.storage?.estimate?.(), 2000);
  // `persisted()` only reads; `persist()` could show a prompt, so it is not called.
  const persisted = await settle(navigator.storage?.persisted?.(), 2000);
  const rows: Row[] = connection
    ? [
        { name: 'Connection type', value: connection.type ?? 'not reported' },
        {
          name: 'Effective type',
          value: connection.effectiveType ?? 'unknown',
        },
        {
          name: 'Downlink',
          value:
            connection.downlink === undefined
              ? 'unknown'
              : `${connection.downlink} Mbit/s (rounded)`,
        },
        {
          name: 'Round trip',
          value:
            connection.rtt === undefined ? 'unknown' : `${connection.rtt} ms`,
        },
        { name: 'Save-Data', value: yesNo(connection.saveData) },
      ]
    : [{ name: 'Network information', value: 'not supported' }];

  rows.push(
    { name: 'Online', value: yesNo(navigator.onLine) },
    { name: 'Storage quota', value: megabytes(estimate?.quota) },
    { name: 'Storage used', value: megabytes(estimate?.usage) },
    {
      name: 'Persistent storage',
      value:
        persisted === undefined
          ? 'unknown'
          : persisted
            ? 'yes'
            : 'no (may be cleared)',
    }
  );

  return {
    status: 'passed',
    summary: connection
      ? `${connection.effectiveType ?? '?'}${connection.saveData ? ', save data' : ''}; quota ${megabytes(estimate?.quota)}`
      : `quota ${megabytes(estimate?.quota)}`,
    rows,
    facts: {
      type: connection?.type,
      effectiveType: connection?.effectiveType,
      downlink: connection?.downlink,
      rtt: connection?.rtt,
      saveData: connection?.saveData,
      quotaBytes: estimate?.quota,
      usageBytes: estimate?.usage,
    },
  };
}

/**
 * The isolation headers the server sent with this page, read with a HEAD
 * request to the page's own address: they say why a page is not isolated.
 */
async function isolationHeaders() {
  try {
    const response = await withTimeout(
      fetch(location.href, { method: 'HEAD', cache: 'no-store' }),
      3000,
      'the HEAD request'
    );

    return {
      opener: response.headers.get('cross-origin-opener-policy') ?? 'none',
      embedder: response.headers.get('cross-origin-embedder-policy') ?? 'none',
    };
  } catch (error) {
    return { error: errorText(error) };
  }
}

/** Cross-origin isolation, shared memory and the state of the page. */
export async function checkIsolationAndPage(): Promise<CheckOutcome> {
  const navigation = performance.getEntriesByType?.('navigation')?.[0] as
    | PerformanceNavigationTiming
    | undefined;
  let sharedMemory = false;

  try {
    sharedMemory =
      typeof SharedArrayBuffer === 'function' &&
      new SharedArrayBuffer(8).byteLength === 8;
  } catch {
    sharedMemory = false;
  }

  const documentExtras = document as Document & {
    wasDiscarded?: boolean;
    prerendering?: boolean;
  };
  const headers = await isolationHeaders();
  const rows: Row[] = [
    {
      name: 'Cross-origin isolated',
      ok: window.crossOriginIsolated === true,
      value: yesNo(window.crossOriginIsolated),
    },
    { name: 'SharedArrayBuffer', ok: sharedMemory, value: yesNo(sharedMemory) },
    {
      name: 'Secure context',
      ok: window.isSecureContext,
      value: yesNo(window.isSecureContext),
    },
    { name: 'Visibility', value: document.visibilityState },
    {
      name: 'Lifecycle events (freeze/resume)',
      value: yesNo('onfreeze' in document),
    },
    {
      name: 'Tab previously discarded',
      value: yesNo(documentExtras.wasDiscarded),
    },
    { name: 'Navigation type', value: navigation?.type ?? 'unknown' },
    {
      name: 'Cross-Origin-Opener-Policy sent',
      value: 'error' in headers ? `not read: ${headers.error}` : headers.opener,
    },
    {
      name: 'Cross-Origin-Embedder-Policy sent',
      value:
        'error' in headers ? `not read: ${headers.error}` : headers.embedder,
    },
  ];
  // Isolation needs both headers: name the one that is missing.
  const cause =
    'error' in headers
      ? `the headers could not be read (${headers.error})`
      : headers.opener !== 'same-origin'
        ? `the server sent Cross-Origin-Opener-Policy ${headers.opener}, not same-origin`
        : !/require-corp|credentialless/.test(headers.embedder)
          ? `the server sent Cross-Origin-Embedder-Policy ${headers.embedder}, not require-corp`
          : 'the headers are right, so the browser or a frame around the page keeps it from isolation';
  const warnings = window.crossOriginIsolated
    ? []
    : [
        `Page is not cross-origin isolated: ${cause}. SharedArrayBuffer, multi-threaded decoding, and page memory measurement are disabled.`,
      ];

  return {
    status: window.crossOriginIsolated ? 'passed' : 'warning',
    summary: `isolated ${yesNo(window.crossOriginIsolated)}, shared memory ${yesNo(sharedMemory)}`,
    rows,
    warnings,
    facts: { crossOriginIsolated: window.crossOriginIsolated, sharedMemory },
  };
}

/** WebAssembly and each of its features, validated, not assumed. */
export async function checkWasm(): Promise<CheckOutcome> {
  if (typeof WebAssembly !== 'object') {
    return {
      status: 'failed',
      summary: 'no WebAssembly',
      warnings: ['WebAssembly unavailable; codecs and reslicer cannot run.'],
    };
  }

  const rows: Row[] = WASM_FEATURES.map((feature) => {
    const ok = hasWasmFeature(feature);

    return {
      name: feature.name,
      ok,
      value: `${ok ? 'yes' : 'no'}${feature.use ? ` (${feature.use})` : ''}`,
    };
  });
  let sharedMemory = false;

  try {
    sharedMemory =
      new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true })
        .buffer instanceof SharedArrayBuffer;
  } catch {
    sharedMemory = false;
  }

  rows.push(
    {
      name: 'Shared memory',
      ok: sharedMemory,
      value: sharedMemory ? 'yes' : 'no (needs isolation)',
    },
    {
      name: 'Streaming compile',
      ok: typeof WebAssembly.instantiateStreaming === 'function',
      value: yesNo(typeof WebAssembly.instantiateStreaming === 'function'),
    },
    {
      name: 'JS promise integration',
      ok: 'Suspending' in WebAssembly,
      value: yesNo('Suspending' in WebAssembly),
    }
  );

  const simd = rows[0].ok;
  const supported = rows.filter((row) => row.ok).length;

  return {
    status: simd ? 'passed' : 'warning',
    summary: `${supported}/${rows.length} features; SIMD ${yesNo(simd)}`,
    rows,
    warnings: simd
      ? []
      : ['WebAssembly SIMD unavailable; reslicer and codecs use slower paths.'],
    facts: { simd, sharedMemory },
  };
}

/** Runs a script in a worker and resolves its first message. */
function workerAnswer(
  source: string,
  message: unknown,
  options: WorkerOptions = {},
  ms = 4000
): Promise<unknown> {
  const url = URL.createObjectURL(
    new Blob([source], { type: 'text/javascript' })
  );
  let worker: Worker | undefined;

  return withTimeout(
    new Promise((resolve, reject) => {
      worker = new Worker(url, options);
      worker.onmessage = (event) => resolve(event.data);
      worker.onerror = (event) =>
        reject(new Error(event.message || 'worker failed to start'));
      worker.postMessage(message);
    }),
    ms,
    'the worker'
  ).finally(() => {
    worker?.terminate();
    URL.revokeObjectURL(url);
  });
}

const OFFSCREEN_WORKER = `
self.onmessage = () => {
  const answer = {};
  try {
    const canvas = new OffscreenCanvas(4, 4);
    const context = canvas.getContext('2d');
    context.fillStyle = 'rgb(255, 0, 0)';
    context.fillRect(0, 0, 4, 4);
    answer.twoD = Array.from(context.getImageData(1, 1, 1, 1).data);
  } catch (error) {
    answer.twoDError = String(error && error.message || error);
  }
  try {
    const gl = new OffscreenCanvas(4, 4).getContext('webgl2');
    if (gl) {
      gl.clearColor(0, 1, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      const pixel = new Uint8Array(4);
      gl.readPixels(1, 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      answer.webgl2 = Array.from(pixel);
      answer.renderer = gl.getParameter(gl.RENDERER);
      const lose = gl.getExtension('WEBGL_lose_context');
      if (lose) lose.loseContext();
    } else {
      answer.webgl2 = null;
    }
  } catch (error) {
    answer.webglError = String(error && error.message || error);
  }
  self.postMessage(answer);
};`;

/** Workers, module workers and canvases in workers, each tried. */
export async function checkWorkers(): Promise<CheckOutcome> {
  const rows: Row[] = [];
  const tryRow = async (name: string, test: () => Promise<string>) => {
    try {
      rows.push({ name, ok: true, value: await test() });
    } catch (error) {
      rows.push({ name, ok: false, value: errorText(error) });
    }
  };

  await tryRow('Worker', async () => {
    const answer = await workerAnswer(
      'self.onmessage = (event) => self.postMessage(event.data * 2);',
      21
    );

    if (answer !== 42) {
      throw new Error(`answered ${String(answer)}`);
    }

    return 'answered';
  });
  await tryRow('Module worker', async () => {
    const answer = await workerAnswer(
      'export const twice = (x) => x * 2; self.onmessage = (event) => self.postMessage(twice(event.data));',
      21,
      { type: 'module' }
    );

    if (answer !== 42) {
      throw new Error(`answered ${String(answer)}`);
    }

    return 'answered';
  });

  let offscreen: {
    twoD?: number[];
    webgl2?: number[] | null;
    renderer?: string;
    twoDError?: string;
    webglError?: string;
  } = {};

  try {
    offscreen = (await workerAnswer(OFFSCREEN_WORKER, 0)) as typeof offscreen;
  } catch (error) {
    offscreen = { twoDError: errorText(error), webglError: errorText(error) };
  }

  rows.push(
    {
      name: 'Worker OffscreenCanvas 2D',
      ok: offscreen.twoD?.[0] === 255 && offscreen.twoD?.[1] === 0,
      value: offscreen.twoD
        ? `ok: rgba(${offscreen.twoD.join(', ')})`
        : (offscreen.twoDError ?? 'not available'),
    },
    {
      name: 'Worker WebGL2',
      ok: offscreen.webgl2?.[1] === 255,
      value: offscreen.webgl2
        ? `ok: rgba(${offscreen.webgl2.join(', ')})`
        : (offscreen.webglError ?? 'no WebGL2 in worker'),
    }
  );

  if (window.crossOriginIsolated) {
    await tryRow('SharedArrayBuffer in worker', async () => {
      const shared = new SharedArrayBuffer(4);
      await workerAnswer(
        'self.onmessage = (event) => { Atomics.store(new Int32Array(event.data), 0, 7); self.postMessage(1); };',
        shared
      );
      const value = Atomics.load(new Int32Array(shared), 0);

      if (value !== 7) {
        throw new Error(`read ${value}`);
      }

      return 'ok (worker wrote, page read)';
    });
  }

  await tryRow('BroadcastChannel', async () => {
    if (typeof BroadcastChannel === 'undefined') {
      throw new Error('missing');
    }

    const name = `cs3d-debug-probe-${Math.random()}`;
    const sender = new BroadcastChannel(name);
    const receiver = new BroadcastChannel(name);

    try {
      const answer = await withTimeout(
        new Promise((resolve) => {
          receiver.onmessage = (event) => resolve(event.data);
          sender.postMessage('ping');
        }),
        2000,
        'the channel'
      );

      return answer === 'ping' ? 'delivered' : `got ${String(answer)}`;
    } finally {
      sender.close();
      receiver.close();
    }
  });
  await tryRow('structuredClone transfer', async () => {
    const buffer = new ArrayBuffer(16);
    const copy = structuredClone(
      { map: new Map([[1, new Float32Array([1.5])]]), buffer },
      { transfer: [buffer] }
    );

    if (buffer.byteLength !== 0 || copy.buffer.byteLength !== 16) {
      throw new Error('buffer did not transfer');
    }

    return 'ok';
  });

  const failed = rows.filter((row) => row.ok === false);
  const workersFailed = failed.some((row) =>
    /^(Worker|Module worker)$/.test(row.name)
  );

  return {
    status: workersFailed ? 'failed' : failed.length ? 'warning' : 'passed',
    summary: failed.length
      ? `${failed.length}/${rows.length} failed: ${failed.map((row) => row.name).join(', ')}`
      : `${rows.length}/${rows.length} ok`,
    rows,
    warnings: workersFailed
      ? ['Workers failed to start; Cornerstone decodes images in workers.']
      : [],
    facts: { offscreenRenderer: offscreen.renderer },
  };
}

/** Browser APIs that the library or a viewer uses, each tried where it can be. */
export async function checkBrowserApis(): Promise<CheckOutcome> {
  const rows: Row[] = [];
  const tryRow = async (name: string, test: () => Promise<string>) => {
    try {
      rows.push({ name, ok: true, value: await test() });
    } catch (error) {
      rows.push({ name, ok: false, value: errorText(error) });
    }
  };
  const has = (name: string, present: boolean, whyNot = '') =>
    rows.push({
      name,
      ok: present,
      value: present ? 'yes' : `no${whyNot}`,
    });

  await tryRow('createImageBitmap (PNG)', async () => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 2;
    const context = canvas.getContext('2d');
    context.fillStyle = 'rgb(0, 0, 255)';
    context.fillRect(0, 0, 2, 2);
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (made) => (made ? resolve(made) : reject(new Error('no PNG'))),
        'image/png'
      )
    );
    const bitmap = await createImageBitmap(blob);
    const check = document.createElement('canvas');
    check.width = check.height = 2;
    const checkContext = check.getContext('2d', { willReadFrequently: true });
    checkContext.drawImage(bitmap, 0, 0);
    const pixel = checkContext.getImageData(0, 0, 1, 1).data;
    bitmap.close?.();

    if (pixel[2] !== 255) {
      throw new Error(`read rgba(${Array.from(pixel).join(', ')})`);
    }

    return 'ok';
  });

  for (const format of ['gzip', 'deflate', 'deflate-raw'] as const) {
    await tryRow(`CompressionStream ${format}`, async () => {
      if (typeof CompressionStream === 'undefined') {
        throw new Error('missing');
      }

      const text = 'cornerstone '.repeat(64);
      const compressed = await new Response(
        new Blob([text]).stream().pipeThrough(new CompressionStream(format))
      ).arrayBuffer();
      const back = await new Response(
        new Blob([compressed])
          .stream()
          .pipeThrough(new DecompressionStream(format))
      ).text();

      if (back !== text) {
        throw new Error('round-trip mismatch');
      }

      return `${text.length} B -> ${compressed.byteLength} B -> ok`;
    });
  }

  const imageDecoder = (
    window as unknown as {
      ImageDecoder?: { isTypeSupported: (type: string) => Promise<boolean> };
    }
  ).ImageDecoder;

  if (imageDecoder) {
    const types = [
      'image/jpeg',
      'image/png',
      'image/webp',
      'image/avif',
      'image/gif',
      'image/bmp',
      'image/jxl',
    ];
    const answers = await Promise.all(
      types.map((type) => settle(imageDecoder.isTypeSupported(type), 2000))
    );

    rows.push({
      name: 'WebCodecs ImageDecoder',
      ok: true,
      value: types
        .map(
          (type, index) => `${type.slice(6)} ${answers[index] ? 'yes' : 'no'}`
        )
        .join(', '),
    });
  } else {
    has('WebCodecs ImageDecoder', false);
  }

  has(
    'WebCodecs VideoDecoder',
    typeof (window as unknown as { VideoDecoder?: unknown }).VideoDecoder ===
      'function'
  );

  await tryRow('IndexedDB', async () => {
    const name = `cs3dDebugProbe${Date.now()}`;
    const database = await withTimeout(
      new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(name, 1);
        request.onupgradeneeded = () =>
          request.result.createObjectStore('probe');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
        request.onblocked = () => reject(new Error('blocked'));
      }),
      4000,
      'IndexedDB'
    );

    try {
      const value = await new Promise((resolve, reject) => {
        const transaction = database.transaction('probe', 'readwrite');
        const store = transaction.objectStore('probe');
        store.put(new Uint16Array([1, 2, 3]), 'key');
        const read = store.get('key');
        read.onsuccess = () => resolve(read.result);
        transaction.onerror = () => reject(transaction.error);
      });

      if ((value as Uint16Array)?.[2] !== 3) {
        throw new Error('readback mismatch');
      }
    } finally {
      database.close();
      indexedDB.deleteDatabase(name);
    }

    return 'ok';
  });
  await tryRow('localStorage', async () => {
    const key = 'cs3dDebug:probe';
    localStorage.setItem(key, 'x');
    const back = localStorage.getItem(key);
    localStorage.removeItem(key);

    if (back !== 'x') {
      throw new Error('readback mismatch');
    }

    return 'ok';
  });

  let offscreenMain = 'no';

  try {
    if (typeof OffscreenCanvas === 'function') {
      const gl = new OffscreenCanvas(2, 2).getContext('webgl2');

      offscreenMain = gl ? '2D and WebGL2' : '2D only';
      gl?.getExtension('WEBGL_lose_context')?.loseContext();
    }
  } catch {
    offscreenMain = 'no';
  }

  rows.push({
    name: 'OffscreenCanvas (main thread)',
    ok: offscreenMain !== 'no',
    value: offscreenMain,
  });

  const entryTypes =
    (PerformanceObserver as unknown as { supportedEntryTypes?: string[] })
      .supportedEntryTypes ?? [];

  has('Long animation frames', entryTypes.includes('long-animation-frame'));
  has('Long tasks', entryTypes.includes('longtask'));
  has(
    'Page memory API',
    typeof (
      performance as unknown as { measureUserAgentSpecificMemory?: unknown }
    ).measureUserAgentSpecificMemory === 'function',
    // Chromium hides it on a page that is not isolated.
    window.crossOriginIsolated ? '' : ' (needs isolation)'
  );
  has('requestIdleCallback', typeof window.requestIdleCallback === 'function');
  has(
    'scheduler.yield',
    typeof (window as unknown as { scheduler?: { yield?: unknown } }).scheduler
      ?.yield === 'function'
  );
  has('Screen wake lock', !!nav().wakeLock);
  has('Web Share', typeof navigator.share === 'function');
  has('Clipboard write', typeof navigator.clipboard?.writeText === 'function');
  has(
    'Float16Array',
    typeof (globalThis as unknown as { Float16Array?: unknown })
      .Float16Array === 'function'
  );

  const failed = rows.filter(
    (row) =>
      row.ok === false &&
      /^(IndexedDB|localStorage|createImageBitmap)/.test(row.name)
  );

  return {
    status: failed.length ? 'warning' : 'passed',
    summary: `${rows.filter((row) => row.ok).length}/${rows.length} available`,
    rows,
    warnings: failed.map((row) => `${row.name} failed: ${row.value}.`),
  };
}

/** WebGPU: the adapter, its features and its limits. Nothing is drawn. */
export async function checkWebGpu(): Promise<CheckOutcome> {
  const gpu = nav().gpu;

  if (!gpu) {
    return {
      status: 'skipped',
      summary: 'not supported',
      rows: [{ name: 'WebGPU', ok: false, value: 'not supported' }],
    };
  }

  let adapter: GpuAdapter | null | undefined;

  try {
    adapter = (await withTimeout(
      gpu.requestAdapter(),
      5000,
      'requestAdapter'
    )) as unknown as GpuAdapter | null;
  } catch (error) {
    return {
      status: 'skipped',
      summary: `no adapter: ${errorText(error)}`,
      rows: [{ name: 'WebGPU adapter', ok: false, value: errorText(error) }],
    };
  }

  if (!adapter) {
    return {
      status: 'skipped',
      summary: 'no adapter',
      rows: [{ name: 'WebGPU adapter', ok: false, value: 'none' }],
    };
  }

  const info =
    adapter.info ?? (await settle(adapter.requestAdapterInfo?.(), 3000)) ?? {};
  const features = [...adapter.features].sort();
  const limits: Array<[string, number]> = [];

  for (const key in adapter.limits) {
    const value = adapter.limits[key];

    if (typeof value === 'number') {
      limits.push([key, value]);
    }
  }

  let device = 'not tried';

  try {
    const created = await withTimeout(
      adapter.requestDevice(),
      5000,
      'requestDevice'
    );
    created.destroy();
    device = 'created';
  } catch (error) {
    device = `failed: ${errorText(error)}`;
  }

  const fallback = adapter.isFallbackAdapter ?? info.isFallbackAdapter;
  const name =
    [info.vendor, info.architecture, info.device, info.description]
      .filter(Boolean)
      .join(' ') || 'unnamed adapter';
  const given = (value: unknown) =>
    value === undefined || value === '' ? 'not given' : String(value);
  // The limits that size what a viewer can hold, of all the adapter gives.
  const mainLimits = [
    'maxTextureDimension2D',
    'maxTextureDimension3D',
    'maxBufferSize',
    'maxStorageBufferBindingSize',
    'maxComputeWorkgroupStorageSize',
    'maxComputeInvocationsPerWorkgroup',
    'maxBindGroups',
  ];
  const rows: Row[] = [
    { name: 'WebGPU', ok: true, value: 'available' },
    { name: 'Vendor', value: given(info.vendor) },
    { name: 'Architecture', value: given(info.architecture) },
    { name: 'Adapter device', value: given(info.device) },
    { name: 'Description', value: given(info.description) },
    { name: 'Software adapter', value: yesNo(fallback) },
    {
      name: 'Subgroup sizes',
      value:
        info.subgroupMinSize !== undefined
          ? `${info.subgroupMinSize} to ${info.subgroupMaxSize}`
          : 'not given',
    },
    { name: 'Device', ok: device === 'created', value: device },
    {
      name: 'Canvas format',
      value: gpu.getPreferredCanvasFormat?.() ?? 'unknown',
    },
    {
      name: 'WGSL features',
      value: gpu.wgslLanguageFeatures
        ? [...gpu.wgslLanguageFeatures].sort().join(', ') || 'none'
        : 'unknown',
    },
    ...mainLimits.map((key) => ({
      name: key,
      value: given(adapter.limits[key]),
    })),
  ];
  const tables: Table[] = [
    {
      title: `WebGPU features (${features.length})`,
      header: ['Feature'],
      rows: features.map((feature) => [feature]),
      fold: true,
    },
    {
      title: `WebGPU limits (${limits.length})`,
      header: ['Limit', 'Value'],
      rows: limits.map(([key, value]) => [key, value]),
      fold: true,
    },
  ];

  return {
    status: 'passed',
    summary: `${name}; ${features.length} features; device ${device}`,
    rows,
    tables,
    facts: {
      adapter: name,
      vendor: info.vendor,
      architecture: info.architecture,
      device: info.device,
      description: info.description,
      fallback,
    },
  };
}
