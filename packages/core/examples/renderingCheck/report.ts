/**
 * The report a user downloads and sends back: one zip file with the report
 * as JSON, a PNG of every pane as drawn and as expected, and a summary to
 * read. The short summary is a few lines of text for an email or an issue,
 * which cannot carry a file through a link.
 */
import { version } from '@cornerstonejs/core';
import {
  describeBrowser,
  describeDevice,
  deviceTag,
  isDeviceSummary,
} from './deviceInfo';
import type { DeviceInfo, DeviceSummary } from './deviceInfo';
import {
  PICTURE_FOLDER,
  loadPictures,
  pictureFolder,
  withPictureFiles,
} from './pictures';
import type { RunOptions, RunState } from './protocol';
import { loadResult } from './protocol';
import { ALL_SCENARIOS, CHECK_VERSION } from './scenarios';
import type { PaneResult, PictureCheck, ScenarioResult } from './types';
import { isZip, readZipFile, writeZip } from './zip';
import type { ZipEntry } from './zip';

export type NotRun = {
  scenarioId: string;
  title: string;
  status: 'not run';
};

export type Report = {
  kind: 'cornerstone-rendering-check';
  schema: 2;
  checkVersion: number;
  cornerstoneVersion: string;
  runId: string;
  createdAt: string;
  savedAt: string;
  page: string;
  options: RunOptions;
  /** The device, or for the device check's download its summary. */
  device?: DeviceInfo | DeviceSummary;
  scenarios: Array<ScenarioResult | NotRun>;
};

/** Where an issue opens; the owner of the page decides (see DESIGN.md). */
const ISSUE_URL = 'https://github.com/cornerstonejs/cornerstone3D/issues/new';
/** Mail clients and servers handle links up to about 2000 characters. */
const MAILTO_LIMIT = 1900;
/** GitHub answers a longer new-issue link with an error. */
const ISSUE_LIMIT = 7000;
/** The start of the zip's name; the date, the device and the run follow. */
const FILE_PREFIX = 'cornerstone-rendering-check';
/** The files of the zip next to the pictures. */
export const REPORT_FILE = 'report.json';
export const SUMMARY_FILE = 'summary.txt';
/** Deflate those two where the browser can; the PNG pictures are stored. */
const DEFLATE_TEXT = true;
/** The errors of a test that the summary file lists; the report has all. */
const ERRORS_IN_SUMMARY = 5;

/** What the summaries read of the facts of Cornerstone that a test kept. */
type CornerstoneFacts = {
  renderBackend?: string;
  effectiveRenderBackend?: string;
  textureMode?: string;
  capabilities?: {
    maxTextureSize?: number;
    max3DTextureSize?: number;
    softwareRasterizer?: boolean;
  };
};

/** What the summary file reads of the draw self-test. */
type SelfTestFacts = {
  passed?: boolean;
  durationMs?: number;
  cases?: Array<{ dataType: string; textureFormat: string; passed: boolean }>;
};

export function buildReport(run: RunState): Report {
  return {
    kind: 'cornerstone-rendering-check',
    schema: 2,
    checkVersion: CHECK_VERSION,
    cornerstoneVersion: version,
    runId: run.runId,
    createdAt: run.createdAt,
    savedAt: new Date().toISOString(),
    page: location.origin + location.pathname,
    options: run.options,
    device: run.device,
    scenarios: ALL_SCENARIOS.filter(({ id }) => run.picked.includes(id)).map(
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
const yesNo = (value?: boolean) =>
  value === undefined ? '?' : value ? 'yes' : 'no';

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

    if (entry.segPlaces) {
      parts.push(
        `SEG places ${entry.segPlaces.right} of ${entry.segPlaces.total} right`
      );
    }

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

/** The name of the zip: the date, a short tag of the device and the run. */
export function reportFileName(report: Report): string {
  return `${FILE_PREFIX}-${report.savedAt.slice(0, 10)}-${deviceTag(report.device)}-${report.runId}.zip`;
}

/** A plain-text summary, cut to `limit` characters. */
export function summaryText(report: Report, limit = Infinity): string {
  const facts = report.scenarios
    .filter(isResult)
    .find((entry) => entry.cornerstone)?.cornerstone as
    | CornerstoneFacts
    | undefined;
  const lines: Array<string | undefined> = [
    `Cornerstone3D rendering check ${report.cornerstoneVersion}, check ${report.checkVersion}, run ${report.runId}`,
    report.device
      ? `Device: ${describeDevice(report.device)}`
      : 'Device: unknown',
    report.device
      ? isDeviceSummary(report.device)
        ? `Logical processors reported ${report.device.logicalProcessors ?? 'unknown'}, memory ${report.device.deviceMemoryGB ?? '?'} GB`
        : `Cores ${report.device.hardwareConcurrency ?? '?'}, memory ${report.device.deviceMemoryGB ?? '?'} GB`
      : undefined,
    facts
      ? `Drawn by: ${facts.effectiveRenderBackend} (${optionWords(report.options)}), texture ${facts.capabilities?.maxTextureSize}, 3D texture ${facts.capabilities?.max3DTextureSize}`
      : undefined,
    '',
    ...report.scenarios.map((entry) => `- ${scenarioLine(entry)}`),
    '',
    `The full report, with a picture of every pane, is the zip file ${reportFileName(report)}.`,
  ];
  const text = lines.filter((line) => line !== undefined).join('\n');

  return text.length > limit ? `${text.slice(0, limit - 3)}...` : text;
}

/** The verdict of one picture check, its score, and a missing picture. */
function checkWords(check?: PictureCheck): string {
  if (!check) {
    return 'not checked';
  }

  const score = check.correlation === undefined ? '' : ` ${check.correlation}`;
  const overlap =
    check.labelmapDice === undefined
      ? ''
      : `, labelmap overlap ${check.labelmapDice}`;
  const picture = check.drawnFile ? '' : ' (no picture kept)';

  return `${check.verdict}${score}${overlap}${picture}`;
}

function paneWords(pane: PaneResult): string {
  const oblique = pane.obliqueCheck
    ? `; after the oblique turn: ${checkWords(pane.obliqueCheck)}`
    : '';
  const fidelity = pane.fidelityAtEnd ?? pane.fidelity;
  const reduced = fidelity?.lossy
    ? `; shows reduced data (${fidelity.cause ?? fidelity.shownState})`
    : '';

  return `${pane.label}: ${checkWords(pane.check)}${oblique}${reduced}`;
}

function answerWords(entry: ScenarioResult, options: RunOptions): string {
  const { answer } = entry;
  const words = { yes: 'yes, all of them', partly: 'some of them', no: 'no' };

  if (answer) {
    return `${words[answer.saw] ?? answer.saw}${
      answer.comment ? `, and wrote "${answer.comment}"` : ''
    }`;
  }

  return options.auto ? 'not asked (the tests ran on their own)' : 'no answer';
}

function deviceLines(device?: DeviceInfo | DeviceSummary): string[] {
  if (!device) {
    return ['- Not read: the page saved the report before it read the device.'];
  }

  if (isDeviceSummary(device)) {
    return [
      device.model && `- Model reported by browser: ${device.model}`,
      device.system && `- System: ${device.system}`,
      `- Browser: ${device.browser ?? 'unknown'}`,
      `- Logical processors reported: ${device.logicalProcessors ?? 'unknown'}; ${device.deviceMemoryGB ? `${device.deviceMemoryGB} GB of memory (as the browser rounds it)` : 'memory not shown by this browser'}${device.pixelRatio ? `; pixel ratio ${device.pixelRatio}` : ''}`,
    ].filter((line): line is string => !!line);
  }

  const { screen, connection, userAgentData } = device;
  const memory = device.deviceMemoryGB
    ? `${device.deviceMemoryGB} GB of memory (as the browser rounds it)`
    : 'memory not shown by this browser';
  const lines = [
    `- Browser: ${describeBrowser(device.userAgent)}; user agent: ${device.userAgent}`,
    `- ${device.hardwareConcurrency ?? '?'} CPU cores, ${memory}, touch points: ${device.touchPoints}`,
    `- Screen ${screen.width}x${screen.height} at ${screen.devicePixelRatio}x, window ${screen.innerWidth}x${screen.innerHeight}`,
    connection
      ? `- Connection: ${connection.effectiveType ?? '?'}${connection.saveData ? ', save data on' : ''}`
      : '- Connection: not shown by this browser',
  ];

  // Only Chromium names the system and, on Android, the model.
  if (userAgentData?.platform) {
    lines.unshift(
      `- System: ${userAgentData.platform} ${userAgentData.platformVersion ?? ''}`.trimEnd()
    );
  }

  if (userAgentData?.model) {
    lines.unshift(`- Model: ${userAgentData.model}`);
  }

  return lines;
}

function gpuLines(
  device?: DeviceInfo | DeviceSummary,
  facts?: CornerstoneFacts
): string[] {
  if (device && isDeviceSummary(device)) {
    const webgl = device.webgl2;
    const lines = webgl.available
      ? [
          `- WebGL2: ${webgl.renderer}`,
          `- Limits: texture ${webgl.maxTextureSize}, 3D texture ${webgl.max3DTextureSize}, as the device check read them`,
        ]
      : ['- WebGL2: not available'];

    return facts ? [...lines, backendLine(facts)] : lines;
  }

  const info = device as DeviceInfo | undefined;
  const webgl = info?.webgl2;
  const webgpu = info?.webgpu;
  const lines = webgl?.available
    ? [
        `- WebGL2: ${webgl.unmaskedRenderer || webgl.renderer} (${webgl.unmaskedVendor || webgl.vendor})`,
        `- Limits: texture ${webgl.maxTextureSize}, 3D texture ${webgl.max3DTextureSize}, texture layers ${webgl.maxArrayTextureLayers}, render buffer ${webgl.maxRenderbufferSize}, texture units ${webgl.maxTextureImageUnits}`,
        `- Float filtering ${yesNo(webgl.floatLinear)}, float render targets ${yesNo(webgl.colorBufferFloat)}, 16-bit textures ${yesNo(webgl.norm16)}`,
      ]
    : [info ? '- WebGL2: not available' : '- WebGL2: not read'];

  if (webgpu) {
    const name = [webgpu.vendor, webgpu.architecture, webgpu.description]
      .filter(Boolean)
      .join(' ');

    lines.push(
      `- WebGPU: ${webgpu.available ? name || 'available' : 'not available'}`
    );
  }

  if (facts) {
    lines.push(backendLine(facts));
  }

  return lines;
}

/** Cornerstone's render backend and texture mode, in one line. */
function backendLine(facts: CornerstoneFacts): string {
  return `- Cornerstone's render backend: ${facts.effectiveRenderBackend} (asked: ${facts.renderBackend ?? 'default'}), texture mode ${facts.textureMode ?? 'default'}${facts.capabilities?.softwareRasterizer ? ', on a software rasterizer' : ''}`;
}

/** The DICOM SEG of a test: its import, and its places that are wrong. */
function segPlacesLines(entry: ScenarioResult): string[] {
  const seg = entry.segPlaces;

  if (!seg) {
    return [];
  }

  return [
    `DICOM SEG: ${seg.frames} frames, ${seg.segments} segments, read in ${seconds(seg.importMs)}`,
    `SEG places: ${seg.right} of ${seg.total} right (the segment that the file gives is in the import, and the pane draws a label exactly where the file has one)`,
    ...seg.slices.flatMap((slice) =>
      slice.places
        .filter((place) => !place.passed)
        .map(
          (place) =>
            `- ${place.label} (segment ${place.segment}) on the ${slice.through} slice: imported ${place.imported ?? 'nothing'}, ${place.labelDrawn ? 'a label drawn' : 'no label drawn'}${(slice.offMm ?? 0) > 1 ? `; the pane was ${slice.offMm} mm from the slice` : ''}`
        )
    ),
  ];
}

/** The lines of one test in the summary file. */
function testLines(
  entry: ScenarioResult | NotRun,
  options: RunOptions
): string[] {
  const number =
    ALL_SCENARIOS.findIndex(({ id }) => id === entry.scenarioId) + 1;
  const lines = [`${number}. ${entry.title}: ${entry.status}`];
  const add = (text: string) => lines.push(`   ${text}`);

  if (!isResult(entry)) {
    return lines;
  }

  const { timings, interactions, events, errors } = entry;

  if (entry.reason) {
    add(`Why: ${entry.reason}`);
  }

  if (entry.selfTest) {
    const selfTest = entry.selfTest as SelfTestFacts;
    const formats = (selfTest.cases ?? []).map(
      ({ dataType, textureFormat, passed }) =>
        `${dataType} ${textureFormat}${passed ? '' : ' (drawn wrong)'}`
    );

    add(
      `Self-test ${selfTest.passed ? 'passed' : 'failed'} in ${seconds(selfTest.durationMs)}; texture formats: ${formats.join(', ') || 'none'}`
    );
  }

  if (entry.panes.length) {
    const steps = [
      interactions.scroll && `scroll ${interactions.scroll.medianMs} ms`,
      interactions.reformat && `oblique ${interactions.reformat.medianMs} ms`,
      interactions.rotate && `MIP turn ${interactions.rotate.medianMs} ms`,
    ].filter(Boolean);
    const pictures = entry.panes
      .flatMap((pane) => [pane.check, pane.obliqueCheck])
      .flatMap((check) => [check?.drawnFile, check?.expectedFile])
      .filter(Boolean).length;

    add(
      `First picture ${seconds(timings.firstPictureMs)}, loaded ${seconds(timings.loadedMs)}, whole test ${seconds(entry.durationMs)}${
        steps.length ? `; one step (median): ${steps.join(', ')}` : ''
      }`
    );
    add(`Render paths: ${planWords(entry)}`);
    add('Panes, with how well each matches its expected picture:');
    entry.panes.forEach((pane) => add(`- ${paneWords(pane)}`));
    segPlacesLines(entry).forEach(add);
    add(
      pictures
        ? `Pictures: ${pictures} files in ${pictureFolder(entry.scenarioId)}/`
        : 'Pictures: none kept'
    );
    add(
      `Context lost ${events.contextLost} times (restored ${events.contextRestored}); render path errors ${events.renderPathErrors.length}; images that failed to load ${events.imageLoadFailures}; GPU memory failures ${events.gpuMemoryFailures}`
    );
    events.renderPathErrors.forEach((error) => add(`- ${error}`));
  }

  add(errors.length ? `Errors: ${errors.length}` : 'Errors: none');
  errors
    .slice(0, ERRORS_IN_SUMMARY)
    .forEach((error) => add(`- ${error.replace(/\s+/g, ' ')}`));

  if (errors.length > ERRORS_IN_SUMMARY) {
    add(`- and ${errors.length - ERRORS_IN_SUMMARY} more in ${REPORT_FILE}`);
  }

  if (entry.wasHidden) {
    add('The tab was in the background for a while: its timings do not count.');
  }

  add(`The user saw: ${answerWords(entry, options)}`);

  return lines;
}

/**
 * The summary file of the zip, what a person reads first. Everything in it
 * is in report.json too.
 */
export function summaryFileText(report: Report): string {
  const { options } = report;
  const results = report.scenarios.filter(isResult);
  const facts = results.find((entry) => entry.cornerstone)?.cornerstone as
    | CornerstoneFacts
    | undefined;

  return [
    'Cornerstone3D rendering check',
    '',
    `Cornerstone3D ${report.cornerstoneVersion}, check ${report.checkVersion}, run ${report.runId}, saved ${report.savedAt}`,
    `Page: ${report.page}`,
    `Options: ${optionWords(options)}; ${
      options.auto
        ? 'the tests ran on their own'
        : 'the user was asked after each test'
    }`,
    '',
    'Device',
    ...deviceLines(report.device),
    '',
    'GPU',
    ...gpuLines(report.device, facts),
    '',
    `Tests: ${report.scenarios.length} picked, ${results.length} ran`,
    ...report.scenarios.flatMap((entry) => testLines(entry, options)),
    '',
    'Files',
    `- ${SUMMARY_FILE}: this summary`,
    `- ${REPORT_FILE}: everything the check measured, for a program`,
    `- ${PICTURE_FOLDER}/<test>/<pane>-drawn.png: the pane as this device drew it`,
    `- ${PICTURE_FOLDER}/<test>/<pane>-expected.png: what the pane should show, computed on the CPU from the same data`,
    '- "-oblique-" in a name: the pane after the scripted turn to an oblique plane',
    '',
  ].join('\n');
}

/**
 * What a zip keeps of a picture: its bytes as they are, or as `clean` gives
 * them back; undefined leaves the picture out.
 */
export type CleanPicture = (
  path: string,
  bytes: Uint8Array
) => Uint8Array | undefined;

/**
 * The report with each picture as a file of the zip, and the files. A
 * picture comes from IndexedDB, or from the result itself where the test
 * could not use IndexedDB. A picture that is gone, or that `clean` leaves
 * out, loses its name too, so the report names only files that the zip
 * holds; `missing` counts them.
 */
async function withPictures(
  report: Report,
  pictureRunId = report.runId,
  clean?: CleanPicture
) {
  const stored = await loadPictures(pictureRunId).catch(
    () => new Map<string, Uint8Array>()
  );
  const inResults = new Map<string, Uint8Array>();
  const files = new Map<string, Uint8Array>();
  let missing = 0;
  const keep = (check?: PictureCheck): PictureCheck | undefined => {
    if (!check) {
      return check;
    }

    const kept = { ...check };

    (['drawnFile', 'expectedFile'] as const).forEach((field) => {
      const path = kept[field];
      const found =
        path && (files.get(path) ?? inResults.get(path) ?? stored.get(path));
      const bytes = found && (clean ? clean(path, found) : found);

      if (bytes) {
        files.set(path, bytes);
      } else if (path) {
        missing++;
        delete kept[field];
      }
    });

    return kept;
  };
  const scenarios = report.scenarios.map((entry) => {
    if (!isResult(entry)) {
      return entry;
    }

    const named = withPictureFiles(entry, (path, bytes) =>
      inResults.set(path, bytes)
    );

    return {
      ...named,
      panes: named.panes.map((pane) => ({
        ...pane,
        check: keep(pane.check),
        obliqueCheck: keep(pane.obliqueCheck),
      })),
    };
  });

  return { report: { ...report, scenarios }, files, missing };
}

/**
 * The pictures of the tests of a report, by their path in the zip, and the
 * count of those it names that are gone or that `clean` left out. The
 * device check keeps them under its run's ID, which its report does not
 * name: `pictureRunId` says where they are.
 */
export async function pictureFiles(
  report: Report,
  pictureRunId = report.runId,
  clean?: CleanPicture
): Promise<{ files: Map<string, Uint8Array>; missing: number }> {
  const { files, missing } = await withPictures(report, pictureRunId, clean);

  return { files, missing };
}

/**
 * The zip that a user downloads: the summary, the report and the pictures.
 * The device check gives the run its pictures are under, a date for the
 * entries that says nothing of when the zip was made, a name, and what it
 * keeps of each picture.
 */
export async function reportZip(
  report: Report,
  {
    pictureRunId = report.runId,
    modified,
    name,
    clean,
  }: {
    pictureRunId?: string;
    modified?: Date;
    name?: string;
    clean?: CleanPicture;
  } = {}
): Promise<{
  name: string;
  blob: Blob;
  pictures: number;
  missing: number;
}> {
  const {
    report: full,
    files,
    missing,
  } = await withPictures(report, pictureRunId, clean);
  const encoder = new TextEncoder();
  const summary = encoder.encode(summaryFileText(full));
  const json = encoder.encode(JSON.stringify(full, null, 1));
  const entries: ZipEntry[] = [
    { name: SUMMARY_FILE, data: summary, compress: DEFLATE_TEXT },
    { name: REPORT_FILE, data: json, compress: DEFLATE_TEXT },
    ...[...files].map(([path, data]) => ({ name: path, data })),
  ];
  const blob = await writeZip(entries, modified);

  return {
    name: name ?? reportFileName(full),
    blob,
    pictures: files.size,
    missing,
  };
}

/** Saves a file through the browser's download; gives its address for a link. */
export function saveFile(blob: Blob, name: string): string {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');

  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();

  return url;
}

/** The report in a zip of this page, or in the JSON file of an older one. */
export async function readReportFile(file: Blob): Promise<Report | undefined> {
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const json = isZip(bytes) ? await readZipFile(bytes, REPORT_FILE) : bytes;
    const report = json && JSON.parse(new TextDecoder().decode(json));

    return report?.kind === 'cornerstone-rendering-check' ? report : undefined;
  } catch {
    return undefined;
  }
}

/** An email with the summary; the user attaches the zip. */
export function mailtoUrl(report: Report, address = ''): string {
  const subject = `Cornerstone3D rendering check ${report.runId}`;
  const prefix = `mailto:${address}?subject=${encodeURIComponent(subject)}&body=`;
  const note = `Please attach the zip file ${reportFileName(report)} from your downloads.\n\n`;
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

/** A new GitHub issue with the summary; the user drops the zip into it. */
export function issueUrl(report: Report): string {
  const title = `Rendering check: ${
    report.scenarios.filter(
      (entry) => isResult(entry) && entry.status !== 'rendered'
    ).length
  } of ${report.scenarios.length} tests did not fully render`;
  const prefix = `${ISSUE_URL}?title=${encodeURIComponent(title)}&body=`;
  let body = `${summaryText(report)}\n\nDrag the zip file ${reportFileName(report)} into this box to attach it.`;

  while (
    body.length > 40 &&
    prefix.length + encodeURIComponent(body).length > ISSUE_LIMIT
  ) {
    body = `${body.slice(0, Math.floor(body.length * 0.9))}...`;
  }

  return prefix + encodeURIComponent(body);
}
