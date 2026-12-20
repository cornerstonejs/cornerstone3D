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
 * an error.
 */
import { version } from '@cornerstonejs/core';
import type { DeviceSummary } from '../renderingCheck/deviceInfo';
import { loadResult } from '../renderingCheck/protocol';
import type { NotRun, Report } from '../renderingCheck/report';
import { pictureFiles, reportZip } from '../renderingCheck/report';
import {
  ALL_SCENARIOS,
  CHECK_VERSION,
  SERIES,
} from '../renderingCheck/scenarios';
import type { ScenarioResult } from '../renderingCheck/types';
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

  return cleanReport(
    {
      kind: REPORT_KIND,
      version: REPORT_VERSION,
      cornerstone: version,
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
    },
    'repair',
    SCENES
  );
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

/** A byte count to whole megabytes, still in bytes. */
const toMegabyte = (bytes: unknown) =>
  typeof bytes === 'number' ? Math.round(bytes / 1e6) * 1e6 : undefined;

/** Memory to whole megabytes, without the ledger's parts. */
function memoryOf(memory: ScenarioResult['memory']) {
  const rounded: Record<string, unknown> = {};

  for (const [moment, value] of Object.entries(memory ?? {})) {
    if (typeof value === 'number') {
      rounded[moment] = toMegabyte(value);
    } else if (value && typeof value === 'object') {
      const { gpuLedgerBytes, cacheBytes, jsHeapUsedBytes, jsHeapLimitBytes } =
        value as Record<string, unknown>;

      rounded[moment] = {
        gpuLedgerBytes: toMegabyte(gpuLedgerBytes),
        cacheBytes: toMegabyte(cacheBytes),
        jsHeapUsedBytes: toMegabyte(jsHeapUsedBytes),
        jsHeapLimitBytes: toMegabyte(jsHeapLimitBytes),
      };
    }
  }

  return rounded;
}

/** What the summary reads of Cornerstone's choices, without the GPU's names. */
function cornerstoneOf(facts: ScenarioResult['cornerstone']) {
  if (!facts) {
    return undefined;
  }

  const {
    version: library,
    renderBackend,
    effectiveRenderBackend,
    textureMode,
    renderingEngineMode,
    capabilities,
  } = facts as Record<string, unknown>;

  return {
    version: library,
    renderBackend,
    effectiveRenderBackend,
    textureMode,
    renderingEngineMode,
    // Its flags and limits; the renderer's name is not repeated.
    capabilities: Object.fromEntries(
      Object.entries((capabilities as Record<string, unknown>) ?? {}).filter(
        ([, value]) => typeof value === 'boolean' || typeof value === 'number'
      )
    ),
  };
}

/**
 * A scene's result as the download holds it: no address of the scene, run
 * ID, start time, GPU objects, byte counts or answer.
 */
function sceneOf(result: ScenarioResult): ScenarioResult {
  const {
    url: _url,
    startedAt: _startedAt,
    answer: _answer,
    runId: _runId,
    cornerstone,
    memory,
    ...rest
  } = result;

  return {
    ...rest,
    runId: RUN_LABEL,
    cornerstone: cornerstoneOf(cornerstone),
    memory: memoryOf(memory),
  };
}

/** The rendering check's report of some scenes of a run. */
function scenesReport(
  record: RunRecord,
  report: DebugReport,
  scenes: string[]
): Report {
  // The comparison of reports reads a day; a day in UTC says no time zone.
  const day = new Date().toISOString().slice(0, 10);

  return {
    kind: 'cornerstone-rendering-check',
    schema: 2,
    checkVersion: CHECK_VERSION,
    cornerstoneVersion: version,
    runId: RUN_LABEL,
    createdAt: day,
    savedAt: day,
    page: PAGE_LABEL,
    options: { cpu: report.options.cpu, auto: true },
    device: deviceOf(report),
    scenarios: ALL_SCENARIOS.filter(({ id }) => scenes.includes(id)).map(
      ({ id, title }): ScenarioResult | NotRun => {
        const result = loadResult(record.runId, id);

        return result
          ? sceneOf(result)
          : { scenarioId: id, title, status: 'not run' };
      }
    ),
  };
}

/** The zip that Download images saves, of the scenes given. */
export function picturesDownload(
  record: RunRecord,
  report: DebugReport,
  scenes: string[]
) {
  return reportZip(scenesReport(record, report, scenes), {
    pictureRunId: record.runId,
    modified: FIXED_ZIP_DATE,
    name: DOWNLOAD_NAME,
  });
}

/** The zip of a submission: the PNG pictures of the scenes given, alone. */
export async function submissionPictures(
  record: RunRecord,
  report: DebugReport,
  scenes: string[]
): Promise<Blob> {
  const files = await pictureFiles(
    scenesReport(record, report, scenes),
    record.runId
  );

  return writeZip(
    [...files]
      .filter(([name]) => name.endsWith('.png'))
      .map(([name, data]) => ({ name, data })),
    FIXED_ZIP_DATE
  );
}
