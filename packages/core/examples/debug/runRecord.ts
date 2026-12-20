/**
 * The record of a run as this browser keeps it between page loads, so a
 * reload of the tab goes on with the next check. It keeps what recovery
 * needs and no more: the run's ID and its times to go on, the options, the
 * tested versions and day, and each check's result only as the report takes
 * it, after its verdict: its words and the facts of the report, its time in
 * whole ms. A stored record is read back only when it is whole and of this
 * revision: any other is let go, so an older page's data never reaches the
 * page, a copy, a download or a submission.
 */
import { version } from '@cornerstonejs/core';
import { CHECK_VERSION } from '../renderingCheck/scenarios';
import { SCENES } from './report';
import {
  ERROR_KINDS,
  FRAME_BANDS,
  PICTURE_SETS,
  ERROR_CODES,
  ERROR_NAMES,
  catalogOf,
  checkResultOf,
  isVersionWords,
  isWakeLockAnswer,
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
const CODES: readonly string[] = [...ERROR_CODES, ...ERROR_NAMES];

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

/** A check's result as the record keeps it, or undefined for none. */
function storedResult(id: string, result: unknown): CheckResult | undefined {
  const kept = checkResultOf(id, result, SCENES);

  return kept && { id, ...kept };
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

  return {
    ...record,
    spentMs: Math.round(record.spentMs),
    results,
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

/**
 * A stored record, when it is whole: of this revision and of the scenes'
 * version, each field of its form, and each check's result one the report
 * takes as it is. Undefined for any other, which the page lets go.
 */
export function restoredRecord(value: unknown): RunRecord | undefined {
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
        !ERROR_KINDS.includes(entry.kind as (typeof ERROR_KINDS)[number]) ||
        !CODES.includes(entry.code as string) ||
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
    (current !== undefined &&
      (!isObject(current) ||
        !checks.includes(current.id as string) ||
        typeof current.startedAt !== 'string' ||
        !TIME.test(current.startedAt))) ||
    (value.finishedAt !== undefined &&
      (typeof value.finishedAt !== 'string' || !TIME.test(value.finishedAt))) ||
    (submission !== undefined &&
      (!isObject(submission) ||
        typeof submission.id !== 'string' ||
        !SUBMISSION_ID.test(submission.id) ||
        !Object.hasOwn(PICTURE_SETS, submission.pictures as string)))
  ) {
    return undefined;
  }

  return {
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
}
