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
 * - The record of the run is what the page last wrote, or nothing: a write
 *   the browser refuses removes it, and the page keeps the run no more and
 *   says so.
 * - Each tab names the run it ran or showed in its own `sessionStorage`
 *   (`cs3dDebug:tabRun`): a page whose tab named a run the browser keeps no
 *   more says so before it shows another, at each load, until the tab
 *   starts a run, goes on with one or lets one go.
 * - A submission ID has a key of its own (`cs3dDebug:earlierId:<ID>`) from
 *   the moment its run is sent: the page shows the IDs of runs other than
 *   its own until the person dismisses each, which removes its key and
 *   keeps that it was dismissed (`cs3dDebug:dismissed:<ID>`), so that no
 *   copy of an earlier version brings it back. An ID the browser refuses to
 *   keep is shown with a note to copy it now.
 * - The records of earlier versions of the page, one key (`cs3dDebug:run`,
 *   up to 6.0.0-beta.17) or one a run (`cs3dDebug:run:<runId>`,
 *   6.0.0-beta.18), are never shown or gone on with: each goes once its
 *   submission ID has a key, its scenes and pictures first. While the full
 *   storage refuses the ID, the record stays as the ID's one copy and the
 *   ID is shown; so are the IDs a tab of 6.0.0-beta.18 kept in its
 *   `sessionStorage` (`cs3dDebug:unkeptIds`). A page without locks keeps
 *   and shows their IDs too, and lets no record go.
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
/** The IDs a tab of 6.0.0-beta.18 kept in its own `sessionStorage`. */
const OLD_TAB_IDS_KEY = 'cs3dDebug:unkeptIds';
/** The run this tab ran or showed, in the tab's own `sessionStorage`. */
const TAB_RUN_KEY = 'cs3dDebug:tabRun';
/** One key for each submission ID, its value the time it was kept. */
const ID_PREFIX = 'cs3dDebug:earlierId:';
/**
 * One key for each submission ID the person dismissed: no copy of an
 * earlier version brings it back. As long as the ID's own key, and shorter
 * of value, so it fits where that key was.
 */
const DISMISSED_PREFIX = 'cs3dDebug:dismissed:';
/** The earlier IDs the page shows at once; the others are counted. */
export const EARLIER_SHOWN = 20;
/** How long a page waits for the page's lock that a reload let go. */
const RELOAD_WAIT_MS = 2000;
/** The lock of the page that acts, held for as long as that page is open. */
const PAGE_LOCK = 'cs3dDebug:page';

const RUN_ID = /^[\da-f]{12}$/;
const SCENE_IDS = CATALOG.filter((entry) =>
  entry.id.startsWith(SCENE_PREFIX)
).map((entry) => entry.id.slice(SCENE_PREFIX.length));

/** Whether this page keeps its run at all: not where the browser has no locks. */
let keeps = true;
/** The run whose record this page writes: none once a write was refused. */
let kept: string | undefined;
/** Whether the browser refused a write of this page's run. */
let refused = false;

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

/** The keys of this origin's storage with this start. */
function keysWith(start: string): string[] {
  const keys: string[] = [];

  try {
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);

      if (key?.startsWith(start)) {
        keys.push(key);
      }
    }
  } catch {
    // A browser that refuses storage keeps none.
  }

  return keys;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A value of storage read as JSON, or undefined. */
function parsed(raw: string | null): unknown {
  try {
    return raw === null ? undefined : JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/** The submission ID a stored record of any version holds, if any. */
function idOfRecord(value: unknown): string | undefined {
  const id =
    isObject(value) && isObject(value.submission)
      ? value.submission.id
      : undefined;

  return typeof id === 'string' && SUBMISSION_ID.test(id) ? id : undefined;
}

/** The IDs of a list of 6.0.0-beta.18, kept in a tab's `sessionStorage`. */
const listedIds = (raw: string | null) =>
  (raw ?? '').split(' ').filter((id) => SUBMISSION_ID.test(id));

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

/** Lets go of the page's lock while this page holds it; else undefined. */
let letPageGo: (() => void) | undefined;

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

            // Held until the page goes, when the browser lets it go, or
            // until the page gives way to a page of an earlier version.
            return lock
              ? new Promise<void>((release) => {
                  letPageGo = release;
                })
              : undefined;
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
// Submission IDs

/** Whether the person dismissed this submission ID. */
const dismissed = (id: string) => getItem(`${DISMISSED_PREFIX}${id}`) !== null;

/**
 * Keeps a submission ID in a key of its own; a kept one keeps its place,
 * and a dismissed one stays dismissed. False when the browser refuses: the
 * page then asks the person to copy it.
 */
export function keepEarlierId(id: string): boolean {
  if (!SUBMISSION_ID.test(id) || dismissed(id)) {
    return true;
  }

  const key = `${ID_PREFIX}${id}`;

  return getItem(key) !== null || setItem(key, String(Date.now()));
}

/** The keys of the records of earlier versions of the page. */
function oldRecordKeys(): string[] {
  return [
    OLD_RUN_KEY,
    ...keysWith(OLD_RUN_PREFIX).filter((key) =>
      RUN_ID.test(key.slice(OLD_RUN_PREFIX.length))
    ),
  ];
}

/**
 * The copies of earlier versions that hold an ID, each with how to let it
 * go: a record kept as its one copy, which a page without locks reads but
 * never lets go, as another tab may show its run, and the list of this tab
 * of 6.0.0-beta.18.
 */
function oldCopies(): Map<string, Array<() => void>> {
  const copies = new Map<string, Array<() => void>>();
  const add = (id: string, letGo: () => void) =>
    copies.set(id, [...(copies.get(id) ?? []), letGo]);

  for (const key of oldRecordKeys()) {
    const id = idOfRecord(parsed(getItem(key)));

    if (id) {
      add(id, keeps ? () => removeItem(key) : () => {});
    }
  }

  for (const id of listedIds(getItem(OLD_TAB_IDS_KEY, 'tab'))) {
    add(id, () => {
      const rest = listedIds(getItem(OLD_TAB_IDS_KEY, 'tab')).filter(
        (other) => other !== id
      );

      if (rest.length) {
        setItem(OLD_TAB_IDS_KEY, rest.join(' '), 'tab');
      } else {
        removeItem(OLD_TAB_IDS_KEY, 'tab');
      }
    });
  }

  return copies;
}

/**
 * Every submission ID not dismissed: those with keys of their own, in the
 * order they were kept, then those whose one copy is of an earlier version
 * of the page (`kept: false`), which the page asks the person to copy now.
 */
export function earlierIds(): Array<{ id: string; kept: boolean }> {
  const stored = keysWith(ID_PREFIX)
    .map((key) => ({
      id: key.slice(ID_PREFIX.length),
      at: Number(getItem(key)),
    }))
    .filter(({ id }) => SUBMISSION_ID.test(id) && !dismissed(id))
    .sort(
      (a, b) =>
        (Number.isFinite(a.at) ? a.at : 0) -
          (Number.isFinite(b.at) ? b.at : 0) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    );
  const ids = new Set(stored.map(({ id }) => id));
  const unkept = [...oldCopies().keys()].filter(
    (id) => !ids.has(id) && !dismissed(id)
  );

  return [
    ...stored.map(({ id }) => ({ id, kept: true })),
    ...unkept.map((id) => ({ id, kept: false })),
  ];
}

/**
 * Lets one ID go, when the person dismisses it: its own key, and the copies
 * of earlier versions that hold it, then keeps that it was dismissed, so
 * that no copy left elsewhere, such as in another tab of an earlier
 * version, brings it back. False when the browser refuses to keep that:
 * the page says so.
 */
export function dismissEarlierId(id: string): boolean {
  removeItem(`${ID_PREFIX}${id}`);
  oldCopies()
    .get(id)
    ?.forEach((letGo) => letGo());

  return setItem(`${DISMISSED_PREFIX}${id}`, '1');
}

/**
 * Keeps each ID that a tab of 6.0.0-beta.18 kept in this tab's
 * `sessionStorage`, which is this tab's alone: the list goes once each one
 * has a key of its own.
 */
function keepListedIds(): void {
  const listed = getItem(OLD_TAB_IDS_KEY, 'tab');

  if (listed !== null && listedIds(listed).map(keepEarlierId).every(Boolean)) {
    removeItem(OLD_TAB_IDS_KEY, 'tab');
  }
}

// ---------------------------------------------------------------------------
// The run

/**
 * Lets a record go that this page does not show or go on with: one of an
 * earlier version, or one it cannot restore. Its scenes' results and
 * pictures go first, which makes room, then its submission ID is kept, and
 * only then the record goes. While the full storage refuses the ID, a
 * record of an earlier version stays as the ID's one copy, which the page
 * shows; a record of this page's own key goes, as its ID got a key of its
 * own when its run was sent. `cleared` when a record of the page went,
 * `kept` when it stays as its ID's one copy, and undefined when the key
 * held no record of the page: the page says which.
 */
async function letRecordGo(
  key: string
): Promise<'cleared' | 'kept' | undefined> {
  const saved = parsed(getItem(key));

  if (!isObject(saved) || saved.kind !== 'cornerstone-debug-run') {
    // Not a record of this page: nothing of it is read.
    return undefined;
  }

  if (
    typeof saved.runId === 'string' &&
    RUN_ID.test(saved.runId) &&
    clearRun(saved.runId, SCENE_IDS, 'device check')
  ) {
    await deletePictures(saved.runId);
  }

  const id = idOfRecord(saved);

  if (id === undefined || keepEarlierId(id) || key === RUN_KEY) {
    removeItem(key);
    return 'cleared';
  }

  return 'kept';
}

/** What a page opens with: whether it acts, and the run it holds. */
export type Opened = {
  /**
   * `acts`: this page holds the page's lock and keeps the run. `elsewhere`:
   * another tab acts, or a page of an earlier version runs or shows a run,
   * and this page reads and writes nothing. `unkept`: the browser has no
   * locks, or blocks this site's storage, so this page keeps no run and
   * reads none.
   */
  mode: 'acts' | 'elsewhere' | 'unkept';
  /**
   * The run the browser keeps: the page goes on with it when it did not
   * finish, and shows it when it did.
   */
  record?: RunRecord;
  /** A run saved by an earlier version of the page was cleared. */
  older: boolean;
  /**
   * A run saved by an earlier version stays, as the one copy of its
   * submission ID, which the page lists: its report is not shown.
   */
  olderKept: boolean;
  /** The run this page's own key held could not be restored: it went. */
  damaged: boolean;
  /** The run this tab named before is kept no more. */
  tabRunGone: boolean;
  /**
   * This tab named the run it opens with before: its own. A tab that names
   * none, as it is new or its `sessionStorage` refused the name, shows the
   * latest run kept in this browser, which another tab may have run.
   */
  tabNamesRun: boolean;
};

/**
 * Whether this site's storage can be read at all: some browsers block it
 * (the `localStorage` getter throws), while their Web Locks work.
 */
function storageReadable(): boolean {
  try {
    const storage = storageOf('local');

    storage?.getItem(PAGE_LOCK);

    return !!storage;
  } catch {
    return false;
  }
}

/**
 * Whether this page acts, and the run it opens with, settled before the
 * page offers any control. A page acts once it holds the page's lock, which
 * a reload of this tab lets go in a moment; while another tab holds it, or a
 * page of an earlier version runs or shows a run, this page reads and writes
 * nothing; without locks, it keeps no run. A page that acts lets the
 * copies of earlier versions go, their submission IDs kept, and opens with
 * the run the browser keeps, when it can restore it. Never throws.
 */
export async function openRun(): Promise<Opened> {
  const opened: Opened = {
    mode: 'acts',
    older: false,
    olderKept: false,
    damaged: false,
    tabRunGone: false,
    tabNamesRun: false,
  };
  const page = await holdPage(RELOAD_WAIT_MS);

  if (page === 'unsettled') {
    // No locks: nothing tells this page from another tab's, so it keeps no
    // run, shows none and lets none go. The IDs of the records of earlier
    // versions get keys of their own all the same, the records left where
    // they are.
    keeps = false;
    opened.mode = 'unkept';
    keepListedIds();
    oldRecordKeys().forEach((key) =>
      keepEarlierId(idOfRecord(parsed(getItem(key))) ?? '')
    );
    return opened;
  }

  if (page === 'busy') {
    opened.mode = 'elsewhere';
    return opened;
  }

  if (await earlierPageOpen()) {
    // A page of an earlier version takes no page lock: this page lets its
    // own go, or it would keep every page out, that page too once it is
    // reloaded with this version.
    letPageGo?.();
    letPageGo = undefined;
    opened.mode = 'elsewhere';
    return opened;
  }

  if (!storageReadable()) {
    // The browser blocks this site's storage: the page acts, as it holds
    // the page's lock, but keeps no run, as without locks, and says so
    // instead of calling the storage full.
    keeps = false;
    opened.mode = 'unkept';
    return opened;
  }

  try {
    keepListedIds();

    for (const key of oldRecordKeys()) {
      const outcome = await letRecordGo(key);

      opened.older = opened.older || outcome === 'cleared';
      opened.olderKept = opened.olderKept || outcome === 'kept';
    }

    const record = restoredRecord(parsed(getItem(RUN_KEY)));

    if (record) {
      opened.record = record;
      kept = record.runId;
    } else {
      opened.damaged = (await letRecordGo(RUN_KEY)) !== undefined;
    }

    const named = tabRun();

    opened.tabRunGone = named !== undefined && named !== record?.runId;
    opened.tabNamesRun = !!record && named === record.runId;

    // A tab whose run is gone keeps naming it, so that each load of the tab
    // says so, until the tab starts a run, goes on with one or lets it go.
    if (!opened.tabRunGone) {
      nameTabRun(record?.runId);
    }
  } catch {
    // What could not be read is left as it is.
  }

  return opened;
}

/**
 * The run this page runs from now on: a new one (`fresh`), once the run
 * before it was let go, or the one it goes on with. This tab names it, and
 * a new one is kept until a write of it is refused.
 */
export function startRun(record: RunRecord, fresh: boolean): void {
  if (keeps) {
    if (fresh) {
      kept = record.runId;
      refused = false;
    }

    nameTabRun(record.runId);
  }
}

/**
 * Keeps what recovery needs of this page's run (`storedRecord`). A write
 * the browser refuses removes the record, so no earlier state of the run
 * is ever taken for it, and the page keeps the run no more. True when it
 * wrote.
 */
export function saveRun(record: RunRecord): boolean {
  if (kept !== record.runId) {
    return false;
  }

  if (setItem(RUN_KEY, JSON.stringify(storedRecord(record)))) {
    return true;
  }

  removeItem(RUN_KEY);
  kept = undefined;
  refused = true;

  return false;
}

/**
 * Lets this page's run go, when the person runs the check again or starts a
 * new one: its record, then its scenes' results and pictures, unless the
 * check page names the run. Its submission ID keeps its own key. Where the
 * browser has no locks, the page kept no record, and the run's results and
 * pictures are its own.
 */
export async function letRunGo(record: RunRecord): Promise<void> {
  const { runId } = record;

  // The person lets the run go: this tab names none, nor one gone before.
  nameTabRun(undefined);

  if (kept === runId) {
    removeItem(RUN_KEY);
    kept = undefined;
  }

  if (clearRun(runId, SCENE_IDS, 'device check')) {
    await deletePictures(runId);
  }
}

/**
 * Whether this page keeps its run: `refused` once the browser refused a
 * write of it, `unkept` where it has no locks and the page keeps none.
 */
export function saveState(): 'kept' | 'refused' | 'unkept' {
  return !keeps ? 'unkept' : refused ? 'refused' : 'kept';
}
