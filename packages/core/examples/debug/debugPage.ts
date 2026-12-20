/**
 * The debug page: one button starts about four minutes of checks that ask
 * nothing; a live list shows each check; the end says whether every check
 * passed, with a Markdown report to copy. Every result is stored as it
 * comes, so a reload of the tab (a phone out of memory) names the check that
 * was running, a limit of the device during a test of a large series (the
 * heavy test, TMTV), and after a tap goes on with the next one.
 */
import { setTitleAndDescription } from '../../../../utils/demo/helpers';
import { isPhone } from '../renderingCheck/deviceInfo';
import { deletePictures } from '../renderingCheck/pictures';
import { clearRun, newRunId } from '../renderingCheck/protocol';
import { saveFile } from '../renderingCheck/report';
import {
  BUDGET_MS,
  CHECKS,
  GROUPS,
  HEAVY_BUDGET_MS,
  checkById,
  checksOf,
} from './checks';
import { setCpuAsked, setScenarioRunId } from './cornerstoneChecks';
import { deviceLimitOutcome } from './deviceLimits';
import { sampleFrameBand } from './frameRate';
import { releaseProbeGl } from './gl';
import { counts, duration, GITHUB_LIMIT } from './markdown';
import { startPageMemoryMeasurement } from './memoryChecks';
import { pageErrors, restorePageErrors, setErrorCheck } from './pageErrors';
import { picturesDownload, reportOf, submissionPictures } from './report';
import {
  SUBMISSION_ID,
  newRecord,
  restoredRecord,
  storedRecord,
} from './runRecord';
import { checkDeviceName, DEVICE_NAME_REFUSED } from './shared/deviceName';
import { FRESH_RUN, reportMarkdown } from './shared/reportFormat';
import type { DebugReport } from './shared/reportFormat';
import { submitRun } from './submit';
import type {
  Check,
  CheckContext,
  CheckResult,
  ListStatus,
  PictureSet,
  RunRecord,
} from './types';
import { errorName, errorText, sleep, withTimeout } from './util';

const RUN_KEY = 'cs3dDebug:run';
/**
 * The submission IDs of runs this page could not restore, kept to be shown:
 * one or more IDs, a space between two.
 */
const EARLIER_ID_KEY = 'cs3dDebug:earlierSubmission';
/** The most earlier IDs kept: a run that is let go adds one at most. */
const EARLIER_IDS_MAX = 20;
const SCENE_IDS = CHECKS.filter((check) =>
  check.id.startsWith('cs.scenario.')
).map((check) => check.id.replace('cs.scenario.', ''));

/**
 * The submission IDs of runs that were let go, once read: shown from here
 * even where the browser refuses to keep them, each until the person
 * dismisses it.
 */
let earlierIds: string[] | undefined;

/** The IDs this browser keeps, each of the form an ID has, in order. */
function storedEarlierIds(): string[] {
  try {
    const text = localStorage.getItem(EARLIER_ID_KEY) ?? '';

    // At most the IDs it keeps, each of 13 characters and a space, are read.
    return [
      ...new Set(
        text
          .slice(0, EARLIER_IDS_MAX * 14)
          .split(' ')
          .filter((id) => SUBMISSION_ID.test(id))
      ),
    ].slice(0, EARLIER_IDS_MAX);
  } catch {
    return [];
  }
}

/** Keeps the IDs in this browser; false when the browser refuses. */
function keepEarlierIds(ids: string[]): boolean {
  try {
    if (ids.length) {
      localStorage.setItem(EARLIER_ID_KEY, ids.join(' '));
    } else {
      localStorage.removeItem(EARLIER_ID_KEY);
    }

    return true;
  } catch {
    return false;
  }
}

/**
 * Lets a run this page cannot restore go: one an older page saved, which
 * holds what this page no longer records (the user agent, the text of
 * errors), or one that is not whole. Its scenes' results and its pictures go
 * too, unless the check page's current run has the same ID: a run both pages
 * name is left as it is. Its submission ID joins the earlier ones, each
 * shown until the person dismisses it: in memory first, then in this
 * browser, tried again once the run has made room.
 */
function forgetOlderRun(saved: {
  runId?: unknown;
  submission?: { id?: unknown };
}): void {
  const ids = earlierSubmissionIds();
  const id = saved.submission?.id;

  if (
    typeof id === 'string' &&
    SUBMISSION_ID.test(id) &&
    !ids.includes(id) &&
    ids.length < EARLIER_IDS_MAX
  ) {
    ids.push(id);
  }

  const kept = keepEarlierIds(ids);

  // Apart from the IDs: a full storage must not keep the run.
  try {
    localStorage.removeItem(RUN_KEY);
  } catch {
    // Nothing kept, nothing to clear.
  }

  if (
    typeof saved.runId === 'string' &&
    saved.runId &&
    clearRun(saved.runId, SCENE_IDS, 'device check')
  ) {
    void deletePictures(saved.runId);
  }

  if (!kept) {
    keepEarlierIds(ids);
  }
}

/** Lets one earlier ID go, when the person dismisses it; the others stay. */
function dismissEarlierSubmission(id: string): void {
  const ids = earlierSubmissionIds();
  const index = ids.indexOf(id);

  if (index >= 0) {
    ids.splice(index, 1);
  }

  keepEarlierIds(ids);
}

/**
 * The submission IDs of runs that were let go and not dismissed, in the
 * order they were let go: the list itself, which the page changes.
 */
function earlierSubmissionIds(): string[] {
  earlierIds ??= storedEarlierIds();

  return earlierIds;
}

/**
 * The run this browser keeps, when it is whole, of this revision and one the
 * page can show or go on with (`restoredRecord`): any other, an older page's,
 * one of another form or one that is not whole, is let go before the page
 * shows, resumes, copies or sends anything of it, its submission ID kept.
 * Nothing of it throws.
 */
function loadRecord(): { record?: RunRecord; older: boolean } {
  let saved: unknown;

  try {
    saved = JSON.parse(localStorage.getItem(RUN_KEY) ?? 'null');
  } catch {
    // Not JSON: nothing of it can be read, so nothing of it is kept.
    clearRecord();
    return { older: false };
  }

  if (
    typeof saved !== 'object' ||
    saved === null ||
    (saved as { kind?: unknown }).kind !== 'cornerstone-debug-run'
  ) {
    return { older: false };
  }

  const record = restoredRecord(saved);

  if (record) {
    return { record, older: false };
  }

  const { runId, submission } = saved as {
    runId?: unknown;
    submission?: unknown;
  };

  forgetOlderRun({
    runId,
    submission:
      typeof submission === 'object' && submission !== null
        ? { id: (submission as { id?: unknown }).id }
        : undefined,
  });

  return { older: true };
}

let storageWorks = true;

/** Keeps what recovery needs of the run (`storedRecord`), nothing more. */
function saveRecord(record: RunRecord): void {
  try {
    localStorage.setItem(RUN_KEY, JSON.stringify(storedRecord(record)));
    storageWorks = true;
  } catch {
    storageWorks = false;
  }
}

function clearRecord(): void {
  try {
    localStorage.removeItem(RUN_KEY);
  } catch {
    // Nothing kept, nothing to clear.
  }
}

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  properties: Partial<HTMLElementTagNameMap[K]> = {},
  ...children: Array<Node | string>
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  Object.assign(node, properties);
  node.append(...children);

  return node;
}

const STATUS_TEXT: Record<ListStatus, string> = {
  waiting: 'Waiting',
  running: 'Running',
  passed: 'Passed',
  warning: 'Warning',
  failed: 'Failed',
  skipped: 'Skipped',
  limit: 'Device limit',
};

/** What the page says of the data it sends and keeps, in its own section. */
const PRIVACY = [
  'The Cornerstone team at OHIF stores submissions in Netlify Blobs to debug rendering. We keep the Cornerstone3D version, test options, results, error codes and timings. When available, timings include ranges for how many animation callbacks the browser ran per second before and after the tests. We also record reloads, interrupted checks, whether the browser agreed to keep the screen on and whether it could save the results here.',
  'We keep browser, system, graphics and display details, processor and memory estimates, a model code when available, any model you enter and any test pictures sent. We add a submission ID, receipt date, build details and a note about which pictures were included.',
  'Web hosts receive standard browser headers and your IP address. Netlify uses the address to limit requests. We don’t add it to the report. Device details can be distinctive.',
  'There’s no automatic expiry yet. Keep your submission ID so you can ask the Cornerstone team to delete its copy.',
];

/**
 * A link to the privacy section of this page. The page has a base address
 * (/live-examples/), against which `#…` alone would lead to another page.
 */
function privacyLink(): HTMLAnchorElement {
  return element('a', {
    href: new URL('#dbg-privacy', location.href).href,
    textContent: 'Privacy and deletion',
  });
}

type WakeLockSentinel = { release: () => Promise<void>; released?: boolean };

/**
 * Keeps the screen on while the run lasts, where the browser allows it.
 * Safari grants it only when asked in a tap (or again in a page where a tap
 * got it), so a page that reloads must ask in a tap again.
 */
class ScreenKeeper {
  private sentinel?: WakeLockSentinel;
  private wanted = false;
  /** A few words for the status line. */
  status = 'not asked';
  /** The whole answer of the browser, for the report. */
  detail = 'not asked';
  /** This page asked in a tap. */
  inTap = false;
  onChange?: () => void;

  constructor() {
    document.addEventListener('visibilitychange', () => {
      // The browser lets the lock go when the page hides; take it again.
      if (this.wanted && document.visibilityState === 'visible') {
        void this.request();
      }
    });
  }

  /** Asks at once: in a tap, call it before anything is awaited. */
  async start(inTap: boolean): Promise<void> {
    this.wanted = true;
    this.inTap = inTap;
    await this.request();
  }

  async stop(): Promise<void> {
    this.wanted = false;
    await this.sentinel?.release().catch(() => undefined);
    this.sentinel = undefined;
  }

  private async request(): Promise<void> {
    const wakeLock = (
      navigator as Navigator & {
        wakeLock?: { request: (type: string) => Promise<WakeLockSentinel> };
      }
    ).wakeLock;

    if (!wakeLock) {
      this.status = 'no: keep it on yourself';
      this.detail = 'no (not supported)';
    } else {
      try {
        this.sentinel = await withTimeout(
          wakeLock.request('screen'),
          3000,
          'the wake lock'
        );
        this.status = 'yes';
        this.detail = 'yes';
      } catch (error) {
        this.status = 'no: keep it on yourself';
        // The name of the refusal only; its message is the browser's text.
        this.detail = `no (refused: ${errorName(error)})`;
      }
    }

    this.onChange?.();
  }
}

/**
 * Keeps the browser's answer to keeping the screen on. A reload is a new page
 * that asks again, so the answer of each page load is kept.
 */
function keepWakeLock(record: RunRecord, keeper: ScreenKeeper): void {
  if (!record.reloads) {
    record.wakeLock = keeper.detail;
    return;
  }

  record.wakeLockAfterReloads ??= [];
  record.wakeLockAfterReloads[record.reloads - 1] =
    `${keeper.detail} (${keeper.inTap ? 'from tap' : 'no tap'})`;
}

type View = {
  rows: Map<
    string,
    {
      status: HTMLElement;
      value: HTMLElement;
      time: HTMLElement;
      row: HTMLElement;
    }
  >;
  /** The status line of the run, in the panel at the bottom of the screen. */
  now: HTMLElement;
  stage: HTMLElement;
  stageBox: HTMLElement;
  report: HTMLTextAreaElement;
  /** View report: the report, folded when every check passed. */
  reportView: HTMLDetailsElement;
  reportBox: HTMLElement;
  /** What to keep in mind before posting the report, by Copy report. */
  reportHelp: HTMLElement;
  reportNote: HTMLElement;
  /** The retry hint, shown once on the page and kept nowhere. */
  retryHint: HTMLElement;
  zipButton: HTMLButtonElement;
  /** The device name, Submit and what it sends; until the run is sent. */
  submitBox: HTMLElement;
  submitButton: HTMLButtonElement;
  submitNote: HTMLElement;
  /** The submission ID, once the run is sent. */
  sentBox: HTMLElement;
  sentId: HTMLElement;
  sentNote: HTMLElement;
};

/** The hint for a known value read back differently: on the page only. */
const RETRY_HINT =
  'Some test pixels came back differently. If you’re comfortable, try the check again in a regular browser window and compare.';

/**
 * Whether a texture check read back a known value other than it drew, with
 * no GL error: the case for the retry hint. Not a GL error, a format the
 * device lacks, a scene's picture, nor what an output without highp keeps.
 */
function readbackMismatch(record: RunRecord): boolean {
  return ['textures.2d', 'textures.3d'].some((id) =>
    (record.results[id]?.rows ?? []).some(
      (row) =>
        row.name.startsWith('Readback: ') &&
        row.ok === false &&
        String(row.value).startsWith('drew ')
    )
  );
}

/** What a submission left out of the pictures, in a few words. */
const PICTURES_LEFT_OUT: Partial<Record<PictureSet, string>> = {
  'all:partial': 'Some pictures were missing in this browser and not sent.',
  'not-passed':
    'Pictures sent only of the scenes that did not pass: all were too large.',
  'not-passed:partial':
    'Pictures sent only of the scenes that did not pass: all were too large. Some were missing in this browser.',
  'none:too-large': 'Pictures left out: too large to send.',
  'none:zip-failed': 'Pictures left out: the zip could not be built.',
  'none:unavailable': 'No pictures sent: this browser had none of them.',
};

/** Shows Submit, or the ID of the submission once the run is sent. */
function showSubmission(view: View, record: RunRecord): void {
  const sent = record.submission;

  view.submitBox.hidden = !!sent;
  view.sentBox.hidden = !sent;
  view.submitButton.disabled = false;
  view.submitButton.textContent = 'Submit results';
  view.submitNote.textContent = '';

  if (sent) {
    view.sentId.textContent = sent.id;
    view.sentNote.textContent = PICTURES_LEFT_OUT[sent.pictures] ?? '';
  }
}

function setRow(
  view: View,
  id: string,
  status: ListStatus,
  value: string,
  ms?: number
): void {
  const row = view.rows.get(id);

  if (!row) {
    return;
  }

  row.status.replaceChildren(
    element('span', {
      className: `dbg-chip dbg-${status}`,
      textContent: STATUS_TEXT[status],
    })
  );
  row.value.textContent = value;
  row.time.textContent = ms === undefined ? '' : duration(ms);
  row.row.dataset.status = status;
}

/** The last time the user scrolled; the list does not move under them. */
let userScrolledAt = 0;

for (const type of ['wheel', 'touchmove', 'keydown']) {
  addEventListener(type, () => (userScrolledAt = Date.now()), {
    passive: true,
  });
}

/** Brings the row of the check that starts into view, above the panel. */
function follow(view: View, id: string): void {
  if (Date.now() - userScrolledAt > 4000) {
    view.rows.get(id)?.row.scrollIntoView({ block: 'nearest' });
  }
}

/** What checks show on the page only, by check: never saved or sent. */
const pageNotes = new Map<string, string>();

function showResult(view: View, result: CheckResult): void {
  const note = pageNotes.get(result.id);

  setRow(
    view,
    result.id,
    result.status,
    note ? `${result.summary}. ${note}` : result.summary,
    result.ms
  );
}

/** Waits while the page is hidden: a hidden page is slowed or paused. */
async function waitUntilVisible(view: View): Promise<void> {
  if (document.visibilityState !== 'hidden') {
    return;
  }

  view.now.textContent = 'Paused: tab hidden. Return to this tab to continue.';

  await new Promise<void>((resolve) => {
    const onChange = () => {
      if (document.visibilityState !== 'hidden') {
        document.removeEventListener('visibilitychange', onChange);
        resolve();
      }
    };

    document.addEventListener('visibilitychange', onChange);
  });
}

/** Runs one check within its time and returns its result. */
async function runOne(
  check: Check,
  record: RunRecord,
  view: View
): Promise<CheckResult> {
  const started = performance.now();
  let hidden = document.visibilityState === 'hidden';
  const onVisibility = () => {
    hidden ||= document.visibilityState === 'hidden';
  };
  const context: CheckContext = {
    options: record.options,
    results: record.results,
    stage: view.stage,
    progress: (text) =>
      setRow(view, check.id, 'running', text, performance.now() - started),
    timeLeft: () => check.timeoutMs - (performance.now() - started),
  };

  document.addEventListener('visibilitychange', onVisibility);
  setErrorCheck(check.id);
  setRow(view, check.id, 'running', '');
  follow(view, check.id);

  try {
    // A little more than the check's own limit, which it watches itself.
    const { pageNote, ...outcome } = await withTimeout(
      check.run(context),
      check.timeoutMs + 2000,
      check.title
    );

    if (pageNote) {
      pageNotes.set(check.id, pageNote);
    }

    return {
      id: check.id,
      ms: performance.now() - started,
      ...outcome,
      wasHidden: hidden || undefined,
    };
  } catch (error) {
    return {
      id: check.id,
      status: 'failed',
      summary: `stopped: ${errorText(error)}`,
      ms: performance.now() - started,
      warnings: [`${check.title} stopped: ${errorText(error)}`],
      wasHidden: hidden || undefined,
    };
  } finally {
    document.removeEventListener('visibilitychange', onVisibility);
    // A check that ran out of time may still hold a frame or panes here.
    view.stage.replaceChildren();
    setErrorCheck('between checks');
  }
}

/** `?budget=<seconds>` shortens a run, to try the skips. */
function budgetAsked(): number | undefined {
  const asked = Math.round(
    Number(new URLSearchParams(location.search).get('budget'))
  );

  return asked > 0 && asked <= 3600 ? asked : undefined;
}

/** The time of a run in ms, with the heavy test's when it is ticked. */
function budgetOf(record: RunRecord): number {
  const asked = record.options.budgetSeconds;

  return (
    (asked ? asked * 1000 : BUDGET_MS) +
    (record.options.heavy ? HEAVY_BUDGET_MS : 0)
  );
}

/** Runs every check that has no result yet, in order, within the budget. */
async function runChecks(
  record: RunRecord,
  view: View,
  keeper: ScreenKeeper
): Promise<void> {
  const budget = budgetOf(record);
  const showBanner = (current?: Check) => {
    view.now.textContent = [
      current ? `Now: ${current.title}.` : '',
      `${duration(record.spentMs)} / ~${duration(budget)}.`,
      `Screen kept on: ${keeper.status}.`,
      storageWorks ? '' : 'Storage unavailable: reloading restarts the run.',
    ]
      .filter(Boolean)
      .join(' ');
  };

  keeper.onChange = () => {
    keepWakeLock(record, keeper);
    showBanner();
  };
  document.body.dataset.debugCheck = 'running';

  for (const check of checksOf(record.options)) {
    if (record.results[check.id]) {
      continue;
    }

    let result: CheckResult | undefined;

    if (check.heavy && !record.options.heavy) {
      result = {
        id: check.id,
        status: 'skipped',
        summary: 'heavy test unchecked',
        ms: 0,
      };
    } else {
      await waitUntilVisible(view);

      const left = budget - record.spentMs;

      if (!check.always && check.estimateMs > left) {
        result = {
          id: check.id,
          status: 'skipped',
          summary: `out of time (needs ~${duration(check.estimateMs)}, ${duration(Math.max(0, left))} left)`,
          ms: 0,
        };
      }
    }

    if (!result) {
      record.current = { id: check.id, startedAt: new Date().toISOString() };
      record.errors = pageErrors();
      saveRecord(record);
      showBanner(check);
      result = await runOne(check, record, view);
      delete record.current;
      record.spentMs += result.ms;
    }

    record.results[check.id] = result;
    record.errors = pageErrors();
    saveRecord(record);
    showResult(view, result);
    showBanner();
  }

  view.stage.replaceChildren();
  view.stageBox.hidden = true;
  releaseProbeGl();
  record.finishedAt = new Date().toISOString();
  record.errors = pageErrors();
  saveRecord(record);
  await keeper.stop();
}

/**
 * The report of a run, or undefined when the run cannot give a report that
 * holds only what the report may hold: then only a new run gives one.
 */
function reportOrNothing(record: RunRecord): DebugReport | undefined {
  try {
    return reportOf(record, !storageWorks);
  } catch {
    return undefined;
  }
}

/**
 * Shows the end of a run. When every check that ran passed, the page says only
 * that, and the report stays a tap away under View report and Copy report;
 * otherwise it shows the counts and the report. Returns whether every check
 * that ran passed.
 */
function showReport(record: RunRecord, view: View): boolean {
  const report = reportOrNothing(record);

  if (!report) {
    view.report.value = '';
    view.reportBox.hidden = false;
    view.reportNote.className = 'dbg-small dbg-error';
    view.reportNote.textContent = FRESH_RUN;
    view.zipButton.hidden = true;
    view.submitBox.hidden = true;
    view.sentBox.hidden = true;

    return false;
  }

  const markdown = reportMarkdown(report);
  const results = Object.values(record.results);
  const total = counts(results);
  const allPassed = !total.failed && !total.warning && !total.limit;

  view.report.value = markdown;
  view.retryHint.hidden = !readbackMismatch(record);
  view.reportView.open = !allPassed;
  view.reportBox.hidden = false;
  view.reportNote.className = allPassed ? 'dbg-all-passed' : 'dbg-small';
  view.reportNote.textContent = allPassed
    ? `All ${total.passed} checks passed${total.skipped ? ` (${total.skipped} skipped)` : ''}.`
    : `${total.passed} passed, ${total.warning} warnings, ${total.failed} failed, ${total.skipped} skipped${total.limit ? `, ${total.limit} at a device limit` : ''}. ${markdown.length.toLocaleString()} chars${markdown.length > GITHUB_LIMIT ? ' (over GitHub limit; paste it into a file and attach that)' : ''}.`;
  view.zipButton.hidden = !CHECKS.some(
    (check) =>
      check.id.startsWith('cs.scenario.') &&
      record.results[check.id] &&
      record.results[check.id].status !== 'skipped'
  );
  showSubmission(view, record);
  (window as unknown as { cs3dDebug?: unknown }).cs3dDebug = {
    record,
    report,
    markdown,
  };

  return allPassed;
}

export async function runDebugPage(): Promise<void> {
  setTitleAndDescription(
    'Cornerstone3D device check',
    'Checks WebGL, textures, driver bugs, rendering, decoding, speed, and memory for Cornerstone3D. Runs with no prompts and builds a Markdown report for GitHub.'
  );

  const params = new URLSearchParams(location.search);
  const cpu = params.get('cpu') === '1';
  // A phone leaves out the checks that are not for phones (TMTV).
  const phone = isPhone();
  const loaded = loadRecord();
  let record = loaded.record;

  setCpuAsked(cpu);

  const keeper = new ScreenKeeper();
  // Ticked by default; `?heavy=0` leaves the heavy test out.
  const heavy = element('input', {
    type: 'checkbox',
    id: 'dbg-heavy',
    checked: params.get('heavy') !== '0',
  });
  const start = element('button', {
    id: 'dbg-start',
    className: 'dbg-start',
    textContent: 'Start check (~4 min). Keep page open and screen unlocked.',
  });
  const again = element('button', {
    id: 'dbg-again',
    className: 'dbg-secondary',
    textContent: 'Run again',
  });
  const banner = element('p', { id: 'dbg-banner', className: 'dbg-banner' });
  const resumeNote = element('p', {
    id: 'dbg-resume-note',
    className: 'dbg-resume',
    hidden: true,
  });
  const resume = element('button', {
    id: 'dbg-continue',
    className: 'dbg-start',
    textContent: 'Tap to continue (keeps screen on)',
    hidden: true,
  });
  const list = element('table', { className: 'dbg-list', id: 'dbg-list' });
  const rows: View['rows'] = new Map();

  for (const group of GROUPS) {
    list.append(
      element(
        'tr',
        { className: 'dbg-group' },
        element('th', { colSpan: 4, textContent: group })
      )
    );

    for (const check of CHECKS.filter((item) => item.group === group)) {
      const status = element('td', { className: 'dbg-status' });
      const value = element('td', { className: 'dbg-value' });
      const time = element('td', { className: 'dbg-time' });
      const row = element(
        'tr',
        { id: `dbg-row-${check.id.replace(/\./g, '-')}` },
        element('td', { className: 'dbg-title', textContent: check.title }),
        status,
        value,
        time
      );

      rows.set(check.id, { status, value, time, row });
      list.append(row);
    }
  }

  const stage = element('div', { className: 'dbg-stage', id: 'dbg-stage' });
  const now = element('p', { id: 'dbg-now', className: 'dbg-now' });
  // Kept in view at the bottom of the screen while the checks run, with what
  // they draw: Safari pauses the drawing of a frame that is scrolled out of
  // view, which would stall a scenario. After a reload it holds the button
  // that goes on, wherever the browser put the scroll position.
  const stageBox = element(
    'section',
    { className: 'dbg-box dbg-stage-box', hidden: true },
    now,
    resume,
    stage
  );
  const report = element('textarea', {
    id: 'dbg-markdown',
    readOnly: true,
    rows: 16,
    spellcheck: false,
  });
  // What leaves the page, a tap away even when every check passed.
  const reportView = element(
    'details',
    { className: 'dbg-view-report', id: 'dbg-view-report' },
    element('summary', { textContent: 'View report' }),
    report
  );
  const copy = element('button', {
    id: 'dbg-copy',
    className: 'dbg-secondary',
    textContent: 'Copy report',
  });
  const zipButton = element('button', {
    id: 'dbg-zip',
    className: 'dbg-secondary',
    textContent: 'Download images (.zip)',
    hidden: true,
  });
  const reportNote = element('p', {
    className: 'dbg-small',
    id: 'dbg-report-note',
  });
  const retryHint = element('p', {
    className: 'dbg-resume',
    id: 'dbg-retry-hint',
    hidden: true,
    textContent: RETRY_HINT,
  });
  const actionNote = element('p', {
    className: 'dbg-small',
    id: 'dbg-action-note',
  });
  const reportHelp = element('p', {
    className: 'dbg-small',
    textContent:
      'Review the report before posting it publicly. If you submitted it, sharing just the ID is enough.',
  });
  // Submit is the way to send a run; the report and pictures stay a tap away.
  // No length cap on the field: a name too long is refused whole, never cut.
  const deviceName = element('input', {
    id: 'dbg-device-name',
    type: 'text',
    placeholder: 'e.g. OnePlus 15, iPhone 15 Pro, MacBook Air M3',
    autocomplete: 'off',
    spellcheck: false,
  });
  const deviceNameNote = element('p', {
    className: 'dbg-small dbg-error',
    id: 'dbg-device-name-note',
    hidden: true,
    textContent: DEVICE_NAME_REFUSED,
  });
  const submitButton = element('button', {
    id: 'dbg-submit',
    className: 'dbg-primary',
    textContent: 'Submit results',
  });
  const submitNote = element('p', {
    className: 'dbg-small',
    id: 'dbg-submit-note',
  });
  const submitBox = element(
    'div',
    { className: 'dbg-submit', id: 'dbg-submit-box' },
    element(
      'label',
      { className: 'dbg-name' },
      'Device name (optional)',
      deviceName
    ),
    element('p', {
      className: 'dbg-small',
      textContent:
        'Enter the make and model only. Leave out personal names, serial numbers, contact details and patient information.',
    }),
    deviceNameNote,
    submitButton,
    element(
      'p',
      { className: 'dbg-small' },
      'Submit sends the Cornerstone team your report and any device model you enter. We include pictures of our public test scans when they fit. The check doesn’t use your own scans. ',
      privacyLink()
    ),
    submitNote
  );
  const sentId = element('strong', {
    className: 'dbg-id',
    id: 'dbg-submission-id',
  });
  const copyId = element('button', {
    id: 'dbg-copy-id',
    className: 'dbg-secondary',
    textContent: 'Copy ID',
  });
  const copyIdNote = element('span', {
    className: 'dbg-small',
    id: 'dbg-copy-id-note',
  });
  const sentNote = element('p', {
    className: 'dbg-small',
    id: 'dbg-sent-note',
  });
  const sentBox = element(
    'div',
    { className: 'dbg-submit', id: 'dbg-sent', hidden: true },
    element(
      'p',
      { className: 'dbg-sent' },
      element('span', {}, 'Sent. Submission ID: ', sentId),
      copyId,
      copyIdNote
    ),
    element('p', {
      className: 'dbg-small',
      textContent:
        'Give this ID to the Cornerstone team, for example in a GitHub issue.',
    }),
    sentNote
  );
  const reportBox = element(
    'section',
    { className: 'dbg-box', id: 'dbg-report', hidden: true },
    element('h2', { textContent: 'Report' }),
    reportNote,
    retryHint,
    submitBox,
    sentBox,
    reportHelp,
    element('div', { className: 'dbg-buttons' }, copy, zipButton, again),
    actionNote,
    reportView,
    // Outside the Submit box, so it stays once the run is sent.
    element(
      'p',
      { className: 'dbg-small', id: 'dbg-privacy-link' },
      privacyLink()
    )
  );
  const privacy = element(
    'section',
    { className: 'dbg-box', id: 'dbg-privacy' },
    element('h2', { textContent: 'Privacy and deletion' }),
    ...PRIVACY.map((text) =>
      element('p', { className: 'dbg-small', textContent: text })
    )
  );
  const view: View = {
    rows,
    now,
    stage,
    stageBox,
    report,
    reportView,
    reportBox,
    reportHelp,
    reportNote,
    retryHint,
    zipButton,
    submitBox,
    submitButton,
    submitNote,
    sentBox,
    sentId,
    sentNote,
  };
  const intro = element(
    'section',
    { className: 'dbg-box' },
    element('p', {
      textContent:
        'The check runs in this browser and saves results and test pictures here when possible. The report includes device details, errors and timings. GitHub and Amazon CloudFront receive your IP address when your browser downloads the public test scans. Sending results is optional.',
    }),
    element('p', {
      textContent:
        'Downloads: ~5 MB of test images (raw.githubusercontent.com) and a ~53 MB whole-body PET/CT (d14fa38qiwhyfd.cloudfront.net; up to ~160 MB if uncached). The heavy test adds ~200 MB.',
    }),
    element(
      'label',
      { className: 'dbg-option' },
      heavy,
      ' Include heavy test: 1,232-slice full-body CT (~200 MB download, ~650 MB memory; adds ~10 s on desktop, up to ~2 min on a slow phone).'
    ),
    start
  );
  // A saved run that could not be restored was let go: an older page's, or
  // one that is not whole.
  if (loaded.older) {
    intro.prepend(
      element(
        'p',
        { className: 'dbg-resume', id: 'dbg-older-run' },
        'The saved run could not be restored, so it was cleared. Run the check again to see a report.'
      )
    );
  }

  // The submission IDs of runs let go, apart from any run of this page: each
  // in its own line, until the person dismisses it.
  const earlierBox = element('div', { id: 'dbg-earlier-ids' });

  for (const id of earlierSubmissionIds()) {
    const line = element(
      'p',
      { className: 'dbg-resume dbg-earlier-id' },
      'Your earlier submission ID: ',
      element('strong', { className: 'dbg-id', textContent: id }),
      ' ',
      element('button', {
        className: 'dbg-secondary dbg-dismiss-earlier-id',
        textContent: 'Dismiss',
        onclick: () => {
          dismissEarlierSubmission(id);
          line.remove();
        },
      })
    );

    line.dataset.id = id;
    earlierBox.append(line);
  }

  document
    .getElementById('content')
    .append(
      element(
        'div',
        { className: 'dbg-page' },
        earlierBox,
        intro,
        resumeNote,
        banner,
        list,
        stageBox,
        reportBox,
        privacy
      )
    );

  const render = (current: RunRecord | undefined) => {
    const listed = checksOf(
      current?.options ?? { heavy: heavy.checked, phone }
    );

    for (const check of CHECKS) {
      const result = current?.results[check.id];

      // A check that this run leaves out is not listed.
      rows.get(check.id).row.hidden = !listed.includes(check);

      if (result) {
        showResult(view, result);
      } else {
        setRow(view, check.id, 'waiting', '');
      }
    }
  };

  /** Lets a run go, with the results and pictures its scenarios kept. */
  const forget = () => {
    if (record) {
      // The errors of the run before belong to its report, not to the next.
      restorePageErrors([]);

      // This run's results and pictures alone, and not when the check page
      // names a run of the same ID: the check page's stay.
      if (clearRun(record.runId, SCENE_IDS, 'device check')) {
        void deletePictures(record.runId);
      }
    }

    clearRecord();
    record = undefined;
  };

  /** Starts or goes on with the run; `inTap` when a tap called it. */
  const begin = async (fresh: boolean, inTap: boolean) => {
    if (fresh || !record) {
      forget();
      record = newRecord(newRunId(), {
        heavy: heavy.checked,
        phone,
        cpu,
        budgetSeconds: budgetAsked(),
      });
      // What the page saw before the start stays: it may explain a failure.
      record.errors = pageErrors();
      resumeNote.hidden = true;
    }

    setScenarioRunId(record.runId);
    // The run's own mode, not the address's: a reload goes on as it began.
    setCpuAsked(!!record.options.cpu);
    heavy.checked = record.options.heavy;
    heavy.disabled = true;
    // The run needs the room on a phone: the list and what is drawn.
    intro.hidden = true;
    stageBox.hidden = false;
    reportBox.hidden = true;
    render(record);
    saveRecord(record);
    startPageMemoryMeasurement();
    // Before any await, so that a tap still counts when the browser asks.
    await keeper.start(inTap);
    keepWakeLock(record, keeper);

    // Idle callbacks before the first check, outside every timed one; a
    // run the page reloaded in keeps no pair.
    if (!record.frameRate && !record.reloads) {
      now.textContent = 'Starting...';
      record.frameRate = { start: await sampleFrameBand() };
      saveRecord(record);
    }

    await runChecks(record, view, keeper);

    if (record.frameRate && !record.reloads) {
      record.frameRate.end = await sampleFrameBand();
      saveRecord(record);
    }

    const allPassed = showReport(record, view);
    document.body.dataset.debugCheck = 'done';
    heavy.disabled = false;
    banner.textContent = `Done in ${duration(record.spentMs)}. ${allPassed ? 'All checks passed.' : 'Report below.'}`;
    reportBox.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  start.onclick = () => void begin(true, true);
  again.onclick = () => {
    forget();
    deviceName.value = '';
    deviceNameNote.hidden = true;
    render(undefined);
    reportBox.hidden = true;
    intro.hidden = false;
    resumeNote.hidden = true;
    resume.hidden = true;
    banner.textContent = '';
  };
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(report.value);
      actionNote.textContent = 'Copied.';
    } catch {
      // The clipboard needs a secure page and a gesture: select instead, in
      // View report, which an all-passed run keeps folded until then.
      reportView.open = true;
      report.focus();
      report.select();
      report.setSelectionRange(0, report.value.length);

      let copied = false;

      try {
        copied = document.execCommand('copy');
      } catch {
        copied = false;
      }

      actionNote.textContent = copied
        ? 'Copied.'
        : 'Selected. Copy using your keyboard or menu.';
    }
  };
  deviceName.oninput = () => {
    deviceNameNote.hidden = true;
  };
  submitButton.onclick = async () => {
    const run = record;

    if (!run?.finishedAt || run.submission) {
      return;
    }

    // The same rules as the function's: a name that breaks them is not sent.
    const name = checkDeviceName(deviceName.value);

    deviceNameNote.hidden = name.kind !== 'invalid';

    if (name.kind === 'invalid') {
      deviceName.focus();
      return;
    }

    submitButton.disabled = true;
    submitButton.textContent = 'Sending...';
    deviceName.readOnly = true;
    again.disabled = true;
    submitNote.className = 'dbg-small';
    submitNote.textContent = '';

    const report = reportOrNothing(run);

    if (!report) {
      again.disabled = false;
      deviceName.readOnly = false;
      submitButton.disabled = false;
      submitButton.textContent = 'Submit results';
      submitNote.className = 'dbg-small dbg-error';
      submitNote.textContent = FRESH_RUN;
      return;
    }

    const outcome = await submitRun({
      report,
      deviceName: name.kind === 'valid' ? name.name : undefined,
      zipOf: (scenes) => submissionPictures(run, report, scenes),
    });

    again.disabled = false;
    deviceName.readOnly = false;

    if (outcome.ok) {
      run.submission = { id: outcome.id, pictures: outcome.pictures };
      saveRecord(run);
      copyIdNote.textContent = '';
      deviceName.value = '';
    }

    // A run started meanwhile has its own report.
    if (record !== run) {
      return;
    }

    showSubmission(view, run);

    if ('reason' in outcome) {
      submitNote.className = 'dbg-small dbg-error';
      submitNote.textContent = `Not sent: ${outcome.reason}. Try again, or copy the report into a GitHub issue.`;
    }
  };
  copyId.onclick = async () => {
    try {
      await navigator.clipboard.writeText(sentId.textContent ?? '');
      copyIdNote.textContent = 'Copied.';
    } catch {
      // Without the clipboard: select the ID for the person to copy.
      const selection = getSelection();
      const range = document.createRange();

      range.selectNodeContents(sentId);
      selection?.removeAllRanges();
      selection?.addRange(range);

      let copied = false;

      try {
        copied = document.execCommand('copy');
      } catch {
        copied = false;
      }

      copyIdNote.textContent = copied
        ? 'Copied.'
        : 'Selected. Copy using your keyboard or menu.';
    }
  };
  zipButton.onclick = async () => {
    if (!record) {
      return;
    }

    zipButton.disabled = true;
    actionNote.textContent = 'Building zip...';

    try {
      const picked = checksOf(record.options)
        .filter(
          (check) =>
            check.id.startsWith('cs.scenario.') &&
            record.results[check.id]?.status !== 'skipped'
        )
        .map((check) => check.id.replace('cs.scenario.', ''));
      const report = reportOrNothing(record);

      if (!report) {
        throw new Error('no report');
      }

      const zip = await picturesDownload(record, report, picked);
      const url = saveFile(zip.blob, zip.name);

      actionNote.replaceChildren(
        'Saved ',
        element('a', { href: url, download: zip.name, textContent: zip.name }),
        ` (${(zip.blob.size / 1e6).toFixed(1)} MB, ${zip.pictures} images${
          zip.missing ? `; ${zip.missing} missing in this browser` : ''
        }).`
      );
    } catch (error) {
      actionNote.textContent = `Zip failed: ${errorText(error)}`;
    } finally {
      zipButton.disabled = false;
    }
  };

  render(record);
  document.body.dataset.debugCheck = 'idle';

  if (record && !record.finishedAt) {
    restorePageErrors(record.errors);
    // The page reloaded during the run: the check that ran is the cause.
    const current =
      record.current && !record.results[record.current.id]
        ? record.current
        : undefined;
    const stopped = current && checkById(current.id);

    if (current) {
      const ms = Math.min(
        Date.now() - Date.parse(current.startedAt),
        stopped?.timeoutMs ?? 0
      );

      // A stop during a check of a large series (the heavy test, TMTV) is
      // most likely the browser's memory limit; during any other check it is
      // a failure.
      record.results[current.id] = stopped?.deviceLimitOnStop
        ? { id: current.id, ms, ...deviceLimitOutcome(stopped, record) }
        : {
            id: current.id,
            status: 'failed',
            summary: 'page reloaded during check',
            ms,
            warnings: [
              `Page reloaded during "${stopped?.title ?? current.id}" (likely browser tab crash or memory limit).`,
            ],
            evidence: [
              `the check had run ${duration(ms)} when the page loaded again`,
            ],
          };
      record.interrupted.push(current.id);
      record.spentMs += ms;
      delete record.current;
    }

    record.reloads++;
    saveRecord(record);
    // The list shows the stopped check's result while the page waits.
    render(record);
    intro.hidden = true;
    resumeNote.hidden = false;
    resumeNote.textContent = !stopped
      ? 'Page reloaded during run.'
      : stopped.deviceLimitOnStop
        ? `Page reloaded during "${stopped.title}" (likely memory limit). Recorded under device limits.`
        : `Page reloaded during "${stopped.title}". Marked as failed.`;

    if (params.get('auto') === '1') {
      // Nobody to tap: go on, though Safari then lets the screen go off.
      resumeNote.textContent += ' Continuing with next check.';
      await sleep(1500);
      await begin(false, false);
      return;
    }

    // A reload is a new page, which Safari lets keep the screen on only when
    // it asks in a tap: one tap asks again and goes on with the run.
    now.textContent = resumeNote.textContent;
    stageBox.hidden = false;
    resume.hidden = false;
    resume.onclick = () => {
      resume.hidden = true;
      void begin(false, true);
    };
    document.body.dataset.debugCheck = 'paused';
    return;
  }

  if (record?.finishedAt && params.get('auto') !== '1') {
    setCpuAsked(!!record.options.cpu);
    heavy.checked = record.options.heavy;
    showReport(record, view);
    intro.hidden = true;
    banner.textContent = `Report from ${new Date(record.startedAt).toLocaleString()}.`;
    document.body.dataset.debugCheck = 'done';
    return;
  }

  if (params.get('auto') === '1') {
    heavy.checked = params.get('heavy') !== '0';
    await begin(true, false);
  }
}
