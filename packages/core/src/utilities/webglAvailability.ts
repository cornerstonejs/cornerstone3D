import type { WebGLBlockReason } from '../types/GpuMemory';
import Events from '../enums/Events';
import eventTarget from '../eventTarget';
import triggerEvent from './triggerEvent';
import { coreLog } from './logger';
import { getCapabilityStorage } from './capabilityStorage';
import isChromium from './isChromium';
import { createScratchContext, loseContext } from './webglScratch';

/**
 * Whether new WebGL contexts and large GPU allocations wait, and why. Every
 * tab of the site shares the wait through the capability storage.
 *
 * - Chromium blocks WebGL for a site for about two minutes after repeated
 *   context losses. Cornerstone3D detects that block: about one second after
 *   a GPU memory failure it creates one 1 x 1 context, and a context that the
 *   browser refuses starts the wait. A refused context at any other time, for
 *   example at the start of a page during the block, starts it too.
 * - Other browsers have no such block, and a GPU can fail again at once. A
 *   second GPU memory failure within two minutes, in any tab, starts a wait
 *   of two minutes (`cooldown`).
 * - A calibration run allocates until the GPU fails, so it starts a wait
 *   before it runs (`calibration`).
 *
 * While the wait runs, no WebGL context is created (the rendering
 * capabilities come from the stored record, and a render window waits for
 * its context), and no texture of 64 MB or more is allocated. The images on
 * screen stay, and loading goes on. When the wait ends,
 * `WEBGL_AVAILABILITY_CHANGED` fires in every tab, `whenWebGLAvailable`
 * resolves, and every rendering engine renders again.
 */

const log = coreLog.getLogger('utilities', 'webglAvailability');

/**
 * The stored wait: `{ until, reason, at }`. It is outside the keys of the
 * rendering capabilities, so a reset of the capabilities leaves it.
 */
export const WEBGL_BLOCK_KEY = 'cornerstone3D.webglBlockedUntil';

/** The times of the GPU memory failures of the last two minutes, in all tabs. */
export const GPU_FAILURE_TIMES_KEY = 'cornerstone3D.gpuMemoryFailureTimes';

/** The length of a wait, and of the window of the cooldown rule. */
export const WEBGL_BLOCK_MS = 2 * 60 * 1000;

/** A stored end further away than a wait and this margin is not trusted. */
const CLOCK_SKEW_MS = 5000;

/** The time after a failure at which Chromium is checked for its block. */
const CHROME_CHECK_DELAY_MS = 1000;

/** When a check at the end of a Chromium wait finds the block, it waits this long more. */
const CHROME_RECHECK_MS = 30 * 1000;

/**
 * How many checks at the end of a Chromium wait find the block before the
 * page stops waiting: 3 minutes after the first wait.
 */
const MAX_CHROME_RECHECKS = 6;

/**
 * Set when Chromium refused WebGL through a full wait and its checks: WebGL
 * is off on the device (no GPU acceleration), not blocked for the site. A
 * refused context then needs a sign of a block to start a wait. A created
 * context removes it.
 */
export const WEBGL_UNAVAILABLE_KEY = 'cornerstone3D.webglUnavailable';

/**
 * True to detect the block of Chromium with a test context after a failure.
 * False writes a wait of two minutes right after any failure in Chromium,
 * for a device where the test context itself extends the block.
 */
const CHECK_CHROME_BLOCK = true;

type WebGLBlock = { until: number; reason: WebGLBlockReason };

/** The wait that this tab announced, so a change of the store shows. */
let announced: WebGLBlock | undefined;
let endTimer: ReturnType<typeof setTimeout> | undefined;
let waiters: (() => void)[] = [];
let listening = false;
/**
 * The failure times of this tab, so the cooldown rule counts them when the
 * store refuses a write.
 */
let localFailureTimes: number[] = [];
/** How many waits ended in this tab, so a refusal can expire at an end. */
let waitEnds = 0;
let chromeCheckTimer: ReturnType<typeof setTimeout> | undefined;
/** The checks of the running Chromium wait that found the block. */
let chromeRechecks = 0;
/** `WEBGL_UNAVAILABLE_KEY` of this tab, for a store that refuses the write. */
let webglUnavailable = false;

const REASONS: WebGLBlockReason[] = ['chrome', 'cooldown', 'calibration'];

/** The stored wait, when it is valid, not over and not too far away. */
function readStoredBlock(): WebGLBlock | undefined {
  try {
    const storage = getCapabilityStorage();
    const stored = JSON.parse(storage.getItem(WEBGL_BLOCK_KEY) ?? 'null');
    const now = Date.now();

    if (
      !Number.isFinite(stored?.until) ||
      !REASONS.includes(stored.reason) ||
      stored.until > now + WEBGL_BLOCK_MS + CLOCK_SKEW_MS
    ) {
      if (stored !== null) {
        storage.removeItem(WEBGL_BLOCK_KEY);
      }

      return undefined;
    }

    return stored.until > now
      ? { until: stored.until, reason: stored.reason }
      : undefined;
  } catch {
    return undefined;
  }
}

/** Fires `WEBGL_AVAILABILITY_CHANGED` for the start or the end of a wait. */
function announce(block: WebGLBlock | undefined, sourceTab: 'self' | 'other') {
  announced = block;
  clearTimeout(endTimer);
  endTimer = undefined;

  if (block) {
    endTimer = setTimeout(endWait, Math.max(0, block.until - Date.now()));
    triggerEvent(eventTarget, Events.WEBGL_AVAILABILITY_CHANGED, {
      blocked: true,
      until: block.until,
      reason: block.reason,
      sourceTab,
    });

    return;
  }

  /**
   * The waiters of this wait are taken before the event, so a listener that
   * starts another wait and waits for it is not resolved with them.
   */
  const resolved = waiters;

  waiters = [];
  waitEnds++;
  chromeRechecks = 0;
  triggerEvent(eventTarget, Events.WEBGL_AVAILABILITY_CHANGED, {
    blocked: false,
    sourceTab,
  });
  resolved.forEach((resolve) => resolve());
}

/**
 * Ends the wait of this tab at its end time. Another tab can have moved the
 * end, so the store decides. At the end of a wait for the block of Chromium,
 * a test context checks that the block ended.
 */
function endWait(): void {
  if (!announced) {
    return;
  }

  const stored = readStoredBlock();

  if (stored) {
    announce(stored, 'other');

    return;
  }

  if (announced?.reason === 'chrome' && isChromium() && !canCreateContext()) {
    if (chromeRechecks < MAX_CHROME_RECHECKS) {
      chromeRechecks++;
      startWebGLBlock(Date.now() + CHROME_RECHECK_MS, 'chrome');

      return;
    }

    noteWebGLUnavailable();
  }

  try {
    getCapabilityStorage().removeItem(WEBGL_BLOCK_KEY);
  } catch {
    /** A store that refuses the removal ends the wait by its time anyway. */
  }

  announce(undefined, 'self');
}

/** The wait that this tab announced, while it runs. */
function localBlock(): WebGLBlock | undefined {
  return announced && announced.until > Date.now() ? announced : undefined;
}

/**
 * The later of the stored wait and the wait of this tab. A store that refused
 * a write holds an earlier end, or none, so the wait of this tab counts too.
 */
function effectiveBlock(): WebGLBlock | undefined {
  const stored = readStoredBlock();
  const local = localBlock();

  return local && (!stored || local.until >= stored.until) ? local : stored;
}

/**
 * Follows the wait that another tab of the site starts or ends. A removed
 * wait tells why it went: one whose end had passed ran out, and a later wait
 * of this tab, which the store refused, holds. One that another tab removed
 * before its end was ended on purpose.
 */
function onStorage(event: StorageEvent): void {
  if (event.key !== WEBGL_BLOCK_KEY && event.key !== null) {
    return;
  }

  const stored = readStoredBlock();
  const local = localBlock();

  if (stored) {
    /** A later wait of this tab, which the store refused, holds. */
    if (
      stored.until !== announced?.until &&
      !((local?.until ?? 0) > stored.until)
    ) {
      announce(stored, 'other');
    }
  } else if (announced) {
    /** A wait that ran out leaves a later wait of this tab (see above). */
    if (local && hadEnded(event.oldValue)) {
      return;
    }

    announce(undefined, 'other');
  }
}

/** True when a stored wait, as text, had reached its end. */
function hadEnded(value: string | null): boolean {
  try {
    const until = JSON.parse(value ?? 'null')?.until;

    return Number.isFinite(until) && until <= Date.now();
  } catch {
    return false;
  }
}

function listen(): void {
  if (listening || typeof window === 'undefined') {
    return;
  }

  listening = true;
  window.addEventListener('storage', onStorage);
}

/**
 * The wait now: its end and its reason, or `undefined` when none runs. It
 * reads the store, so a wait that another tab started counts at once.
 *
 * A store that refused the wait reads back empty, or with an earlier end, so
 * the wait of this tab holds until its end; another tab that ends a wait
 * early is followed through its storage event. The timer of a hidden tab can
 * run late, so a wait whose end passed ends here, with the check of Chromium,
 * which can extend it: availability is reported only after that check.
 */
function getWebGLBlock(): WebGLBlock | undefined {
  listen();

  const stored = readStoredBlock();
  const local = localBlock();

  /** The wait of this tab holds over a store that refused it (see above). */
  if (local && (!stored || local.until >= stored.until)) {
    return local;
  }

  if (stored) {
    if (stored.until !== announced?.until) {
      announce(stored, 'other');
    }

    return stored;
  }

  if (announced) {
    /** A late timer: the wait ends here (see above). */
    endWait();

    return effectiveBlock();
  }

  return undefined;
}

/** How many waits for WebGL ended in this tab since the page started. */
function getWebGLWaitEndCount(): number {
  return waitEnds;
}

/**
 * True while new WebGL contexts and large GPU allocations wait.
 *
 * @experimental It may change in a later 5.x version.
 */
function isWebGLBlocked(): boolean {
  return getWebGLBlock() !== undefined;
}

/**
 * Resolves when WebGL is available: at once when no wait runs, else when the
 * wait ends. `WEBGL_AVAILABILITY_CHANGED` fires at the same time.
 *
 * @experimental It may change in a later 5.x version.
 */
function whenWebGLAvailable(): Promise<void> {
  if (!isWebGLBlocked()) {
    return Promise.resolve();
  }

  return new Promise((resolve) => waiters.push(resolve));
}

/**
 * Starts a wait in every tab of the site, or moves its end later. An end
 * before the end of the running wait changes nothing.
 *
 * @param until - the end, in milliseconds since the epoch; at most two
 * minutes away
 * @param reason - why WebGL waits
 */
function startWebGLBlock(until: number, reason: WebGLBlockReason): void {
  listen();

  const end = Math.min(until, Date.now() + WEBGL_BLOCK_MS);
  const running = effectiveBlock();

  if (running && running.until >= end) {
    return;
  }

  try {
    getCapabilityStorage().setItem(
      WEBGL_BLOCK_KEY,
      JSON.stringify({ until: end, reason, at: Date.now() })
    );
  } catch (error) {
    log.warn(
      'the wait for WebGL could not be stored for the other tabs',
      error
    );
  }

  log.warn(
    `WebGL waits until ${new Date(end).toISOString()} (${reason}); no new context and no large texture until then`
  );
  announce({ until: end, reason }, 'self');
}

/**
 * Ends the wait now, in every tab, when it is a wait for this reason. A wait
 * for another reason, for example the block of Chromium, stays. A calibration
 * run that reached no failure calls this.
 */
function endWebGLBlock(reason: WebGLBlockReason): void {
  /** The wait of this tab counts too, when the store refused it. */
  if (effectiveBlock()?.reason !== reason) {
    return;
  }

  if (readStoredBlock()?.reason === reason) {
    try {
      getCapabilityStorage().removeItem(WEBGL_BLOCK_KEY);
    } catch {
      /** The wait then ends by its time. */
    }
  }

  /** A stored wait for another reason stays. */
  const rest = readStoredBlock();

  announce(rest, rest ? 'other' : 'self');
}

/**
 * The failure times of the last two minutes, of every tab in the store and of
 * this tab.
 */
function recentFailureTimes(now: number): number[] {
  let stored: number[] = [];

  try {
    const parsed = JSON.parse(
      getCapabilityStorage().getItem(GPU_FAILURE_TIMES_KEY) ?? '[]'
    );

    stored = Array.isArray(parsed) ? parsed.filter(Number.isFinite) : [];
  } catch {
    stored = [];
  }

  return [...new Set([...stored, ...localFailureTimes])]
    .filter((time) => now - time < WEBGL_BLOCK_MS)
    .sort((a, b) => a - b);
}

/**
 * The failure times of the last two minutes, with this one added. The read
 * and the write are not atomic: two tabs that fail at the same moment can each
 * write one time, and then no wait starts. The failures stay in the record of
 * each tab, so the risk is one wait that does not start.
 */
function addFailureTime(now: number): number[] {
  const times = [...recentFailureTimes(now), now];

  /**
   * The times of this tab stay here too, so a store that refuses the write
   * still counts them.
   */
  localFailureTimes = times;

  try {
    getCapabilityStorage().setItem(
      GPU_FAILURE_TIMES_KEY,
      JSON.stringify(times)
    );
  } catch {
    /** The rule then counts the failures of this tab only. */
  }

  return times;
}

/**
 * True when a new WebGL2 context can be created now. A created context is
 * lost again at once, so the test holds no context.
 */
function canCreateContext(): boolean {
  if (typeof document === 'undefined') {
    return true;
  }

  const gl = createScratchContext();

  loseContext(gl);

  return Boolean(gl);
}

/**
 * Notes a GPU memory failure of this tab, while the page lives: a context
 * loss or an out of memory during a large allocation. In Chromium, a test
 * context checks for the block of the browser shortly after. In another
 * browser, the second failure within two minutes, in any tab, starts a wait.
 * The failure events call this; an application does not need to.
 */
function noteGpuMemoryFailure(): void {
  const now = Date.now();
  const times = addFailureTime(now);

  if (!isChromium()) {
    if (times.length >= 2) {
      startWebGLBlock(now + WEBGL_BLOCK_MS, 'cooldown');
    }

    return;
  }

  if (!CHECK_CHROME_BLOCK) {
    startWebGLBlock(now + WEBGL_BLOCK_MS, 'chrome');

    return;
  }

  clearTimeout(chromeCheckTimer);
  chromeCheckTimer = setTimeout(() => {
    chromeCheckTimer = undefined;

    if (!isWebGLBlocked() && !canCreateContext()) {
      startWebGLBlock(now + WEBGL_BLOCK_MS, 'chrome');
    }
  }, CHROME_CHECK_DELAY_MS);
}

/**
 * Notes that the browser refused a new WebGL context, for example at the
 * start of a page during the block of Chromium, or in a render window. A
 * refusal counts as a block only with a sign of one: a block message, a
 * recent GPU memory failure of the site, or WebGL that worked on this device
 * before (`hadWebGL`). A wait from the last failure of the site then starts,
 * so the page keeps its GPU path instead of falling back to the CPU. Without
 * a sign, for example in a browser with WebGL turned off, nothing starts and
 * the page has no WebGL. Outside Chromium only a block message counts.
 *
 * @param statusMessage - the message of `webglcontextcreationerror`, if any
 * @param hadWebGL - true when WebGL worked on this device before
 */
function noteContextCreationRefused(
  statusMessage = '',
  hadWebGL = false
): void {
  const blockMessage = /blocked/i.test(statusMessage);

  if (!isChromium() && !blockMessage) {
    return;
  }

  const recent = recentFailureTimes(Date.now());

  if (
    !blockMessage &&
    !(hadWebGL && !isWebGLKnownUnavailable()) &&
    !recent.length
  ) {
    return;
  }

  const lastFailure = recent.length ? Math.max(...recent) : Date.now();

  startWebGLBlock(lastFailure + WEBGL_BLOCK_MS, 'chrome');
}

/** Stores that WebGL is off on the device; see `WEBGL_UNAVAILABLE_KEY`. */
function noteWebGLUnavailable(): void {
  webglUnavailable = true;
  log.warn(
    'Chromium refused WebGL through a full wait; WebGL is taken as off on this device until a context is created'
  );

  try {
    getCapabilityStorage().setItem(WEBGL_UNAVAILABLE_KEY, String(Date.now()));
  } catch {
    /** The other tabs then find it at their own end of the wait. */
  }
}

/** True when a page found WebGL off on the device; see `WEBGL_UNAVAILABLE_KEY`. */
function isWebGLKnownUnavailable(): boolean {
  if (webglUnavailable) {
    return true;
  }

  try {
    return Boolean(getCapabilityStorage().getItem(WEBGL_UNAVAILABLE_KEY));
  } catch {
    return false;
  }
}

/** Notes a created WebGL context, which shows that WebGL is on again. */
function noteWebGLContextCreated(): void {
  webglUnavailable = false;

  try {
    getCapabilityStorage().removeItem(WEBGL_UNAVAILABLE_KEY);
  } catch {
    /** A store that refuses the removal refused the write too. */
  }
}

/**
 * Forgets the wait that this tab announced, its timer and its failure times,
 * for tests. The store keeps its values.
 */
function resetWebGLAvailability(): void {
  clearTimeout(endTimer);
  endTimer = undefined;
  clearTimeout(chromeCheckTimer);
  chromeCheckTimer = undefined;
  chromeRechecks = 0;
  webglUnavailable = false;
  announced = undefined;
  waiters = [];
  localFailureTimes = [];
}

export {
  getWebGLBlock,
  getWebGLWaitEndCount,
  isWebGLBlocked,
  whenWebGLAvailable,
  startWebGLBlock,
  endWebGLBlock,
  noteGpuMemoryFailure,
  noteContextCreationRefused,
  noteWebGLContextCreated,
  canCreateContext,
  resetWebGLAvailability,
};
