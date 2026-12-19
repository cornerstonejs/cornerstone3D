/**
 * The debug page: one button starts about four minutes of checks that ask
 * nothing; a live list shows each check; the end is a Markdown report to
 * copy, download or share. Every result is stored as it comes, so a reload
 * of the tab (a phone out of memory) names the check that was running, a
 * limit of the device during a test of a large series (the heavy test,
 * TMTV), and after a tap goes on with the next one.
 */
import { setTitleAndDescription } from '../../../../utils/demo/helpers';
import {
  collectDeviceInfo,
  deviceTag,
  isPhone,
} from '../renderingCheck/deviceInfo';
import { clearPictures } from '../renderingCheck/pictures';
import { clearRun, newRunId } from '../renderingCheck/protocol';
import { buildReport, reportZip, saveFile } from '../renderingCheck/report';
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
import { releaseProbeGl } from './gl';
import { buildMarkdown, counts, duration, GITHUB_LIMIT } from './markdown';
import { startPageMemoryMeasurement } from './memoryChecks';
import type {
  Check,
  CheckContext,
  CheckResult,
  ListStatus,
  RunOptions,
  RunRecord,
} from './types';
import { errorText, sleep, withTimeout } from './util';

const RUN_KEY = 'cs3dDebug:run';

function loadRecord(): RunRecord | undefined {
  try {
    const record = JSON.parse(localStorage.getItem(RUN_KEY) ?? 'null');

    return record?.kind === 'cornerstone-debug-run' && record.schema === 1
      ? record
      : undefined;
  } catch {
    return undefined;
  }
}

let storageWorks = true;

function saveRecord(record: RunRecord): void {
  try {
    localStorage.setItem(RUN_KEY, JSON.stringify(record));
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
      this.status = 'no, keep it on yourself';
      this.detail = 'no: this browser cannot keep the screen on';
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
        this.status = 'no, keep it on yourself';
        this.detail = `no: the browser refused (${errorText(error)})`;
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
    `${keeper.detail}, asked ${keeper.inTap ? 'in a tap' : 'without a tap'}`;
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
  reportBox: HTMLElement;
  reportNote: HTMLElement;
  zipButton: HTMLButtonElement;
};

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

function showResult(view: View, result: CheckResult): void {
  setRow(view, result.id, result.status, result.summary, result.ms);
}

/** The options of a new run from the page. */
function newRecord(options: RunOptions): RunRecord {
  return {
    kind: 'cornerstone-debug-run',
    schema: 1,
    runId: newRunId(),
    startedAt: new Date().toISOString(),
    options,
    results: {},
    spentMs: 0,
    reloads: 0,
    interrupted: [],
  };
}

/** Waits while the page is hidden: a hidden page is slowed or paused. */
async function waitUntilVisible(view: View): Promise<void> {
  if (document.visibilityState !== 'hidden') {
    return;
  }

  view.now.textContent =
    'Paused: the page is hidden. Bring it back to the front to go on.';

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
  setRow(view, check.id, 'running', '');
  follow(view, check.id);

  try {
    // A little more than the check's own limit, which it watches itself.
    const outcome = await withTimeout(
      check.run(context),
      check.timeoutMs + 2000,
      check.title
    );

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
  }
}

/** The time of a run; `?budget=<seconds>` shortens it to try the skips. */
function budgetOf(record: RunRecord): number {
  const asked = Number(new URLSearchParams(location.search).get('budget'));

  return (
    (asked > 0 ? asked * 1000 : BUDGET_MS) +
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
      `${duration(record.spentMs)} of about ${duration(budget)}.`,
      `Screen kept on: ${keeper.status}.`,
      storageWorks
        ? ''
        : 'This browser does not keep results: a reload starts again.',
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
        summary: 'heavy test: tick it before the start to run it',
        ms: 0,
      };
    } else {
      await waitUntilVisible(view);

      const left = budget - record.spentMs;

      if (!check.always && check.estimateMs > left) {
        result = {
          id: check.id,
          status: 'skipped',
          summary: `time: needs about ${duration(check.estimateMs)}, ${duration(Math.max(0, left))} left`,
          ms: 0,
        };
      }
    }

    if (!result) {
      record.current = { id: check.id, startedAt: new Date().toISOString() };
      saveRecord(record);
      showBanner(check);
      result = await runOne(check, record, view);
      delete record.current;
      record.spentMs += result.ms;
    }

    record.results[check.id] = result;
    saveRecord(record);
    showResult(view, result);
    showBanner();
  }

  view.stage.replaceChildren();
  view.stageBox.hidden = true;
  releaseProbeGl();
  record.finishedAt = new Date().toISOString();
  saveRecord(record);
  await keeper.stop();
  document.body.dataset.debugCheck = 'done';
}

function reportFileName(record: RunRecord): string {
  const device = deviceTag({
    userAgent: String(
      record.results['device.browser']?.facts?.userAgent ?? navigator.userAgent
    ),
    userAgentData: { model: record.results['device.browser']?.facts?.model },
    touchPoints: navigator.maxTouchPoints ?? 0,
  } as unknown as Parameters<typeof deviceTag>[0]);

  return `cornerstone-device-check-${record.startedAt.slice(0, 10)}-${device}-${record.runId}.md`;
}

function showReport(record: RunRecord, view: View): string {
  const markdown = buildMarkdown(record);
  const results = Object.values(record.results);
  const total = counts(results);

  view.report.value = markdown;
  view.reportBox.hidden = false;
  view.reportNote.textContent = `${total.passed} passed, ${total.warning} warnings, ${total.failed} failed, ${total.skipped} skipped${total.limit ? `, ${total.limit} at a device limit` : ''}. ${markdown.length.toLocaleString()} characters${markdown.length > GITHUB_LIMIT ? ': too long for one GitHub issue, so attach the file instead' : ''}.`;
  view.zipButton.hidden = !CHECKS.some(
    (check) =>
      check.id.startsWith('cs.scenario.') &&
      record.results[check.id] &&
      record.results[check.id].status !== 'skipped'
  );
  (window as unknown as { cs3dDebug?: unknown }).cs3dDebug = {
    record,
    markdown,
  };

  return markdown;
}

export async function runDebugPage(): Promise<void> {
  setTitleAndDescription(
    'Cornerstone3D device check',
    'In about four minutes, without asking anything, this page checks what the browser and its GPU can do for Cornerstone3D (WebGL, texture formats really drawn and read back, driver faults, draws against a CPU reference, decoding, speed and memory) and ends with a Markdown report for a GitHub issue.'
  );

  const params = new URLSearchParams(location.search);
  const cpu = params.get('cpu') === '1';
  // A phone leaves out the checks that are not for phones (TMTV).
  const phone = isPhone();
  let record = loadRecord();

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
    textContent:
      'Start: leave this page open for about 4 minutes. On a phone, keep the screen on and unlocked.',
  });
  const again = element('button', {
    id: 'dbg-again',
    className: 'dbg-secondary',
    textContent: 'Start again',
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
    textContent: 'Tap to keep the screen on and continue',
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
  const copy = element('button', { id: 'dbg-copy', textContent: 'Copy' });
  const download = element('button', {
    id: 'dbg-download',
    className: 'dbg-secondary',
    textContent: 'Download .md',
  });
  const share = element('button', {
    id: 'dbg-share',
    className: 'dbg-secondary',
    textContent: 'Share',
    hidden: typeof navigator.share !== 'function',
  });
  const zipButton = element('button', {
    id: 'dbg-zip',
    className: 'dbg-secondary',
    textContent: 'Pictures of the rendering check (zip)',
    hidden: true,
  });
  const reportNote = element('p', {
    className: 'dbg-small',
    id: 'dbg-report-note',
  });
  const actionNote = element('p', {
    className: 'dbg-small',
    id: 'dbg-action-note',
  });
  const reportBox = element(
    'section',
    { className: 'dbg-box', id: 'dbg-report', hidden: true },
    element('h2', { textContent: 'Report' }),
    element('p', {
      className: 'dbg-small',
      textContent:
        'Paste it into a GitHub issue, or attach the file. It names your browser and GPU, which can tell devices apart; it holds nothing else about you.',
    }),
    element(
      'div',
      { className: 'dbg-buttons' },
      copy,
      download,
      share,
      zipButton,
      again
    ),
    actionNote,
    reportNote,
    report
  );
  const view: View = {
    rows,
    now,
    stage,
    stageBox,
    report,
    reportBox,
    reportNote,
    zipButton,
  };
  const intro = element(
    'section',
    { className: 'dbg-box' },
    element('p', {
      textContent:
        'What it collects: the browser and system (and the phone model, where the browser names it), the GPU and its limits, the screen, CPU cores, memory class, connection type and storage quota, and the results and times of the checks. No IP address, no location, nothing personal. Nothing leaves this page until you copy, download or share the report.',
    }),
    element('p', {
      textContent:
        'What it downloads: about 5 MB of the image loader\u2019s test images from GitHub (raw.githubusercontent.com), and a whole-body PET/CT of about 53 MB from the examples\u2019 server (d14fa38qiwhyfd.cloudfront.net) for the rendering check, which its scenes load again: up to about 160 MB where the browser does not keep it in its cache. The heavy test adds about 200 MB.',
    }),
    element(
      'label',
      { className: 'dbg-option' },
      heavy,
      ' Also run the heavy test: a full-body CT of 1,232 slices (about 200 MB download, about 650 MB in memory). It adds about 10 seconds on a desktop, and up to about 2 minutes on a phone on a slow connection.'
    ),
    start
  );

  document
    .getElementById('content')
    .append(
      element(
        'div',
        { className: 'dbg-page' },
        intro,
        resumeNote,
        banner,
        list,
        stageBox,
        reportBox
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
      clearRun(
        record.runId,
        CHECKS.filter((check) => check.id.startsWith('cs.scenario.')).map(
          (check) => check.id.replace('cs.scenario.', '')
        )
      );
      void clearPictures(record.runId);
    }

    clearRecord();
    record = undefined;
  };

  /** Starts or goes on with the run; `inTap` when a tap called it. */
  const begin = async (fresh: boolean, inTap: boolean) => {
    if (fresh || !record) {
      forget();
      record = newRecord({ heavy: heavy.checked, phone });
      resumeNote.hidden = true;
    }

    setScenarioRunId(record.runId);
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
    await runChecks(record, view, keeper);
    showReport(record, view);
    heavy.disabled = false;
    banner.textContent = `Done in ${duration(record.spentMs)} of checks. The report is below.`;
    reportBox.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  start.onclick = () => void begin(true, true);
  again.onclick = () => {
    forget();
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
      // The clipboard needs a secure page and a gesture: select instead.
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
        : 'Selected: copy it with the keyboard or the menu.';
    }
  };
  download.onclick = () => {
    if (!record) {
      return;
    }

    const name = reportFileName(record);
    const url = saveFile(
      new Blob([report.value], { type: 'text/markdown' }),
      name
    );

    actionNote.replaceChildren(
      'Saved ',
      element('a', { href: url, download: name, textContent: name }),
      '. If it is not in your downloads, click its name.'
    );
  };
  share.onclick = async () => {
    if (!record) {
      return;
    }

    const name = reportFileName(record);
    const file = new File([report.value], name, { type: 'text/markdown' });

    try {
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({
          files: [file],
          title: 'Cornerstone3D device check',
        });
      } else {
        await navigator.share({
          title: 'Cornerstone3D device check',
          text: report.value,
        });
      }

      actionNote.textContent = 'Shared.';
    } catch (error) {
      actionNote.textContent = `Not shared: ${errorText(error)}`;
    }
  };
  zipButton.onclick = async () => {
    if (!record) {
      return;
    }

    zipButton.disabled = true;
    actionNote.textContent = 'Making the zip...';

    try {
      const picked = checksOf(record.options)
        .filter(
          (check) =>
            check.id.startsWith('cs.scenario.') &&
            record.results[check.id]?.status !== 'skipped'
        )
        .map((check) => check.id.replace('cs.scenario.', ''));
      const zip = await reportZip(
        buildReport({
          runId: record.runId,
          createdAt: record.startedAt,
          options: { cpu, auto: true },
          picked,
          device: await collectDeviceInfo(),
        })
      );
      const url = saveFile(zip.blob, zip.name);

      actionNote.replaceChildren(
        'Saved ',
        element('a', { href: url, download: zip.name, textContent: zip.name }),
        ` (${(zip.blob.size / 1e6).toFixed(1)} MB, ${zip.pictures} pictures).`
      );
    } catch (error) {
      actionNote.textContent = `The zip could not be made: ${errorText(error)}`;
    } finally {
      zipButton.disabled = false;
    }
  };

  render(record);
  document.body.dataset.debugCheck = 'idle';

  if (record && !record.finishedAt) {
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
            summary: 'the page reloaded while this check ran',
            ms,
            warnings: [
              `The page reloaded while "${stopped?.title ?? current.id}" ran: the browser may have stopped the tab, for example when it ran out of memory.`,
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
      ? 'The page reloaded during the run.'
      : stopped.deviceLimitOnStop
        ? `The page reloaded while "${stopped.title}" was running: the browser most likely stopped the tab at its memory limit. The report shows it under device limits.`
        : `The page reloaded while "${stopped.title}" was running, so that check counts as failed.`;

    if (params.get('auto') === '1') {
      // Nobody to tap: go on, though Safari then lets the screen go off.
      resumeNote.textContent += ' The run goes on with the next check.';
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
    heavy.checked = record.options.heavy;
    showReport(record, view);
    intro.hidden = true;
    banner.textContent = `The report of the run of ${new Date(record.startedAt).toLocaleString()}.`;
    document.body.dataset.debugCheck = 'done';
    return;
  }

  if (params.get('auto') === '1') {
    heavy.checked = params.get('heavy') !== '0';
    await begin(true, false);
  }
}
