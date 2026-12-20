/**
 * The checks of the device, the browser, JavaScript, WebAssembly and WebGPU.
 * Each reads what the browser gives without a permission prompt, and only
 * what explains how the page draws: no check reads the battery, the network,
 * the storage quota, the accessibility settings or anything the user would
 * have to answer.
 */
import {
  browserWords,
  hintsFor,
  isEmbeddedBrowser,
  modelCode,
  systemWords,
} from './browserFacts';
import { errorNameOf, logicalProcessorWords } from './shared/reportFormat';
import type { Brand } from './browserFacts';
import type { CheckOutcome, Row } from './types';
import {
  CheckError,
  errorText,
  firstMatch,
  matches,
  settle,
  withTimeout,
  yesNo,
} from './util';
import { WASM_FEATURES, hasWasmFeature } from './wasmFeatures';

type NavigatorExtras = Navigator & {
  deviceMemory?: number;
  userAgentData?: {
    brands?: Brand[];
    mobile?: boolean;
    platform?: string;
    getHighEntropyValues?: (
      hints: string[]
    ) => Promise<Record<string, unknown>>;
  };
  gpu?: {
    requestAdapter: (options?: unknown) => Promise<GpuAdapter | null>;
  };
};

type GpuAdapter = {
  requestDevice: () => Promise<{ destroy: () => void }>;
};

const nav = () => navigator as NavigatorExtras;

/**
 * The browser, the system and the device as the browser names them: the
 * browser and its major version, the system with a version only where it is
 * reliable, and a model code the browser reports. The user agent string is
 * read for these words and not kept.
 */
export async function checkBrowser(): Promise<CheckOutcome> {
  const navigatorExtras = nav();
  const data = navigatorExtras.userAgentData;
  const userAgent = navigator.userAgent;
  // Only the hints these words need: no build, brand list or architecture.
  const asked = hintsFor(data?.platform);
  const hints = asked.length
    ? await settle(data?.getHighEntropyValues?.(asked), 2000)
    : undefined;
  const browser = browserWords(userAgent, data?.brands);
  const system = systemWords(
    userAgent,
    data?.platform,
    hints?.platformVersion as string | undefined
  );
  const model = modelCode(userAgent, hints?.model as string | undefined);
  // A web view or an app's browser, where the browser says so; no app name.
  const embedded = isEmbeddedBrowser(userAgent, data?.brands);
  // Safari, and every browser on iOS, reports only 4 or 8.
  const processors = logicalProcessorWords(
    navigator.hardwareConcurrency,
    /^Safari /.test(browser) || system === 'iOS'
  );
  const heapLimit = (
    performance as Performance & { memory?: { jsHeapSizeLimit: number } }
  ).memory?.jsHeapSizeLimit;
  // Whole megabytes, as recorded and shown: the exact bytes say no more.
  const heapLimitMB = heapLimit ? Math.round(heapLimit / 1e6) : undefined;
  const rows: Row[] = [
    { name: 'Browser', value: browser },
    { name: 'System', value: system ?? 'unknown' },
    { name: 'Model reported by browser', value: model ?? 'not reported' },
    ...(embedded ? [{ name: 'Embedded browser', value: 'yes' }] : []),
    { name: 'Logical processors reported', value: processors },
    {
      name: 'Device memory',
      value: navigatorExtras.deviceMemory
        ? `${navigatorExtras.deviceMemory} GB (browser rounded)`
        : 'not reported',
    },
    {
      name: 'JS heap limit',
      value: heapLimitMB ? `${heapLimitMB} MB` : 'not reported',
    },
  ];

  return {
    status: 'passed',
    summary: [
      browser,
      model,
      `${processors} logical processors`,
      navigatorExtras.deviceMemory && `${navigatorExtras.deviceMemory} GB`,
    ]
      .filter(Boolean)
      .join(', '),
    rows,
    facts: {
      browser,
      system,
      model,
      embedded: embedded || undefined,
      logicalProcessors: processors,
      deviceMemoryGB: navigatorExtras.deviceMemory,
      heapLimitMB,
    },
  };
}

/** A copy of the pixel ratio for the report, to the nearest 0.25. */
export const roundedPixelRatio = (ratio: number) => Math.round(ratio * 4) / 4;

/**
 * Whether the screen shows a high dynamic range: `high` first, as a screen
 * that matches it matches `standard` too; `standard` alone is no; neither,
 * or a browser that knows neither query, is unknown.
 */
function dynamicRange(feature: string): 'yes' | 'no' | 'unknown' {
  if (matches(`(${feature}: high)`)) {
    return 'yes';
  }

  return matches(`(${feature}: standard)`) ? 'no' : 'unknown';
}

/**
 * The screen's pixel ratio and colours: what changes how a canvas is sized
 * and how its colours are drawn. Not its size, nor the ways to point at it.
 */
export async function checkScreen(): Promise<CheckOutcome> {
  const gamut = firstMatch('color-gamut', ['rec2020', 'p3', 'srgb']);
  const pixelRatio = roundedPixelRatio(devicePixelRatio);
  const hdr = dynamicRange('dynamic-range');
  const hdrVideo = dynamicRange('video-dynamic-range');
  // No mark: a screen without HDR is not a failure.
  const rows: Row[] = [
    { name: 'Pixel ratio', value: `${pixelRatio} (rounded to 0.25)` },
    { name: 'Color depth', value: `${screen.colorDepth} bits` },
    { name: 'Color gamut', value: gamut ?? 'unknown' },
    { name: 'HDR', value: hdr },
    { name: 'HDR video', value: hdrVideo },
  ];

  return {
    status: 'passed',
    summary: `pixel ratio ${pixelRatio}, ${gamut ?? 'unknown gamut'}`,
    rows,
    // On the page only: a ratio that zoom changes sizes neither the panel
    // nor the canvas, so the estimate is not a fact of the report.
    pageNote: `Estimated drawing size (screen CSS pixels × pixel ratio): ${Math.round(screen.width * devicePixelRatio)} × ${Math.round(screen.height * devicePixelRatio)}`,
    facts: {
      pixelRatio,
      gamut,
      hdr,
      hdrVideo,
      colorDepth: screen.colorDepth,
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
      opener: response.headers.get('cross-origin-opener-policy'),
      embedder: response.headers.get('cross-origin-embedder-policy'),
    };
  } catch (error) {
    return { error: errorText(error) };
  }
}

/** A header as the report words it: expected, missing, or another value. */
function headerWords(value: string | null, expected: RegExp): string {
  if (value === null) {
    return 'missing';
  }

  return expected.test(value) ? 'expected' : 'other';
}

/** Cross-origin isolation, shared memory, and a tab the browser discarded. */
export async function checkIsolationAndPage(): Promise<CheckOutcome> {
  let sharedMemory = false;

  try {
    sharedMemory =
      typeof SharedArrayBuffer === 'function' &&
      new SharedArrayBuffer(8).byteLength === 8;
  } catch {
    sharedMemory = false;
  }

  const documentExtras = document as Document & { wasDiscarded?: boolean };
  const headers = await isolationHeaders();
  const opener =
    'error' in headers
      ? `not read: ${headers.error}`
      : headerWords(headers.opener, /^same-origin$/);
  const embedder =
    'error' in headers
      ? `not read: ${headers.error}`
      : headerWords(headers.embedder, /^(require-corp|credentialless)$/);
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
    {
      name: 'Tab previously discarded',
      value: yesNo(documentExtras.wasDiscarded),
    },
    { name: 'Cross-Origin-Opener-Policy sent', value: opener },
    { name: 'Cross-Origin-Embedder-Policy sent', value: embedder },
  ];
  // Isolation needs both headers: name the one that is wrong.
  const cause =
    'error' in headers
      ? `the headers could not be read (${headers.error})`
      : opener !== 'expected'
        ? `the server sent Cross-Origin-Opener-Policy ${opener === 'missing' ? 'not at all' : 'with another value'}, not same-origin`
        : embedder !== 'expected'
          ? `the server sent Cross-Origin-Embedder-Policy ${embedder === 'missing' ? 'not at all' : 'with another value'}, not require-corp`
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

/**
 * The features of WebAssembly that the codecs and the volume reslicer use,
 * each validated, not assumed.
 */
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
      // The event's message can name the script's address: not kept.
      worker.onerror = () => reject(new CheckError('the worker did not start'));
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
    answer.twoDError = (error && error.name) || 'Error';
  }
  try {
    const gl = new OffscreenCanvas(4, 4).getContext('webgl2');
    if (gl) {
      gl.clearColor(0, 1, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      const pixel = new Uint8Array(4);
      gl.readPixels(1, 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      answer.webgl2 = Array.from(pixel);
      const lose = gl.getExtension('WEBGL_lose_context');
      if (lose) lose.loseContext();
    } else {
      answer.webgl2 = null;
    }
  } catch (error) {
    answer.webglError = (error && error.name) || 'Error';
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
      throw new CheckError('the worker answered wrong');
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
      throw new CheckError('the worker answered wrong');
    }

    return 'answered';
  });

  let offscreen: {
    twoD?: number[];
    webgl2?: number[] | null;
    twoDError?: string;
    webglError?: string;
  } = {};

  // The worker's answer is read as numbers and error names only.
  let workerFailed: string | undefined;

  try {
    offscreen = (await workerAnswer(OFFSCREEN_WORKER, 0)) as typeof offscreen;
  } catch (error) {
    workerFailed = errorText(error);
  }

  const rgba = (pixel: unknown[]) =>
    `rgba(${pixel.slice(0, 4).map(Number).join(', ')})`;

  rows.push(
    {
      name: 'Worker OffscreenCanvas 2D',
      ok: offscreen.twoD?.[0] === 255 && offscreen.twoD?.[1] === 0,
      value: Array.isArray(offscreen.twoD)
        ? `ok: ${rgba(offscreen.twoD)}`
        : (workerFailed ??
          (offscreen.twoDError
            ? errorNameOf(offscreen.twoDError)
            : 'not available')),
    },
    {
      name: 'Worker WebGL2',
      ok: offscreen.webgl2?.[1] === 255,
      value: Array.isArray(offscreen.webgl2)
        ? `ok: ${rgba(offscreen.webgl2)}`
        : (workerFailed ??
          (offscreen.webglError
            ? errorNameOf(offscreen.webglError)
            : 'no WebGL2 in worker')),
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
        throw new CheckError(`the worker wrote 7, the page read ${value}`);
      }

      return 'ok (worker wrote, page read)';
    });
  }

  await tryRow('BroadcastChannel', async () => {
    if (typeof BroadcastChannel === 'undefined') {
      throw new CheckError('missing');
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

      return answer === 'ping' ? 'delivered' : 'got another message';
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
      throw new CheckError('buffer did not transfer');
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
  };
}

/**
 * Browser APIs that the page and the library use, each tried: pictures,
 * deflate (DICOM's deflated syntax and the report's zip), storage and
 * canvases.
 */
export async function checkBrowserApis(): Promise<CheckOutcome> {
  const rows: Row[] = [];
  const tryRow = async (name: string, test: () => Promise<string>) => {
    try {
      rows.push({ name, ok: true, value: await test() });
    } catch (error) {
      rows.push({ name, ok: false, value: errorText(error) });
    }
  };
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
      throw new CheckError(`read rgba(${Array.from(pixel).join(', ')})`);
    }

    return 'ok';
  });

  for (const format of ['deflate', 'deflate-raw'] as const) {
    await tryRow(`CompressionStream ${format}`, async () => {
      if (typeof CompressionStream === 'undefined') {
        throw new CheckError('missing');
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
        throw new CheckError('round-trip mismatch');
      }

      return `${text.length} B -> ${compressed.byteLength} B -> ok`;
    });
  }

  await tryRow('IndexedDB', async () => {
    // A name of this probe alone: another tab's probe keeps its own.
    const name = `cs3dDebugProbe${Date.now()}${Math.random().toString(36).slice(2, 10)}`;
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
        throw new CheckError('readback mismatch');
      }
    } finally {
      database.close();
      indexedDB.deleteDatabase(name);
    }

    return 'ok';
  });
  await tryRow('localStorage', async () => {
    const key = `cs3dDebug:probe:${Date.now()}${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem(key, 'x');
    const back = localStorage.getItem(key);
    localStorage.removeItem(key);

    if (back !== 'x') {
      throw new CheckError('readback mismatch');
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

/**
 * WebGPU: whether the browser has it and makes a device. Nothing is drawn
 * with it, so neither the adapter's names nor its features and limits are
 * kept.
 */
export async function checkWebGpu(): Promise<CheckOutcome> {
  const gpu = nav().gpu;

  if (!gpu) {
    return {
      status: 'skipped',
      summary: 'not supported',
      rows: [{ name: 'WebGPU', ok: false, value: 'not supported' }],
      facts: { available: false },
    };
  }

  let adapter: GpuAdapter | null | undefined;

  try {
    adapter = await withTimeout(gpu.requestAdapter(), 5000, 'requestAdapter');
  } catch (error) {
    return {
      status: 'skipped',
      summary: `no adapter: ${errorText(error)}`,
      rows: [{ name: 'WebGPU adapter', ok: false, value: errorText(error) }],
      facts: { available: true, device: 'no adapter' },
    };
  }

  if (!adapter) {
    return {
      status: 'skipped',
      summary: 'no adapter',
      rows: [{ name: 'WebGPU adapter', ok: false, value: 'none' }],
      facts: { available: true, device: 'no adapter' },
    };
  }

  let device: string;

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

  return {
    status: 'passed',
    summary: `device ${device}`,
    rows: [
      { name: 'WebGPU', ok: true, value: 'available' },
      { name: 'Device', ok: device === 'created', value: device },
    ],
    facts: { available: true, device },
  };
}
