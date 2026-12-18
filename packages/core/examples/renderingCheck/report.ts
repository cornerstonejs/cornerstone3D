/**
 * The report a user downloads and sends back: one JSON file with the device,
 * the result of each scenario and small pictures of the panes. The summary is
 * a few lines of text for an email or an issue, which cannot carry a file
 * through a link.
 */
import { version } from '@cornerstonejs/core';
import { describeDevice } from './deviceInfo';
import type { DeviceInfo } from './deviceInfo';
import type { RunOptions, RunState } from './protocol';
import { loadResult } from './protocol';
import { CHECK_VERSION, SCENARIOS } from './scenarios';
import type { ScenarioResult } from './types';

export type NotRun = {
  scenarioId: string;
  title: string;
  status: 'not run';
};

export type Report = {
  kind: 'cornerstone-rendering-check';
  schema: 1;
  checkVersion: number;
  cornerstoneVersion: string;
  runId: string;
  createdAt: string;
  savedAt: string;
  page: string;
  options: RunOptions;
  device?: DeviceInfo;
  scenarios: Array<ScenarioResult | NotRun>;
};

/** Where an issue opens; the owner of the page decides (see DESIGN.md). */
const ISSUE_URL = 'https://github.com/cornerstonejs/cornerstone3D/issues/new';
/** Mail clients and servers handle links up to about 2000 characters. */
const MAILTO_LIMIT = 1900;
/** GitHub answers a longer new-issue link with an error. */
const ISSUE_LIMIT = 7000;

export function buildReport(run: RunState): Report {
  return {
    kind: 'cornerstone-rendering-check',
    schema: 1,
    checkVersion: CHECK_VERSION,
    cornerstoneVersion: version,
    runId: run.runId,
    createdAt: run.createdAt,
    savedAt: new Date().toISOString(),
    page: location.origin + location.pathname,
    options: run.options,
    device: run.device,
    scenarios: SCENARIOS.filter(({ id }) => run.picked.includes(id)).map(
      ({ id, title }) =>
        loadResult(run.runId, id) ?? {
          scenarioId: id,
          title,
          status: 'not run',
        }
    ),
  };
}

export function isResult(
  entry: ScenarioResult | NotRun
): entry is ScenarioResult {
  return entry.status !== 'not run';
}

const seconds = (ms?: number) =>
  ms === undefined ? '?' : `${(ms / 1000).toFixed(1)} s`;

/** The render paths of a scenario in a few words: `gather/webgl (textureSize)`. */
export function planWords(result: ScenarioResult): string {
  const paths = new Set<string>();

  result.panes.forEach((pane) =>
    pane.renderPlan.forEach((layer) =>
      paths.add(
        `${layer.reslice}/${layer.draw}${layer.reason ? ` (${layer.reason})` : ''}`
      )
    )
  );

  return [...paths].join(', ');
}

/** One line of a scenario for the summary and the table. */
export function scenarioLine(entry: ScenarioResult | NotRun): string {
  if (!isResult(entry)) {
    return `${entry.title}: not run`;
  }

  const { timings, interactions, answer } = entry;
  const parts = [`${entry.title}: ${entry.status}`];

  if (entry.selfTest) {
    parts.push(`self-test ${entry.selfTest.passed ? 'passed' : 'failed'}`);
  } else if (entry.panes.length) {
    parts.push(
      `first picture ${seconds(timings.firstPictureMs)}, loaded ${seconds(timings.loadedMs)}`
    );

    const steps = [
      interactions.scroll && `scroll ${interactions.scroll.medianMs} ms`,
      interactions.reformat && `oblique ${interactions.reformat.medianMs} ms`,
      interactions.rotate && `MIP turn ${interactions.rotate.medianMs} ms`,
    ].filter(Boolean);

    if (steps.length) {
      parts.push(steps.join(', '));
    }

    parts.push(planWords(entry));

    // A reduced picture can match the expected one; the viewport knows.
    const settled = (pane: (typeof entry.panes)[number]) =>
      pane.fidelityAtEnd ?? pane.fidelity;
    const reduced = entry.panes.filter((pane) => settled(pane)?.lossy);

    if (reduced.length) {
      const causes = new Set(
        reduced.map((pane) => settled(pane).cause ?? settled(pane).shownState)
      );
      parts.push(
        `${reduced.length} panes show reduced data (${[...causes].join(', ')})`
      );
    }
  }

  if (entry.reason) {
    parts.push(entry.reason);
  }

  if (answer) {
    parts.push(
      `user saw: ${answer.saw}${answer.comment ? ` ("${answer.comment}")` : ''}`
    );
  }

  return parts.join('; ');
}

/** The options of a run in words: what the user asked for. */
export function optionWords(options: RunOptions): string {
  const asked = [
    options.cpu && 'CPU asked',
    options.texture3d && '3D textures asked',
  ].filter(Boolean);

  return asked.length ? asked.join(', ') : 'defaults';
}

export function reportFileName(report: Report): string {
  return `cornerstone-rendering-check-${report.savedAt.slice(0, 10)}-${report.runId}.json`;
}

/** A plain-text summary, cut to `limit` characters. */
export function summaryText(report: Report, limit = Infinity): string {
  const facts = report.scenarios
    .filter(isResult)
    .find((entry) => entry.cornerstone)?.cornerstone as
    | {
        effectiveRenderBackend?: string;
        capabilities?: { maxTextureSize?: number; max3DTextureSize?: number };
      }
    | undefined;
  const lines: Array<string | undefined> = [
    `Cornerstone3D rendering check ${report.cornerstoneVersion}, check ${report.checkVersion}, run ${report.runId}`,
    report.device
      ? `Device: ${describeDevice(report.device)}`
      : 'Device: unknown',
    report.device
      ? `Cores ${report.device.hardwareConcurrency ?? '?'}, memory ${report.device.deviceMemoryGB ?? '?'} GB`
      : undefined,
    facts
      ? `Drawn by: ${facts.effectiveRenderBackend} (${optionWords(report.options)}), texture ${facts.capabilities?.maxTextureSize}, 3D texture ${facts.capabilities?.max3DTextureSize}`
      : undefined,
    '',
    ...report.scenarios.map((entry) => `- ${scenarioLine(entry)}`),
    '',
    `The full report is the file ${reportFileName(report)}.`,
  ];
  const text = lines.filter((line) => line !== undefined).join('\n');

  return text.length > limit ? `${text.slice(0, limit - 3)}...` : text;
}

/** Saves the report as a JSON file through the browser's download. */
export function downloadReport(report: Report): string {
  const name = reportFileName(report);
  const blob = new Blob([JSON.stringify(report, null, 1)], {
    type: 'application/json',
  });
  const link = document.createElement('a');

  link.href = URL.createObjectURL(blob);
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);

  return name;
}

/** An email with the summary; the user attaches the file. */
export function mailtoUrl(report: Report, address = ''): string {
  const subject = `Cornerstone3D rendering check ${report.runId}`;
  const prefix = `mailto:${address}?subject=${encodeURIComponent(subject)}&body=`;
  const note = `Please attach the file ${reportFileName(report)} from your downloads.\n\n`;
  let body = note + summaryText(report);

  // Cut the text, not the encoded link, so no escape is split.
  while (
    body.length > 40 &&
    prefix.length + encodeURIComponent(body).length > MAILTO_LIMIT
  ) {
    body = `${body.slice(0, Math.floor(body.length * 0.9))}...`;
  }

  return prefix + encodeURIComponent(body);
}

/** A new GitHub issue with the summary; the user drops the file into it. */
export function issueUrl(report: Report): string {
  const title = `Rendering check: ${
    report.scenarios.filter(
      (entry) => isResult(entry) && entry.status !== 'rendered'
    ).length
  } of ${report.scenarios.length} tests did not fully render`;
  const prefix = `${ISSUE_URL}?title=${encodeURIComponent(title)}&body=`;
  let body = `${summaryText(report)}\n\nDrag the file ${reportFileName(report)} into this box to attach it.`;

  while (
    body.length > 40 &&
    prefix.length + encodeURIComponent(body).length > ISSUE_LIMIT
  ) {
    body = `${body.slice(0, Math.floor(body.length * 0.9))}...`;
  }

  return prefix + encodeURIComponent(body);
}
