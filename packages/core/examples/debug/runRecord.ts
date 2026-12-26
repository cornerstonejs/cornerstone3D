/**
 * The record of a run as this browser keeps it between page loads, so a
 * reload of the tab goes on with the next check. It keeps what recovery
 * needs and no more: the run's ID and its times to go on, the options, the
 * tested versions and day, and each check's result only as the report takes
 * it, after its verdict: its words and the facts of the report, its time in
 * whole ms. While a check runs, it keeps which check it is, and for a probe
 * that saves its steps, the step that runs, so a reload names both. Until
 * Cornerstone's init has run, it also keeps the page's
 * verdicts of the four 3D formats init compares with its own probe; they
 * are not part of a report. A stored record is read back only when it is
 * whole, of this revision and a run the page can show or go on with: any
 * other is let go, so an older page's data never reaches the page, a copy,
 * a download or a submission.
 */
import { version } from '@cornerstonejs/core';
import { CHECK_VERSION } from '../renderingCheck/scenarios';
import { SCENES, reportInputOf } from './report';
import {
  FRAME_BANDS,
  PICTURE_SETS,
  catalogOf,
  checkResultOf,
  cleanReport,
  isErrorOf,
  isPictureSetOf,
  isStepOf,
  isTimeSkip,
  isVersionWords,
  isWakeLockAnswer,
  probeVerdictsOf,
} from './shared/reportFormat';
import type {
  CheckResult,
  PageError,
  PictureSet,
  RunOptions,
  RunRecord,
} from './types';

export const RUN_SCHEMA = 3;

/** A submission ID as the function makes it: the UTC date and six characters. */
export const SUBMISSION_ID = /^\d{6}-[0-9A-HJKMNP-TV-Z]{6}$/;
const RUN_ID = /^[\da-f]{12}$/;
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

/** A new run, with the versions it tests and the UTC day it starts. */
export function newRecord(runId: string, options: RunOptions): RunRecord {
  const startedAt = new Date().toISOString();

  return {
    kind: 'cornerstone-debug-run',
    schema: RUN_SCHEMA,
    runId,
    startedAt,
    day: startedAt.slice(0, 10),
    cornerstone: version,
    checkVersion: CHECK_VERSION,
    options,
    results: {},
    spentMs: 0,
    reloads: 0,
    interrupted: [],
  };
}

/**
 * What the record keeps of each result the page saved, by the result: a
 * result is never changed once a check gave it, only replaced, and the page
 * saves the run before each step of a probe (`CheckContext.step`), which
 * must not check every result again each time.
 */
const keptResults = new WeakMap<
  object,
  { id: string; kept: CheckResult | undefined }
>();

/** A check's result as the record keeps it, or undefined for none. */
function storedResult(id: string, result: unknown): CheckResult | undefined {
  const known =
    typeof result === 'object' && result !== null
      ? keptResults.get(result)
      : undefined;

  if (known?.id === id) {
    return known.kept;
  }

  const checked = checkResultOf(id, result, SCENES);
  const kept = checked && { id, ...checked };

  if (typeof result === 'object' && result !== null) {
    keptResults.set(result, { id, kept });
  }

  return kept;
}

/**
 * What the page keeps of a run in this browser: its results only as the
 * report takes them, and its times in whole ms.
 */
export function storedRecord(record: RunRecord): RunRecord {
  const results: Record<string, CheckResult> = {};

  for (const [id, result] of Object.entries(record.results)) {
    const kept = storedResult(id, result);

    if (kept) {
      results[id] = kept;
    }
  }

  // Until init compares them with its own probe, after a reload too.
  const probeVerdicts = record.results['cs.init']
    ? undefined
    : probeVerdictsOf(record.results['textures.3d']?.facts?.verdicts);

  return {
    ...record,
    spentMs: Math.round(record.spentMs),
    results,
    ...(probeVerdicts ? { probeVerdicts } : {}),
    ...(record.submission
      ? {
          submission: {
            id: record.submission.id,
            pictures: record.submission.pictures,
          },
        }
      : {}),
  };
}

type Loose = Record<string, unknown>;

const isObject = (value: unknown): value is Loose =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isCount = (value: unknown, max: number) =>
  Number.isInteger(value) && (value as number) >= 0 && (value as number) <= max;

/** JSON of a value with the keys of each object in order: to compare two. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, part: unknown) =>
    isObject(part)
      ? Object.fromEntries(
          Object.keys(part)
            .sort()
            .map((key) => [key, part[key]])
        )
      : part
  );

/**
 * A stored record, when it is whole: of this revision and of the scenes'
 * version, each field of its form, each check's result one the report takes
 * as it is, and the run one the page can show or go on with, as the page
 * would show or go on with it:
 *
 * - its results make a report that the function's strict check takes
 *   unchanged, so the page shows only values it validated;
 * - its time spent is the time of its results, within the rounding the
 *   runner keeps it with;
 * - a run that finished runs no check, and a submission it has is of a set
 *   of pictures its report allows;
 * - a run that has not finished was made by this version, has no
 *   submission, and runs next its first check without a result, only where
 *   the runner starts that check; the step of that check that ran, when the
 *   run kept one, is one of the check's own steps, and a run that kept none,
 *   as of a check that saves no steps, is taken without.
 *   One that a page with a time limit began goes on without it
 *   (`withoutTimeLimit`).
 *
 * Undefined for any other, which the page lets go, keeping its submission
 * ID apart. It never throws.
 */
export function restoredRecord(value: unknown): RunRecord | undefined {
  try {
    return restored(value);
  } catch {
    return undefined;
  }
}

/**
 * A run that has not finished, without the time limit that a page up to
 * 6.0.0-beta.31 gave it: its budget goes, and so do its skips for time, so
 * those checks run. Every check that ran keeps its result, its errors and
 * its pictures, and one that the page went in is still named, not run again.
 */
function withoutTimeLimit(record: RunRecord): RunRecord {
  const { budgetSeconds: _budget, ...options } = record.options;

  return {
    ...record,
    options,
    results: Object.fromEntries(
      Object.entries(record.results).filter(([, result]) => !isTimeSkip(result))
    ),
  };
}

function restored(value: unknown): RunRecord | undefined {
  if (
    !isObject(value) ||
    value.kind !== 'cornerstone-debug-run' ||
    value.schema !== RUN_SCHEMA ||
    typeof value.runId !== 'string' ||
    !RUN_ID.test(value.runId) ||
    typeof value.startedAt !== 'string' ||
    !TIME.test(value.startedAt) ||
    value.day !== value.startedAt.slice(0, 10) ||
    !isVersionWords(value.cornerstone) ||
    value.checkVersion !== CHECK_VERSION ||
    !isObject(value.options) ||
    !isObject(value.results)
  ) {
    return undefined;
  }

  const options = value.options;

  if (
    ['heavy', 'phone'].some((key) => typeof options[key] !== 'boolean') ||
    !['boolean', 'undefined'].includes(typeof options.cpu) ||
    (options.budgetSeconds !== undefined &&
      !(
        isCount(options.budgetSeconds, 3600) &&
        (options.budgetSeconds as number) > 0
      )) ||
    Object.keys(options).some(
      (key) => !['heavy', 'phone', 'cpu', 'budgetSeconds'].includes(key)
    )
  ) {
    return undefined;
  }

  const checks = catalogOf({ phone: options.phone as boolean }).map(
    (entry) => entry.id
  );
  const results: Record<string, CheckResult> = {};

  for (const [id, result] of Object.entries(value.results)) {
    const kept = checks.includes(id) ? storedResult(id, result) : undefined;

    // A result the report would change is not one this page stored.
    if (!kept || JSON.stringify(kept) !== JSON.stringify(result)) {
      return undefined;
    }

    results[id] = kept;
  }

  const reloads = value.reloads;
  const interrupted = value.interrupted;
  const errors = value.errors ?? [];
  const later = value.wakeLockAfterReloads ?? [];
  const frameRate = value.frameRate;
  const current = value.current;
  const submission = value.submission;

  if (
    !isCount(reloads, 1000) ||
    !Array.isArray(interrupted) ||
    interrupted.length > (reloads as number) ||
    interrupted.some((id) => !checks.includes(id as string)) ||
    typeof value.spentMs !== 'number' ||
    !(value.spentMs >= 0 && value.spentMs <= 86_400_000) ||
    (value.wakeLock !== undefined && !isWakeLockAnswer(value.wakeLock)) ||
    !Array.isArray(later) ||
    later.length > (reloads as number) ||
    later.some(
      (answer) => answer !== null && !isWakeLockAnswer(answer, true)
    ) ||
    !Array.isArray(errors) ||
    errors.length > 120 ||
    errors.some(
      (entry) =>
        !isObject(entry) ||
        !(
          entry.check === 'page' ||
          entry.check === 'between checks' ||
          checks.includes(entry.check as string)
        ) ||
        !isErrorOf(entry.check as string, entry.kind, entry.code) ||
        !(isCount(entry.count, 1_000_000) && (entry.count as number) > 0) ||
        Object.keys(entry).length !== 4
    ) ||
    (frameRate !== undefined &&
      (!isObject(frameRate) ||
        [frameRate.start, frameRate.end].some(
          (band) =>
            band !== undefined &&
            !FRAME_BANDS.includes(band as (typeof FRAME_BANDS)[number])
        ))) ||
    // The step that ran, when the check saves its steps: of its own words.
    (current !== undefined &&
      (!isObject(current) ||
        !checks.includes(current.id as string) ||
        typeof current.startedAt !== 'string' ||
        !TIME.test(current.startedAt) ||
        (current.step !== undefined &&
          !isStepOf(current.id as string, current.step)))) ||
    (value.finishedAt !== undefined &&
      (typeof value.finishedAt !== 'string' || !TIME.test(value.finishedAt))) ||
    (submission !== undefined &&
      (!isObject(submission) ||
        typeof submission.id !== 'string' ||
        !SUBMISSION_ID.test(submission.id) ||
        typeof submission.pictures !== 'string' ||
        !Object.hasOwn(PICTURE_SETS, submission.pictures) ||
        Object.keys(submission).length !== 2))
  ) {
    return undefined;
  }

  // A run that finished runs no check; one that did not runs next the
  // first check of the run with no result, and goes on only with this
  // version, whose scenes and checks it would mix with its own otherwise.
  // A submission is of a run that finished.
  const next = checks.find((id) => !Object.hasOwn(results, id));

  if (
    value.finishedAt !== undefined
      ? current !== undefined
      : value.cornerstone !== version ||
        submission !== undefined ||
        (current !== undefined && (current as Loose).id !== next)
  ) {
    return undefined;
  }

  // The time spent, as the runner keeps it: the sum of the times of the
  // checks that ran, each within half a ms of the whole ms its result keeps,
  // and the sum rounded at each save, and at each reload.
  const ran = Object.values(results).filter(
    (result) => result.summary !== 'heavy test unchecked' && !isTimeSkip(result)
  ).length;
  const sum = Object.values(results).reduce(
    (total, result) => total + result.ms,
    0
  );

  if (
    Math.abs((value.spentMs as number) - sum) >
    0.5 * (ran + (reloads as number) + 1) + 1e-6
  ) {
    return undefined;
  }

  // The check that runs now is one the runner starts: not a heavy test the
  // options leave out. Any time may have been spent before it.
  if (
    current !== undefined &&
    !options.heavy &&
    catalogOf({ phone: options.phone as boolean }).find(({ id }) => id === next)
      ?.heavy
  ) {
    return undefined;
  }

  // The page's verdicts of the formats init compares, until init has run.
  const probeVerdicts = value.probeVerdicts;

  if (probeVerdicts !== undefined) {
    const kept = probeVerdictsOf(probeVerdicts);

    if (
      !kept ||
      JSON.stringify(kept) !== JSON.stringify(probeVerdicts) ||
      !results['textures.3d'] ||
      results['cs.init']
    ) {
      return undefined;
    }

    results['textures.3d'] = {
      ...results['textures.3d'],
      facts: { ...results['textures.3d'].facts, verdicts: kept },
    };
  }

  const record: RunRecord = {
    kind: 'cornerstone-debug-run',
    schema: RUN_SCHEMA,
    runId: value.runId,
    startedAt: value.startedAt,
    day: value.day as string,
    cornerstone: value.cornerstone,
    checkVersion: CHECK_VERSION,
    options: {
      heavy: options.heavy as boolean,
      phone: options.phone as boolean,
      cpu: options.cpu === true,
      ...(options.budgetSeconds
        ? { budgetSeconds: options.budgetSeconds as number }
        : {}),
    },
    results,
    ...(current
      ? {
          current: {
            id: (current as Loose).id as string,
            startedAt: (current as Loose).startedAt as string,
            ...((current as Loose).step !== undefined
              ? { step: (current as Loose).step as string }
              : {}),
          },
        }
      : {}),
    spentMs: value.spentMs,
    reloads: reloads as number,
    interrupted: interrupted as string[],
    ...(value.wakeLock !== undefined
      ? { wakeLock: value.wakeLock as string }
      : {}),
    // A page load that kept no answer is a hole, which JSON keeps as null.
    ...(later.length
      ? {
          wakeLockAfterReloads: (later as Array<string | null>).map(
            (answer) => answer ?? 'not asked'
          ),
        }
      : {}),
    errors: (errors as Loose[]).map(({ check, kind, code, count }) => ({
      check: check as string,
      kind: kind as PageError['kind'],
      code: code as PageError['code'],
      count: count as number,
    })),
    ...(isObject(frameRate)
      ? {
          frameRate: {
            ...(frameRate.start ? { start: frameRate.start } : {}),
            ...(frameRate.end ? { end: frameRate.end } : {}),
          } as RunRecord['frameRate'],
        }
      : {}),
    ...(value.finishedAt ? { finishedAt: value.finishedAt as string } : {}),
    ...(submission
      ? {
          submission: {
            id: (submission as Loose).id as string,
            pictures: (submission as Loose).pictures as PictureSet,
          },
        }
      : {}),
  };

  // What the run holds makes a report the strict check takes unchanged: of
  // every check when it finished, else of the checks that ran, each in the
  // shape of a run. The page shows and goes on with these values
  // alone: a record whose report the page would repair is not restored.
  const input = reportInputOf(record);
  const report = cleanReport(input, 'strict', SCENES, {
    unfinished: !record.finishedAt,
  });

  if (
    canonical(report) !== canonical(input) ||
    (record.submission && !isPictureSetOf(report, record.submission.pictures))
  ) {
    return undefined;
  }

  return record.finishedAt ? record : withoutTimeLimit(record);
}
