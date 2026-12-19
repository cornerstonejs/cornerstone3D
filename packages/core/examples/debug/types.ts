/**
 * The records of the debug page. A run is stored as JSON after every check,
 * so a reload of the tab loses at most the check that was running.
 */

/**
 * How a check ended. A check that waits or runs has no result yet. `limit`:
 * the browser stopped the tab during a check that holds a large series, a
 * limit of the device rather than a failure.
 */
export type CheckStatus = 'passed' | 'warning' | 'failed' | 'skipped' | 'limit';

/** What the live list shows for a check. */
export type ListStatus = CheckStatus | 'waiting' | 'running';

/**
 * One line of a table in the report: a flag, whether it holds (true, false,
 * or nothing to judge), and its value. `warn` marks a line the page cannot
 * judge, for example where two ways of reading disagree.
 */
export type Row = {
  name: string;
  ok?: boolean;
  warn?: boolean;
  value?: string | number | boolean;
};

/** A table of the report. Long tables fold away in the Markdown. */
export type Table = {
  title: string;
  /** The column names; the default is flag, ✓/✗, value. */
  header?: string[];
  rows: Row[] | Array<Array<string | number>>;
  /** Shown folded in the Markdown, for long lists such as extensions. */
  fold?: boolean;
};

export type CheckResult = {
  id: string;
  status: CheckStatus;
  /** A few words for the live list. */
  summary: string;
  /** The time the check took. */
  ms: number;
  rows?: Row[];
  tables?: Table[];
  /** What a reader must see first: each goes to the report's summary. */
  warnings?: string[];
  /**
   * What exactly went wrong, a few short lines for the top of the report:
   * the step that failed, the values expected and read, the GL error, the
   * framebuffer status, a shader log or an error message.
   */
  evidence?: string[];
  notes?: string[];
  /** The tab was hidden during the check: its times do not count. */
  wasHidden?: boolean;
  /** Raw values that the report reads, such as the GPU name. */
  facts?: Record<string, unknown>;
};

/** What a check gets while it runs. */
export type CheckContext = {
  options: RunOptions;
  /** Results of earlier checks of this run, by id. */
  results: Record<string, CheckResult>;
  /** Shows a word of progress in the live list. */
  progress: (text: string) => void;
  /** The time left for this check before it is stopped, in ms. */
  timeLeft: () => number;
  /** The element where a check may show what it draws. */
  stage: HTMLElement;
};

/** What a check returns; the runner adds the id and the time. */
export type CheckOutcome = Omit<CheckResult, 'id' | 'ms'>;

export type Check = {
  id: string;
  group: string;
  title: string;
  /** About how long the check takes on a mid-range phone, in ms. */
  estimateMs: number;
  /** The check is stopped after this, in ms. */
  timeoutMs: number;
  /** Runs only when the heavy tests are ticked. */
  heavy?: boolean;
  /** Neither run nor listed on a phone. */
  notOnPhones?: boolean;
  /**
   * Holds a large series: a stop of the tab during it is reported as a limit
   * of the device, not as a failure.
   */
  deviceLimitOnStop?: boolean;
  /** Runs even when the time is up, as the last word of the report. */
  always?: boolean;
  run: (context: CheckContext) => Promise<CheckOutcome>;
};

export type RunOptions = {
  /** The heavy tests (the full-body CT of 1,232 slices) were ticked. */
  heavy: boolean;
  /** The device is a phone: the checks marked `notOnPhones` are left out. */
  phone: boolean;
};

export type RunRecord = {
  kind: 'cornerstone-debug-run';
  schema: 1;
  runId: string;
  startedAt: string;
  options: RunOptions;
  results: Record<string, CheckResult>;
  /** The check that runs now, written before it starts. */
  current?: { id: string; startedAt: string };
  /** The time spent in checks, for the time budget. */
  spentMs: number;
  /** Reloads of the page during the run. */
  reloads: number;
  /** The checks that stopped because the page reloaded. */
  interrupted: string[];
  /** The browser's answer to keeping the screen on, before any reload. */
  wakeLock?: string;
  /** Its answer after each reload, in order: a reload is a new page. */
  wakeLockAfterReloads?: string[];
  /** The errors, warnings and lost contexts the page saw, by check. */
  errors?: PageError[];
  finishedAt?: string;
  /** The run as sent to the Cornerstone team: one submission a run. */
  submission?: { id: string; sentAt: string; pictures: PictureSet };
};

/**
 * Which pictures a submission holds: every scene that ran, only those that
 * did not pass (all of them were too large to send), or none.
 */
export type PictureSet =
  | 'all'
  | 'not-passed'
  | 'none:too-large'
  | 'none:no-scenes'
  | 'none:zip-failed';

/**
 * An error the page saw during a check: a `console.error` or
 * `console.warn` call, an uncaught error or rejection, a WebGL context lost
 * without being asked, or one that could not be made. Repeats count up.
 */
export type PageError = {
  /** The check that ran, or `page` before the run. */
  check: string;
  kind: 'error' | 'warn' | 'uncaught' | 'rejection' | 'context';
  text: string;
  count: number;
};
