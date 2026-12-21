/**
 * The debug page: one button starts about four minutes of checks that ask
 * nothing; a live list shows each check; the end says whether every check
 * passed, with a Markdown report to copy. Every result is stored as it
 * comes, so a reload of the tab (a phone out of memory) names the check that
 * was running, and in a low-level GPU probe the step of it, or a limit of the
 * device during a test of a large series (the heavy test, TMTV), and after a
 * tap goes on with the next one.
 */
import { setTitleAndDescription } from '../../../../utils/demo/helpers';
import { isPhone } from '../renderingCheck/deviceInfo';
import { newRunId } from '../renderingCheck/protocol';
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
import { newRecord } from './runRecord';
import {
  EARLIER_SHOWN,
  dismissEarlierId,
  earlierIds,
  keepEarlierId,
  letRunGo,
  openRun,
  saveRun,
  saveState,
  startRun,
} from './runStore';
import { checkDeviceName, DEVICE_NAME_REFUSED } from './shared/deviceName';
import {
  FRESH_RUN,
  isStepOf,
  reloadWarning,
  reportMarkdown,
} from './shared/reportFormat';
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

/** A line of the privacy section, with a note under it in grey. */
type PrivacyLine = { text: string; note?: string };

/**
 * What a submission holds: the report `report.ts` builds, its pictures, and
 * what the docs site's function adds (debug-submit.mts).
 */
const SUBMISSION_HOLDS: PrivacyLine[] = [
  {
    text: 'Test results, error codes and timings, the Cornerstone3D version and the test options',
  },
  { text: 'Frames per second before and after the tests, as ranges' },
  {
    text: 'Reloads, interrupted checks, whether the browser kept the screen on and whether it could save results here',
  },
  { text: 'Browser and system, with versions' },
  { text: 'Graphics chip name and its WebGL and WebGPU support' },
  { text: 'Screen pixel ratio, color depth, color range and HDR support' },
  { text: 'Processor count and memory, as the browser estimates them' },
  { text: 'The model code some browsers report, and any model you type' },
  { text: 'Pictures the check drew of our public test scans' },
  {
    text: 'A submission ID, the day it arrived and which build of this site ran the check',
  },
];

/**
 * What a submission never holds: neither the page nor the function reads
 * these, and the function's tests check that no request value is kept.
 */
const SUBMISSION_NEVER_HOLDS: PrivacyLine[] = [
  {
    text: 'Your IP address',
    note: 'Netlify, which hosts this site, sees it like any web host and uses it to stop floods of submissions.',
  },
  { text: 'Your location' },
  {
    text: 'Your name, email or any account',
    note: 'The check never asks for them.',
  },
  { text: 'Cookies or tracking IDs' },
  {
    text: 'Your screen size, language, time zone or full user agent string',
  },
  { text: 'The time of day you ran or sent it' },
  { text: 'Your own scans or files' },
];

/** A list of the privacy section, each line with a check mark or a cross. */
function privacyList(lines: PrivacyLine[], holds: boolean): HTMLUListElement {
  return element(
    'ul',
    { className: `dbg-privacy-list ${holds ? 'dbg-holds' : 'dbg-never'}` },
    ...lines.map(({ text, note }) => {
      // The list's heading says what the mark means, so a screen reader
      // skips the mark. The cross is the multiplication sign, which every
      // text font has: a symbol cross falls back to fonts that draw it thin
      // in Chromium and at half size in Safari.
      const mark = element('span', {
        className: 'dbg-mark',
        textContent: holds ? '✓' : '×',
      });

      mark.setAttribute('aria-hidden', 'true');

      return element(
        'li',
        {},
        mark,
        element(
          'span',
          {},
          text,
          ...(note
            ? [element('span', { className: 'dbg-note', textContent: note })]
            : [])
        )
      );
    })
  );
}

/** What the page says of the data it sends and keeps, in its own section. */
function privacySection(): HTMLElement {
  return element(
    'section',
    { className: 'dbg-box', id: 'dbg-privacy' },
    element('h2', { textContent: 'Privacy and deletion' }),
    element('p', {
      className: 'dbg-privacy-lead',
      textContent:
        'Nothing about your run leaves this browser until you press Submit results. The Cornerstone team at OHIF keeps submissions in Netlify Blobs to debug rendering.',
    }),
    element(
      'div',
      { className: 'dbg-privacy-lists' },
      element(
        'div',
        {},
        element('h3', { textContent: 'A submission includes' }),
        privacyList(SUBMISSION_HOLDS, true),
        element('p', {
          className: 'dbg-small dbg-privacy-after',
          textContent: 'Together, device details can be distinctive.',
        })
      ),
      element(
        'div',
        {},
        element('h3', { textContent: 'A submission never includes' }),
        privacyList(SUBMISSION_NEVER_HOLDS, false)
      )
    ),
    element(
      'div',
      { className: 'dbg-privacy-more' },
      element(
        'p',
        { className: 'dbg-small' },
        element('strong', { textContent: 'Kept only in this browser:' }),
        ' your latest run and its pictures, so a reload can show them, and a small marker for each earlier submission ID you dismiss. Clearing this site’s data removes them.'
      ),
      element(
        'p',
        { className: 'dbg-small' },
        element('strong', { textContent: 'Deletion:' }),
        ' there’s no automatic expiry yet. Keep your submission ID so you can ask the Cornerstone team to delete its copy.'
      )
    )
  );
}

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
  /** That the browser could not keep the ID: to be copied now. */
  idUnkept: HTMLElement;
  sentNote: HTMLElement;
  /** That the browser's storage is full, so the run is not kept. */
  storageFull: HTMLElement;
};

/** What the status line says while the run's record is not kept here. */
const SAVE_NOTES = {
  kept: '',
  refused:
    'This browser’s storage for this site is full, so this run cannot be kept if the page reloads. Clear this site’s data to fix it.',
  unkept: 'This browser cannot keep the run, so reloading restarts it.',
} as const;

/** Next to a submission ID that the browser could not keep. */
const COPY_ID_NOW = 'Copy this ID now: this browser could not keep it.';

/** Under the earlier IDs, once the browser refused to keep a dismissal. */
const DISMISSAL_UNKEPT =
  'This browser could not keep that dismissal, so the ID may show again.';

/** What a tab says while the check is open in another tab. */
const ELSEWHERE =
  'The device check is open in another tab of this browser. Use that tab, or close it and reload this one.';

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

/**
 * Shows Submit, or the ID of the submission once the run is sent. The ID
 * has a key of its own from then on; one the browser refuses to keep is to
 * be copied now. The report says again whether the browser keeps the run,
 * as the write of the submission may have been refused.
 */
function showSubmission(view: View, record: RunRecord): void {
  const sent = record.submission;

  view.submitBox.hidden = !!sent;
  view.sentBox.hidden = !sent;
  view.submitButton.disabled = false;
  view.submitButton.textContent = 'Submit results';
  view.submitNote.textContent = '';
  showSaveState(view);

  if (sent) {
    view.sentId.textContent = sent.id;
    view.idUnkept.hidden = keepEarlierId(sent.id);
    view.sentNote.textContent = PICTURES_LEFT_OUT[sent.pictures] ?? '';
  }
}

/**
 * Says in the report whether the browser keeps the run: a run it cannot
 * keep, as its storage is full or it keeps none, is gone once the page
 * reloads.
 */
function showSaveState(view: View): void {
  const saved = saveState();

  view.storageFull.textContent = SAVE_NOTES[saved];
  view.storageFull.hidden = saved === 'kept';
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
  // Set once the runner has this check's result, also when it stopped the
  // check: a check that goes on after it was stopped saves no step.
  let settled = false;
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
    step: (words) => {
      const current = record.current;

      if (settled || current?.id !== check.id || current.step === words) {
        return;
      }

      // Only words of the check's own steps: other words would keep a step
      // that a reload cannot name, so the run keeps none then.
      if (isStepOf(check.id, words)) {
        current.step = words;
      } else {
        delete current.step;
      }

      try {
        // As every save: a write the full storage refuses lets the run go,
        // which the page says; the check goes on either way.
        saveRun(record);
      } catch {
        // Nothing of a step stops its check.
      }
    },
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
    settled = true;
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
      SAVE_NOTES[saveState()],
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
      saveRun(record);
      showBanner(check);
      result = await runOne(check, record, view);
      delete record.current;
      record.spentMs += result.ms;
    }

    record.results[check.id] = result;
    record.errors = pageErrors();
    saveRun(record);
    showResult(view, result);
    showBanner();
  }

  view.stage.replaceChildren();
  view.stageBox.hidden = true;
  releaseProbeGl();
  record.finishedAt = new Date().toISOString();
  record.errors = pageErrors();
  saveRun(record);
  await keeper.stop();
}

/**
 * The report of a run, or undefined when the run cannot give a report that
 * holds only what the report may hold: then only a new run gives one.
 */
function reportOrNothing(record: RunRecord): DebugReport | undefined {
  try {
    return reportOf(record, saveState() === 'refused');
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

  showSaveState(view);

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
  // Which tab acts, and the run it holds, is settled before the page offers
  // any control.
  const opening = openRun();

  // A page the browser kept in its back-forward cache may have lost the
  // page's lock meanwhile: it loads again, and asks again.
  addEventListener('pageshow', (event) => {
    if ((event as PageTransitionEvent).persisted) {
      location.reload();
    }
  });
  let record: RunRecord | undefined;
  let opened = false;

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
    // Until the page knows which run it holds.
    disabled: true,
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
  const idUnkept = element('p', {
    className: 'dbg-small dbg-error',
    id: 'dbg-id-unkept',
    hidden: true,
    textContent: COPY_ID_NOW,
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
    idUnkept,
    element('p', {
      className: 'dbg-small',
      textContent:
        'Give this ID to the Cornerstone team, for example in a GitHub issue.',
    }),
    sentNote
  );
  const storageFull = element('p', {
    className: 'dbg-small dbg-error',
    id: 'dbg-storage-full',
    hidden: true,
    textContent: SAVE_NOTES.refused,
  });
  const reportBox = element(
    'section',
    { className: 'dbg-box', id: 'dbg-report', hidden: true },
    element('h2', { textContent: 'Report' }),
    storageFull,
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
  const privacy = privacySection();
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
    idUnkept,
    sentNote,
    storageFull,
  };
  const heavyOption = element(
    'label',
    { className: 'dbg-option' },
    heavy,
    ' Include heavy test: 1,232-slice full-body CT (~200 MB download, ~650 MB memory; adds ~10 s on desktop, up to ~2 min on a slow phone).'
  );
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
    heavyOption,
    start
  );
  // The submission IDs of runs other than this page's: each in its own line,
  // until the person dismisses it. A few are shown at once and the others
  // counted; each stays kept until dismissed.
  const earlierBox = element('div', { id: 'dbg-earlier-ids' });
  // Why the page shows another run than this tab had, or none: above the
  // run shown, until the tab starts a run, goes on with one or lets it go.
  const notes = element('div', { id: 'dbg-notes' });
  // Whether the browser refused to keep the last dismissal.
  let dismissalUnkept = false;
  const showEarlierIds = () => {
    // The ID of this page's own run is shown with the run, not here.
    const ids = earlierIds().filter(({ id }) => id !== record?.submission?.id);
    const lines = ids.slice(0, EARLIER_SHOWN).map(({ id, kept }) => {
      const line = element(
        'p',
        { className: 'dbg-resume dbg-earlier-id' },
        'Your earlier submission ID: ',
        element('strong', { className: 'dbg-id', textContent: id }),
        ' ',
        ...(kept
          ? []
          : [
              element('span', {
                className: 'dbg-error',
                textContent: `${COPY_ID_NOW} `,
              }),
            ]),
        element('button', {
          className: 'dbg-secondary dbg-dismiss-earlier-id',
          textContent: 'Dismiss',
          onclick: () => {
            dismissalUnkept = !dismissEarlierId(id);
            showEarlierIds();
          },
        })
      );

      line.dataset.id = id;

      return line;
    });

    earlierBox.replaceChildren(
      ...lines,
      ...(ids.length > EARLIER_SHOWN
        ? [
            element('p', {
              className: 'dbg-small',
              id: 'dbg-earlier-more',
              textContent: `${ids.length - EARLIER_SHOWN} more earlier submission IDs are kept in this browser. Dismiss some to see them.`,
            }),
          ]
        : []),
      ...(dismissalUnkept
        ? [
            element('p', {
              className: 'dbg-small dbg-error',
              id: 'dbg-dismissal-unkept',
              textContent: DISMISSAL_UNKEPT,
            }),
          ]
        : [])
    );
  };

  document
    .getElementById('content')
    .append(
      element(
        'div',
        { className: 'dbg-page' },
        earlierBox,
        notes,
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

  /**
   * Lets this page's run go, with the results and pictures its scenarios
   * kept (`letRunGo`). Its submission ID keeps its own key: it is listed
   * with the earlier IDs from now on.
   */
  const forget = () => {
    if (record) {
      // The errors of the run before belong to its report, not to the next.
      restorePageErrors([]);
      void letRunGo(record).then(showEarlierIds);
    }

    record = undefined;
  };

  /** Starts or goes on with the run; `inTap` when a tap called it. */
  const begin = async (fresh: boolean, inTap: boolean) => {
    const starting = fresh || !record;

    if (starting) {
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

    const run = record;

    setScenarioRunId(run.runId);
    // The run's own mode, not the address's: a reload goes on as it began.
    setCpuAsked(!!run.options.cpu);
    heavy.checked = run.options.heavy;
    heavy.disabled = true;
    // The run needs the room on a phone: the list and what is drawn.
    intro.hidden = true;
    stageBox.hidden = false;
    reportBox.hidden = true;
    render(run);
    // Before any await, so that a tap still counts when the browser asks.
    const screenKept = keeper.start(inTap);

    // This tab runs this run from now on: what it had before is said no more.
    startRun(run, starting);
    notes.replaceChildren();

    saveRun(run);
    startPageMemoryMeasurement();
    await screenKept;
    keepWakeLock(run, keeper);

    // Idle callbacks before the first check, outside every timed one; a
    // run the page reloaded in keeps no pair.
    if (!run.frameRate && !run.reloads) {
      now.textContent = 'Starting...';

      run.frameRate = { start: await sampleFrameBand() };
      saveRun(run);
    }

    await runChecks(run, view, keeper);

    if (run.frameRate && !run.reloads) {
      run.frameRate.end = await sampleFrameBand();
      saveRun(run);
    }

    const allPassed = showReport(run, view);
    document.body.dataset.debugCheck = 'done';
    heavy.disabled = false;
    banner.textContent = `Done in ${duration(run.spentMs)}. ${allPassed ? 'All checks passed.' : 'Report below.'}`;
    reportBox.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  start.onclick = () => {
    // Not before the page knows which run it holds.
    if (opened) {
      void begin(true, true);
    }
  };
  again.onclick = () => {
    forget();
    notes.replaceChildren();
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
      // A key of its own first, which outlives the run; then the run.
      keepEarlierId(outcome.id);
      saveRun(run);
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

  render(undefined);

  // The run this page holds, read again once it holds it: one that did not
  // finish runs here, one that did is shown.
  const settled = await opening;

  if (settled.mode === 'elsewhere') {
    // Another tab acts: this one only says so, and reads and writes nothing.
    heavyOption.hidden = true;
    start.hidden = true;
    list.hidden = true;
    intro.append(
      element('p', {
        className: 'dbg-resume',
        id: 'dbg-elsewhere',
        textContent: ELSEWHERE,
      })
    );
    document.body.dataset.debugCheck = 'elsewhere';
    return;
  }

  record = settled.record;
  opened = true;
  start.disabled = false;
  showEarlierIds();

  // A saved run this page does not show or go on with: one of an earlier
  // version, cleared or kept only as its submission ID's one copy, or one
  // of this version that is not whole. Each note on its own.
  if (settled.older || settled.olderKept || settled.damaged) {
    notes.append(
      element('p', {
        className: 'dbg-resume',
        id: 'dbg-older-run',
        textContent: [
          settled.older &&
            'The run saved by an earlier version of this page was cleared.',
          settled.olderKept &&
            'A run saved by an earlier version of this page cannot be shown; its submission ID is listed here.',
          settled.damaged &&
            'The saved run could not be restored, so it was cleared.',
          !record && 'Run the check again to see a report.',
        ]
          .filter(Boolean)
          .join(' '),
      })
    );
  }

  if (settled.tabRunGone) {
    notes.append(
      element('p', {
        className: 'dbg-resume',
        id: 'dbg-tab-run-gone',
        textContent: `The run this tab had is no longer kept in this browser.${record ? ' Below is the latest run kept here.' : ''}`,
      })
    );
  }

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
      // a failure, which names the step that ran when the run kept it.
      record.results[current.id] = stopped?.deviceLimitOnStop
        ? { id: current.id, ms, ...deviceLimitOutcome(stopped, record) }
        : {
            id: current.id,
            status: 'failed',
            summary: 'page reloaded during check',
            ms,
            warnings: [
              reloadWarning(stopped?.title ?? current.id, current.step),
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
    saveRun(record);
    // The list shows the stopped check's result while the page waits.
    render(record);
    intro.hidden = true;
    resumeNote.hidden = false;
    resumeNote.textContent = !stopped
      ? 'Page reloaded during run.'
      : stopped.deviceLimitOnStop
        ? `Page reloaded during "${stopped.title}" (likely memory limit). Recorded under device limits.`
        : `Page reloaded during "${stopped.title}"${current?.step ? ` at "${current.step}"` : ''}. Marked as failed.`;

    if (params.get('auto') === '1') {
      // Nobody to tap: go on, though Safari then lets the screen go off.
      resumeNote.textContent += ' Continuing with next check.';
      await sleep(1500);
      await begin(false, false);
      return;
    }

    // A reload is a new page, which Safari lets keep the screen on only when
    // it asks in a tap: one tap asks again and goes on with the run.
    now.textContent = [resumeNote.textContent, SAVE_NOTES[saveState()]]
      .filter(Boolean)
      .join(' ');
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
    const date = new Date(record.startedAt).toLocaleString();

    // A tab that does not name this run as its own, as it is new or could
    // not keep the name, says which report it shows: another tab may have
    // run it.
    banner.textContent = settled.tabNamesRun
      ? `Report from ${date}.`
      : `Latest report saved in this browser, from ${date}.`;
    document.body.dataset.debugCheck = 'done';
    return;
  }

  if (params.get('auto') === '1') {
    heavy.checked = params.get('heavy') !== '0';
    await begin(true, false);
  }
}
