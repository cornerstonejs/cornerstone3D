import eventTarget from '../eventTarget';
import Events from '../enums/Events';
import { coreLog } from './logger';
import {
  beginPendingAllocation,
  clearPendingAllocation,
  getLastProbeTime,
  recordGpuMemoryOutcome,
  recordRenderingCapabilityFailure,
  recordRenderingCapabilitySuccess,
} from './renderingCapabilities';
import { getGpuMemoryLimit, gpuSettingsForRender } from './gpuSettingsPresets';
import { getWebGLWaitEndCount, WEBGL_BLOCK_MS } from './webglAvailability';
import renderingEngineCache from '../RenderingEngine/renderingEngineCache';
import isChromium from './isChromium';
import { hasOutOfMemoryError } from './webglScratch';
/**
 * These two imports also load the modules that register the recovery of a
 * crash and of a stopped calibration with the detection.
 */
import { reportGpuMemoryFailure } from './gpuMemoryFailures';
import { isGpuMemoryCalibrationActive } from './gpuMemoryCalibration';

const log = coreLog.getLogger('utilities', 'gpuAllocationTracker');

/** An allocation of at least this size is a large allocation. */
export const LARGE_ALLOCATION_BYTES = 64 * 1024 * 1024;

/** A context loss this long after a large allocation is caused by it. */
const LOSS_WINDOW_MS = 5000;

/**
 * The time after the first render that follows a large allocation at which
 * the allocation counts as a success. It equals `LOSS_WINDOW_MS`, so one
 * allocation records a success or a loss, never both.
 */
const SETTLE_MS = LOSS_WINDOW_MS;

/**
 * A large allocation with no render in this time is abandoned: its pending
 * record is removed, and nothing is recorded.
 */
const RENDER_TIMEOUT_MS = 30000;

/**
 * A context loss this long after a probe context can come from that probe: a
 * new context near the context limit of the browser drops the oldest one.
 */
const PROBE_LOSS_WINDOW_MS = 1000;

/**
 * A large allocation. `probeAt` is the time of the last probe context when the
 * allocation happened, so a later probe shows as a different time.
 */
type LargeAllocation = {
  totalBytes: number;
  /** The bytes of the texture, for the largest texture of the history. */
  textureBytes: number;
  at: number;
  probeAt: number;
  /**
   * The texture or mapper that allocated, so only a draw that samples it
   * settles the allocation. `undefined` lets any draw settle it.
   */
  owner?: unknown;
};

type PendingAllocation = LargeAllocation & {
  rendered: boolean;
  timer: ReturnType<typeof setTimeout>;
  /** The context of the draw that started the settle. */
  gl?: WebGL2RenderingContext;
};

let pending: PendingAllocation | null = null;
let lastLargeAllocation: LargeAllocation | null = null;
let listening = false;

function isHidden(): boolean {
  return (
    typeof document !== 'undefined' && document.visibilityState === 'hidden'
  );
}

function listen(): void {
  if (listening) {
    return;
  }

  listening = true;
  eventTarget.addEventListener(Events.WEBGL_CONTEXT_LOST, onContextLost);

  if (typeof window !== 'undefined') {
    /** A normal close fires `pagehide`, and a crash does not. */
    window.addEventListener('pagehide', abandonPendingAllocation);
  }

  if (typeof document !== 'undefined') {
    /** A hidden page does not render, and a browser can reclaim its GPU. */
    document.addEventListener('visibilitychange', () => {
      if (isHidden()) {
        abandonPendingAllocation();
        lastLargeAllocation = null;
      }
    });
  }
}

/** Removes the pending record, and records nothing. */
function abandonPendingAllocation(): void {
  if (!pending) {
    return;
  }

  clearTimeout(pending.timer);
  pending = null;
  clearPendingAllocation();
}

function settle(): void {
  if (!pending) {
    return;
  }

  /**
   * A context that is lost when the settle time comes has a loss event
   * queued: a main thread busy for the whole settle time runs the timer and
   * the event in one turn, and the timer can come first. The allocation stays
   * pending, so the loss event reports it as a failure. When no event comes,
   * the allocation is abandoned, and nothing is recorded.
   */
  if (pending.gl?.isContextLost?.()) {
    pending.timer = setTimeout(abandonPendingAllocation, RENDER_TIMEOUT_MS);

    return;
  }

  const { totalBytes, textureBytes } = pending;

  pending = null;
  clearPendingAllocation();
  recordRenderingCapabilitySuccess('textureBytes', totalBytes);
  recordRenderingCapabilitySuccess('gpuBytes', totalBytes);
  recordGpuMemoryOutcome({ succeeded: true, totalBytes, textureBytes });
}

/**
 * Attributes a context loss to a large allocation.
 *
 * A loss counts when it arrives while a large allocation waits for its render,
 * or within `LOSS_WINDOW_MS` of a large allocation. A loss does not count when
 * the page is hidden (the browser can reclaim the GPU of a hidden page).
 *
 * A loss within `PROBE_LOSS_WINDOW_MS` of a probe context that ran after the
 * allocation does not count either, because that probe can drop a viewport
 * context at the context limit of the browser. The allocation then keeps its
 * pending record. The edge probe that runs just before an allocation does not
 * exempt a loss of that allocation.
 */
function onContextLost(event?: Event): void {
  /** A calibration run fails on purpose, and can take the viewer with it. */
  if (isGpuMemoryCalibrationActive()) {
    abandonPendingAllocation();
    lastLargeAllocation = null;
    log.debug('a WebGL context was lost during a calibration run');

    return;
  }

  const allocation =
    pending ??
    (lastLargeAllocation && Date.now() - lastLargeAllocation.at < LOSS_WINDOW_MS
      ? lastLargeAllocation
      : undefined);
  const lastProbeAt = getLastProbeTime();

  if (
    allocation &&
    lastProbeAt !== allocation.probeAt &&
    performance.now() - lastProbeAt < PROBE_LOSS_WINDOW_MS
  ) {
    log.debug(
      'a WebGL context was lost just after a probe that followed the allocation, so no limit changes'
    );

    return;
  }

  abandonPendingAllocation();

  /**
   * One allocation counts once: another context that loses its context in
   * the same window does not report it again. The pending record and the
   * last large allocation describe the same allocation.
   */
  if (allocation) {
    lastLargeAllocation = null;
  }

  const totalBytes = allocation?.totalBytes;

  if (!totalBytes || isHidden()) {
    log.debug(
      'a WebGL context was lost, but not in a large allocation of a visible page, so no limit changes'
    );

    return;
  }

  recordRenderingCapabilityFailure('textureBytes', totalBytes);
  recordGpuMemoryOutcome({ succeeded: false, totalBytes });
  log.warn(
    `a WebGL context was lost after a texture allocation, with ${totalBytes} texture bytes in use; the total is recorded as lost`
  );

  const { renderingEngineId, contextIndex } =
    (event as CustomEvent)?.detail ?? {};

  reportGpuMemoryFailure({
    kind: 'contextLost',
    failedBytes: totalBytes,
    textureBytes: allocation?.textureBytes,
    renderingEngineId,
    contextIndex,
  });
}

/**
 * Checks a large allocation for `OUT_OF_MEMORY`, just after the allocation,
 * in a browser that reports a GPU out of memory through `getError()` and
 * keeps the context (Firefox, Safari). Chromium loses the context instead,
 * which `onContextLost` handles.
 *
 * The allocation is the pending one of this owner, or, with `sizes`, an
 * allocation that wrote no pending record, for example a texture that moved
 * to another context and uploads the same shape again. A small allocation, a
 * hidden page and GPU settings that do not apply are not checked.
 *
 * An out of memory removes the pending record, counts the page total as a
 * failure in the history, and reports the failure. The caller releases the
 * texture and skips its draw.
 *
 * The check reads every error that waits, because an earlier error can hide
 * `OUT_OF_MEMORY` behind it.
 *
 * @param gl - the context of the allocation
 * @param owner - the texture that allocated
 * @param sizes - the bytes of the texture and of the page with it, for an
 * allocation with no pending record
 * @returns true when the GPU ran out of memory
 */
export function checkTextureOutOfMemory(
  gl: WebGL2RenderingContext | undefined,
  owner: unknown,
  sizes?: { textureBytes: number; totalBytes: number }
): boolean {
  if (!gl || isChromium()) {
    return false;
  }

  const allocation =
    pending?.owner === owner
      ? pending
      : sizes &&
          sizes.textureBytes >= LARGE_ALLOCATION_BYTES &&
          !isHidden() &&
          gpuSettingsForRender()
        ? sizes
        : undefined;

  if (!allocation) {
    return false;
  }

  if (!hasOutOfMemoryError(gl)) {
    return false;
  }

  const { totalBytes, textureBytes } = allocation;

  if (allocation === pending) {
    abandonPendingAllocation();
  }

  lastLargeAllocation = null;
  recordGpuMemoryOutcome({ succeeded: false, totalBytes });
  reportGpuMemoryFailure({
    kind: 'outOfMemory',
    failedBytes: totalBytes,
    textureBytes,
  });

  return true;
}

/**
 * The time after a first out of memory at which a texture of the same shape
 * tries again. It equals the window of the cooldown, so the retry and the
 * failure before it never start a wait together.
 */
export const OUT_OF_MEMORY_RETRY_MS = WEBGL_BLOCK_MS;

/** The time to a retry doubles at most this often: 64 minutes. */
const OUT_OF_MEMORY_MAX_DOUBLINGS = 5;

/** A texture shape that ran out of GPU memory, and what held then. */
export type OutOfMemoryRefusal = {
  shape: string;
  at: number;
  /** The time from `at` to the retry. */
  retryMs: number;
  /** How many retries of this shape failed before this refusal. */
  retries: number;
  limitBytes?: number;
  waitEnds: number;
};

const retryTimers = new Set<ReturnType<typeof setTimeout>>();

/** Renders every rendering engine, so a refused texture tries again. */
function renderAllEngines(): void {
  renderingEngineCache.getAll().forEach((engine) => {
    if (!engine.hasBeenDestroyed) {
      engine.render();
    }
  });
}

/**
 * Refuses a texture shape after its allocation ran out of GPU memory, so a
 * render does not allocate and report the same failure again. The shape may
 * try again after a change of the memory limit, at the end of a wait for
 * WebGL, or at its retry time, when the engines render. The retry time is
 * `OUT_OF_MEMORY_RETRY_MS` and doubles after each retry of the same shape that
 * fails again, up to 64 minutes, so a texture that never fits does not fail
 * and report every 2 minutes.
 *
 * @param shape - the dimensions, components and type of the texture
 * @param previous - the last refusal of the same texture, if any
 * @returns the refusal, for {@link isRefusedAfterOutOfMemory}
 */
export function refuseAfterOutOfMemory(
  shape: string,
  previous?: OutOfMemoryRefusal
): OutOfMemoryRefusal {
  const retries = previous?.shape === shape ? previous.retries + 1 : 0;
  const retryMs =
    OUT_OF_MEMORY_RETRY_MS *
    2 ** Math.min(retries, OUT_OF_MEMORY_MAX_DOUBLINGS);
  const timer = setTimeout(() => {
    retryTimers.delete(timer);
    renderAllEngines();
  }, retryMs);

  retryTimers.add(timer);

  return {
    shape,
    at: Date.now(),
    retryMs,
    retries,
    limitBytes: getGpuMemoryLimit()?.bytes,
    waitEnds: getWebGLWaitEndCount(),
  };
}

/**
 * True while a refusal of {@link refuseAfterOutOfMemory} still holds for
 * `shape`: the same shape, the same memory limit, no wait that ended since,
 * and the retry time not reached.
 */
export function isRefusedAfterOutOfMemory(
  refusal: OutOfMemoryRefusal | undefined,
  shape: string
): boolean {
  return (
    refusal?.shape === shape &&
    Date.now() - refusal.at < refusal.retryMs &&
    refusal.limitBytes === getGpuMemoryLimit()?.bytes &&
    refusal.waitEnds === getWebGLWaitEndCount()
  );
}

/** Stops the timers of the retries after an out of memory, for tests. */
export function resetOutOfMemoryRetry(): void {
  retryTimers.forEach((timer) => clearTimeout(timer));
  retryTimers.clear();
}

/**
 * Notes the allocation of one texture, just before the allocation.
 *
 * A large allocation of a visible page writes a pending record, so a crash
 * during the allocation or its first render is found at the next start. The
 * first render after the allocation (see {@link noteTextureRendered}) settles
 * it: the pending record is removed, and the total counts as a success. A
 * context loss before that, or shortly after, records the total as lost (see
 * `onContextLost`). A hidden page writes no pending record, because its
 * timers and its renders can wait for minutes.
 *
 * Nothing is recorded when no GPU settings apply: with final downsampling
 * off, on a software renderer and on CPU rendering, as on a version with no
 * GPU settings.
 *
 * @param textureBytes - the bytes of this texture
 * @param totalBytes - the texture bytes of the page, this texture included
 * @param owner - the texture or mapper that allocates; see
 * {@link noteTextureRendered}
 */
export function noteTextureAllocation({
  textureBytes,
  totalBytes,
  owner,
}: {
  textureBytes: number;
  totalBytes: number;
  owner?: unknown;
}): void {
  listen();

  /**
   * A new upload of an owner replaces its earlier one, whose storage goes, so
   * the earlier allocation is forgotten first, even when this upload is too
   * small to note: its draw must not settle the earlier size.
   */
  if (owner !== undefined) {
    cancelTextureAllocation(owner);
  }

  if (
    textureBytes < LARGE_ALLOCATION_BYTES ||
    isHidden() ||
    !gpuSettingsForRender()
  ) {
    return;
  }

  /**
   * A new upload of the same owner replaces the earlier one, whose storage
   * goes, so only its own sizes count: an earlier, larger upload that never
   * drew is not credited when this one draws. The total of another owner's
   * allocation is already part of `totalBytes`, through the ledger, while
   * that allocation lives.
   */
  if (pending) {
    clearTimeout(pending.timer);
  }

  lastLargeAllocation = {
    totalBytes,
    textureBytes,
    at: Date.now(),
    probeAt: getLastProbeTime(),
    owner,
  };
  pending = {
    ...lastLargeAllocation,
    rendered: false,
    timer: setTimeout(abandonPendingAllocation, RENDER_TIMEOUT_MS),
  };
  beginPendingAllocation(totalBytes);
}

/**
 * Cancels the noted allocation of this owner, for an upload that vtk.js
 * refused before it created any storage. Nothing is recorded for it, and the
 * allocation of another owner stays pending.
 *
 * @param owner - the texture or mapper that noted the allocation
 */
export function cancelTextureAllocation(owner: unknown): void {
  if (lastLargeAllocation?.owner === owner) {
    lastLargeAllocation = null;
  }

  if (pending?.owner === owner) {
    abandonPendingAllocation();
  }
}

/**
 * Notes the end of a draw of a volume mapper. The first draw after a large
 * allocation that samples its texture settles that allocation after
 * `SETTLE_MS`. A draw of another mapper does not, because the texture of the
 * allocation can still wait on its storage fence.
 *
 * @param gl - the context of the draw
 * @param textures - the textures that the draw sampled
 */
export function noteTextureRendered(
  gl?: WebGL2RenderingContext,
  textures?: readonly unknown[]
): void {
  if (!pending || pending.rendered || gl?.isContextLost?.()) {
    return;
  }

  if (pending.owner !== undefined && !textures?.includes(pending.owner)) {
    return;
  }

  clearTimeout(pending.timer);
  pending.rendered = true;
  pending.gl = gl;
  pending.timer = setTimeout(settle, SETTLE_MS);
}
