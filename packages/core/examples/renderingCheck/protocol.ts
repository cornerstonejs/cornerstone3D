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
 *
 * Several tabs of either page may run at once, so each writes and removes
 * only what is its own, read again at the time it writes: each attempt of a
 * scenario has a mark of its own (`active:<runId>:<attempt>`), which only
 * that attempt writes and clears, and the scenarios of one run take turns
 * (`takeTurn`), in any tab, so one attempt of a run is live at a time: only
 * it writes progress and stores a result. A list starts a test, or lets a
 * run go, only while no test of the run is live (`testIsLive`).
 *
 * A page that opens a test writes the test's mark first, as opening
 * (`markOpening`), and the test takes that mark up when it starts: a test
 * counts as live from the moment it is opened, before its tab has loaded.
 */
import type { DeviceInfo } from './deviceInfo';
import type { ScenarioResult, UserAnswer } from './types';

export const CHANNEL_NAME = 'cs3d-rendering-check';
const PREFIX = 'cs3dRenderingCheck:';
const RUN_KEY = `${PREFIX}run`;
/** The mark of one attempt of a scenario of a run: one key an attempt. */
const activeKey = (runId: string, attempt: string) =>
  `${PREFIX}active:${runId}:${attempt}`;
/** The lock a scenario of a run holds while it runs: one at a time. */
const turnLock = (runId: string) => `${PREFIX}run:${runId}`;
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

/**
 * Saves the run only while the stored pointer still names it: a page that
 * learns more of its run (the device) does not take the place of a run
 * another tab started since. False when it did not write.
 */
export function saveOwnRun(run: RunState): boolean {
  return loadRun()?.runId === run.runId && saveRun(run);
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

/**
 * Whether a stored result is the one an attempt stored: of the start it
 * gave (`startedAt`), and not of a later attempt of the scenario.
 */
export function isResultOf(
  result: ScenarioResult | undefined,
  startedAt: string
): result is ScenarioResult {
  return !!result && result.startedAt === startedAt;
}

/**
 * Adds the user's answer to the result an attempt stored (`startedAt`), and
 * to no later attempt's. False when it did not: no such result, or the
 * browser refused.
 */
export function saveAnswer(
  runId: string,
  scenarioId: string,
  answer: UserAnswer,
  startedAt: string
): boolean {
  const result = loadResult(runId, scenarioId);

  return isResultOf(result, startedAt) && saveResult({ ...result, answer });
}

/**
 * Where the device check keeps its run (`debug/runStore.ts`), and the
 * records of its versions before, which may stay a while.
 */
const deviceCheckKeys = (runId: string) => [
  'cs3dDebug:latestRun',
  'cs3dDebug:run',
  `cs3dDebug:run:${runId}`,
];

/** The page that keeps a run: this check page, or the device check. */
type RunOwner = 'check page' | 'device check';

/**
 * Whether the other page keeps a run of this ID: the check page's current
 * run, or a run the device check has a record of. The two pages share the
 * stored results and pictures by run ID, so a run that both name belongs to
 * neither alone: neither page lets its results or pictures go.
 */
function claimedByOtherPage(runId: string, owner: RunOwner): boolean {
  if (owner === 'device check') {
    return loadRun()?.runId === runId;
  }

  return deviceCheckKeys(runId).some(
    (key) => read<{ runId?: unknown } | null>(key)?.runId === runId
  );
}

/** Every key of storage with this start. */
function keysWith(start: string): string[] {
  const keys: string[] = [];

  try {
    for (let index = 0; index < window.localStorage.length; index++) {
      const key = window.localStorage.key(index);

      if (key?.startsWith(start)) {
        keys.push(key);
      }
    }
  } catch {
    // A browser that refuses storage keeps none.
  }

  return keys;
}

/** The attempt a mark names in its stage (`<attempt>:<stage>`). */
const attemptOf = (mark: unknown) => {
  const stage = (mark as { stage?: unknown } | undefined)?.stage;

  return typeof stage === 'string' ? stage.split(':')[0] : undefined;
};

/** The marks of a run, each as stored (any form), with its attempt. */
export function marksOf(
  runId: string
): Array<{ attempt: string; mark: ActiveScenario }> {
  return keysWith(`${PREFIX}active:${runId}:`).flatMap((key) => {
    const mark = read<ActiveScenario>(key);
    const attempt = attemptOf(mark);

    return mark && attempt ? [{ attempt, mark }] : [];
  });
}

/**
 * The mark of the attempt that started last, of a run or of one of its
 * scenarios: while the scenarios of a run take turns, the one that may
 * still run. Any form, as stored.
 */
export function getActive(
  runId: string,
  scenarioId?: string
): ActiveScenario | undefined {
  const at = (mark: ActiveScenario) =>
    typeof mark.startedAt === 'number' ? mark.startedAt : -1;

  return marksOf(runId)
    .map(({ mark }) => mark)
    .filter(
      (mark) => scenarioId === undefined || mark?.scenarioId === scenarioId
    )
    .sort((a, b) => at(b) - at(a))[0];
}

/**
 * Whether a scenario of a run started, or was opened, at `at` or later: a
 * result or a mark of it from then on. A tab that goes on with its queue
 * leaves such a test alone, as another tab ran it, runs it or opened it.
 */
export function startedSince(
  runId: string,
  scenarioId: string,
  at: number
): boolean {
  return (
    Date.parse(loadResult(runId, scenarioId)?.startedAt ?? '') >= at ||
    marksOf(runId).some(
      ({ mark }) =>
        mark.scenarioId === scenarioId &&
        typeof mark.startedAt === 'number' &&
        mark.startedAt >= at
    )
  );
}

/** The mark of one attempt, as stored; any form. */
export function getMark(
  runId: string,
  attempt: string
): ActiveScenario | undefined {
  return read<ActiveScenario>(activeKey(runId, attempt));
}

/** Writes the mark of an attempt, under the attempt its stage names. */
export function setActive(active: ActiveScenario): boolean {
  const attempt = attemptOf(active);

  return !!attempt && write(activeKey(active.runId, attempt), active);
}

/** Removes the mark of one attempt, the one that writes it. */
export function removeMark(runId: string, attempt: string): void {
  remove(activeKey(runId, attempt));
}

/**
 * Removes the marks of a scenario of a run, every attempt's: the page of
 * the device check does so once its frames went with a reload.
 */
export function removeMarksOf(runId: string, scenarioId: string): void {
  for (const { attempt, mark } of marksOf(runId)) {
    if (mark.scenarioId === scenarioId) {
      removeMark(runId, attempt);
    }
  }
}

/** A mark written this recently may be of an attempt that still runs. */
const FRESH_MS = 10000;

/** Whether a mark was written in the last seconds: its test may still run. */
export const isFresh = (mark: ActiveScenario) =>
  typeof mark.heartbeatAt === 'number' &&
  Math.abs(Date.now() - mark.heartbeatAt) < FRESH_MS;

/** The stage of the mark of a test that a page opened, until the test starts. */
const OPENING = 'opening';
/** How long an opened test may take to start: a slow connection loads its page. */
const OPENING_MS = 60000;

/** Whether a mark is of a test that a page opened and that has not started. */
export const isOpening = (mark: ActiveScenario) =>
  mark.stage === `${attemptOf(mark)}:${OPENING}`;

/** Whether an opened test may still start: it was opened in the last minute. */
export const opensNow = (mark: ActiveScenario) =>
  isOpening(mark) &&
  typeof mark.heartbeatAt === 'number' &&
  Math.abs(Date.now() - mark.heartbeatAt) < OPENING_MS;

/** The stage of the mark of a test that ended and whose result was refused. */
const NOT_SAVED = 'not saved';

/**
 * Whether a mark is of a test that ended without its result: the browser
 * refused to store it. The mark stays as the test's trace, so the list can
 * say so, until the run is let go or a later attempt of the scene stores
 * a result.
 */
export const isUnsaved = (mark: ActiveScenario) =>
  mark.stage === `${attemptOf(mark)}:${NOT_SAVED}`;

/**
 * Writes the mark of an attempt, in place of its last, as ended without its
 * result. A mark this short fits where the longer one was, also in a full
 * storage. False when the browser refuses all the same.
 */
export function markUnsaved(
  runId: string,
  scenarioId: string,
  attempt: string,
  startedAt: number
): boolean {
  return setActive({
    runId,
    scenarioId,
    startedAt,
    heartbeatAt: Date.now(),
    visible: true,
    stage: `${attempt}:${NOT_SAVED}`,
  });
}

/** Whether the test of a mark may run now: opened, or marked in the last seconds. */
export const mayRun = (mark: ActiveScenario) => opensNow(mark) || isFresh(mark);

/**
 * Marks an attempt of a scene as opened, before the page opens its tab: the
 * test takes the mark up when it starts. False when the browser refuses:
 * then nothing opens, as no list could tell that the test runs.
 */
export function markOpening(
  runId: string,
  scenarioId: string,
  attempt: string
): boolean {
  const now = Date.now();

  return setActive({
    runId,
    scenarioId,
    startedAt: now,
    heartbeatAt: now,
    visible: true,
    stage: `${attempt}:${OPENING}`,
  });
}

/**
 * Lets a run of `owner` go, while none of its scenarios runs: the check
 * page's pointer to it when it is its current run, then its results and its
 * marks. When the other page keeps a run of the same ID, the results and
 * marks stay. True when they went, so the caller may let the run's
 * pictures go too.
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
  marksOf(runId).forEach(({ attempt }) => removeMark(runId, attempt));

  return true;
}

/** An ISO time of a stored time in ms, or undefined when it is none. */
export function isoTime(ms: unknown): string | undefined {
  return typeof ms === 'number' && Math.abs(ms) <= 8.64e15
    ? new Date(ms).toISOString()
    : undefined;
}

type LockManager = {
  request(
    name: string,
    options: { ifAvailable?: boolean },
    callback: (lock: unknown) => unknown
  ): Promise<unknown>;
  query(): Promise<{
    held?: Array<{ name?: string }>;
    pending?: Array<{ name?: string }>;
  }>;
};

function lockManager(): LockManager | undefined {
  try {
    const locks = (globalThis.navigator as { locks?: LockManager } | undefined)
      ?.locks;

    return typeof locks?.request === 'function' ? locks : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Asks for the turn of a run's scenarios: how to let it go once granted, or
 * `busy` (only with `ifAvailable`) while a scenario of the run runs, or
 * `unsettled` where the browser has no locks or refuses them to this page.
 */
function askTurn(
  runId: string,
  ifAvailable: boolean
): Promise<(() => void) | 'busy' | 'unsettled'> {
  const locks = lockManager();

  if (!locks) {
    return Promise.resolve('unsettled');
  }

  return new Promise((resolve) => {
    let release = () => {};
    const holding = new Promise<void>((done) => {
      release = done;
    });

    try {
      locks
        .request(turnLock(runId), { ifAvailable }, (lock) => {
          if (!lock) {
            resolve('busy');
            return undefined;
          }

          resolve(release);
          return holding;
        })
        .catch(() => resolve('unsettled'));
    } catch {
      resolve('unsettled');
    }
  });
}

/**
 * Takes the turn of a scenario of a run, in any tab: waits, telling
 * `onWait`, while another tab runs one, so one attempt of a run is live at
 * a time. Gives how to end the turn, or undefined at once where the browser
 * has no locks.
 */
export async function takeTurn(
  runId: string,
  onWait: () => void
): Promise<(() => void) | undefined> {
  let turn = await askTurn(runId, true);

  if (turn === 'busy') {
    onWait();
    turn = await askTurn(runId, false);
  }

  return typeof turn === 'function' ? turn : undefined;
}

/**
 * Whether a test of the run may be live: one opened that has not started
 * yet, a mark of it written in the last seconds, or its turn held or asked
 * for in any tab. While one is, a list starts no test, which would take the
 * test tab away, and lets no run go.
 */
export async function testIsLive(runId: string): Promise<boolean> {
  if (marksOf(runId).some(({ mark }) => mayRun(mark))) {
    return true;
  }

  try {
    const { held = [], pending = [] } = (await lockManager()?.query()) ?? {};

    return [...held, ...pending].some(({ name }) => name === turnLock(runId));
  } catch {
    return false;
  }
}

/**
 * Runs `act` while no scenario of the run runs, holding the turn until it is
 * done: `done`, `busy` (one runs; nothing ran) or `unsettled` (no locks;
 * nothing ran, and the caller acts as before, on what it reads).
 */
export async function whenIdle(
  runId: string,
  act: () => void | Promise<void>
): Promise<'done' | 'busy' | 'unsettled'> {
  const turn = await askTurn(runId, true);

  if (typeof turn !== 'function') {
    return turn;
  }

  try {
    await act();
  } finally {
    turn();
  }

  return 'done';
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
