/**
 * A test of a large series that the browser stopped. A phone's browser ends
 * a tab that takes more memory than it allows and loads the page again;
 * during a test that holds a large series of decoded images (the heavy test,
 * TMTV), that is most likely what happened. The report then shows a limit
 * of the device, with how far the load got as the test's frame last marked
 * it, rather than a failure of Cornerstone.
 */
import { getActive, setActive } from '../renderingCheck/protocol';
import {
  SERIES,
  downloadOf,
  getScenario,
  voxelMemoryOf,
} from '../renderingCheck/scenarios';
import { markWords } from './cornerstoneChecks';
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
  const active = getActive();
  const mark =
    scenario &&
    active?.runId === record.runId &&
    active.scenarioId === scenario.id
      ? active
      : undefined;

  if (mark) {
    setActive(undefined);
  }

  const seriesWords = !scenario
    ? 'a large series'
    : scenario.series.length > 1
      ? `${scenario.series.length} series of about ${voxelMemoryOf(scenario)} MB of decoded images in all`
      : `a series of about ${voxelMemoryOf(scenario)} MB of decoded images`;
  const browser = record.results['device.browser']?.facts ?? {};
  const progress = mark
    ? `${markWords(mark)}, ${duration(mark.heartbeatAt - mark.startedAt)} after the test started`
    : undefined;
  const rows: Row[] = [
    {
      name: 'What happened',
      value:
        'the browser stopped the tab and loaded the page again while this test ran',
    },
    ...(scenario
      ? [
          {
            name: 'Series',
            value: `${scenario.series.map((key) => SERIES[key].label).join('; ')}: about ${voxelMemoryOf(scenario)} MB in memory, ${downloadOf(scenario)} MB to download`,
          },
        ]
      : []),
    {
      name: 'How far it got',
      value: progress ?? 'not saved before the stop',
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
          : 'not shown by this browser',
    },
    { name: 'CPU cores', value: String(browser.cores ?? 'unknown') },
  ];
  const held =
    mark?.cacheBytes !== undefined
      ? `while the page held ${megabytes(mark.cacheBytes)} of ${seriesWords}${mark.detail ? ` (${mark.detail})` : ''}`
      : `while the page loaded ${seriesWords}, before the test saved how far it got`;

  return {
    status: 'limit',
    summary: `the browser stopped the tab: ${mark ? markWords(mark) : 'before the test saved how far it got'}`,
    rows,
    warnings: [
      `The browser stopped the tab during "${check.title}" ${held}: on this device that is most likely above the memory the browser allows a tab. A limit of the device, not a Cornerstone failure.`,
    ],
    notes: mark
      ? [
          'The test writes how far it got every second, so the load may have gone up to a second further.',
        ]
      : [],
  };
}
