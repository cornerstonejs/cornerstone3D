import whenIdle from './whenIdle';
import type {
  EdgeSearchOptions,
  RenderingLimitsProbeResult,
  TextureFormatSupport,
} from './textureSupport';
import { probeEdgeSearch, probeRenderingLimits } from './textureSupport';
import { getCapabilityStorage } from './capabilityStorage';
import { coreLog } from './logger';
import uuidv4 from './uuidv4';
import fnv1aHash from './fnv1aHash';
import {
  addGpuMemoryFailure,
  addGpuMemorySuccess,
  emptyGpuMemoryHistory,
  validGpuMemoryHistory,
} from './gpuMemoryBuckets';
import type { GpuMemoryHistoryRecord } from './gpuMemoryBuckets';
import type {
  GpuMemoryCalibration,
  GpuMemoryFailure,
} from '../types/GpuMemory';
import {
  isWebGLBlocked,
  noteContextCreationRefused,
  noteWebGLContextCreated,
} from './webglAvailability';

const log = coreLog.getLogger('utilities', 'renderingCapabilities');

/**
 * Bump when the probes (or the meaning of any profile field) change so that
 * profiles cached by earlier versions are discarded.
 *
 * Version 2 probes 3D textures, and adds the edge and the memory records.
 * Version 3 kept a normal level and a ceiling for each memory record.
 * Version 4 records memory with no automatic policy, adds the GPU memory
 * limit that the user chose, and probes unsigned 16-bit textures.
 * Version 5 tests no edge above 2048, and assumes MAX_3D_TEXTURE_SIZE when
 * 2048 passes.
 */
export const RENDERING_CAPABILITIES_PROBE_VERSION = 5;

const CANVAS_COPY_PROBE_SIZE = 2;
const CANVAS_COPY_PROBE_COLOR = [64, 128, 192];
const CANVAS_COPY_PROBE_TOLERANCE = 2;

/**
 * Measures whether `drawImage` copies what WebGL drew on a canvas into a 2D
 * canvas: the WebGL canvas is cleared to a known colour and the copy must
 * hold that colour. Some graphics stacks draw correctly and hand an empty
 * picture to `drawImage`. A browser in which the check itself cannot run
 * counts as able to copy, because that is the path every browser takes today.
 */
function canCopyWebGLCanvas(
  canvas: HTMLCanvasElement,
  gl: WebGL2RenderingContext
): boolean {
  try {
    const [red, green, blue] = CANVAS_COPY_PROBE_COLOR;
    const target = document.createElement('canvas');

    canvas.width = CANVAS_COPY_PROBE_SIZE;
    canvas.height = CANVAS_COPY_PROBE_SIZE;
    target.width = CANVAS_COPY_PROBE_SIZE;
    target.height = CANVAS_COPY_PROBE_SIZE;

    const context = target.getContext('2d');

    if (!context) {
      return true;
    }

    gl.clearColor(red / 255, green / 255, blue / 255, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    context.drawImage(canvas, 0, 0);

    const pixel = context.getImageData(0, 0, 1, 1).data;

    return (
      pixel[3] === 255 &&
      CANVAS_COPY_PROBE_COLOR.every(
        (value, channel) =>
          Math.abs(pixel[channel] - value) <= CANVAS_COPY_PROBE_TOLERANCE
      )
    );
  } catch {
    return true;
  }
}

/** Releases a context of the probes. */
function releaseContext(gl: WebGL2RenderingContext): void {
  gl.getExtension('WEBGL_lose_context')?.loseContext();
}

/**
 * Measures `webglCanvasCopy` (`canCopyWebGLCanvas`) on a WebGL2 context of
 * its own, which it releases. A browser in which that context cannot be made
 * counts as able to copy, as a check that cannot run does.
 */
function measureWebGLCanvasCopy(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2');

    if (!gl) {
      return true;
    }

    const copies = canCopyWebGLCanvas(canvas, gl);

    releaseContext(gl);

    return copies;
  } catch {
    return true;
  }
}

const STORAGE_KEY = 'cornerstone3D.renderingCapabilities';
const PENDING_KEY_PREFIX = `${STORAGE_KEY}.pending.`;

/**
 * The renderer of the last page that had WebGL2. A page that starts with no
 * WebGL2, for example while the browser blocks it, writes the memory limit of
 * the user to the record of this renderer.
 */
const LAST_RENDERER_KEY = `${STORAGE_KEY}.lastRenderer`;

/** The key of the record of one renderer, so each GPU keeps its own record. */
function recordKey(renderer: string): string {
  return `${STORAGE_KEY}.${fnv1aHash(renderer)}`;
}

/**
 * The largest edge that a probe tests. When it passes, the edge of the device
 * is MAX_3D_TEXTURE_SIZE, with no test above it: 2048 separates the good
 * devices from the bad ones, and no device is known to fail above it.
 */
const SAFE_PROBE_EDGE = 2048;

/**
 * Reads `rendering.autoGpuSettings.maxTextureEdge`. `init` sets the reader,
 * because `init` imports this module.
 */
let readMaxTextureEdge: () => unknown = () => undefined;

export function setMaxTextureEdgeReader(reader: () => unknown): void {
  readMaxTextureEdge = reader;
}

/**
 * Reads whether CPU rendering is chosen (`rendering.planar.renderBackend`
 * is 'cpu'). The probes that only a WebGL draw needs then wait for their
 * first read instead of running in the first idle periods. `init` sets the
 * reader, because `init` imports this module.
 */
let readCpuRenderingChosen: () => boolean = () => false;

export function setCpuRenderingChosenReader(reader: () => boolean): void {
  readCpuRenderingChosen = reader;
}

/**
 * `maxTextureEdge` of `rendering.autoGpuSettings`, or `Infinity` when it is
 * missing or not a positive number. It caps the edge of `auto` and the edge
 * that a probe tests.
 */
export function getConfiguredMaxTextureEdge(): number {
  const edge = readMaxTextureEdge();

  if (edge === undefined) {
    return Number.POSITIVE_INFINITY;
  }

  if (typeof edge === 'number' && edge >= 1) {
    return Math.floor(edge);
  }

  log.warn(
    'rendering.autoGpuSettings.maxTextureEdge must be a positive number, so it is ignored'
  );

  return Number.POSITIVE_INFINITY;
}

/** The smallest GPU memory limit that the user or the configuration can state. */
export const GPU_MEMORY_MIN_BYTES = 128 * 1024 * 1024;

/** The failures of one edge before that edge bounds the edge search. */
const EDGE_FAILURES_TO_CONFIRM = 2;

/**
 * A pending record of another renderer stays this long, for a page of that
 * renderer to find it, for example after a laptop switches its GPU.
 */
const OTHER_RENDERER_PENDING_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * A pending record younger than this can belong to a tab that still runs its
 * allocation, so the startup scan leaves it for a later start. A live tab keeps
 * its record for up to 30 s with no render, and 5 s more to settle.
 */
const PENDING_STALE_MS = 60000;

const SOFTWARE_RASTERIZER_PATTERN =
  /swiftshader|llvmpipe|softpipe|software|microsoft basic render/i;

const MOBILE_RENDERER_PATTERN =
  /mali|adreno|powervr|apple gpu|immortalis|xclipse|vivante/i;

/** Safari reports this renderer on every Apple device, a Mac included. */
const APPLE_GPU_PATTERN = /apple gpu/i;

/**
 * True on a Mac with no touch screen. An iPad in desktop mode also reports a
 * Mac platform, but it has touch points.
 */
function isMacDesktop(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    /mac/i.test(navigator.platform ?? '') &&
    !(navigator.maxTouchPoints > 0)
  );
}

/**
 * The GPU capability profile detected through offscreen WebGL probes.
 *
 * This is the single source the rendering configuration consults instead of
 * scattered per-feature checks: backend selection reads `webgl`,
 * texture-format decisions read the {@link TextureFormatSupport} flags, and
 * `renderer`/`softwareRasterizer` let applications surface or log degraded
 * environments (e.g. SwiftShader after a driver denylist hit).
 *
 * Only WebGL2 is probed: vtk.js cannot render with WebGL1, so a WebGL1-only
 * browser reports `webgl: false` and uses CPU rendering.
 */
export interface RenderingCapabilities extends TextureFormatSupport {
  /** A WebGL2 context could be created. */
  webgl: boolean;
  /** MAX_TEXTURE_SIZE of the probed context, 0 when no context exists. */
  maxTextureSize: number;
  /** MAX_3D_TEXTURE_SIZE of the probed context, 0 when unknown. */
  max3DTextureSize: number;
  /** Unmasked renderer string when exposed by the browser, '' otherwise. */
  renderer: string;
  /** True when the renderer string identifies a software rasterizer. */
  softwareRasterizer: boolean;
  /**
   * True when the profile comes from the stored record because WebGL waits
   * (see `isWebGLBlocked`). `webgl` is true then, so the page keeps its GPU
   * path, and the profile is detected again when the wait ends.
   */
  webglBlocked?: boolean;
  /** Can the engine copy the GL canvas into a 2D canvas without a readback? */
  webglCanvasCopy: boolean;
}

/**
 * A value that worked, and how often it worked. `assumed` marks an edge that
 * no probe tested: MAX_3D_TEXTURE_SIZE after a pass at 2048.
 */
export type RenderingCapabilitySuccess = {
  value: number;
  successes: number;
  assumed?: boolean;
};

/** The smallest value that failed, and how often a failure occurred. */
export type RenderingCapabilityFailure = { value: number; failures: number };

/**
 * The record of one memory category. The values are GPU bytes of the page.
 *
 * - `largest`: the largest total that worked, and how often it worked.
 * - `failed`: the smallest total that failed, and how often a failure
 *   occurred.
 *
 * The record only records. Nothing raises or lowers the memory limit from it;
 * the user or the application sets the limit (see `setGpuMemoryLimit`).
 */
export type RenderingCapabilityMemory = {
  largest?: RenderingCapabilitySuccess;
  failed?: RenderingCapabilityFailure;
};

/**
 * The GPU memory limit that the user chose, in GPU bytes of the page. A `hard`
 * limit is used as it is; a plain one is the user's choice until another
 * choice or a reset.
 */
export type GpuMemoryUserLimit = { bytes: number; hard: boolean };

/**
 * A stored value: the texture edge, the texture bytes of the page when a
 * context was lost, or the texture bytes of the page when the tab stopped.
 */
export type RenderingCapabilityCategory = 'edge' | 'textureBytes' | 'gpuBytes';

/**
 * The record of one renderer, in the store of the rendering capabilities.
 *
 * `textureBytes` and `gpuBytes` both count the GPU bytes of the page (see
 * `gpuMemoryLedger`), because a page cannot read the GPU memory of the browser.
 * They differ in the failure: `textureBytes` records a WebGL context loss, and
 * `gpuBytes` records a tab or GPU process that stopped.
 */
export interface StoredRenderingCapabilities {
  probeVersion: number;
  renderer: string;
  /** The data types, or `undefined` until the probe runs. */
  formats?: TextureFormatSupport;
  max3DTextureSize?: number;
  /** The time of the last full probe, in milliseconds. */
  probeMs?: number;
  edge: {
    reliable?: RenderingCapabilitySuccess;
    failed?: RenderingCapabilityFailure;
    /**
     * The edge at which the last search started. A search below a configured
     * `maxTextureEdge` tests no larger edge, so a larger cap later searches
     * again. `undefined` counts as a search from 2048.
     */
    searchedFrom?: number;
  };
  textureBytes: RenderingCapabilityMemory;
  gpuBytes: RenderingCapabilityMemory;
  /**
   * The memory limit that the user chose, as an earlier version stored it.
   * The limit now has its own key (see `getStoredGpuMemoryLimit`), and a
   * record that still holds it is read until the user sets or resets it.
   */
  memoryLimit?: GpuMemoryUserLimit;
  /**
   * How often each size of the page worked and failed, and the largest page
   * total and texture that worked (see `gpuMemoryBuckets`). `undefined` until
   * the first large allocation settles or fails.
   */
  history?: GpuMemoryHistoryRecord;
  /**
   * The ids of the last crash records that the record holds (see
   * `recoverPendingAllocations`), so a start confirms its own crash, and a
   * record that a refused removal leaves counts once.
   */
  recoveredPending?: string[];
}

/** How many ids of recovered crash records the record keeps. */
const RECOVERED_PENDING_KEPT = 20;

/** The class of a renderer, which sets the conservative start of `auto`. */
export type RendererClass = 'none' | 'software' | 'mobile' | 'desktop';

interface WebGLContextInfo {
  max3DTextureSize?: number;
  webgl: boolean;
  maxTextureSize: number;
  renderer: string;
  /** True when WebGL waits, so no context was created. */
  blocked?: boolean;
}

/** True when a page of this site found a WebGL renderer before. */
function hadWebGL(): boolean {
  try {
    return Boolean(getCapabilityStorage().getItem(LAST_RENDERER_KEY));
  } catch {
    return false;
  }
}

/**
 * The context information while WebGL waits: the renderer of the last page,
 * from the store, and WebGL taken as available, because a wait follows a
 * failure of a page that had WebGL.
 */
function blockedContextInfo(): WebGLContextInfo {
  let renderer = '';

  try {
    renderer = getCapabilityStorage().getItem(LAST_RENDERER_KEY) ?? '';
  } catch {
    renderer = '';
  }

  return { webgl: true, maxTextureSize: 0, renderer, blocked: true };
}

const CATEGORIES: RenderingCapabilityCategory[] = [
  'edge',
  'textureBytes',
  'gpuBytes',
];

const NO_GPU_FORMATS: TextureFormatSupport = {
  norm16: false,
  norm16Linear: false,
  unorm16: false,
  unorm16Linear: false,
  float: false,
  floatLinear: false,
  halfFloat: false,
  halfFloatLinear: false,
};

let cachedCapabilities: RenderingCapabilities | null = null;
/**
 * The record of the renderer of this page. It exists whenever WebGL2 exists,
 * also when the probe could not run, and it is stored once it holds a value.
 */
let record: StoredRenderingCapabilities | null = null;
/** True after this page ran the edge search in the context of a viewport. */
let edgeSearchTried = false;
/**
 * The viewport contexts in which the probe of the edge search could not run,
 * so a later context tries it, and not each frame of the same one.
 */
let edgeSearchFailedContexts = new WeakSet<WebGL2RenderingContext>();
/** True after a retest of the edge, until the next edge search. */
let edgeRetest = false;
/** True after the startup probe ran in this page, so an edge that failed once is not tested twice. */
let unconfirmedEdgeTested = false;
/** The time of the last probe context, from `performance.now()`. */
let lastProbeAt = Number.NEGATIVE_INFINITY;

/** Created on first use, so an import needs no `crypto`. */
let tabId: string | undefined;

/** The key of the id of this tab in `sessionStorage`. */
const TAB_ID_KEY = 'cornerstone3D.tabId';

/**
 * The id of this page load. A pending record states it (see `getTabId`).
 * Created on first use, so an import needs no `crypto`.
 */
let pageId: string | undefined;

/** The channel on which a page answers whether it still runs. */
const PAGES_CHANNEL = 'cornerstone3D.pages';

/**
 * Give an earlier page time to finish a synchronous texture upload before
 * it handles the message. Only a young pending record for the same tab needs
 * this check. Normal initialization and rendering continue during the wait.
 */
const ALIVE_WAIT_MS = 2000;

/**
 * The id of this page load, created with the channel on which the page
 * answers whether it runs. A start of the same tab id that found a pending
 * record of this page asks there: a tab that the browser duplicated shares
 * the id of this tab, and must not count a live allocation of this page as a
 * crash. Only a page that states its id in a record needs to answer.
 */
function getPageId(): string {
  if (pageId) {
    return pageId;
  }

  pageId = uuidv4();

  if (typeof BroadcastChannel !== 'undefined') {
    try {
      const responder = new BroadcastChannel(PAGES_CHANNEL);
      const id = pageId;

      responder.onmessage = (event: MessageEvent) => {
        if (event.data?.type === 'alive?' && event.data.pageId === id) {
          responder.postMessage({ type: 'alive', pageId: id });
        }
      };
      /**
       * Node has `BroadcastChannel` too, and an open channel keeps its
       * process running: a script that uses this package would never exit.
       */
      (responder as BroadcastChannel & { unref?: () => void }).unref?.();
    } catch {
      /** A page with no channel answers nothing, and a start records at once. */
    }
  }

  return pageId;
}

/** A crash record that a start found, and what it holds. */
type PendingRecord = {
  renderer?: string;
  probeVersion?: number;
  totalBytes?: number;
  at?: number;
  page?: string;
};

/** What a start does with the crash records that it found. */
type RecoveryResult = {
  recorded: string[];
  dropped: string[];
  crashes: { id: string; totalBytes: number }[];
  /** Young records of an earlier page of this tab, to ask first. */
  suspected: { key: string; pending: PendingRecord }[];
};

/**
 * Receive each crash that the start of this page found, after the detection
 * ends. See `addRecoveredCrashListener`.
 */
const recoveredCrashListeners = new Set<(totalBytes: number) => void>();

/**
 * Run after each detection that found WebGL, once the detection ends. See
 * `addDetectionListener`.
 */
const detectionListeners = new Set<() => void>();

/**
 * The id of this tab. It stays in `sessionStorage` across the loads of the
 * tab, so a page that loads after the tab stopped (for example after iOS
 * stopped its WebContent process) finds the pending record that the earlier
 * page of the tab left. Without `sessionStorage`, each load has its own id.
 *
 * A tab that the browser duplicates copies its `sessionStorage`, so its pages
 * share the id with the first tab. A duplicate that loads while the first tab
 * waits on a large allocation records that allocation as a crash.
 */
function getTabId(): string {
  if (tabId) {
    return tabId;
  }

  try {
    tabId = window.sessionStorage.getItem(TAB_ID_KEY) ?? undefined;

    if (!tabId) {
      tabId = uuidv4();
      window.sessionStorage.setItem(TAB_ID_KEY, tabId);
    }
  } catch {
    tabId = uuidv4();
  }

  return tabId;
}

function getWebGLContextInfo(): WebGLContextInfo {
  const info: WebGLContextInfo = {
    webgl: false,
    maxTextureSize: 0,
    renderer: '',
  };

  if (typeof document === 'undefined') {
    return info;
  }

  /** A new context during a wait could extend the block of the browser. */
  if (isWebGLBlocked()) {
    return blockedContextInfo();
  }

  try {
    const canvas = document.createElement('canvas');
    let statusMessage = '';

    canvas.addEventListener('webglcontextcreationerror', (event) => {
      statusMessage = (event as WebGLContextEvent).statusMessage ?? '';
    });

    const gl = canvas.getContext('webgl2');

    if (!gl) {
      /** Chromium refuses a context while it blocks WebGL for the site. */
      noteContextCreationRefused(statusMessage, hadWebGL());

      return isWebGLBlocked() ? blockedContextInfo() : info;
    }

    info.webgl = true;
    info.max3DTextureSize =
      Number(gl.getParameter(gl.MAX_3D_TEXTURE_SIZE)) || 0;
    noteWebGLContextCreated();
    info.maxTextureSize = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) || 0;

    /**
     * Modern browsers expose the unmasked renderer through RENDERER directly;
     * older ones require the WEBGL_debug_renderer_info extension.
     */
    const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = debugInfo
      ? gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL)
      : gl.getParameter(gl.RENDERER);

    info.renderer = typeof renderer === 'string' ? renderer : '';

    const loseContext = gl.getExtension('WEBGL_lose_context');
    if (loseContext) {
      loseContext.loseContext();
    }
  } catch {
    /** A throwing context factory is equivalent to "no GPU". */
  }

  return info;
}

function emptyRecord(renderer: string): StoredRenderingCapabilities {
  return {
    probeVersion: RENDERING_CAPABILITIES_PROBE_VERSION,
    renderer,
    edge: {},
    textureBytes: {},
    gpuBytes: {},
  };
}

function isObject(value: unknown): value is object {
  return typeof value === 'object' && value !== null;
}

/** The number, or `undefined` when it is not a finite number. */
function finite(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : undefined;
}

/**
 * The object with each named field as a finite number, or `undefined` when one
 * of them is not.
 */
function numbers<T>(value: unknown, fields: (keyof T)[]): T | undefined {
  if (!isObject(value)) {
    return undefined;
  }

  const result = {} as T;

  for (const field of fields) {
    const number = finite(value[field as string]);

    if (number === undefined) {
      return undefined;
    }

    result[field] = number as T[keyof T];
  }

  return result;
}

/** Puts `value` at `key`, or removes the key when the value is missing. */
function setOrDelete<T extends object>(
  target: T,
  key: keyof T,
  value: unknown
): void {
  if (value === undefined) {
    delete target[key];
  } else {
    target[key] = value as T[keyof T];
  }
}

/** A memory record with every invalid value removed. */
function validMemory(value: unknown): RenderingCapabilityMemory {
  const memory: RenderingCapabilityMemory = {};

  if (!isObject(value)) {
    return memory;
  }

  const entry = value as RenderingCapabilityMemory;

  setOrDelete(
    memory,
    'largest',
    numbers<RenderingCapabilitySuccess>(entry.largest, ['value', 'successes'])
  );
  setOrDelete(
    memory,
    'failed',
    numbers<RenderingCapabilityFailure>(entry.failed, ['value', 'failures'])
  );

  return memory;
}

/**
 * The memory limit of the user, or `undefined` when it is not valid or below
 * `GPU_MEMORY_MIN_BYTES`.
 */
function validMemoryLimit(value: unknown): GpuMemoryUserLimit | undefined {
  if (!isObject(value)) {
    return undefined;
  }

  const bytes = finite((value as GpuMemoryUserLimit).bytes);

  return bytes >= GPU_MEMORY_MIN_BYTES
    ? { bytes, hard: (value as GpuMemoryUserLimit).hard === true }
    : undefined;
}

/**
 * Reads the record of one renderer. A record of another renderer or of
 * another probe version is no record. A stored value that is not a finite
 * number, or that has the wrong shape, counts as missing.
 */
function readRecord(renderer: string): StoredRenderingCapabilities | null {
  try {
    const raw = getCapabilityStorage().getItem(recordKey(renderer));

    if (!raw) {
      return null;
    }

    const parsed = JSON.parse(raw) as StoredRenderingCapabilities;

    if (
      parsed?.probeVersion !== RENDERING_CAPABILITIES_PROBE_VERSION ||
      parsed?.renderer !== renderer
    ) {
      return null;
    }

    const stored = emptyRecord(renderer);
    const edge = isObject(parsed.edge) ? parsed.edge : {};
    const reliable = numbers<RenderingCapabilitySuccess>(edge.reliable, [
      'value',
      'successes',
    ]);

    if (reliable && edge.reliable.assumed === true) {
      reliable.assumed = true;
    }

    setOrDelete(stored.edge, 'reliable', reliable);
    setOrDelete(
      stored.edge,
      'failed',
      numbers<RenderingCapabilityFailure>(edge.failed, ['value', 'failures'])
    );
    setOrDelete(stored.edge, 'searchedFrom', finite(edge.searchedFrom));
    stored.textureBytes = validMemory(parsed.textureBytes);
    stored.gpuBytes = validMemory(parsed.gpuBytes);
    setOrDelete(stored, 'memoryLimit', validMemoryLimit(parsed.memoryLimit));
    setOrDelete(stored, 'history', validGpuMemoryHistory(parsed.history));
    setOrDelete(
      stored,
      'recoveredPending',
      Array.isArray(parsed.recoveredPending)
        ? parsed.recoveredPending
            .filter((id) => typeof id === 'string')
            .slice(-RECOVERED_PENDING_KEPT)
        : undefined
    );
    setOrDelete(stored, 'max3DTextureSize', finite(parsed.max3DTextureSize));
    setOrDelete(stored, 'probeMs', finite(parsed.probeMs));

    /**
     * Formats count as probed only when every flag is a boolean, so an
     * incomplete record probes again instead of reporting no support.
     */
    if (
      isObject(parsed.formats) &&
      Object.keys(NO_GPU_FORMATS).every(
        (name) => typeof parsed.formats[name] === 'boolean'
      )
    ) {
      stored.formats = { ...NO_GPU_FORMATS };

      for (const name of Object.keys(NO_GPU_FORMATS)) {
        stored.formats[name] = parsed.formats[name] === true;
      }
    }

    return stored;
  } catch {
    return null;
  }
}

function holdsData(target: StoredRenderingCapabilities): boolean {
  return Boolean(
    target.formats ||
      target.memoryLimit ||
      target.history ||
      CATEGORIES.some((category) => Object.keys(target[category]).length > 0)
  );
}

/** Stores the record, or removes it when it holds nothing. */
function writeRecord(target: StoredRenderingCapabilities): void {
  const key = recordKey(target.renderer);

  if (holdsData(target)) {
    getCapabilityStorage().setItem(key, JSON.stringify(target));
  } else {
    getCapabilityStorage().removeItem(key);
  }
}

/**
 * Applies one change to the record. The change applies to a fresh read of the
 * store, so a change that another tab stored in the meantime stays.
 */
function updateRecord(
  change: (target: StoredRenderingCapabilities) => void
): void {
  if (!record) {
    return;
  }

  try {
    const target = readRecord(record.renderer) ?? record;

    change(target);
    record = target;
    writeRecord(target);
  } catch (error) {
    /** A render must not stop because the record cannot change. */
    log.warn('the record of the rendering capabilities did not change', error);
  }
}

/**
 * Applies one change to the record of this page, or, in a page with no
 * WebGL2, to the record of the last renderer that a page had (see
 * `LAST_RENDERER_KEY`). The second case leaves the record of this page empty,
 * so no probe runs from it.
 *
 * @returns true when the change was stored
 */
function updateRecordOfLastRenderer(
  change: (target: StoredRenderingCapabilities) => void
): boolean {
  getRenderingCapabilities();

  if (record) {
    updateRecord(change);

    return true;
  }

  try {
    const renderer = getCapabilityStorage().getItem(LAST_RENDERER_KEY);

    if (!renderer) {
      return false;
    }

    const target = readRecord(renderer) ?? emptyRecord(renderer);

    change(target);
    writeRecord(target);

    return true;
  } catch (error) {
    log.warn('the record of the last renderer did not change', error);

    return false;
  }
}

/**
 * Adds one success to the record.
 *
 * For the edge, a value above the reliable value replaces it, with one
 * success. A value at or below it adds one to the count, so `successes` counts
 * the successes since the reliable value last rose. A success at or above a
 * failed edge removes that failure, because the failure did not repeat.
 *
 * For memory, a total above `largest` replaces it, with one success, and a
 * total at or below it adds one to its count. A memory success removes no
 * failure: the record keeps both, and nothing changes the limit from them.
 */
function addSuccess(
  target: StoredRenderingCapabilities,
  category: RenderingCapabilityCategory,
  value: number
): void {
  if (category !== 'edge') {
    const entry = target[category];

    if (!entry.largest || value > entry.largest.value) {
      entry.largest = { value, successes: 1 };
    } else {
      entry.largest.successes++;
    }

    return;
  }

  const entry = target.edge;

  if (!entry.reliable || value > entry.reliable.value) {
    entry.reliable = { value, successes: 1 };
  } else {
    entry.reliable.successes++;
  }

  if (entry.failed && value >= entry.failed.value) {
    delete entry.failed;
  }
}

/**
 * Adds one failure to the record.
 *
 * The failed value is the smallest value that failed, and `failures` counts
 * every failure.
 *
 * For the edge, a failed edge at or below the reliable edge contradicts that
 * edge, so the reliable edge is removed, which makes the edge search run
 * again (see `isEdgeSearchPending`).
 */
function addFailure(
  target: StoredRenderingCapabilities,
  category: RenderingCapabilityCategory,
  value: number
): void {
  const entry = target[category];

  entry.failed = {
    value: entry.failed ? Math.min(entry.failed.value, value) : value,
    failures: (entry.failed?.failures ?? 0) + 1,
  };

  if (category !== 'edge') {
    return;
  }

  const edge = target.edge;

  if (edge.reliable && edge.reliable.value >= value) {
    delete edge.reliable;
  }
}

/**
 * Where an edge search starts: the configured maximum edge, capped at
 * `SAFE_PROBE_EDGE`, and below a failed edge of the record. The probe caps it
 * at MAX_3D_TEXTURE_SIZE. A stored reliable edge does not count, because a
 * search replaces it. With no stored formats, the startup probe chooses the
 * texel type from its own test of the formats.
 */
function edgeSearchOptions(
  target: StoredRenderingCapabilities | null,
  { ownContext = false }: { ownContext?: boolean } = {}
): EdgeSearchOptions {
  /** Only a probe in its own context retests an edge that failed once. */
  const bounded = !ownContext || isEdgeFailureConfirmed(target);

  return {
    startEdge: searchStartEdge(),
    belowEdge: bounded ? target?.edge.failed?.value : undefined,
    /** No float type uploads: the search tests nothing (see `searchEdge`). */
    format: target?.formats
      ? target.formats.float
        ? 'float'
        : target.formats.halfFloat
          ? 'halfFloat'
          : null
      : undefined,
  };
}

/**
 * Stores the result of an edge search. It replaces the reliable edge, so a
 * search after a retest can lower it. A pass at `SAFE_PROBE_EDGE` on a device
 * with a larger MAX_3D_TEXTURE_SIZE stores MAX_3D_TEXTURE_SIZE as an assumed
 * edge. The configured maximum edge applies when the edge is read, so it is
 * not stored.
 */
function applyEdgeSearch(
  target: StoredRenderingCapabilities,
  probed: Omit<RenderingLimitsProbeResult, 'formats'>,
  searchedFrom: number
): void {
  const { reliableEdge, failedEdge, max3DTextureSize } = probed;
  const edge = target.edge;

  target.max3DTextureSize = max3DTextureSize;
  edge.searchedFrom = searchedFrom;

  if (!reliableEdge) {
    delete edge.reliable;
  } else if (
    reliableEdge === SAFE_PROBE_EDGE &&
    max3DTextureSize > SAFE_PROBE_EDGE
  ) {
    edge.reliable = { value: max3DTextureSize, successes: 1, assumed: true };
  } else {
    edge.reliable = { value: reliableEdge, successes: 1 };
  }

  if (failedEdge) {
    edge.failed = {
      value: failedEdge,
      failures: (edge.failed?.failures ?? 0) + 1,
    };
  } else if (edge.failed && reliableEdge >= edge.failed.value) {
    /**
     * A search that started below a failed edge did not test it, so the
     * failure stays until a search passes at that edge, or a retest of the
     * edge clears it.
     */
    delete edge.failed;
  }
}

/**
 * True when the failed edge of the record failed at least
 * `EDGE_FAILURES_TO_CONFIRM` times. One failure can be transient (a busy GPU,
 * a reset of the GPU process), so the next start tests that edge once more in
 * the probe's own context. A search in a viewport context stays below every
 * failed edge, so it cannot lose the context of the viewport.
 */
function isEdgeFailureConfirmed(
  target: StoredRenderingCapabilities | null
): boolean {
  return (target?.edge.failed?.failures ?? 0) >= EDGE_FAILURES_TO_CONFIRM;
}

/** The edge at which a search starts now (see `edgeSearchOptions`). */
function searchStartEdge(): number {
  return Math.min(getConfiguredMaxTextureEdge(), SAFE_PROBE_EDGE);
}

/**
 * True when a crash record counts in this record: the same renderer, the
 * current probe version, and a size.
 */
function isCountableCrash(
  target: StoredRenderingCapabilities,
  pending: PendingRecord | null
): boolean {
  return (
    pending?.renderer === target.renderer &&
    pending?.probeVersion === RENDERING_CAPABILITIES_PROBE_VERSION &&
    pending.totalBytes > 0
  );
}

/**
 * True while the store holds the crash record of this id: the key of the id
 * holds a record of the same time. A record that does not parse counts as
 * held, so it goes.
 */
function holdsCrashRecord(id: string): boolean {
  const at = id.slice(id.lastIndexOf('@') + 1);
  const key = id.slice(0, id.lastIndexOf('@'));

  try {
    const stored = getCapabilityStorage().getItem(key);

    return stored !== null && String(JSON.parse(stored)?.at) === at;
  } catch {
    return true;
  }
}

/**
 * Counts one crash record in the record, once: the key of a tab repeats, so
 * the key and the time name the record.
 *
 * The record keeps the ids of 20 crash records. An id goes only once its
 * record went, so a record whose removal failed is not counted again; while
 * 20 records stay, a new one waits for a later start.
 */
function countCrash(
  target: StoredRenderingCapabilities,
  key: string,
  pending: PendingRecord,
  handled: RecoveryResult
): void {
  const id = `${key}@${pending.at}`;

  if (!target.recoveredPending?.includes(id)) {
    const kept = (target.recoveredPending ?? []).filter(holdsCrashRecord);

    if (kept.length >= RECOVERED_PENDING_KEPT) {
      return;
    }

    addFailure(target, 'gpuBytes', pending.totalBytes);
    addGpuMemoryFailure(
      (target.history ??= emptyGpuMemoryHistory()),
      pending.totalBytes
    );
    target.recoveredPending = [...kept, id];
    handled.crashes.push({ id, totalBytes: pending.totalBytes });
    log.warn(
      `a previous page stopped during a texture allocation of ${pending.totalBytes} bytes, so it is recorded as a crash`
    );
  }

  handled.recorded.push(id);
}

/**
 * Removes the crash records that the store holds, and tells the listener of
 * the crashes among them. A crash record goes once the store holds its id,
 * so a refused write, or a write of another tab in between, leaves it for a
 * later start. The listener runs after the detection, so it can read the
 * limit and the record, which would start the detection again from inside
 * it.
 */
function finishRecovery(handled: RecoveryResult): void {
  if (!handled.recorded.length || !record) {
    return;
  }

  const storage = getCapabilityStorage();
  const confirmed = readRecord(record.renderer)?.recoveredPending ?? [];

  handled.recorded
    .filter((id) => confirmed.includes(id))
    .forEach((id) => {
      /**
       * The key of a tab repeats: while the earlier page was asked, this
       * page can have written its own record under it, which stays.
       */
      if (holdsCrashRecord(id)) {
        storage.removeItem(id.slice(0, id.lastIndexOf('@')));
      }
    });

  const crashes = handled.crashes.filter(({ id }) => confirmed.includes(id));

  if (recoveredCrashListeners.size && crashes.length) {
    setTimeout(() =>
      crashes.forEach(({ totalBytes }) =>
        recoveredCrashListeners.forEach((listener) => listener(totalBytes))
      )
    );
  }
}

/** True when the page of this id answers on the channel within the wait. */
function isPageAlive(askedPageId: string | undefined): Promise<boolean> {
  return new Promise((resolve) => {
    let channel: BroadcastChannel;

    try {
      channel = new BroadcastChannel(PAGES_CHANNEL);
    } catch {
      resolve(false);

      return;
    }

    const timer = setTimeout(() => {
      channel.close();
      resolve(false);
    }, ALIVE_WAIT_MS);

    channel.onmessage = (event: MessageEvent) => {
      if (event.data?.type === 'alive' && event.data.pageId === askedPageId) {
        clearTimeout(timer);
        channel.close();
        resolve(true);
      }
    };
    channel.postMessage({ type: 'alive?', pageId: askedPageId });
  });
}

/**
 * Asks the earlier page of each young record of this tab whether it runs,
 * and counts the record as a crash when it does not answer.
 */
async function recordSuspectedCrashes(
  suspected: RecoveryResult['suspected']
): Promise<void> {
  for (const { key, pending } of suspected) {
    if (await isPageAlive(pending.page)) {
      continue;
    }

    const handled: RecoveryResult = {
      recorded: [],
      dropped: [],
      crashes: [],
      suspected: [],
    };

    /** The record can have changed during the wait, so it is checked again. */
    updateRecord((target) => {
      if (isCountableCrash(target, pending)) {
        countCrash(target, key, pending, handled);
      }
    });
    finishRecovery(handled);
  }
}

/**
 * Finds the pending records that a stopped tab left, and records each one as a
 * crash at its size. See {@link beginPendingAllocation}.
 *
 * @param handled - receives what to remove: `recorded` holds the ids of the
 * crash records (the key and the time), removed once the store holds the id,
 * so a page that stops before that, or a store that refuses the write, finds
 * them again; `dropped` holds keys to remove in any case. `crashes`
 * receives the id and the page total of each crash that this start counted,
 * and `suspected` the young records of an earlier page of this tab, to ask
 * that page first.
 *
 * The pending record of this tab is live while this page wrote it. An earlier
 * page of this tab removes its record on `pagehide`, so a record of an earlier
 * page means that page stopped, whatever its age, unless that page answers (a
 * tab that the browser duplicated). Such a young record can belong to a page
 * that still runs in a duplicated tab, so that page is asked first (see
 * `recordSuspectedCrashes`); only a record that this start would count is
 * asked about.
 */
function recoverPendingAllocations(
  target: StoredRenderingCapabilities,
  handled: RecoveryResult
): void {
  const storage = getCapabilityStorage();
  const now = Date.now();
  const ownKey = PENDING_KEY_PREFIX + getTabId();

  for (const key of storage.keys(PENDING_KEY_PREFIX)) {
    try {
      const pending = JSON.parse(storage.getItem(key) ?? 'null');

      /** A record of an earlier page of this tab (see above). */
      const fromEarlierPageOfThisTab =
        key === ownKey && pending?.page !== getPageId();

      if (key === ownKey && !fromEarlierPageOfThisTab) {
        continue;
      }

      const age = now - (pending?.at ?? 0);

      if (age < PENDING_STALE_MS && !fromEarlierPageOfThisTab) {
        continue;
      }

      /** A young one may be a live duplicated tab: ask it (see above). */
      if (
        fromEarlierPageOfThisTab &&
        age < PENDING_STALE_MS &&
        typeof BroadcastChannel !== 'undefined' &&
        isCountableCrash(target, pending)
      ) {
        handled.suspected.push({ key, pending });

        continue;
      }

      /** A page of the other renderer records it; an old one is dropped. */
      if (
        pending?.renderer !== target.renderer &&
        age < OTHER_RENDERER_PENDING_MS
      ) {
        continue;
      }

      if (isCountableCrash(target, pending)) {
        countCrash(target, key, pending, handled);

        continue;
      }
    } catch {
      /** A record that does not parse is removed too. */
    }

    handled.dropped.push(key);
  }
}

function noteProbe(): void {
  lastProbeAt = performance.now();
}

/**
 * Runs the capability detection: one cheap context to gather renderer string,
 * WebGL2 availability and MAX_TEXTURE_SIZE, then the combined probe of the
 * texel data types and the texture edge.
 *
 * Probe results are stored keyed by renderer string and probe version, so
 * repeat page loads on the same GPU skip the probe contexts entirely. Pass
 * `useCache: false` to force a fresh probe run (also refreshes the stored
 * record; the memory records and the memory limit stay).
 *
 * The probe time is measured with `performance.now()` and logged at the debug
 * level.
 */
export function detectRenderingCapabilities({
  useCache = true,
}: { useCache?: boolean } = {}): RenderingCapabilities {
  const contextInfo = getWebGLContextInfo();

  if (contextInfo.blocked) {
    const { renderer } = contextInfo;

    record = renderer ? (readRecord(renderer) ?? emptyRecord(renderer)) : null;

    return {
      webgl: true,
      maxTextureSize: 0,
      renderer,
      ...(record?.formats ?? NO_GPU_FORMATS),
      max3DTextureSize: record?.max3DTextureSize ?? 0,
      softwareRasterizer: SOFTWARE_RASTERIZER_PATTERN.test(renderer),
      webglBlocked: true,
      webglCanvasCopy: false,
    };
  }

  if (!contextInfo.webgl) {
    record = null;

    return {
      ...contextInfo,
      ...NO_GPU_FORMATS,
      max3DTextureSize: 0,
      softwareRasterizer: false,
      webglCanvasCopy: false,
    };
  }

  const storage = getCapabilityStorage();

  /** The single record of version 1, which held the formats only. */
  storage.removeItem(STORAGE_KEY);
  storage.setItem(LAST_RENDERER_KEY, contextInfo.renderer);

  record =
    readRecord(contextInfo.renderer) ?? emptyRecord(contextInfo.renderer);
  let formats = useCache ? record.formats : undefined;

  /** An edge that failed once is tested again, once a page, in the probe's own context. */
  const retestFailedEdge =
    !unconfirmedEdgeTested &&
    Boolean(record.edge.failed) &&
    !isEdgeFailureConfirmed(record);

  const needsProbe = !formats || retestFailedEdge;
  let measured = !needsProbe;
  const readFormats = (): TextureFormatSupport => {
    if (measured) {
      return formats;
    }
    // A detached profile must never update a different renderer's record. A
    // wait for WebGL allows no probe: the next read after it measures.
    if (
      !record ||
      record.renderer !== contextInfo.renderer ||
      isWebGLBlocked()
    ) {
      return formats ?? NO_GPU_FORMATS;
    }
    measured = true;
    unconfirmedEdgeTested = true;
    const start = performance.now();
    const probed = probeRenderingLimits(
      edgeSearchOptions(record, { ownContext: true })
    );
    const probeMs = performance.now() - start;

    noteProbe();
    log.debug(
      `the probe of the rendering capabilities took ${probeMs.toFixed(1)} ms`
    );

    /**
     * A null result means that the probe could not run. Nothing is stored,
     * and the edge search runs later in the context of a viewport (see
     * `runPendingEdgeSearch`).
     */
    if (probed) {
      updateRecord((target) => {
        target.formats = probed.formats;
        target.probeMs = Math.round(probeMs * 10) / 10;
        applyEdgeSearch(target, probed, searchStartEdge());
      });
      edgeRetest = false;
    } else if (isWebGLBlocked()) {
      // The browser refused the context of the probe, which started a wait.
      measured = false;
      return formats ?? NO_GPU_FORMATS;
    }

    formats = probed?.formats ?? formats ?? { ...NO_GPU_FORMATS };
    return formats;
  };
  if (!useCache || retestFailedEdge) {
    readFormats();
  }

  const handled: RecoveryResult = {
    recorded: [],
    dropped: [],
    crashes: [],
    suspected: [],
  };

  updateRecord((target) => recoverPendingAllocations(target, handled));
  handled.dropped.forEach((key) => storage.removeItem(key));

  finishRecovery(handled);

  if (handled.suspected.length) {
    void recordSuspectedCrashes(handled.suspected);
  }

  if (detectionListeners.size) {
    setTimeout(() => detectionListeners.forEach((listener) => listener()));
  }

  let copies: boolean | undefined;
  return {
    ...contextInfo,
    get norm16() {
      return readFormats().norm16;
    },
    get norm16Linear() {
      return readFormats().norm16Linear;
    },
    get unorm16() {
      return readFormats().unorm16;
    },
    get unorm16Linear() {
      return readFormats().unorm16Linear;
    },
    get float() {
      return readFormats().float;
    },
    get floatLinear() {
      return readFormats().floatLinear;
    },
    get halfFloat() {
      return readFormats().halfFloat;
    },
    get halfFloatLinear() {
      return readFormats().halfFloatLinear;
    },
    get webglCanvasCopy() {
      return (copies ??= measureWebGLCanvasCopy());
    },
    get max3DTextureSize() {
      if (!contextInfo.max3DTextureSize) {
        readFormats();
      }
      return (
        contextInfo.max3DTextureSize ||
        (record?.renderer === contextInfo.renderer
          ? record.max3DTextureSize
          : 0) ||
        0
      );
    },
    softwareRasterizer: SOFTWARE_RASTERIZER_PATTERN.test(contextInfo.renderer),
  };
}

/**
 * Returns the memoized capability profile, detecting it on first access.
 * This is the accessor the rest of the library (backend resolution, texture
 * format selection) reads.
 */
export function getRenderingCapabilities(): RenderingCapabilities {
  /**
   * A profile that came from the stored record during a wait is detected
   * again once WebGL is available, so the probe and the crash records run.
   */
  if (cachedCapabilities?.webglBlocked && !isWebGLBlocked()) {
    cachedCapabilities = null;
  }

  if (!cachedCapabilities) {
    const profile = detectRenderingCapabilities();
    cachedCapabilities = profile;
    if (profile.webgl && !profile.webglBlocked) {
      // Each opens a WebGL context of its own, which CPU rendering does not
      // need: with the CPU chosen, the first WebGL draw reads them.
      const warmsUp = () =>
        cachedCapabilities === profile && !readCpuRenderingChosen();

      whenIdle(() => warmsUp() && profile.norm16);
      whenIdle(() => warmsUp() && profile.webglCanvasCopy);
    }
  }

  return cachedCapabilities;
}

/**
 * The class of the renderer of this page.
 *
 * `none` has no WebGL2, `software` is a software rasterizer, `mobile` is a GPU
 * of a phone or a tablet (Mali, Adreno, PowerVR, Apple GPU and others), and
 * `desktop` is any other GPU. Safari reports "Apple GPU" on a Mac too, so an
 * "Apple GPU" on a Mac with no touch screen is `desktop`.
 */
export function getRendererClass(): RendererClass {
  const capabilities = getRenderingCapabilities();

  if (!capabilities.webgl) {
    return 'none';
  }

  if (capabilities.softwareRasterizer) {
    return 'software';
  }

  const { renderer } = capabilities;

  return MOBILE_RENDERER_PATTERN.test(renderer) &&
    !(APPLE_GPU_PATTERN.test(renderer) && isMacDesktop())
    ? 'mobile'
    : 'desktop';
}

/**
 * The stored record of the renderer of this page, with the success and failure
 * counts of each value. An application reads it to show the limits, or to
 * decide to offer a retest.
 *
 * @returns a copy of the record, or `null` when the page has no WebGL2
 */
export function getStoredRenderingCapabilities(): StoredRenderingCapabilities | null {
  const current = peekStoredRenderingCapabilities();

  return current ? JSON.parse(JSON.stringify(current)) : null;
}

/**
 * The record itself, with no copy, for the readers of this package. A caller
 * must not change it.
 */
export function peekStoredRenderingCapabilities(): Readonly<StoredRenderingCapabilities> | null {
  // A consumer of the edge limits needs the texture probe now.
  void getRenderingCapabilities().norm16;

  return record;
}

/**
 * The largest edge that a probe passed and that no later failure
 * contradicts, or `undefined` when there is none.
 */
export function getReliableEdge(): number | undefined {
  const { reliable, failed } = record?.edge ?? {};

  if (!reliable || (failed && reliable.value >= failed.value)) {
    return undefined;
  }

  return reliable.value;
}

/**
 * True when the edge search must run again: the startup probe could not test
 * the edge, an application asked for a retest of the edge, or the last search
 * started below the `maxTextureEdge` that applies now. It reads only the
 * state of this page, so a render can ask it each time.
 */
export function isEdgeSearchPending(): boolean {
  return (
    Boolean(record) &&
    !edgeSearchTried &&
    (edgeRetest ||
      getReliableEdge() === undefined ||
      /** A search under a smaller cap tested no edge of the current cap. */
      (record.edge.searchedFrom ?? SAFE_PROBE_EDGE) < searchStartEdge())
  );
}

/**
 * Runs a pending edge search (see {@link isEdgeSearchPending}) once in this
 * page, in the context of a viewport, so the search adds no WebGL context.
 * The search is synchronous, and its result stays in the record.
 *
 * @param gl - the context of the viewport that renders
 * @returns true when the edge of the record changed
 */
export function runEdgeSearchInContext(gl: WebGL2RenderingContext): boolean {
  if (!isEdgeSearchPending() || edgeSearchFailedContexts.has(gl)) {
    return false;
  }

  const retest = edgeRetest;

  edgeSearchTried = true;
  edgeRetest = false;

  const before = getReliableEdge();
  const start = performance.now();
  const probed = probeEdgeSearch(gl, edgeSearchOptions(record));

  log.debug(
    `the edge search in a viewport context took ${(performance.now() - start).toFixed(1)} ms and found ${probed?.reliableEdge}`
  );

  if (probed) {
    updateRecord((target) =>
      applyEdgeSearch(target, probed, searchStartEdge())
    );
  } else {
    /** The probe did not run, so the search stays pending for another context. */
    edgeSearchFailedContexts.add(gl);
    edgeSearchTried = false;
    edgeRetest = retest;
  }

  return getReliableEdge() !== before;
}

/**
 * Adds a success to one value of the stored record. The allocation tracker
 * calls this; an application does not need to.
 */
export function recordRenderingCapabilitySuccess(
  category: RenderingCapabilityCategory,
  value: number
): void {
  getRenderingCapabilities();

  if (value > 0) {
    updateRecord((target) => addSuccess(target, category, value));
  }
}

/**
 * Adds a failure to one value of the stored record. See `addFailure` for what
 * a failure at or below the reliable value does.
 */
export function recordRenderingCapabilityFailure(
  category: RenderingCapabilityCategory,
  value: number
): void {
  getRenderingCapabilities();

  if (value > 0) {
    updateRecord((target) => addFailure(target, category, value));
  }
}

/**
 * Adds a large allocation that worked or failed to the history of the record
 * (see `gpuMemoryBuckets`). The allocation tracker calls this; an application
 * does not need to.
 *
 * @param outcome.succeeded - true for an allocation that settled, false for a
 * context loss during it
 * @param outcome.totalBytes - the GPU bytes of the page with the allocation
 * @param outcome.textureBytes - the bytes of the texture, for a success
 */
export function recordGpuMemoryOutcome({
  succeeded,
  totalBytes,
  textureBytes,
}: {
  succeeded: boolean;
  totalBytes: number;
  textureBytes?: number;
}): void {
  getRenderingCapabilities();

  if (!(totalBytes > 0)) {
    return;
  }

  updateRecord((target) => {
    const history = (target.history ??= emptyGpuMemoryHistory());

    if (succeeded) {
      addGpuMemorySuccess(history, totalBytes, textureBytes);
    } else {
      addGpuMemoryFailure(history, totalBytes);
    }
  });
}

/**
 * Adds a function that receives each crash that the start of a page found: a
 * pending record that a stopped page left. It runs once the record holds the
 * crash, after the detection. The failure events add one when their module
 * loads; an application listens to `GPU_MEMORY_FAILURE` instead.
 *
 * @param listener - receives the GPU bytes of the page at the crash
 */
export function addRecoveredCrashListener(
  listener: (totalBytes: number) => void
): void {
  recoveredCrashListeners.add(listener);
}

/**
 * Adds a function that runs after each detection that found WebGL, once the
 * detection ends, for work that reads the record at the start of a page. The
 * calibration run adds one when its module loads.
 */
export function addDetectionListener(listener: () => void): void {
  detectionListeners.add(listener);
}

/**
 * The id of this tab, kept across its loads, and the id of this page load.
 * A record that a page leaves in the store states them, so the next page of
 * the same tab knows that the earlier page stopped.
 */
export function getPageIdentity(): { tabId: string; pageId: string } {
  return { tabId: getTabId(), pageId: getPageId() };
}

/**
 * Stores the result of a calibration run in the history of the record. The
 * calibration run calls this.
 */
export function storeGpuMemoryCalibration(result: GpuMemoryCalibration): void {
  getRenderingCapabilities();
  updateRecord((target) => {
    (target.history ??= emptyGpuMemoryHistory()).calibration = { ...result };
  });
}

/**
 * Stores the last GPU memory failure in the history of the record, for a
 * memory dialog and the suggestion. The failure events call this.
 */
export function storeLastGpuMemoryFailure(failure: GpuMemoryFailure): void {
  getRenderingCapabilities();
  updateRecord((target) => {
    (target.history ??= emptyGpuMemoryHistory()).lastFailure = { ...failure };
  });
}

/**
 * The key of the memory limit that the user chose for a renderer. The limit
 * has its own key, apart from the record, so a write of the record by another
 * tab, which merges its counts into an earlier read, never brings back an
 * earlier limit. The key holds `null` after a reset.
 */
function limitKey(renderer: string): string {
  return `${recordKey(renderer)}.limit`;
}

/** The renderer of this page, or the last renderer in a page with no WebGL2. */
function currentRenderer(): string | null {
  getRenderingCapabilities();

  return record?.renderer ?? getCapabilityStorage().getItem(LAST_RENDERER_KEY);
}

/**
 * The memory limit of a renderer as the store holds it now: its own key, or,
 * while that key does not exist, the limit in a record from before it had
 * its own key.
 */
function readLimit(renderer: string): GpuMemoryUserLimit | undefined {
  try {
    const raw = getCapabilityStorage().getItem(limitKey(renderer));

    if (raw !== null) {
      return validMemoryLimit(JSON.parse(raw));
    }
  } catch {
    return undefined;
  }

  return readRecord(renderer)?.memoryLimit;
}

/**
 * The memory limit that the user chose, for the renderer of this page, or of
 * the last renderer when this page has no WebGL2.
 *
 * @returns a copy, or `undefined` when the user chose none
 */
export function getStoredGpuMemoryLimit(): GpuMemoryUserLimit | undefined {
  const renderer = currentRenderer();
  const limit = renderer ? readLimit(renderer) : undefined;

  return limit ? { ...limit } : undefined;
}

/**
 * Stores the memory limit that the user chose, or removes it with
 * `undefined`. It works while WebGL2 is unavailable, through the last
 * renderer, so the limit that the user picks after a failure is the one that
 * the next load uses. `gpuSettingsPresets` validates the value.
 *
 * @returns true when the store holds the change
 */
export function storeGpuMemoryLimit(
  limit: GpuMemoryUserLimit | undefined
): boolean {
  const renderer = currentRenderer();

  if (!renderer) {
    return false;
  }

  try {
    getCapabilityStorage().setItem(
      limitKey(renderer),
      JSON.stringify(limit ? { bytes: limit.bytes, hard: limit.hard } : null)
    );
  } catch {
    return false;
  }

  /** The limit of an earlier version, in the record, is not read any more. */
  if (readRecord(renderer)?.memoryLimit) {
    updateRecordOfLastRenderer((target) => delete target.memoryLimit);
  }

  /** A store that refused the write, for example a full quota, keeps the old value. */
  const stored = readLimit(renderer);

  return limit
    ? stored?.bytes === limit.bytes && stored?.hard === limit.hard
    : stored === undefined;
}

/**
 * Clears the memory records, the history and the memory limit of the user.
 * The edge and the formats stay.
 *
 * @returns true when the store holds the change
 */
export function clearGpuMemoryRecords(): boolean {
  const cleared = updateRecordOfLastRenderer((target) => {
    target.textureBytes = {};
    target.gpuBytes = {};
    delete target.history;
    delete target.memoryLimit;
  });

  if (!cleared || !storeGpuMemoryLimit(undefined)) {
    return false;
  }

  /** A store that refused the write keeps the old records. */
  const renderer = currentRenderer();
  const stored = renderer ? readRecord(renderer) : null;

  return (
    !stored ||
    (Object.keys(stored.textureBytes).length === 0 &&
      Object.keys(stored.gpuBytes).length === 0 &&
      !stored.history)
  );
}

/** The time of the last probe context of this page, from `performance.now()`. */
export function getLastProbeTime(): number {
  return lastProbeAt;
}

/**
 * Writes the pending record of this tab before a large allocation. A pending
 * record that a later start finds means that the page stopped during that
 * allocation, which is a crash.
 */
export function beginPendingAllocation(totalBytes: number): void {
  getRenderingCapabilities();

  if (!record) {
    return;
  }

  getCapabilityStorage().setItem(
    PENDING_KEY_PREFIX + getTabId(),
    JSON.stringify({
      renderer: record.renderer,
      probeVersion: RENDERING_CAPABILITIES_PROBE_VERSION,
      totalBytes,
      at: Date.now(),
      page: getPageId(),
    })
  );
}

/** Removes the pending record of this tab. */
export function clearPendingAllocation(): void {
  if (tabId) {
    getCapabilityStorage().removeItem(PENDING_KEY_PREFIX + tabId);
  }
}

/** What {@link retestRenderingCapabilities} clears. All by default. */
export type RetestRenderingCapabilitiesOptions = {
  edge?: boolean;
  textureBytes?: boolean;
  gpuBytes?: boolean;
  formats?: boolean;
};

/**
 * Clears the failures of the selected categories. A retest is the one way to
 * try a failed edge again, and the application decides when to offer it.
 *
 * - `edge`: the next render runs the edge search again, in the context of a
 *   viewport, from the start edge (see `edgeSearchOptions`), and its result
 *   replaces the reliable edge. The reliable edge applies until then.
 * - `textureBytes`, `gpuBytes`: the recorded failures go. The memory limit
 *   does not change, because the record never sets it.
 * - `formats`: the next detection probes the data types again. Decisions that
 *   `init()` already took from the formats (for example `useCPURendering` or
 *   the use of norm16) do not change until the next load.
 *
 * Cornerstone3D shows no prompt.
 *
 * @param options - the categories to clear; none stated clears all
 */
export function retestRenderingCapabilities(
  options: RetestRenderingCapabilitiesOptions = {}
): void {
  getRenderingCapabilities();

  const all = !Object.values(options).some(Boolean);

  updateRecord((target) => {
    if (all || options.edge) {
      delete target.edge.failed;
    }

    for (const category of ['textureBytes', 'gpuBytes'] as const) {
      if (all || options[category]) {
        delete target[category].failed;
      }
    }

    if (all || options.formats) {
      delete target.formats;
    }
  });

  if (all || options.edge) {
    edgeSearchTried = false;
    edgeSearchFailedContexts = new WeakSet();
    edgeRetest = true;
  }

  if (all || options.formats) {
    cachedCapabilities = null;
  }
}

/**
 * Drops the in-memory profile (and optionally the stored record) so the
 * next {@link getRenderingCapabilities} call re-detects. `clearStorage`
 * removes the record of every renderer, every pending record and the memory
 * limit of the user, so the next load probes from the start.
 */
export function resetRenderingCapabilities({
  clearStorage = false,
}: { clearStorage?: boolean } = {}): void {
  cachedCapabilities = null;
  record = null;
  edgeSearchTried = false;
  edgeSearchFailedContexts = new WeakSet();
  edgeRetest = false;
  unconfirmedEdgeTested = false;

  if (clearStorage) {
    const storage = getCapabilityStorage();

    /** The record of each renderer, every pending record and the last renderer. */
    for (const key of storage.keys(STORAGE_KEY)) {
      storage.removeItem(key);
    }
  }
}
