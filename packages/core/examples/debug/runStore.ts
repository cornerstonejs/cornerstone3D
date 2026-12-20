/**
 * What the device check keeps of its runs in this browser, and what one tab
 * may change of it. Several tabs of the page share one `localStorage` and
 * one IndexedDB, so each writes and removes only what is its own, read
 * again at the time it writes:
 *
 * - The record of the run (`cs3dDebug:run`) belongs to the tab that started
 *   or restored that run. A tab writes it only while the stored record is
 *   empty, unreadable or of its own run, and removes it only while it is of
 *   its own run. Starting a run is the one write that takes the place of
 *   another run's record: that run's submission ID is kept first, and its
 *   results and pictures stay, as another tab may still show them.
 * - A submission ID is never lost to another tab's write: a record of the
 *   same run that holds one this tab never showed gives it to this tab; one
 *   that another write would replace becomes an earlier ID.
 * - A run that has not finished is run by one tab at a time: that tab holds
 *   the run's lock (`navigator.locks`) until the run ends, and another tab
 *   that finds the run while the lock is held leaves it alone.
 * - The earlier submission IDs, of runs let go, have a key each
 *   (`cs3dDebug:earlierId:<ID>`), added and removed alone, so no tab
 *   rewrites another's. The page shows some of them and counts the rest;
 *   none is dropped to keep the list short. An ID the browser refuses to
 *   keep stays in memory for this page.
 *
 * DOM-free apart from `localStorage` and `navigator.locks`.
 */
import { deletePictures } from '../renderingCheck/pictures';
import { clearRun } from '../renderingCheck/protocol';
import { SUBMISSION_ID, restoredRecord, storedRecord } from './runRecord';
import { CATALOG, PICTURE_SETS, SCENE_PREFIX } from './shared/reportFormat';
import type { PictureSet, RunRecord } from './types';

export const RUN_KEY = 'cs3dDebug:run';
/** One key for each earlier submission ID, its value the time it was kept. */
const EARLIER_PREFIX = 'cs3dDebug:earlierId:';
/**
 * The list of earlier IDs in one key, as a page of before kept them: read
 * once into keys of their own, then removed if no page changed it since.
 */
const LEGACY_EARLIER_KEY = 'cs3dDebug:earlierSubmission';
/** The longest list of that key read: longer, it is left as it is. */
const LEGACY_MAX = 64_000;
/** The earlier IDs the page shows at once; the others are counted. */
export const EARLIER_SHOWN = 20;
/** How long a page waits for the lock of a run a reload let go. */
export const RELOAD_WAIT_MS = 2000;

const RUN_ID = /^[\da-f]{12}$/;
const SCENE_IDS = CATALOG.filter((entry) =>
  entry.id.startsWith(SCENE_PREFIX)
).map((entry) => entry.id.slice(SCENE_PREFIX.length));

type Submission = { id: string; pictures: PictureSet };

/**
 * What a stored record says of whose run it is, and its submission: whole,
 * to show, and its ID alone, to keep.
 */
type Stored = {
  raw: string | null;
  runId?: string;
  submission?: Submission;
  submissionId?: string;
};

/** Earlier IDs this browser refused to keep, shown from here. */
const unkept = new Set<string>();
/** Whether the last save of the record was refused by the browser. */
let refused = false;
/** Whether another tab's run took the place of this tab's record. */
let displaced = false;

function getItem(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function setItem(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function removeItem(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // Nothing kept, nothing to remove.
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The ID of a submission of a record, of any revision, when it is one. */
function submissionIdOf(value: unknown): string | undefined {
  return isObject(value) &&
    typeof value.id === 'string' &&
    SUBMISSION_ID.test(value.id)
    ? value.id
    : undefined;
}

/** A submission as a record of this revision keeps it, or undefined. */
function submissionOf(value: unknown): Submission | undefined {
  const id = submissionIdOf(value);
  const pictures = (value as { pictures?: unknown } | undefined)?.pictures;

  return id !== undefined &&
    typeof pictures === 'string' &&
    Object.hasOwn(PICTURE_SETS, pictures)
    ? { id, pictures: pictures as PictureSet }
    : undefined;
}

/** The stored record as it is now: its run and its submission, if any. */
function stored(): Stored {
  const raw = getItem(RUN_KEY);

  if (raw === null) {
    return { raw };
  }

  try {
    const value: unknown = JSON.parse(raw);

    if (!isObject(value)) {
      return { raw };
    }

    return {
      raw,
      runId:
        typeof value.runId === 'string' && RUN_ID.test(value.runId)
          ? value.runId
          : undefined,
      submission: submissionOf(value.submission),
      submissionId: submissionIdOf(value.submission),
    };
  } catch {
    return { raw };
  }
}

/** The earlier IDs stored in keys of their own, with when each was kept. */
function storedEarlier(): Map<string, number> {
  const ids = new Map<string, number>();

  try {
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);

      if (key?.startsWith(EARLIER_PREFIX)) {
        const id = key.slice(EARLIER_PREFIX.length);

        if (SUBMISSION_ID.test(id)) {
          const at = Number(getItem(key));

          ids.set(id, Number.isFinite(at) ? at : 0);
        }
      }
    }
  } catch {
    // A browser that refuses storage keeps none.
  }

  return ids;
}

/**
 * Keeps an earlier ID in a key of its own; a kept one keeps its place.
 * False when the browser refuses, and the page then shows it from memory.
 */
export function keepEarlierId(id: string): boolean {
  if (!SUBMISSION_ID.test(id)) {
    return true;
  }

  const key = `${EARLIER_PREFIX}${id}`;

  if (getItem(key) !== null || setItem(key, String(Date.now()))) {
    unkept.delete(id);
    return true;
  }

  unkept.add(id);

  return false;
}

/**
 * Reads the list a page of before kept into keys of their own, then removes
 * it only when every ID of it was kept and no page changed it meanwhile. A
 * list too long to read, or one whose IDs cannot all be kept, stays.
 */
function moveLegacyIds(): string[] {
  const raw = getItem(LEGACY_EARLIER_KEY);

  if (raw === null || raw.length > LEGACY_MAX) {
    return [];
  }

  const ids = [
    ...new Set(raw.split(' ').filter((id) => SUBMISSION_ID.test(id))),
  ];
  let all = true;

  for (const id of ids) {
    all = keepEarlierId(id) && all;
  }

  if (all && getItem(LEGACY_EARLIER_KEY) === raw) {
    removeItem(LEGACY_EARLIER_KEY);
  }

  return ids;
}

/**
 * Every earlier submission ID not dismissed, in the order they were kept:
 * those in keys of their own, those of the old list that could not be
 * moved, and those the browser refused to keep.
 */
export function earlierIds(): string[] {
  const legacy = moveLegacyIds();
  const ids = storedEarlier();
  const order = [...ids.entries()].sort(
    ([a, at], [b, bt]) => at - bt || (a < b ? -1 : a > b ? 1 : 0)
  );

  return [...new Set([...order.map(([id]) => id), ...legacy, ...unkept])];
}

/**
 * Lets one earlier ID go, when the person dismisses it: its own key, and
 * the ID in an old list that could not be moved, if that list is as it
 * was read. Every other ID stays.
 */
export function dismissEarlierId(id: string): void {
  unkept.delete(id);
  removeItem(`${EARLIER_PREFIX}${id}`);

  const raw = getItem(LEGACY_EARLIER_KEY);

  if (raw === null || raw.length > LEGACY_MAX || !raw.split(' ').includes(id)) {
    return;
  }

  const rest = raw.split(' ').filter((entry) => entry && entry !== id);

  if (getItem(LEGACY_EARLIER_KEY) === raw) {
    if (rest.length) {
      setItem(LEGACY_EARLIER_KEY, rest.join(' '));
    } else {
      removeItem(LEGACY_EARLIER_KEY);
    }
  }
}

/** True for a key of the earlier IDs, for the `storage` event. */
export const isEarlierKey = (key: string | null) =>
  key === null || key === LEGACY_EARLIER_KEY || key.startsWith(EARLIER_PREFIX);

/**
 * Lets the run of a record this page cannot restore go: its submission ID
 * kept first, then the record only while it is the one read, and its
 * scenes' results and pictures unless the check page names the run. An ID
 * the full storage refused is tried again once the record made room.
 */
function forgetOlderRun(saved: Record<string, unknown>, raw: string): void {
  const id = submissionIdOf(saved.submission);
  const kept = id === undefined || keepEarlierId(id);

  // Another tab wrote since: that record is not this page's to let go.
  if (getItem(RUN_KEY) !== raw) {
    return;
  }

  removeItem(RUN_KEY);

  if (
    typeof saved.runId === 'string' &&
    RUN_ID.test(saved.runId) &&
    clearRun(saved.runId, SCENE_IDS, 'device check')
  ) {
    void deletePictures(saved.runId);
  }

  if (!kept) {
    keepEarlierId(id as string);
  }
}

/**
 * The run this browser keeps, when it is whole, of this revision and one the
 * page can show or go on with (`restoredRecord`): any other, an older page's,
 * one of another form or one that is not whole, is let go before the page
 * shows, resumes, copies or sends anything of it, its submission ID kept.
 * Nothing of it throws.
 */
export function loadRun(): { record?: RunRecord; older: boolean } {
  moveLegacyIds();

  const raw = getItem(RUN_KEY);

  if (raw === null) {
    return { older: false };
  }

  let saved: unknown;

  try {
    saved = JSON.parse(raw);
  } catch {
    // Not JSON: nothing of it can be read, and no tab can hold it.
    if (getItem(RUN_KEY) === raw) {
      removeItem(RUN_KEY);
    }

    return { older: false };
  }

  if (!isObject(saved) || saved.kind !== 'cornerstone-debug-run') {
    return { older: false };
  }

  const record = restoredRecord(saved);

  if (record) {
    return { record, older: false };
  }

  forgetOlderRun(saved, raw);

  return { older: true };
}

/**
 * Keeps what recovery needs of this tab's run (`storedRecord`), and gives
 * the record a submission of its run another tab made. Writes only while
 * the stored record is empty, unreadable or of this run; `start`, for a run
 * that starts now, takes the place of another run's record, whose
 * submission ID it keeps first. A submission of this run that the stored
 * record would lose becomes an earlier ID, as does this run's own when its
 * record cannot be written. True when it wrote.
 */
export function saveRun(
  record: RunRecord,
  { start = false }: { start?: boolean } = {}
): boolean {
  const now = stored();

  if (now.runId && now.runId !== record.runId) {
    if (!start) {
      displaced = true;

      if (record.submission) {
        keepEarlierId(record.submission.id);
      }

      return false;
    }
  }

  if (now.submissionId && now.submissionId !== record.submission?.id) {
    if (now.runId === record.runId && now.submission && !record.submission) {
      record.submission = { ...now.submission };
    } else {
      keepEarlierId(now.submissionId);
    }
  }

  if (setItem(RUN_KEY, JSON.stringify(storedRecord(record)))) {
    refused = false;
    displaced = false;

    return true;
  }

  refused = true;

  if (record.submission) {
    keepEarlierId(record.submission.id);
  }

  return false;
}

/**
 * Gives the record a submission of its run that another tab made and the
 * stored record holds: the page then shows it rather than send the run
 * again. True when it gave one.
 */
export function adoptSubmission(record: RunRecord): boolean {
  const now = stored();

  if (record.submission || now.runId !== record.runId || !now.submission) {
    return false;
  }

  record.submission = { ...now.submission };

  return true;
}

/**
 * Lets this tab's run go, when the person runs the check again or a new run
 * starts: the record only while it is of this run; then the run's scenes'
 * results and pictures, unless the check page names the run. A record of
 * another run stays. A submission ID of the run that this tab did not show
 * the person (`shownId`), its own or one another tab saved, is kept as an
 * earlier ID first.
 */
export function letRunGo(record: RunRecord, shownId?: string): void {
  const now = stored();

  if (record.submission && record.submission.id !== shownId) {
    keepEarlierId(record.submission.id);
  }

  if (now.runId === record.runId) {
    if (now.submissionId && now.submissionId !== shownId) {
      keepEarlierId(now.submissionId);
    }

    removeItem(RUN_KEY);
  }

  if (clearRun(record.runId, SCENE_IDS, 'device check')) {
    void deletePictures(record.runId);
  }
}

/**
 * Whether the record of this tab's run is kept: `refused` when the browser
 * refused the last save, `displaced` when another tab's run took its place.
 */
export function saveState(): 'kept' | 'refused' | 'displaced' {
  return refused ? 'refused' : displaced ? 'displaced' : 'kept';
}

// ---------------------------------------------------------------------------
// One tab runs a run

type LockManager = {
  request(
    name: string,
    options: { ifAvailable: boolean },
    callback: (lock: unknown) => unknown
  ): Promise<unknown>;
};

/** The lock this page holds, with how to let it go. */
let held: { runId: string; release: () => void } | undefined;

const lockName = (runId: string) => `cs3dDebug:run:${runId}`;

/** The lock of a run if it is free now: how to let it go, else undefined. */
function tryLock(
  locks: LockManager,
  runId: string
): Promise<(() => void) | undefined> {
  return new Promise((resolve) => {
    let release = () => {};
    const holding = new Promise<void>((done) => {
      release = done;
    });

    locks
      .request(lockName(runId), { ifAvailable: true }, (lock) => {
        if (!lock) {
          resolve(undefined);
          return undefined;
        }

        resolve(release);
        return holding;
      })
      // A browser that refuses locks to this page: as a page alone.
      .catch(() => resolve(() => {}));
  });
}

/**
 * Holds the lock of a run while this page runs it, so another tab leaves
 * the run alone; waits up to `waitMs` for a page this tab reloaded to let
 * it go. False when another tab holds it. A browser without locks is taken
 * as one tab, as before.
 */
export async function holdRun(runId: string, waitMs = 0): Promise<boolean> {
  if (held?.runId === runId) {
    return true;
  }

  releaseRun();

  const locks = (globalThis.navigator as { locks?: LockManager } | undefined)
    ?.locks;

  if (typeof locks?.request !== 'function') {
    return true;
  }

  const end = Date.now() + waitMs;

  for (;;) {
    const release = await tryLock(locks, runId);

    if (release) {
      held = { runId, release };
      return true;
    }

    if (Date.now() >= end) {
      return false;
    }

    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

/** Lets the lock of the run go: the run ended, or the page let it go. */
export function releaseRun(): void {
  held?.release();
  held = undefined;
}
