/**
 * How the check page and the scenario tabs talk without a server. Both are
 * pages of one origin, so they share `localStorage` and a `BroadcastChannel`:
 *
 * - The result of a scenario is stored, so it survives a reload of either
 *   page and reaches the check page through the `storage` event even where
 *   `BroadcastChannel` is missing.
 * - Progress messages go over the channel; losing one loses nothing.
 * - A scenario marks itself active before it starts, writes the mark again
 *   every second with how far it got, and clears the mark when it stores its
 *   result. A page that finds its own mark at load was reloaded in the middle
 *   of its run: the tab stopped, which is how iOS ends a tab that runs out of
 *   memory, and the mark says how far the run got.
 */
import type { DeviceInfo } from './deviceInfo';
import type { ScenarioResult, UserAnswer } from './types';

export const CHANNEL_NAME = 'cs3d-rendering-check';
const PREFIX = 'cs3dRenderingCheck:';
const RUN_KEY = `${PREFIX}run`;
const ACTIVE_KEY = `${PREFIX}active`;
const resultKey = (runId: string, scenarioId: string) =>
  `${PREFIX}result:${runId}:${scenarioId}`;

/**
 * The revision of what a scene of the device check stores with its result
 * (`deviceCheck`), which the device check reads only of its own revision
 * (`debug/sceneRecord.ts`).
 */
export const DEVICE_CHECK_SCENE_REVISION = 1;

export type RunOptions = {
  /** Draw with the CPU (`?cpu=1`). */
  cpu: boolean;
  /** Ask for 3D textures, as 5.x drew a reformat (`?textureMode=3d`). */
  texture3d?: boolean;
  /** Run the scenarios one after the other without asking the user. */
  auto: boolean;
};

export type RunState = {
  runId: string;
  createdAt: string;
  options: RunOptions;
  /** The scenarios that the user picked, in order. */
  picked: string[];
  device?: DeviceInfo;
};

/** The mark of a scenario that runs now. */
export type ActiveScenario = {
  runId: string;
  scenarioId: string;
  startedAt: number;
  heartbeatAt: number;
  visible: boolean;
  stage: string;
  /** How far the stage got, as the scenario shows it ("812 of 1232 images"). */
  detail?: string;
  /** Cornerstone's image cache at the mark, in bytes. */
  cacheBytes?: number;
  /** Cornerstone's ledger of GPU memory at the mark, in bytes. */
  gpuLedgerBytes?: number;
};

export type Message =
  | { type: 'progress'; runId: string; scenarioId: string; stage: string }
  | { type: 'result'; runId: string; scenarioId: string }
  | { type: 'answer'; runId: string; scenarioId: string };

function read<T>(key: string): T | undefined {
  try {
    const text = window.localStorage.getItem(key);
    return text ? (JSON.parse(text) as T) : undefined;
  } catch {
    return undefined;
  }
}

/** Writes a value; false when the browser refuses (private mode, full). */
function write(key: string, value: unknown): boolean {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function remove(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Nothing to remove where storage is refused.
  }
}

export function loadRun(): RunState | undefined {
  return read<RunState>(RUN_KEY);
}

export function saveRun(run: RunState): boolean {
  return write(RUN_KEY, run);
}

export function loadResult(
  runId: string,
  scenarioId: string
): ScenarioResult | undefined {
  return read<ScenarioResult>(resultKey(runId, scenarioId));
}

export function saveResult(result: ScenarioResult): boolean {
  return write(resultKey(result.runId, result.scenarioId), result);
}

/** A result with nothing measured yet: a test that starts, or that stopped. */
export function emptyResult(
  runId: string,
  scenarioId: string,
  title: string,
  url = ''
): ScenarioResult {
  return {
    schema: 2,
    runId,
    scenarioId,
    title,
    status: 'failed',
    startedAt: new Date().toISOString(),
    durationMs: 0,
    wasHidden: false,
    url,
    timings: {},
    interactions: {},
    memory: {},
    panes: [],
    events: {
      contextLost: 0,
      contextRestored: 0,
      renderPathErrors: [],
      imageLoadFailures: 0,
      gpuMemoryFailures: 0,
      planChanges: [],
    },
    errors: [],
  };
}

/** Adds the user's answer to a stored result. */
export function saveAnswer(
  runId: string,
  scenarioId: string,
  answer: UserAnswer
): void {
  const result = loadResult(runId, scenarioId);

  if (result) {
    saveResult({ ...result, answer });
  }
}

/** Where the device check keeps its run (`debug/debugPage.ts`). */
const DEVICE_CHECK_RUN_KEY = 'cs3dDebug:run';

/** The page that keeps a run: this check page, or the device check. */
export type RunOwner = 'check page' | 'device check';

/**
 * Whether the other page's current run has this ID. The two pages share the
 * stored results and pictures by run ID, so a run that both name belongs to
 * neither alone: neither page lets its results or pictures go.
 */
export function claimedByOtherPage(runId: string, owner: RunOwner): boolean {
  const other =
    owner === 'check page'
      ? read<{ runId?: unknown } | null>(DEVICE_CHECK_RUN_KEY)?.runId
      : loadRun()?.runId;

  return other === runId;
}

/**
 * Lets a run of `owner` go: the check page's pointer to it when it is its
 * current run, then its results and its mark. When the other page's current
 * run has the same ID, the results and the mark stay. True when they went,
 * so the caller may let the run's pictures go too.
 */
export function clearRun(
  runId: string,
  scenarioIds: string[],
  owner: RunOwner
): boolean {
  if (owner === 'check page' && loadRun()?.runId === runId) {
    remove(RUN_KEY);
  }

  if (claimedByOtherPage(runId, owner)) {
    return false;
  }

  scenarioIds.forEach((id) => remove(resultKey(runId, id)));

  const active = getActive();

  if (active?.runId === runId) {
    remove(ACTIVE_KEY);
  }

  return true;
}

export function getActive(): ActiveScenario | undefined {
  return read<ActiveScenario>(ACTIVE_KEY);
}

export function setActive(active: ActiveScenario | undefined): void {
  if (active) {
    write(ACTIVE_KEY, active);
  } else {
    remove(ACTIVE_KEY);
  }
}

/** True for a key that this protocol writes, for the `storage` event. */
export function isProtocolKey(key: string | null): boolean {
  return !key || key.startsWith(PREFIX);
}

let channel: BroadcastChannel | null | undefined;

function getChannel(): BroadcastChannel | null {
  if (channel === undefined) {
    channel =
      typeof BroadcastChannel === 'undefined'
        ? null
        : new BroadcastChannel(CHANNEL_NAME);
  }

  return channel;
}

export function post(message: Message): void {
  getChannel()?.postMessage(message);
}

export function listen(handler: (message: Message) => void): void {
  getChannel()?.addEventListener('message', (event) =>
    handler(event.data as Message)
  );
}

/** A random id of a run, short enough to read in a file name. */
export function newRunId(): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(
    ''
  );
}
