/**
 * What leaves this browser of a run. The record of a run (`types.ts`) stays
 * here, with the run's ID and its times for a reload to go on; out of it
 * come:
 *
 * - the report, in the shared format (`shared/reportFormat.ts`), cleaned
 *   before the page shows, copies or sends it: what Copy report copies and
 *   Submit sends, and what the docs site's function checks again;
 * - the zip that Download images saves: the rendering check's report and
 *   summary of the scenes, and their pictures;
 * - the zip of a submission: the scenes' pictures alone.
 *
 * None holds the run's ID, the page's address, a clock time or the text of
 * an error. Each picture in either zip is one the report says its scene
 * drew, by its exact name, and a whole PNG of the check's size with only its
 * header, pixels, end and sRGB (`shared/pictureFiles.ts`): no text, EXIF or
 * other chunk. Each zip counts once each picture the report names that it
 * does not hold.
 */
import type { DeviceSummary } from '../renderingCheck/deviceInfo';
import { loadResult } from '../renderingCheck/protocol';
import type { NotRun, Report } from '../renderingCheck/report';
import type { ScenarioResult } from '../renderingCheck/types';
import { pictureFiles, reportZip } from '../renderingCheck/report';
import type { CleanPicture } from '../renderingCheck/report';
import {
  ALL_SCENARIOS,
  CHECK_VERSION,
  SERIES,
} from '../renderingCheck/scenarios';
import { FIXED_ZIP_DATE, writeZip } from '../renderingCheck/zip';
import {
  PAGE_LABEL,
  REPORT_KIND,
  REPORT_VERSION,
  catalogOf,
  cleanReport,
  reportFacts,
  sceneCatalogOf,
} from './shared/reportFormat';
import type { DebugReport, ReportResult } from './shared/reportFormat';
import { drawnPictureNamesOf, strippedPng } from './shared/pictureFiles';
import { sceneRecordOf } from './sceneRecord';
import type { RunRecord } from './types';

/** The scenes of the rendering check, which the report's words name. */
export const SCENES = sceneCatalogOf(ALL_SCENARIOS, SERIES);

/** The run of a report in the download: one label, never the run's ID. */
const RUN_LABEL = 'debug';
/** The name of the download: nothing of the device or the run. */
export const DOWNLOAD_NAME = 'cornerstone-device-check-pictures.zip';

/**
 * The report of a run, cleaned: each check's result with only the facts the
 * report keeps, and every text and value as the shared format allows it.
 * `saveFailed`: the page could not save the run in this browser.
 */
export function reportOf(record: RunRecord, saveFailed = false): DebugReport {
  return cleanReport(reportInputOf(record, saveFailed), 'repair', SCENES);
}

/**
 * The report of a run before it is cleaned: what `reportOf` cleans, and
 * what the page checks of a run it keeps before it shows or goes on with it.
 */
export function reportInputOf(record: RunRecord, saveFailed = false): unknown {
  const checks = catalogOf(record.options).filter(
    (entry) => record.results[entry.id]
  );
  const results: Record<string, ReportResult> = {};

  for (const entry of checks) {
    const {
      id: _id,
      facts,
      ms,
      ...result
    } = record.results[entry.id] as RunRecord['results'][string];
    const kept = reportFacts(entry.id);
    const keptFacts = Object.fromEntries(
      Object.entries(facts ?? {}).filter(
        ([key, value]) =>
          kept.includes(key) && value !== undefined && value !== null
      )
    );

    results[entry.id] = {
      ...result,
      ms: Math.round(ms),
      ...(Object.keys(keptFacts).length
        ? { facts: keptFacts as ReportResult['facts'] }
        : {}),
    };
  }

  return {
    kind: REPORT_KIND,
    version: REPORT_VERSION,
    // The version that ran the checks, which a later page keeps.
    cornerstone: record.cornerstone,
    options: {
      heavy: record.options.heavy,
      phone: record.options.phone,
      cpu: !!record.options.cpu,
      ...(record.options.budgetSeconds
        ? { budgetSeconds: record.options.budgetSeconds }
        : {}),
    },
    durationMs: Math.round(
      Object.values(results).reduce((sum, result) => sum + result.ms, 0)
    ),
    finished: !!record.finishedAt,
    reloads: record.reloads,
    interrupted: record.interrupted,
    // One answer for each page load: a load that asked nothing has none.
    wakeLock: [
      record.wakeLock ?? 'not asked',
      ...Array.from(
        { length: record.reloads },
        (_, index) => record.wakeLockAfterReloads?.[index] ?? 'not asked'
      ),
    ],
    ...(saveFailed ? { saveFailed: true } : {}),
    // Not across a reload: the two samples would be of different pages.
    ...(record.frameRate && !record.reloads
      ? {
          frameRate: {
            start: record.frameRate.start ?? 'unknown',
            end: record.frameRate.end ?? 'unknown',
          },
        }
      : {}),
    results,
    errors: (record.errors ?? []).map(({ check, kind, code, count }) => ({
      check,
      kind,
      code,
      count,
    })),
  };
}

/** The device of the download, from the report's facts only. */
function deviceOf(report: DebugReport): DeviceSummary {
  const facts = (id: string) => report.results[id]?.facts ?? {};
  const browser = facts('device.browser');
  const screen = facts('device.screen');
  const webgl = facts('webgl.contexts');
  const limits = facts('webgl.limits');
  const renderer = webgl.renderer as string | undefined;

  return {
    browser: browser.browser as string | undefined,
    system: browser.system as string | undefined,
    model: browser.model as string | undefined,
    logicalProcessors: browser.logicalProcessors as string | undefined,
    deviceMemoryGB: browser.deviceMemoryGB as number | undefined,
    pixelRatio: screen.pixelRatio as number | undefined,
    webgl2: {
      available: webgl.webgl2 !== false && !!renderer,
      renderer,
      maxTextureSize: limits.maxTextureSize as number | undefined,
      max3DTextureSize: limits.max3DTextureSize as number | undefined,
    },
  };
}

/**
 * The rendering check's report of some scenes of a run: the version and day
 * the run tested, and each scene's result rebuilt from the properties the
 * device check keeps (`sceneRecordOf`). Only the day of the save is today's.
 */
function scenesReport(
  record: RunRecord,
  report: DebugReport,
  scenes: string[]
): Report {
  // The comparison of reports reads a day; a day in UTC says no time zone.
  const today = new Date().toISOString().slice(0, 10);

  return {
    kind: 'cornerstone-rendering-check',
    schema: 2,
    checkVersion: CHECK_VERSION,
    cornerstoneVersion: record.cornerstone,
    runId: RUN_LABEL,
    createdAt: record.day,
    savedAt: today,
    page: PAGE_LABEL,
    options: { cpu: report.options.cpu, auto: true },
    device: deviceOf(report),
    scenarios: ALL_SCENARIOS.filter(({ id }) => scenes.includes(id)).map(
      (spec): ScenarioResult | NotRun => {
        const result = sceneRecordOf(
          loadResult(record.runId, spec.id),
          record.runId,
          spec,
          SCENES,
          record.cornerstone
        );

        return result
          ? { ...result, runId: RUN_LABEL }
          : { scenarioId: spec.id, title: spec.title, status: 'not run' };
      }
    ),
  };
}

/**
 * What a zip of these scenes keeps of a picture: one the report says they
 * drew (`drawnPictureNamesOf`), by its exact name, a whole PNG stripped of
 * every chunk but its header, pixels, end and sRGB.
 */
function picturesOf(names: Set<string>): CleanPicture {
  return (path, bytes) => (names.has(path) ? strippedPng(bytes) : undefined);
}

/**
 * The zip that Download images saves, of the scenes given, with the count of
 * the pictures the report says they drew that it does not hold, each once:
 * gone from this browser, never kept (a result stored without its
 * pictures), of a scene whose result it lost, or not decoding whole.
 */
export async function picturesDownload(
  record: RunRecord,
  report: DebugReport,
  scenes: string[]
) {
  const names = drawnPictureNamesOf(SCENES, report.results, scenes);
  const zip = await reportZip(scenesReport(record, report, scenes), {
    pictureRunId: record.runId,
    modified: FIXED_ZIP_DATE,
    name: DOWNLOAD_NAME,
    clean: picturesOf(names),
  });

  return { ...zip, missing: names.size - zip.pictures };
}

/** A zip of pictures, with the count of its files and of those missing. */
export type PictureZip = { blob: Blob; files: number; missing: number };

/**
 * The zip of a submission: the PNG pictures of the scenes given, alone,
 * with the count of the pictures the report says they drew that it does
 * not hold, each once, as Download images counts them.
 */
export async function submissionPictures(
  record: RunRecord,
  report: DebugReport,
  scenes: string[]
): Promise<PictureZip> {
  const names = drawnPictureNamesOf(SCENES, report.results, scenes);
  const { files } = await pictureFiles(
    scenesReport(record, report, scenes),
    record.runId,
    picturesOf(names)
  );

  return {
    blob: await writeZip(
      [...files].map(([name, data]) => ({ name, data })),
      FIXED_ZIP_DATE
    ),
    files: files.size,
    missing: names.size - files.size,
  };
}
