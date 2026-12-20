/**
 * The pictures of a run: a PNG of each pane as drawn and of the picture it
 * should show. A test keeps them in IndexedDB and stores only their names
 * with its result. Safari gives a site about 5 MB of `localStorage`, and a
 * picture that does not compress, such as a GPU that draws noise, would
 * fill it for exactly the tests whose pictures matter most. Where IndexedDB
 * is refused, the pictures stay in the result as data URLs.
 */
import { ALL_SCENARIOS } from './scenarios';
import type { PictureCheck, ScenarioResult } from './types';

/** The folder of the pictures in the zip. */
export const PICTURE_FOLDER = 'pictures';
const DATABASE_NAME = 'cs3dRenderingCheck';
const STORE_NAME = 'pictures';
/** An IndexedDB that has not opened by then counts as refused. */
const OPEN_LIMIT_MS = 5000;

/** The folder of a test's pictures, numbered in the order of the tests. */
export function pictureFolder(scenarioId: string): string {
  const number = ALL_SCENARIOS.findIndex(({ id }) => id === scenarioId) + 1;

  return `${PICTURE_FOLDER}/${number}-${scenarioId}`;
}

/** The path of a picture in the zip: `pictures/2-ctMpr/ct_axial-drawn.png`. */
function picturePath(
  scenarioId: string,
  paneId: string,
  kind: 'drawn' | 'expected',
  oblique: boolean,
  dataUrl: string
): string {
  // A result stored by an older page of the check holds JPEG pictures.
  const type = /^data:image\/(\w+)/.exec(dataUrl)?.[1] ?? 'png';
  const extension = type === 'jpeg' ? 'jpg' : type;
  const plane = oblique ? '-oblique' : '';

  return `${pictureFolder(scenarioId)}/${paneId}${plane}-${kind}.${extension}`;
}

/** The bytes of a base64 data URL. */
function bytesOf(dataUrl: string): Uint8Array {
  const text = atob(dataUrl.slice(dataUrl.indexOf(',') + 1));
  const bytes = new Uint8Array(text.length);

  for (let i = 0; i < text.length; i++) {
    bytes[i] = text.charCodeAt(i);
  }

  return bytes;
}

/**
 * A copy of a result with each picture as a named file instead of a data
 * URL. `found` receives the path and the bytes of each picture.
 */
export function withPictureFiles(
  result: ScenarioResult,
  found: (path: string, bytes: Uint8Array) => void
): ScenarioResult {
  const toFiles = (
    check: PictureCheck | undefined,
    paneId: string,
    oblique: boolean
  ): PictureCheck | undefined => {
    if (!check) {
      return check;
    }

    const { thumbnail, expected, ...named } = check as PictureCheck;

    if (thumbnail) {
      named.drawnFile = picturePath(
        result.scenarioId,
        paneId,
        'drawn',
        oblique,
        thumbnail
      );
      found(named.drawnFile, bytesOf(thumbnail));
    }

    if (expected) {
      named.expectedFile = picturePath(
        result.scenarioId,
        paneId,
        'expected',
        oblique,
        expected
      );
      found(named.expectedFile, bytesOf(expected));
    }

    return named;
  };

  return {
    ...result,
    panes: result.panes.map((pane) => ({
      ...pane,
      check: toFiles(pane.check, pane.id, false),
      obliqueCheck: toFiles(pane.obliqueCheck, pane.id, true),
    })),
  };
}

/** Opens the database; rejects when the browser refuses or does not answer. */
function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      reject(new Error('IndexedDB did not open.'));
    }, OPEN_LIMIT_MS);

    try {
      const request = indexedDB.open(DATABASE_NAME, 1);

      request.onupgradeneeded = () => {
        request.result.createObjectStore(STORE_NAME);
      };
      request.onsuccess = () => {
        clearTimeout(timer);

        if (late) {
          request.result.close();
        } else {
          resolve(request.result);
        }
      };
      request.onerror = () => {
        clearTimeout(timer);
        reject(request.error);
      };
    } catch (error) {
      clearTimeout(timer);
      reject(error);
    }
  });
}

/**
 * Makes requests on the store in one transaction and waits until it
 * commits. The requests are made at once, with no wait between them, which
 * is what keeps an IndexedDB transaction open.
 */
async function inStore(
  mode: IDBTransactionMode,
  requests: (store: IDBObjectStore) => void
): Promise<void> {
  const database = await openDatabase();

  try {
    const transaction = database.transaction(STORE_NAME, mode);
    const committed = new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () =>
        reject(transaction.error ?? new Error('IndexedDB stopped.'));
    });

    try {
      requests(transaction.objectStore(STORE_NAME));
    } catch (error) {
      committed.catch(() => undefined);
      throw error;
    }

    await committed;
  } finally {
    database.close();
  }
}

/** The pictures of a run, by their path in the zip. */
export async function loadPictures(
  runId: string
): Promise<Map<string, Uint8Array>> {
  const prefix = `${runId}/`;
  const pictures = new Map<string, Uint8Array>();

  await inStore('readonly', (store) => {
    const cursor = store.openCursor(
      IDBKeyRange.bound(prefix, `${prefix}\uffff`)
    );

    cursor.onsuccess = () => {
      const entry = cursor.result;

      if (entry) {
        pictures.set(String(entry.key).slice(prefix.length), entry.value);
        entry.continue();
      }
    };
  });

  return pictures;
}

/** A run's ID as `newRunId` makes it, and as a key's prefix names it. */
const RUN_ID = /^[A-Za-z\d_-]{1,64}$/;

/**
 * Removes the pictures of one run: the keys of its prefix, the range that
 * `loadPictures` reads, and no other. The check page and the device check
 * share the store, so a page removes the runs it made and no one else's;
 * an ID of no run's form removes nothing.
 */
export function deletePictures(runId: string): Promise<void> {
  if (typeof runId !== 'string' || !RUN_ID.test(runId)) {
    return Promise.resolve();
  }

  const prefix = `${runId}/`;

  return inStore('readwrite', (store) => {
    store.delete(IDBKeyRange.bound(prefix, `${prefix}\uffff`));
  }).catch(() => undefined);
}

/**
 * Moves the pictures of a result into IndexedDB. Gives back a copy of the
 * result that names them, or the result as it is where the browser refuses.
 */
export async function storePictures(
  result: ScenarioResult
): Promise<ScenarioResult> {
  const pictures = new Map<string, Uint8Array>();
  const named = withPictureFiles(result, (path, bytes) =>
    pictures.set(path, bytes)
  );

  if (!pictures.size) {
    return result;
  }

  try {
    await inStore('readwrite', (store) => {
      pictures.forEach((bytes, path) =>
        store.put(bytes, `${result.runId}/${path}`)
      );
    });

    return named;
  } catch {
    return result;
  }
}
