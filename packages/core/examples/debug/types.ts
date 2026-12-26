/**
 * The records of the debug page. A run is stored as JSON after every check,
 * so a reload of the tab loses at most the check that was running. The
 * record stays in this browser; what leaves it is the report that
 * `report.ts` builds from it.
 */
import type {
  CatalogEntry,
  CheckStatus,
  ErrorCode,
  ErrorKind,
  FrameBand,
  PictureSet,
} from './shared/reportFormat';

export type { CheckStatus, PictureSet };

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
  /**
   * Saves the step the check starts now in the run this browser keeps, so a
   * reload during it names the step: fixed words of the check's own list
   * (`isStepOf` in the shared format). Never throws, never stops the check;
   * a save the full storage refuses lets the run go, as any save does.
   */
  step: (words: string) => void;
  /** The element where a check may show what it draws. */
  stage: HTMLElement;
};

/** What a check returns; the runner adds the id and the time. */
export type CheckOutcome = Omit<CheckResult, 'id' | 'ms'> & {
  /** Shown in the live list only: never saved, copied or sent. */
  pageNote?: string;
};

/** A check of the report's list, with how to run it. */
export type Check = CatalogEntry & {
  /** The check is stopped after this, in ms. */
  timeoutMs: number;
  run: (context: CheckContext) => Promise<CheckOutcome>;
};

export type RunOptions = {
  /** The heavy tests (the full-body CT of 1,232 slices) were ticked. */
  heavy: boolean;
  /** The device is a phone: the checks marked `notOnPhones` are left out. */
  phone: boolean;
  /** Cornerstone draws with the CPU (`?cpu=1`). */
  cpu?: boolean;
  /**
   * Only of a finished run kept by a page up to 6.0.0-beta.31, which could
   * shorten it with `?budget=<seconds>`: no run has a time limit any more.
   */
  budgetSeconds?: number;
};

export type RunRecord = {
  kind: 'cornerstone-debug-run';
  /**
   * 3: the tested versions and the day are kept, and each check's result
   * only as the report takes it (`runRecord.ts`).
   */
  schema: 3;
  runId: string;
  startedAt: string;
  /** The UTC day the run started, which its downloads give. */
  day: string;
  /** The version of Cornerstone3D that ran the checks. */
  cornerstone: string;
  /** The version of the rendering check's scenes that ran. */
  checkVersion: number;
  options: RunOptions;
  results: Record<string, CheckResult>;
  /**
   * The check that runs now, written before it starts, and the step of it
   * that runs, written before the step starts (`CheckContext.step`).
   */
  current?: { id: string; startedAt: string; step?: string };
  /** The time spent in checks, which the page and the report show. */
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
  /** Idle animation callbacks per second, before and after the checks. */
  frameRate?: { start?: FrameBand; end?: FrameBand };
  finishedAt?: string;
  /** The run as sent to the Cornerstone team: one submission a run. */
  submission?: { id: string; pictures: PictureSet };
  /**
   * Stored only, until Cornerstone's init has run: the page's verdicts of
   * the 3D formats init compares with its own probe, which a restored run
   * gives back to the 3D format check's result. Never in a report.
   */
  probeVerdicts?: Record<string, string>;
};

/**
 * An error the page saw during a check, as a fixed code: a `console.error`
 * or `console.warn` call, an uncaught error or rejection, a WebGL context
 * lost without being asked, or one that could not be made. Repeats count up.
 */
export type PageError = {
  /** The check that ran, or `page` before the run. */
  check: string;
  kind: ErrorKind;
  code: ErrorCode;
  count: number;
};
