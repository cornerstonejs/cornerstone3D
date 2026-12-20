/**
 * Deletes the device check's submissions (see debug-submit.mts) once they
 * are more than 90 days old. Netlify runs it every day at 00:00 UTC, on the
 * published deploy of the docs site only: previews carry it but never run it
 * on schedule. The store is site-wide, so that run also takes what previews
 * and earlier deploys kept.
 *
 * The age is that of the UTC date an ID starts with: `261219-K7QX4M`,
 * received on 19 Dec 2026, goes in the run of 20 Mar 2027, 91 days later.
 * The run deletes every file under such an ID, its metadata with it, and
 * touches no key of another form. It lists the store again to check,
 * deletes what is still there up to twice more, and logs counts, never an
 * ID. It sends nothing anywhere but to the store.
 */
import { getStore } from '@netlify/blobs';
import type { Store } from '@netlify/blobs';

/** The site-wide store of debug-submit.mts. */
const STORE = 'debug-submissions';
/** A submission stays this many days after the UTC date of its ID. */
const KEEP_DAYS = 90;
const DAY_MS = 86_400_000;
/**
 * A file of a submission: its ID (the UTC date as YYMMDD, a dash and six
 * characters of Crockford's base32, as debug-submit.mts makes it), a slash
 * and a name.
 */
const SUBMISSION_FILE =
  /^(\d\d)(\d\d)(\d\d)-[0-9A-HJKMNP-TV-Z]{6}\/[^/]+(?:\/[^/]+)*$/;
/** `261219-K7QX4M`. */
const ID_LENGTH = 13;
/** One round of deletes, then up to two more for what a new list shows. */
const ROUNDS = 3;
const PARALLEL_DELETES = 8;
/**
 * Netlify stops a scheduled function after 30 seconds. No round and no
 * delete starts later than this, so the run can still list and log.
 */
const WORK_MS = 20_000;

export const config = {
  schedule: '@daily',
  // As for debug-submit.mts: the deploy packs functions with packages/docs
  // as their base, and the workspace keeps @netlify/blobs in the root
  // node_modules.
  includedFiles: ['../../../../node_modules/@netlify/blobs/**'],
};

/** The keys of the store, by what the run does with them. */
type Sorted = {
  /** Files of submissions more than KEEP_DAYS days old: deleted. */
  expired: string[];
  /** Files of newer submissions: kept. */
  kept: string[];
  /** Keys that are not a submission's file: left alone. */
  other: number;
};

/** The UTC day (days since 1970) of a submission's file, if it is one. */
function dayOf(key: string): number | undefined {
  const match = SUBMISSION_FILE.exec(key);

  if (!match) {
    return undefined;
  }

  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(Date.UTC(2000 + year, month - 1, day));

  // A real date only: `261340-…` or `270229-…` is no ID.
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    return undefined;
  }

  return date.getTime() / DAY_MS;
}

async function listKeys(store: Store, today: number): Promise<Sorted> {
  const { blobs } = await store.list();
  const sorted: Sorted = { expired: [], kept: [], other: 0 };

  for (const { key } of blobs) {
    const day = dayOf(key);

    if (day === undefined) {
      sorted.other++;
    } else if (today - day > KEEP_DAYS) {
      sorted.expired.push(key);
    } else {
      sorted.kept.push(key);
    }
  }

  return sorted;
}

/**
 * What failed, in fixed words. An error's own text is never logged: it can
 * hold a request's URL, and so a key.
 */
function kindOf(error: unknown): string {
  if (error instanceof Error && error.name === 'BlobsInternalError') {
    const status = /\((\d{3}) status code/.exec(error.message)?.[1];

    return status ? `HTTP ${status}` : 'store error';
  }

  return error instanceof TypeError ? 'network error' : 'other error';
}

/**
 * Deletes the keys a few at a time, starting none after `until`. A failure
 * is counted by its kind and left for the next round.
 */
async function deleteKeys(
  store: Store,
  keys: string[],
  until: number,
  failures: Map<string, number>
): Promise<void> {
  let next = 0;

  const work = async () => {
    while (next < keys.length && Date.now() < until) {
      const key = keys[next++];

      try {
        await store.delete(key);
      } catch (error) {
        const kind = kindOf(error);

        failures.set(kind, (failures.get(kind) ?? 0) + 1);
      }
    }
  };

  await Promise.all(Array.from({ length: PARALLEL_DELETES }, work));
}

const plural = (count: number, word: string) =>
  `${count} ${word}${count === 1 ? '' : 's'}`;

/** "3 files of 1 submission". */
function filesOf(keys: string[]): string {
  const ids = new Set(keys.map((key) => key.slice(0, ID_LENGTH)));

  return `${plural(keys.length, 'file')} of ${plural(ids.size, 'submission')}`;
}

export default async function debugCleanup(): Promise<void> {
  const started = Date.now();
  const until = started + WORK_MS;
  const today = Math.floor(started / DAY_MS);
  const store = getStore({ name: STORE, consistency: 'strong' });
  let sorted: Sorted;

  try {
    sorted = await listKeys(store, today);
  } catch (error) {
    console.error(
      `debug-cleanup: could not list the store (${kindOf(error)}); deleted nothing`
    );
    return;
  }

  const { expired, kept, other } = sorted;
  const failures = new Map<string, number>();
  let left = expired;
  let rounds = 0;
  let unchecked: string | undefined;

  while (left.length > 0 && rounds < ROUNDS && Date.now() < until) {
    rounds++;
    await deleteKeys(store, left, until, failures);

    try {
      // The check: a key the new list still shows was not deleted.
      left = (await listKeys(store, today)).expired;
    } catch (error) {
      unchecked = kindOf(error);
      break;
    }
  }

  const timeUp = Date.now() >= until;
  const remaining = new Set(left);
  const removed = expired.filter((key) => !remaining.has(key));
  const inRounds = rounds > 1 ? ` in ${rounds} rounds` : '';
  const parts = unchecked
    ? [
        `deleted up to ${filesOf(expired)} older than ${KEEP_DAYS} days, but could not list the store again to check (${unchecked})`,
      ]
    : [`removed ${filesOf(removed)} older than ${KEEP_DAYS} days${inRounds}`];

  if (!unchecked && left.length > 0) {
    parts.push(
      timeUp
        ? `${filesOf(left)} still there at the time limit; the next run goes on`
        : `${filesOf(left)} still there; the next run tries again`
    );
  }

  if (failures.size > 0) {
    const count = [...failures.values()].reduce((sum, value) => sum + value);
    const kinds = [...failures].map(([kind, value]) => `${kind}: ${value}`);

    parts.push(`${plural(count, 'delete')} failed (${kinds.join(', ')})`);
  }

  parts.push(
    `kept ${filesOf(kept)}`,
    `left ${plural(other, 'other key')} alone`
  );

  const line = `debug-cleanup: ${parts.join('; ')}`;

  if (unchecked || left.length > 0) {
    console.error(line);
  } else {
    console.log(line);
  }
}
