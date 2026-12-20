/**
 * A test of a large series that the browser stopped. A phone's browser ends
 * a tab that takes more memory than it allows and loads the page again;
 * during a test that holds a large series of decoded images (the heavy test,
 * TMTV), that is most likely what happened. The report then shows a limit
 * of the device, with how far the load got as the test's frame last marked
 * it, rather than a failure of Cornerstone.
 */
import { clearActive, getActive } from '../renderingCheck/protocol';
import {
  SERIES,
  downloadOf,
  getScenario,
  voxelMemoryOf,
} from '../renderingCheck/scenarios';
import { markWords } from './cornerstoneChecks';
import { sceneMarkOf } from './sceneRecord';
import { deviceLine, duration } from './markdown';
import type { Check, CheckOutcome, Row, RunRecord } from './types';
import { megabytes } from './util';

/**
 * The outcome of a check of a large series whose tab the browser stopped,
 * with the mark of its scenario. The mark survives the stop; it is removed
 * once read, as the frame that wrote it is gone.
 */
export function deviceLimitOutcome(
  check: Check,
  record: RunRecord
): CheckOutcome {
  const scenario = getScenario(check.id.replace('cs.scenario.', ''));
  // The mark only of this run's scene, rebuilt from its known fields.
  const mark = scenario
    ? sceneMarkOf(getActive(record.runId), record.runId, scenario.id)
    : undefined;

  // The mark of this run's scene alone, as it is still.
  if (mark) {
    clearActive(
      record.runId,
      (stored) =>
        (stored as { scenarioId?: unknown } | null)?.scenarioId ===
        mark.scenarioId
    );
  }

  const seriesWords = !scenario
    ? 'a large series'
    : scenario.series.length > 1
      ? `${scenario.series.length} series (~${voxelMemoryOf(scenario)} MB decoded)`
      : `a series (~${voxelMemoryOf(scenario)} MB decoded)`;
  const browser = record.results['device.browser']?.facts ?? {};
  const progress = mark
    ? `${markWords(mark)} (${duration(mark.heartbeatAt - mark.startedAt)} elapsed)`
    : undefined;
  const rows: Row[] = [
    {
      name: 'What happened',
      value: 'browser stopped and reloaded tab during test',
    },
    ...(scenario
      ? [
          {
            name: 'Series',
            value: `${scenario.series.map((key) => SERIES[key].label).join('; ')} (~${voxelMemoryOf(scenario)} MB memory, ${downloadOf(scenario)} MB download)`,
          },
        ]
      : []),
    {
      name: 'Progress',
      value: progress ?? 'not saved before reload',
    },
    ...(mark
      ? [{ name: 'GPU ledger', value: megabytes(mark.gpuLedgerBytes) }]
      : []),
    { name: 'Device', value: deviceLine(record.results) },
    {
      name: 'Device memory',
      value:
        browser.deviceMemoryGB !== undefined
          ? `${browser.deviceMemoryGB} GB`
          : 'not reported',
    },
    {
      name: 'Logical processors reported',
      value: String(browser.logicalProcessors ?? 'unknown'),
    },
  ];
  const held =
    mark?.cacheBytes !== undefined
      ? `holding ${megabytes(mark.cacheBytes)} of ${seriesWords}${mark.detail ? ` (${mark.detail})` : ''}`
      : `loading ${seriesWords}, before progress was saved`;

  return {
    status: 'limit',
    summary: `tab stopped: ${mark ? markWords(mark) : 'before progress saved'}`,
    rows,
    warnings: [
      `Browser stopped the tab during "${check.title}" (${held}). Likely exceeded the tab memory limit (device limit, not a Cornerstone bug).`,
    ],
    evidence: [
      `progress: ${progress ?? 'not saved before reload'}`,
      ...(mark ? [`GPU ledger ${megabytes(mark.gpuLedgerBytes)}`] : []),
    ],
    notes: mark
      ? [
          'Progress saves every 1 s, so loading may have gone up to 1 s further.',
        ]
      : [],
  };
}
