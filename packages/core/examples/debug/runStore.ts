/**
 * What the device check keeps of its run in this browser, and which page
 * may change it. Tabs of the page share one `localStorage` and one
 * IndexedDB, so one tab acts at a time: the tab that holds the page's lock
 * (`cs3dDebug:page`) for as long as it is open, also while it only shows a
 * report. Another tab only says that the check is open elsewhere, and reads
 * and writes nothing. Where the browser has no locks, a page keeps no run
 * and lets nothing go but its own run's results and pictures.
 *
 * - The browser keeps one run, the latest started (`cs3dDebug:latestRun`).
 *   A page that acts goes on with it when it did not finish, after a reload
 *   or once its tab is gone, and shows it when it did. A new run, or Run
 *   again, lets it go first, with its scenes' results and pictures.
 * - Each tab names the run it ran or showed in its own `sessionStorage`
 *   (`cs3dDebug:tabRun`): a page whose tab named a run the browser keeps no
 *   more says so before it shows another.
 * - The records of earlier versions of the page, one key (`cs3dDebug:run`,
 *   up to 6.0.0-beta.17) or one a run (`cs3dDebug:run:<runId>`,
 *   6.0.0-beta.18), are never shown or gone on with: each is let go once its
 *   submission ID is kept as an earlier ID; while the full storage refuses
 *   the ID, the record stays as its copy.
 * - A submission ID is never lost to a run let go: the IDs of a run are kept
 *   as earlier IDs first, apart from the one the page showed as its own.
 * - The earlier submission IDs have a key each (`cs3dDebug:earlierId:<ID>`),
 *   added and removed alone. The page shows some of them and counts the
 *   rest; none is dropped to keep the list short. An ID the browser keeps
 *   nowhere else stays in memory and in this tab's `sessionStorage`
 *   (`cs3dDebug:unkeptIds`), which a reload reads, until it can be stored.
 *
 * DOM-free apart from `localStorage`, `sessionStorage` and `navigator.locks`.
 */
import { deletePictures } from '../renderingCheck/pictures';
import { clearRun } from '../renderingCheck/protocol';
import { SUBMISSION_ID, restoredRecord, storedRecord } from './runRecord';
import { CATALOG, SCENE_PREFIX } from './shared/reportFormat';
import type { RunRecord } from './types';

/** The run this browser keeps: the latest started. */
const RUN_KEY = 'cs3dDebug:latestRun';
/** The one record of pages up to 6.0.0-beta.17. */
const OLD_RUN_KEY = 'cs3dDebug:run';
/** The records of 6.0.0-beta.18, one a run. */
const OLD_RUN_PREFIX = 'cs3dDebug:run:';
/** The run this tab ran or showed, in the tab's own `sessionStorage`. */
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
/** How long a page waits for the page's lock that a reload let go. */
export const RELOAD_WAIT_MS = 2000;
/** The lock of the page that acts, held for as long as that page is open. */
const PAGE_LOCK = 'cs3dDebug:page';

const RUN_ID = /^[\da-f]{12}$/;
const SCENE_IDS = CATALOG.filter((entry) =>
  entry.id.startsWith(SCENE_PREFIX)
).map((entry) => entry.id.slice(SCENE_PREFIX.length));

/** Earlier IDs this browser refused to keep, shown from here. */
const unkept = new Set<string>();
/** Whether the last save of the record was refused by the browser. */
let refused = false;
/** Whether this page keeps its run at all: not where the browser has no locks. */
let keeps = true;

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

/** A value of storage read as JSON, or undefined. */
function parsed(raw: string | null): unknown {
  try {
    return raw === null ? undefined : JSON.parse(raw);
  } catch {
    return undefined;
  }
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
// The page's lock

type LockManager = {
  request(
    name: string,
    options: { ifAvailable: boolean },
    callback: (lock: unknown) => unknown
  ): Promise<unknown>;
  query(): Promise<{ held?: Array<{ name?: string }> }>;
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
 * Holds the page's lock for as long as this page is open, asking again
 * every 250 ms for up to `waitMs`: a reload of this tab lets the lock of
 * the page before go in a moment. `busy` while another tab holds it,
 * `unsettled` where the browser has no locks or refuses them to this page.
 */
async function holdPage(
  waitMs: number
): Promise<'held' | 'busy' | 'unsettled'> {
  const locks = lockManager();

  if (!locks) {
    return 'unsettled';
  }

  const end = Date.now() + waitMs;

  for (;;) {
    const got = await new Promise<'held' | 'busy' | 'unsettled'>((resolve) => {
      try {
        locks
          .request(PAGE_LOCK, { ifAvailable: true }, (lock) => {
            resolve(lock ? 'held' : 'busy');

            // Never let go: the browser does when the page goes.
            return lock ? new Promise(() => {}) : undefined;
          })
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
 * list is as it was read, and a record of an earlier version kept as its
 * copy. Every other ID stays, and one in memory is stored now if the room
 * made allows.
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

  // An old record kept as the ID's one copy goes with it: else a later load
  // would show the dismissed ID again.
  if (keeps) {
    for (const key of oldRecordKeys()) {
      const saved = parsed(getItem(key));

      if (isObject(saved) && submissionIdOf(saved.submission) === id) {
        removeItem(key);
      }
    }
  }

  storeUnkept();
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
// The run

/** The keys of the records of earlier versions of the page. */
function oldRecordKeys(): string[] {
  const keys = [OLD_RUN_KEY];

  try {
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);

      if (
        key?.startsWith(OLD_RUN_PREFIX) &&
        RUN_ID.test(key.slice(OLD_RUN_PREFIX.length))
      ) {
        keys.push(key);
      }
    }
  } catch {
    // A browser that refuses storage keeps none.
  }

  return keys;
}

/**
 * Lets a record go that this page does not show or go on with: one of an
 * earlier version, or one it cannot restore. Its scenes' results and
 * pictures go first, which makes room, then its submission ID is kept as an
 * earlier ID, and only then the record goes. While the full storage refuses
 * the ID, the record stays as the ID's one copy and the ID is shown. True
 * when it was a record of this page: the page says it was cleared.
 */
async function letRecordGo(key: string): Promise<boolean> {
  const saved = parsed(getItem(key));

  if (!isObject(saved) || saved.kind !== 'cornerstone-debug-run') {
    // Not a record of this page: nothing of it is read.
    return false;
  }

  if (
    typeof saved.runId === 'string' &&
    RUN_ID.test(saved.runId) &&
    clearRun(saved.runId, SCENE_IDS, 'device check')
  ) {
    await deletePictures(saved.runId);
  }

  const id = submissionIdOf(saved.submission);

  if (id !== undefined && !storeEarlierId(id)) {
    remember(id);
  } else {
    removeItem(key);
  }

  return true;
}

/** What a page opens with: whether it acts, and the run it holds. */
export type Opened = {
  /**
   * `acts`: this page holds the page's lock and keeps the run. `elsewhere`:
   * another tab acts, or a page of an earlier version runs or shows a run,
   * and this page reads and writes nothing. `unkept`: the browser has no
   * locks, so this page keeps no run and reads none.
   */
  mode: 'acts' | 'elsewhere' | 'unkept';
  /**
   * The run the browser keeps: the page goes on with it when it did not
   * finish, and shows it when it did.
   */
  record?: RunRecord;
  /** A record this page does not show or go on with was let go. */
  older: boolean;
  /** The run this tab named before is kept no more. */
  tabRunGone: boolean;
};

/**
 * Whether this page acts, and the run it opens with, settled before the
 * page offers any control. A page acts once it holds the page's lock, which
 * a reload of this tab lets go in a moment; while another tab holds it, or a
 * page of an earlier version runs or shows a run, this page reads and writes
 * nothing; without locks, it keeps no run. A page that acts lets the
 * records of earlier versions go, their submission IDs kept, and opens with
 * the run the browser keeps, when it can restore it. Never throws.
 */
export async function openRun(): Promise<Opened> {
  const opened: Opened = { mode: 'acts', older: false, tabRunGone: false };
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

    for (const key of oldRecordKeys()) {
      opened.older = (await letRecordGo(key)) || opened.older;
    }

    const record = restoredRecord(parsed(getItem(RUN_KEY)));

    if (record) {
      opened.record = record;
    } else {
      opened.older = (await letRecordGo(RUN_KEY)) || opened.older;
    }

    const named = tabRun();

    opened.tabRunGone = named !== undefined && named !== record?.runId;
    nameTabRun(record?.runId);
  } catch {
    // What could not be read is left as it is.
  }

  return opened;
}

/** A new run of this page: this tab names it, as its record will. */
export function startRun(record: RunRecord): void {
  if (keeps) {
    nameTabRun(record.runId);
  }
}

/**
 * Keeps what recovery needs of this page's run (`storedRecord`), as the run
 * the browser keeps; its submission ID is also kept as an earlier ID when
 * the browser refuses the record. True when it wrote.
 */
export function saveRun(record: RunRecord): boolean {
  if (!keeps) {
    // No record of the run: its submission ID alone is kept.
    if (record.submission) {
      keepEarlierId(record.submission.id);
    }

    return false;
  }

  if (setItem(RUN_KEY, JSON.stringify(storedRecord(record)))) {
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
 * Lets this page's run go, when the person runs the check again or starts a
 * new one: its submission ID first, as an earlier ID, unless this page
 * showed it (`shownId`); then its record, while it is the run the browser
 * keeps and its ID is kept; then its scenes' results and pictures, unless
 * the check page names the run. Where the browser has no locks, the page
 * kept no record, and the run's results and pictures are its own.
 */
export async function letRunGo(
  record: RunRecord,
  shownId?: string
): Promise<void> {
  const { runId } = record;
  const id = record.submission?.id;
  const kept = id === undefined || id === shownId || keepEarlierId(id);

  forgetUnkept(shownId);

  if (tabRun() === runId) {
    nameTabRun(undefined);
  }

  if (keeps && kept) {
    const saved = parsed(getItem(RUN_KEY));

    if (isObject(saved) && saved.runId === runId) {
      removeItem(RUN_KEY);
    }
  }

  if (clearRun(runId, SCENE_IDS, 'device check')) {
    await deletePictures(runId);
  }

  storeUnkept();
}

/**
 * Whether the record of this page's run is kept: `refused` when the browser
 * refused it, `unkept` where it has no locks and the page keeps none.
 */
export function saveState(): 'kept' | 'refused' | 'unkept' {
  return !keeps ? 'unkept' : refused ? 'refused' : 'kept';
}
