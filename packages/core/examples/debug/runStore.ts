/**
 * What the device check keeps of its runs in this browser, and what one page
 * may change of it. Several tabs of the page share one `localStorage` and one
 * IndexedDB, so one tab acts at a time: the tab that holds the page's lock
 * (`cs3dDebug:page`) for as long as it is open. Another tab only says that
 * the check is open elsewhere, and reads and writes nothing. Where the
 * browser has no locks, a page keeps no run and lets nothing go but its own
 * run's results and pictures. Each run has keys of its own:
 *
 * - Each run has a record of its own (`cs3dDebug:run:<runId>`), written only
 *   by a page that holds the run.
 * - A page holds a run through the run's lock (`navigator.locks`): the page
 *   that runs a run that has not finished holds it alone, and the pages that
 *   show a finished run hold it together. A run (its record, its scenes'
 *   results and its pictures) is let go only by a page that holds it alone,
 *   so never while another page runs or shows it. A page settles which run
 *   it holds before it offers a control, goes on with a run or lets one go,
 *   and reads the record again once it holds the run.
 * - Each tab names the run it runs or shows in its own `sessionStorage`
 *   (`cs3dDebug:tabRun`), which a reload of the tab keeps, also when the
 *   browser stopped the tab: the page goes on with that run. A page that
 *   names no run of its own goes on with a run that did not finish and that
 *   no page holds (its tab was closed, or lost its name), or else shows the
 *   latest finished run; without locks it takes up no other tab's run.
 * - A submission ID is never lost to a run let go: the IDs of a run are kept
 *   as earlier IDs first, apart from the one the page showed as its own.
 *   A record, or an old list of IDs, is removed only once each ID it holds
 *   is stored in a key of its own: where the full storage refuses, after the
 *   run's scenes made room, the copy stays.
 * - The earlier submission IDs have a key each (`cs3dDebug:earlierId:<ID>`),
 *   added and removed alone, so no tab rewrites another's. The page shows
 *   some of them and counts the rest; none is dropped to keep the list
 *   short. An ID the browser keeps nowhere else stays in memory and in this
 *   tab's `sessionStorage` (`cs3dDebug:unkeptIds`), which a reload reads,
 *   until it can be stored; once another tab stores or dismisses it, the
 *   stored copy decides.
 *
 * DOM-free apart from `localStorage`, `sessionStorage` and `navigator.locks`.
 */
import { deletePictures } from '../renderingCheck/pictures';
import { clearRun } from '../renderingCheck/protocol';
import { SUBMISSION_ID, restoredRecord, storedRecord } from './runRecord';
import { CATALOG, PICTURE_SETS, SCENE_PREFIX } from './shared/reportFormat';
import type { PictureSet, RunRecord } from './types';

/** The record of a run: one key a run. */
const RUN_PREFIX = 'cs3dDebug:run:';
/** The one record a page of before kept, of the last run it started. */
const LEGACY_RUN_KEY = 'cs3dDebug:run';
/** The run this tab runs or shows, in the tab's own `sessionStorage`. */
const TAB_RUN_KEY = 'cs3dDebug:tabRun';
/** The earlier IDs this tab keeps in memory, in its own `sessionStorage`. */
const TAB_IDS_KEY = 'cs3dDebug:unkeptIds';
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
/** How long a page waits for the lock of its run that a reload let go. */
export const RELOAD_WAIT_MS = 2000;

const RUN_ID = /^[\da-f]{12}$/;
const SCENE_IDS = CATALOG.filter((entry) =>
  entry.id.startsWith(SCENE_PREFIX)
).map((entry) => entry.id.slice(SCENE_PREFIX.length));

type Submission = { id: string; pictures: PictureSet };

/** Earlier IDs this browser refused to keep, shown from here. */
const unkept = new Set<string>();
/** Whether the last save of the record was refused by the browser. */
let refused = false;
/** Whether this page keeps its run at all: not where the browser has no locks. */
let keeps = true;

/** The key of the record of a run. */
const runKey = (runId: string) => `${RUN_PREFIX}${runId}`;

/** True for the key of the record of this run, for the `storage` event. */
export const isRunKey = (key: string | null, runId: string) =>
  key === null || key === runKey(runId);

type Area = 'local' | 'tab';

/** This origin's storage, or this tab's; undefined where it is refused. */
function storageOf(area: Area): Storage | undefined {
  try {
    return area === 'local'
      ? localStorage
      : (globalThis as { sessionStorage?: Storage }).sessionStorage;
  } catch {
    return undefined;
  }
}

function getItem(key: string, area: Area = 'local'): string | null {
  try {
    return storageOf(area)?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function setItem(key: string, value: string, area: Area = 'local'): boolean {
  try {
    const storage = storageOf(area);

    storage?.setItem(key, value);

    return !!storage;
  } catch {
    return false;
  }
}

function removeItem(key: string, area: Area = 'local'): void {
  try {
    storageOf(area)?.removeItem(key);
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

/** A value of storage read as JSON, or undefined. */
function parsed(raw: string | null): unknown {
  try {
    return raw === null ? undefined : JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/** The submission a stored record holds: whole, and its ID alone. */
function storedSubmission(runId: string): {
  submission?: Submission;
  id?: string;
} {
  const value = parsed(getItem(runKey(runId)));

  return isObject(value)
    ? {
        submission: submissionOf(value.submission),
        id: submissionIdOf(value.submission),
      }
    : {};
}

/**
 * The record of a run as stored now: `missing`, `whole` (one the page can
 * show or go on with, `restoredRecord`) or `refused` (an older page's, one
 * of another form or one that is not whole), with what it holds.
 */
type Read =
  | { kind: 'missing' }
  | { kind: 'whole'; raw: string; record: RunRecord }
  | { kind: 'refused'; raw: string; saved: unknown };

function readRun(runId: string): Read {
  const raw = getItem(runKey(runId));

  if (raw === null) {
    return { kind: 'missing' };
  }

  const saved = parsed(raw);
  const record = restoredRecord(saved);

  return record && record.runId === runId
    ? { kind: 'whole', raw, record }
    : { kind: 'refused', raw, saved };
}

/** The runs with a record in this browser. */
function storedRunIds(): string[] {
  const ids: string[] = [];

  try {
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      const runId = key?.startsWith(RUN_PREFIX)
        ? key.slice(RUN_PREFIX.length)
        : undefined;

      if (runId && RUN_ID.test(runId)) {
        ids.push(runId);
      }
    }
  } catch {
    // A browser that refuses storage keeps none.
  }

  return ids;
}

/** The run this tab names, if any. */
function tabRun(): string | undefined {
  const runId = getItem(TAB_RUN_KEY, 'tab');

  return runId !== null && RUN_ID.test(runId) ? runId : undefined;
}

/** Names the run this tab runs or shows; none lets the name go. */
function nameTabRun(runId: string | undefined): void {
  if (runId) {
    setItem(TAB_RUN_KEY, runId, 'tab');
  } else {
    removeItem(TAB_RUN_KEY, 'tab');
  }
}

// ---------------------------------------------------------------------------
// The locks of a run

type LockMode = 'exclusive' | 'shared';

type LockManager = {
  request(
    name: string,
    options: { mode: LockMode; ifAvailable: boolean },
    callback: (lock: unknown) => unknown
  ): Promise<unknown>;
  query(): Promise<{ held?: Array<{ name?: string }> }>;
};

/** What asking for a lock gave: held, held by another page, or not known. */
type Settled = 'held' | 'busy' | 'unsettled';

/**
 * The lock the page that runs a run holds alone, as pages of before held
 * it: no other page goes on with the run meanwhile.
 */
const runLock = (runId: string) => `cs3dDebug:run:${runId}`;
/**
 * The lock every page that runs or shows a run holds, shared: a page lets
 * the run go only when it can hold this alone.
 */
const showLock = (runId: string) => `cs3dDebug:show:${runId}`;

/** The locks this page holds of each run it runs or shows. */
const holds = new Map<string, { show?: () => void; run?: () => void }>();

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
 * Asks for a lock while `end` is ahead, again every 250 ms while another
 * page holds it: how to let it go once granted, `busy` when another page
 * still holds it, `unsettled` when the browser has no locks or refuses them
 * to this page.
 */
async function ask(
  name: string,
  mode: LockMode,
  end: number
): Promise<(() => void) | 'busy' | 'unsettled'> {
  const locks = lockManager();

  if (!locks) {
    return 'unsettled';
  }

  for (;;) {
    const got = await new Promise<(() => void) | 'busy' | 'unsettled'>(
      (resolve) => {
        let release = () => {};
        const holding = new Promise<void>((done) => {
          release = done;
        });

        try {
          locks
            .request(name, { mode, ifAvailable: true }, (lock) => {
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
      }
    );

    if (got !== 'busy' || Date.now() >= end) {
      return got;
    }

    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

/** The lock of the page that acts, held for as long as that page is open. */
const PAGE_LOCK = 'cs3dDebug:page';

/**
 * Holds the page's lock for as long as this page is open, asking again
 * every 250 ms for up to `waitMs`: a reload of this tab lets the lock of
 * the page before go in a moment. `busy` when another tab holds it.
 */
async function holdPage(waitMs: number): Promise<Settled> {
  const locks = lockManager();

  if (!locks) {
    return 'unsettled';
  }

  const end = Date.now() + waitMs;

  for (;;) {
    const got = await new Promise<Settled>((resolve) => {
      try {
        locks
          .request(
            PAGE_LOCK,
            { mode: 'exclusive', ifAvailable: true },
            (lock) => {
              resolve(lock ? 'held' : 'busy');

              // Never let go: the browser does when the page goes.
              return lock ? new Promise(() => {}) : undefined;
            }
          )
          .catch(() => resolve('unsettled'));
      } catch {
        resolve('unsettled');
      }
    });

    if (got !== 'busy' || Date.now() >= end) {
      return got;
    }

    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

/**
 * Whether a page of an earlier version of the check, which takes no page
 * lock, runs or shows a run now: it holds a lock of that run.
 */
async function earlierPageOpen(): Promise<boolean> {
  try {
    const { held = [] } = (await lockManager()?.query()) ?? {};

    return held.some(({ name }) => /^cs3dDebug:(?:run|show):/.test(name ?? ''));
  } catch {
    return false;
  }
}

/** Lets go of every lock this page holds of a run. */
function release(runId: string): void {
  const held = holds.get(runId);

  holds.delete(runId);
  held?.run?.();
  held?.show?.();
}

/**
 * Holds a run, waiting up to `waitMs` while another page holds it: shown,
 * with the other pages that show it, and with `alone` also run, by this
 * page alone.
 */
async function hold(
  runId: string,
  alone: boolean,
  waitMs = 0
): Promise<Settled> {
  const end = Date.now() + waitMs;
  const held = holds.get(runId) ?? {};

  if (!held.show) {
    const show = await ask(showLock(runId), 'shared', end);

    if (typeof show !== 'function') {
      return show;
    }

    held.show = show;
    holds.set(runId, held);
  }

  if (alone && !held.run) {
    const run = await ask(runLock(runId), 'exclusive', end);

    if (typeof run !== 'function') {
      release(runId);
      return run;
    }

    held.run = run;
  }

  return 'held';
}

/**
 * Runs `act` while this page holds a run alone, when no other page runs or
 * shows it, asking again for up to `waitMs`, and holds it until `act` is
 * done: `done`, `busy` (another page holds it; nothing ran) or `unsettled`
 * (no locks; nothing ran).
 */
async function whenFree(
  runId: string,
  act: () => void | Promise<void>,
  waitMs = 0
): Promise<'done' | 'busy' | 'unsettled'> {
  const end = Date.now() + waitMs;
  const show = await ask(showLock(runId), 'exclusive', end);

  if (typeof show !== 'function') {
    return show;
  }

  try {
    // A page of before holds only this one while it runs the run.
    const run = await ask(runLock(runId), 'exclusive', end);

    if (typeof run !== 'function') {
      return run;
    }

    try {
      await act();
    } finally {
      run();
    }

    return 'done';
  } finally {
    show();
  }
}

// ---------------------------------------------------------------------------
// Earlier submission IDs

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

/** Keeps this tab's copy of the IDs kept in memory, which a reload reads. */
function mirrorUnkept(): void {
  if (unkept.size) {
    setItem(TAB_IDS_KEY, [...unkept].join(' '), 'tab');
  } else {
    removeItem(TAB_IDS_KEY, 'tab');
  }
}

/** An ID this page keeps in memory no longer: it is stored, or let go. */
function forgetUnkept(id: string | undefined): void {
  if (id !== undefined && unkept.delete(id)) {
    mirrorUnkept();
  }
}

/** An ID the browser keeps nowhere else: the page shows it from memory. */
function remember(id: string): void {
  if (SUBMISSION_ID.test(id) && !unkept.has(id)) {
    unkept.add(id);
    mirrorUnkept();
  }
}

/**
 * Stores an earlier ID in a key of its own; a stored one keeps its place.
 * False when the browser refuses.
 */
function storeEarlierId(id: string): boolean {
  if (!SUBMISSION_ID.test(id)) {
    return true;
  }

  const key = `${EARLIER_PREFIX}${id}`;

  if (getItem(key) !== null || setItem(key, String(Date.now()))) {
    forgetUnkept(id);
    return true;
  }

  return false;
}

/**
 * Keeps an earlier ID of which the browser has no other copy: in a key of
 * its own, or, where the browser refuses, in memory and in this tab's
 * `sessionStorage`, which a reload reads again. False when it is not stored.
 */
export function keepEarlierId(id: string): boolean {
  if (storeEarlierId(id)) {
    return true;
  }

  remember(id);

  return false;
}

/** Tries again to store the IDs kept in memory, once room was made. */
function storeUnkept(): void {
  [...unkept].forEach((id) => storeEarlierId(id));
}

/**
 * Takes up the IDs this tab kept in memory before a reload, stored now if
 * the room allows.
 */
function restoreUnkept(): void {
  const raw = getItem(TAB_IDS_KEY, 'tab');

  if (raw === null || raw.length > LEGACY_MAX) {
    return;
  }

  raw
    .split(' ')
    .filter((id) => SUBMISSION_ID.test(id))
    .forEach((id) => unkept.add(id));
  storeUnkept();
  mirrorUnkept();
}

/**
 * Reads the list a page of before kept into keys of their own, then removes
 * it only when every ID of it was kept and no page changed it meanwhile. A
 * list too long to read, or one whose IDs cannot all be kept, stays: it is
 * their copy, which the page shows, so none of them is kept in memory.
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
    all = storeEarlierId(id) && all;
  }

  if (all && getItem(LEGACY_EARLIER_KEY) === raw) {
    removeItem(LEGACY_EARLIER_KEY);
  }

  return ids;
}

/**
 * Every earlier submission ID not dismissed, in the order they were kept:
 * those in keys of their own, those of the old list that could not be
 * moved, and those kept in memory. An ID in memory that another tab stored
 * since is shown as stored.
 */
export function earlierIds(): string[] {
  const legacy = moveLegacyIds();
  const ids = storedEarlier();
  const order = [...ids.entries()].sort(
    ([a, at], [b, bt]) => at - bt || (a < b ? -1 : a > b ? 1 : 0)
  );

  [...unkept].filter((id) => ids.has(id)).forEach(forgetUnkept);

  return [...new Set([...order.map(([id]) => id), ...legacy, ...unkept])];
}

/**
 * Lets one earlier ID go, when the person dismisses it: its own key, its
 * copy in memory, the ID in an old list that could not be moved, if that
 * list is as it was read, and a finished run's record kept as its copy
 * (`letGo`), once no page holds the run. Every other ID stays, and one in
 * memory is stored now if the room made allows.
 */
export function dismissEarlierId(id: string): void {
  forgetUnkept(id);
  removeItem(`${EARLIER_PREFIX}${id}`);

  const raw = getItem(LEGACY_EARLIER_KEY);

  if (
    raw !== null &&
    raw.length <= LEGACY_MAX &&
    raw.split(' ').includes(id) &&
    getItem(LEGACY_EARLIER_KEY) === raw
  ) {
    const rest = raw.split(' ').filter((entry) => entry && entry !== id);

    if (rest.length) {
      setItem(LEGACY_EARLIER_KEY, rest.join(' '));
    } else {
      removeItem(LEGACY_EARLIER_KEY);
    }
  }

  storeUnkept();

  // Else a run let go later would keep the dismissed ID again.
  for (const runId of storedRunIds()) {
    if (!holds.has(runId) && storedSubmission(runId).id === id) {
      void whenFree(runId, async () => {
        const now = readRun(runId);

        if (
          now.kind === 'refused' ||
          (now.kind === 'whole' && now.record.finishedAt)
        ) {
          await letGo(runId, now, id);
        }
      });
    }
  }
}

/** True for a key of the earlier IDs, for the `storage` event. */
export const isEarlierKey = (key: string | null) =>
  key === null || key === LEGACY_EARLIER_KEY || key.startsWith(EARLIER_PREFIX);

/**
 * Another tab stored or let go of an earlier ID: this page no longer keeps
 * its own copy, and the stored one decides. For the `storage` event.
 */
export function earlierKeyChanged(key: string | null): void {
  if (key?.startsWith(EARLIER_PREFIX)) {
    forgetUnkept(key.slice(EARLIER_PREFIX.length));
  }
}

// ---------------------------------------------------------------------------
// Letting a run go

/**
 * Lets a run go while this page holds it alone, or as the run of this tab
 * where the browser has no locks: the submission IDs of its record and
 * `alsoId` are kept as earlier IDs first, apart from `shownId`, which this
 * page showed as its own; then its scenes' results and pictures go, unless
 * the check page names the run, and its record, while it is the one read.
 * An ID the full storage refuses is tried again once the scenes made room;
 * the record stays while it is the one copy of its ID, which the page then
 * shows from memory.
 */
async function letGo(
  runId: string,
  read: Read,
  shownId?: string,
  alsoId?: string
): Promise<void> {
  const saved =
    read.kind === 'whole'
      ? read.record
      : read.kind === 'refused'
        ? read.saved
        : undefined;
  const heldId = submissionIdOf(isObject(saved) ? saved.submission : undefined);
  const ids = [
    ...new Set(
      [heldId, alsoId].filter(
        (id): id is string => id !== undefined && id !== shownId
      )
    ),
  ];
  let refusedIds = ids.filter((id) => !storeEarlierId(id));

  if (clearRun(runId, SCENE_IDS, 'device check')) {
    await deletePictures(runId);
  }

  refusedIds = refusedIds.filter((id) => !storeEarlierId(id));

  if (
    read.kind !== 'missing' &&
    !refusedIds.includes(heldId as string) &&
    getItem(runKey(runId)) === read.raw
  ) {
    removeItem(runKey(runId));
    refusedIds = refusedIds.filter((id) => !storeEarlierId(id));
  }

  refusedIds.forEach(remember);
  storeUnkept();
}

/**
 * Lets this page's run go, when the person runs the check again or starts a
 * new one: this tab no longer names it and the page lets its locks go; then
 * the run, its record, scenes' results and pictures, go once no page runs or
 * shows it, with its submission IDs kept first (`letGo`). A run another page
 * runs or shows stays as it is. Where the browser has no locks, the run is
 * let go as the run of this tab. The ID this page showed as its own is let
 * go with the run, also from memory.
 */
export async function letRunGo(
  record: RunRecord,
  shownId?: string
): Promise<void> {
  const { runId } = record;
  const ownId = record.submission?.id;

  if (tabRun() === runId) {
    nameTabRun(undefined);
  }

  release(runId);
  forgetUnkept(shownId);

  // A moment for the browser to let go of this page's own locks.
  const outcome = await whenFree(
    runId,
    () => letGo(runId, readRun(runId), shownId, ownId),
    600
  );

  if (outcome === 'unsettled') {
    await letGo(runId, readRun(runId), shownId, ownId);
  } else if (
    outcome === 'busy' &&
    ownId &&
    ownId !== shownId &&
    storedSubmission(runId).id !== ownId
  ) {
    // Another page holds the run, whose record lacks this page's ID.
    keepEarlierId(ownId);
  }
}

// ---------------------------------------------------------------------------
// The run a page holds

/**
 * Moves the record a page of before kept in its one key into the key of its
 * run, once no page holds the run: a page of before that runs it keeps it
 * as it is, and so does a browser without locks while the run has not
 * finished. A record this page cannot restore is let go, its submission ID
 * kept: then the page says so (true).
 */
async function moveLegacyRun(): Promise<boolean> {
  const raw = getItem(LEGACY_RUN_KEY);
  const saved = parsed(raw);

  if (
    raw === null ||
    !isObject(saved) ||
    saved.kind !== 'cornerstone-debug-run'
  ) {
    // Not a record of this page: nothing of it is read.
    return false;
  }

  const record = restoredRecord(saved);
  const runId =
    typeof saved.runId === 'string' && RUN_ID.test(saved.runId)
      ? saved.runId
      : undefined;
  let older = false;
  const move = async () => {
    // Another page wrote since: it is the one of the run.
    if (getItem(LEGACY_RUN_KEY) !== raw) {
      return;
    }

    if (record && runId && getItem(runKey(runId)) === null) {
      if (setItem(runKey(runId), raw)) {
        removeItem(LEGACY_RUN_KEY);
      }

      return;
    }

    // Not restorable, or moved before: its submission ID is kept first.
    const id = submissionIdOf(saved.submission);
    let kept = id === undefined || storeEarlierId(id);

    if (runId && !record && clearRun(runId, SCENE_IDS, 'device check')) {
      await deletePictures(runId);
    }

    kept ||= storeEarlierId(id as string);

    if (!kept) {
      // The one copy of an ID the full storage refuses: the record stays.
      remember(id as string);
      return;
    }

    if (getItem(LEGACY_RUN_KEY) === raw) {
      removeItem(LEGACY_RUN_KEY);
      storeUnkept();
    }

    older = !record;
  };
  const outcome = runId ? await whenFree(runId, move) : 'unsettled';

  if (outcome === 'unsettled' && (!record || record.finishedAt)) {
    await move();
  }

  return older;
}

/** What a page opens with: the run it holds now, and what it left. */
export type Opened = {
  /**
   * `acts`: this page holds the page's lock and keeps its run. `elsewhere`:
   * another tab acts, or a page of an earlier version runs or shows a run,
   * and this page reads and writes nothing. `unkept`: the browser has no
   * locks, so this page keeps no run and reads none.
   */
  mode: 'acts' | 'elsewhere' | 'unkept';
  /**
   * The run this page holds now: it goes on with one that has not finished,
   * which it runs alone, and shows one that has, with the other pages that
   * show it.
   */
  record?: RunRecord;
  /** A run this page could not restore was let go. */
  older: boolean;
  /**
   * The other runs no page runs or shows, let go in the background
   * (`sweep`): true when one was a record this page could not restore.
   */
  swept: Promise<boolean>;
};

/**
 * Holds a run as its record stands now, then reads the record again: a run
 * that finished meanwhile is held and shown as finished, one let go
 * meanwhile is none. A run that has not finished is run by this page alone,
 * once no other page runs it, waiting up to `waitMs`; a finished one is
 * shown with the other pages that show it. `own` is the run this tab names,
 * which settles whose it is where the browser has no locks; without locks no
 * other run that has not finished is taken up. A record this page cannot
 * restore is let go when this page holds it alone.
 */
async function settle(
  runId: string,
  waitMs: number,
  own: boolean,
  opened: Opened
): Promise<RunRecord | undefined> {
  const end = Date.now() + waitMs;

  // A record changes from not finished to finished once at most.
  for (let turn = 0; turn < 3; turn++) {
    const first = readRun(runId);

    if (first.kind === 'missing') {
      return undefined;
    }

    const finished = first.kind === 'whole' && !!first.record.finishedAt;
    const settled = await hold(runId, !finished, Math.max(0, end - Date.now()));

    if (settled === 'busy') {
      const now = readRun(runId);

      // It finished while this page waited: it is shown as finished.
      if (!finished && now.kind === 'whole' && now.record.finishedAt) {
        continue;
      }

      return undefined;
    }

    if (settled === 'unsettled' && !finished && !own) {
      return undefined;
    }

    // This page holds the run now (or names it, without locks): as it is now.
    const now = readRun(runId);

    if (now.kind === 'missing') {
      release(runId);
      return undefined;
    }

    if (now.kind === 'refused') {
      release(runId);

      // Let go alone: no page that shows it, nor one of before that runs it.
      const outcome = await whenFree(
        runId,
        () => letGo(runId, readRun(runId)),
        600
      );

      if (outcome === 'unsettled' && own) {
        await letGo(runId, readRun(runId));
      }

      opened.older ||= outcome === 'done' || (outcome === 'unsettled' && own);

      return undefined;
    }

    if (!!now.record.finishedAt !== finished) {
      // It finished while this page asked: held again as finished.
      release(runId);
      continue;
    }

    if (finished && holds.get(runId)?.run) {
      // Shown, not run: other pages may show it too.
      holds.get(runId)?.run?.();
      delete holds.get(runId)?.run;
    }

    return now.record;
  }

  release(runId);

  return undefined;
}

/** A newer record first: by when it finished, or started. */
const newestFirst =
  (by: 'finishedAt' | 'startedAt') =>
  (a: RunRecord, b: RunRecord): number =>
    (b[by] ?? '').localeCompare(a[by] ?? '') || b.runId.localeCompare(a.runId);

/**
 * Lets go every run no page runs or shows that has finished, or that this
 * page cannot restore, its submission ID kept (`letGo`), apart from `keep`,
 * the run of this page: a run that did not finish stays for its tab to go
 * on with. Without locks, no run of another tab is let go. True when one
 * was a record this page could not restore. Never throws.
 */
async function sweep(keep: string | undefined): Promise<boolean> {
  let older = false;

  if (!lockManager()) {
    return older;
  }

  try {
    for (const runId of storedRunIds()) {
      const read = readRun(runId);

      if (
        runId === keep ||
        holds.has(runId) ||
        (read.kind === 'whole' && !read.record.finishedAt)
      ) {
        continue;
      }

      await whenFree(runId, async () => {
        const now = readRun(runId);

        if (now.kind === 'refused') {
          older = true;
        }

        if (now.kind !== 'whole' || now.record.finishedAt) {
          await letGo(runId, now);
        }
      });
    }
  } catch {
    // What could not be read is left as it is.
  }

  return older;
}

/**
 * Whether this page acts, and the run it opens with, settled before the page
 * offers any control. A page acts once it holds the page's lock, which a
 * reload of this tab lets go in a moment; while another tab holds it, or a
 * page of an earlier version runs or shows a run, this page reads and writes
 * nothing; without locks, it keeps no run. The run a page that acts opens
 * with (`settle`): the run this tab names, which a reload goes on with, waiting
 * for this tab's earlier page to let it go; else a run that did not finish
 * and no page runs, newest first, which the page goes on with; else the
 * latest finished run, which it shows. The other runs no page holds are
 * then let go in the background (`sweep`), so the page waits for no
 * picture store. Records of a page of before are moved first. Never throws.
 */
export async function openRun(): Promise<Opened> {
  const opened: Opened = {
    mode: 'acts',
    older: false,
    swept: Promise.resolve(false),
  };
  const page = await holdPage(RELOAD_WAIT_MS);

  if (page === 'unsettled') {
    // No locks: nothing tells this page from another tab's, so it keeps no
    // run, reads none and lets none go.
    keeps = false;
    opened.mode = 'unkept';
    return opened;
  }

  if (page === 'busy' || (await earlierPageOpen())) {
    opened.mode = 'elsewhere';
    return opened;
  }

  try {
    restoreUnkept();
    moveLegacyIds();
    opened.older = await moveLegacyRun();

    const own = tabRun();

    if (own) {
      opened.record = await settle(own, RELOAD_WAIT_MS, true, opened);
    }

    if (!opened.record) {
      const records = storedRunIds()
        .map((runId) => readRun(runId))
        .flatMap((read) => (read.kind === 'whole' ? [read.record] : []));
      const candidates = [
        ...records
          .filter((record) => !record.finishedAt)
          .sort(newestFirst('startedAt')),
        ...records
          .filter((record) => record.finishedAt)
          .sort(newestFirst('finishedAt')),
      ];

      for (const candidate of candidates) {
        if (candidate.runId !== own) {
          opened.record = await settle(candidate.runId, 0, false, opened);
        }

        if (opened.record) {
          break;
        }
      }
    }

    nameTabRun(opened.record?.runId);
    opened.swept = sweep(opened.record?.runId);
  } catch {
    // What could not be read is left as it is.
  }

  return opened;
}

/**
 * Holds a new run of this page alone before its record is first written, so
 * no other page finds it unheld, and names it as this tab's run. False when
 * another page holds it.
 */
export async function claimRun(runId: string): Promise<boolean> {
  const settled = await hold(runId, true);

  nameTabRun(runId);

  return settled !== 'busy';
}

/**
 * The run of this page ended: from now on the page only shows it, with the
 * other pages that show it.
 */
export function runEnded(runId: string): void {
  const held = holds.get(runId);

  held?.run?.();
  delete held?.run;
}

/**
 * Keeps what recovery needs of this page's run (`storedRecord`) in the
 * run's own record, with a submission of the run another page made and the
 * stored record holds; a different submission the stored record holds is
 * kept as an earlier ID first, and so is the run's own when the browser
 * refuses its record. True when it wrote.
 */
export function saveRun(record: RunRecord): boolean {
  if (!keeps) {
    // No record of the run: its submission ID alone is kept.
    if (record.submission) {
      keepEarlierId(record.submission.id);
    }

    return false;
  }

  const now = storedSubmission(record.runId);

  if (now.id && now.id !== record.submission?.id) {
    if (now.submission && !record.submission) {
      record.submission = { ...now.submission };
    } else {
      keepEarlierId(now.id);
    }
  }

  if (setItem(runKey(record.runId), JSON.stringify(storedRecord(record)))) {
    refused = false;

    return true;
  }

  refused = true;

  if (record.submission) {
    keepEarlierId(record.submission.id);
  }

  return false;
}

/**
 * Gives the record a submission of its run that another page made and the
 * stored record holds: the page then shows it rather than send the run
 * again. True when it gave one.
 */
export function adoptSubmission(record: RunRecord): boolean {
  const now = storedSubmission(record.runId);

  if (record.submission || !now.submission) {
    return false;
  }

  record.submission = { ...now.submission };

  return true;
}

/**
 * Whether the record of this page's run is kept: `refused` when the browser
 * refused it, `unkept` where it has no locks and the page keeps none.
 */
export function saveState(): 'kept' | 'refused' | 'unkept' {
  return !keeps ? 'unkept' : refused ? 'refused' : 'kept';
}
