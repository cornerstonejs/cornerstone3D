import type {
  GpuMemoryFailure,
  GpuMemoryFailureEventDetail,
  GpuMemoryFailureKind,
  GpuMemoryHistory,
} from '../types/GpuMemory';
import type { WebGLContextRestoreTimeoutEventDetail } from '../types/EventTypes';
import Events from '../enums/Events';
import eventTarget from '../eventTarget';
import triggerEvent from './triggerEvent';
import { coreLog } from './logger';
import { getGpuMemoryLimit } from './gpuSettingsPresets';
import {
  GPU_MEMORY_MIN_BYTES,
  addRecoveredCrashListener,
  storeLastGpuMemoryFailure,
} from './renderingCapabilities';
import { GPU_MEMORY_BUCKETS_GB, bucketKeyOf } from './gpuMemoryBuckets';
import { getGpuMemoryHistory } from './gpuMemoryHistory';
import { canRunGpuMemoryCalibration } from './gpuMemoryCalibration';
import { getWebGLBlock, noteGpuMemoryFailure } from './webglAvailability';

const log = coreLog.getLogger('utilities', 'gpuMemoryFailures');

const GIGABYTE = 1024 ** 3;

/**
 * A size that worked at least this often before its first failure counts as
 * a one-off failure, and the suggestion keeps the limit.
 */
export const ONE_OFF_MIN_SUCCESSES = 2;

/** The last failure that the application has not acknowledged. */
let unacknowledged: GpuMemoryFailureEventDetail | undefined;

/** The context that a failure names, as its detail gives it. */
type FailureContext = { renderingEngineId?: string; contextIndex?: number };

/**
 * The context losses reported as failures whose context has not come back,
 * by rendering engine and context, until it comes back, its window goes, or
 * its restore times out.
 */
const lossesAwaitingRestore = new Map<
  string,
  { failure: GpuMemoryFailure; context: FailureContext }
>();

/**
 * The advice to reload of each context whose restore timed out, by rendering
 * engine and context, with what `getLastGpuMemoryFailure` returned before the
 * advice. A context that comes back or whose window goes takes its advice
 * back, so a listener that subscribes later is not told to reload.
 */
const reloadAdvice = new Map<
  string,
  {
    advice: WebGLContextRestoreTimeoutEventDetail;
    replaced?: GpuMemoryFailureEventDetail;
  }
>();

function contextKey(renderingEngineId: string, contextIndex = 0): string {
  return JSON.stringify([renderingEngineId, contextIndex]);
}

/** The size of a bucket key in GB: `Infinity` for the bucket above the last. */
function gbOfKey(key: string): number {
  return Number(key);
}

/** The largest bucket size at or below `bytes`, or `undefined` below the first. */
function bucketFloor(bytes: number): number | undefined {
  const gb = [...GPU_MEMORY_BUCKETS_GB]
    .reverse()
    .find((size) => size * GIGABYTE <= bytes);

  return gb === undefined ? undefined : gb * GIGABYTE;
}

/** The largest bucket size below `bytes`, or `undefined` below the first. */
function bucketBelow(bytes: number): number | undefined {
  const gb = [...GPU_MEMORY_BUCKETS_GB]
    .reverse()
    .find((size) => size * GIGABYTE < bytes);

  return gb === undefined ? undefined : gb * GIGABYTE;
}

/**
 * How often the page totals at or above a failed size worked and failed, by
 * bucket: the bucket of the failure and every larger one.
 */
function countsAtOrAbove(history: GpuMemoryHistory, failedBytes: number) {
  const failedGb = gbOfKey(bucketKeyOf(failedBytes));

  return history.buckets
    .filter(({ gb }) => gb >= failedGb)
    .reduce(
      (sum, { successes, failures }) => ({
        successes: sum.successes + successes,
        failures: sum.failures + failures,
      }),
      { successes: 0, failures: 0 }
    );
}

/**
 * The suggested limit after a failure, in GPU bytes of the page:
 *
 * - A one-off failure (the size worked at least `ONE_OFF_MIN_SUCCESSES` times
 *   and this is its first failure) keeps the current limit.
 * - Else, the largest page total that worked below the failed size, rounded
 *   down to a bucket size. When the largest total that worked is not below
 *   the failed size, the largest bucket with a success below the bucket of
 *   the failure gives the size, at the lower end of that bucket.
 * - With no success below the failed size, 128 MB.
 * - After a calibration, its largest success, rounded down to a bucket size,
 *   unless the failure came after the calibration at a size below that
 *   success (for example with memory held in another tab): the rules above
 *   apply then. A calibration after a failure below its success gives no more
 *   than the largest bucket below the failed size: a calibration measures the
 *   GPU in a context of its own, and iOS stops a tab for its whole memory,
 *   which holds the CPU copy of each volume too. On an iPad a calibration
 *   reached 2.1 GB where the viewer stopped at 1.3 GB.
 *
 * The result is never below 128 MB.
 */
function suggestedLimitFor(
  failure: GpuMemoryFailure,
  history: GpuMemoryHistory
): { suggestedBytes: number; oneOff: boolean } {
  const counts = countsAtOrAbove(history, failure.failedBytes);
  const oneOff =
    counts.successes >= ONE_OFF_MIN_SUCCESSES && counts.failures === 1;

  if (oneOff) {
    return {
      suggestedBytes: Math.max(
        GPU_MEMORY_MIN_BYTES,
        getGpuMemoryLimit()?.bytes ?? failure.limitBytes
      ),
      oneOff,
    };
  }

  let worked: number | undefined;

  /** A calibration holds unless a later failure came below its success. */
  const { calibration } = history;

  if (
    calibration &&
    (calibration.at >= failure.at ||
      calibration.largestSuccessBytes < failure.failedBytes)
  ) {
    worked = calibration.largestSuccessBytes;

    /** The failure of the viewer caps a calibration (see above). */
    if (worked >= failure.failedBytes) {
      worked = bucketBelow(failure.failedBytes) ?? 0;
    }
  } else if (
    history.largestLoad &&
    history.largestLoad.bytes < failure.failedBytes
  ) {
    worked = history.largestLoad.bytes;
  } else {
    const failedGb = gbOfKey(bucketKeyOf(failure.failedBytes));
    const below = history.buckets.filter(
      ({ gb, successes }) => gb < failedGb && successes > 0
    );
    const highest = below[below.length - 1];

    if (highest) {
      const index = GPU_MEMORY_BUCKETS_GB.indexOf(highest.gb);

      worked = index > 0 ? GPU_MEMORY_BUCKETS_GB[index - 1] * GIGABYTE : 0;
    }
  }

  return {
    suggestedBytes: Math.max(
      GPU_MEMORY_MIN_BYTES,
      (worked !== undefined && bucketFloor(worked)) || 0
    ),
    oneOff,
  };
}

/**
 * The detail of `GPU_MEMORY_FAILURE` for a failure that the record holds.
 * `mustReload` is false: only `WEBGL_CONTEXT_RESTORE_TIMEOUT` sets it
 * (`reportLostContextNotRestored`).
 */
function failureDetail(
  failure: GpuMemoryFailure,
  context: FailureContext = {}
): GpuMemoryFailureEventDetail {
  const history = getGpuMemoryHistory();
  const counts = countsAtOrAbove(history, failure.failedBytes);
  const { suggestedBytes, oneOff } = suggestedLimitFor(failure, history);
  const block = getWebGLBlock();

  return {
    ...failure,
    successesAtOrAboveFailed: counts.successes,
    failuresAtOrAboveFailed: counts.failures,
    oneOff,
    ...(history.largestLoad && {
      largestSuccessBytes: history.largestLoad.bytes,
      largestSuccessCount: history.largestLoad.successes,
    }),
    suggestedBytes,
    canCalibrate: canRunGpuMemoryCalibration(),
    mustReload: false,
    noGpuSizeWorks: failure.failedBytes <= GPU_MEMORY_MIN_BYTES,
    ...(block && { webglBlockedUntil: block.until }),
    ...context,
    history,
  };
}

/**
 * Reports a GPU memory failure: stores it as the last failure of the record,
 * keeps it for `getLastGpuMemoryFailure`, and fires `GPU_MEMORY_FAILURE`. The
 * record already counts the failure in its bucket. The allocation tracker and
 * the start of a page call this; an application does not need to.
 *
 * @param report.kind - how the failure showed
 * @param report.failedBytes - the GPU bytes of the page at the failure
 * @param report.textureBytes - the allocation that failed, when known
 */
export function reportGpuMemoryFailure({
  kind,
  failedBytes,
  textureBytes,
  renderingEngineId,
  contextIndex,
}: {
  kind: GpuMemoryFailureKind;
  failedBytes: number;
  textureBytes?: number;
  renderingEngineId?: string;
  contextIndex?: number;
}): void {
  const limit = getGpuMemoryLimit();
  const failure: GpuMemoryFailure = {
    kind,
    at: Date.now(),
    failedBytes,
    ...(textureBytes > 0 && { textureBytes }),
    limitBytes: limit?.bytes ?? 0,
    limitSource: limit?.source ?? 'start',
  };

  storeLastGpuMemoryFailure(failure);

  /**
   * A failure of this page can start a wait for WebGL. A crash happened in an
   * earlier page, so its time is not now.
   */
  if (kind !== 'crash') {
    noteGpuMemoryFailure();
  }

  const context = {
    ...(renderingEngineId !== undefined && { renderingEngineId }),
    ...(contextIndex !== undefined && { contextIndex }),
  };

  // The lost context can still come back by itself or through retryGpu().
  if (kind === 'contextLost' && renderingEngineId !== undefined) {
    lossesAwaitingRestore.set(contextKey(renderingEngineId, contextIndex), {
      failure,
      context,
    });
  }

  unacknowledged = failureDetail(failure, context);
  log.warn(
    `a GPU memory failure (${kind}) at ${failedBytes} bytes of the page; the suggested limit is ${unacknowledged.suggestedBytes} bytes`
  );
  triggerEvent(eventTarget, Events.GPU_MEMORY_FAILURE, unacknowledged);
}

/**
 * Fires `WEBGL_CONTEXT_RESTORE_TIMEOUT` for the failure of a lost context that
 * did not come back: `attachWebGLContextEvents` calls this when the context is
 * still lost after `WEBGL_RELOAD_GRACE_MS` of visible page time with WebGL
 * available to the site, counted from the start of its canvas fallback or
 * the end of a wait for WebGL. The detail is the failure as it was reported
 * (its `at`, engine and context), with a fresh history and suggestion and
 * `mustReload: true`. `getLastGpuMemoryFailure` returns it before the event
 * fires, also when the first report was acknowledged; the record does not
 * count the failure again. A loss that was not reported as a failure, or
 * whose restore timed out already, fires nothing.
 *
 * @param renderingEngineId - the rendering engine of the context
 * @param contextIndex - the context in the engine
 * @internal
 */
export function reportLostContextNotRestored(
  renderingEngineId: string,
  contextIndex = 0
): void {
  const key = contextKey(renderingEngineId, contextIndex);
  const loss = lossesAwaitingRestore.get(key);

  if (!loss) {
    return;
  }

  lossesAwaitingRestore.delete(key);

  const advice: WebGLContextRestoreTimeoutEventDetail = {
    ...failureDetail(loss.failure, loss.context),
    kind: 'contextLost',
    mustReload: true,
  };

  reloadAdvice.set(key, { advice, replaced: unacknowledged });
  unacknowledged = advice;
  log.warn(
    `the WebGL context ${contextIndex} of ${renderingEngineId} did not come back after a GPU memory failure; the page must reload to draw with WebGL there again`
  );
  triggerEvent(eventTarget, Events.WEBGL_CONTEXT_RESTORE_TIMEOUT, advice);
}

/**
 * Forgets the context loss of a context that came back, or whose window went,
 * so its restore does not time out. When its restore timed out already, the
 * advice to reload is taken back: `getLastGpuMemoryFailure` returns what it
 * returned before the advice, unless a later failure or an acknowledgment
 * replaced the advice.
 *
 * @internal
 */
export function forgetLostContext(
  renderingEngineId: string,
  contextIndex = 0
): void {
  const key = contextKey(renderingEngineId, contextIndex);
  const pending = reloadAdvice.get(key);

  lossesAwaitingRestore.delete(key);
  reloadAdvice.delete(key);

  if (!pending) {
    return;
  }

  if (unacknowledged === pending.advice) {
    unacknowledged = pending.replaced;
  }

  // An advice of another context that replaced this one falls back further.
  reloadAdvice.forEach((other) => {
    if (other.replaced === pending.advice) {
      other.replaced = pending.replaced;
    }
  });
}

/**
 * The memory limit to offer the user, in GPU bytes of the page. Cornerstone3D
 * never applies it; the application offers it and the user picks. It follows
 * the last failure of the record (see `GpuMemoryFailureEventDetail`), and
 * with no failure recorded it is the current limit, or 128 MB when no limit
 * applies.
 *
 * @experimental It may change in a future release.
 */
export function suggestGpuMemoryLimit(): number {
  const history = getGpuMemoryHistory();

  return history.lastFailure
    ? suggestedLimitFor(history.lastFailure, history).suggestedBytes
    : (getGpuMemoryLimit()?.bytes ?? GPU_MEMORY_MIN_BYTES);
}

/**
 * The last GPU memory failure of this page that the application has not
 * acknowledged, for a listener that subscribes after the event fired. A crash
 * that the start of the page found counts, so an application can show it
 * once it is ready. After `WEBGL_CONTEXT_RESTORE_TIMEOUT` it is the detail of
 * that event, with `mustReload: true`, until it is acknowledged, a later
 * failure replaces it, or its context comes back or its rendering engine
 * goes; it then returns what it returned before. `undefined` when there is
 * none.
 *
 * @experimental It may change in a future release.
 */
export function getLastGpuMemoryFailure():
  | GpuMemoryFailureEventDetail
  | undefined {
  return unacknowledged;
}

/**
 * Marks the last failure as handled, so `getLastGpuMemoryFailure` returns
 * `undefined` until the next failure. The record keeps the failure.
 *
 * @experimental It may change in a future release.
 */
export function acknowledgeGpuMemoryFailure(): void {
  unacknowledged = undefined;
}

/**
 * A crash that the start of the page found is a failure of that page. This
 * runs when the module loads, and the package states no side effects, so the
 * module must stay imported by code that runs: `gpuAllocationTracker` imports
 * it, and the public API exports it.
 */
addRecoveredCrashListener((totalBytes) =>
  reportGpuMemoryFailure({ kind: 'crash', failedBytes: totalBytes })
);
