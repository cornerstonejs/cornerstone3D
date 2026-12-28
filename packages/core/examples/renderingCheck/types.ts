/**
 * The records of the rendering check. A report is JSON of these types; the
 * `schema` numbers let a later page read an older report. Schema 1 kept the
 * pictures in the report as JPEG data URLs; schema 2 names PNG files of the
 * report's zip.
 */

/** How a scenario ended, decided by the page. */
export type ScenarioStatus =
  | 'rendered'
  | 'partial'
  | 'failed'
  | 'stopped'
  | 'skipped';

/** The user's answer to "did you see the pictures". */
export type UserAnswer = {
  saw: 'yes' | 'no' | 'partly';
  comment: string;
  at: string;
};

/** Times of one scripted interaction, in ms. */
export type StepStats = {
  steps: number;
  medianMs: number;
  p95Ms: number;
  maxMs: number;
  totalMs: number;
  /** Steps after which no render came within the wait. */
  noRender: number;
};

/** How the picture of one pane compares with what it should show. */
export type PictureCheck = {
  /** The canvas, in device pixels and in CSS pixels. */
  width: number;
  height: number;
  cssWidth: number;
  cssHeight: number;
  /** Nearly every pixel has one colour. */
  blank: boolean;
  /** The grey levels barely vary: a flat grey or black picture. */
  flat: boolean;
  lumaStd: number;
  distinctLevels: number;
  /** The share of probe points inside the data of the pane. */
  coverage: number;
  /**
   * The Pearson correlation of the picture with the picture computed on the
   * CPU from the same voxels, over the probe points inside the data: 1 is
   * the same picture, 0 no relation. Undefined without a reference.
   */
  correlation?: number;
  /** The mean difference from that picture, in grey levels of 255. */
  meanError?: number;
  /** The overlap of the coloured pixels with the labelmap (Dice, 0 to 1). */
  labelmapDice?: number;
  /** The share of probe points outside the data that show the background. */
  backgroundMatch?: number;
  verdict: 'match' | 'weak' | 'mismatch' | 'blank' | 'flat' | 'noCanvas';
  /**
   * A small PNG of the pane as drawn, as a data URL. Only in the test tab,
   * or in a stored result where the browser refused IndexedDB.
   */
  thumbnail?: string;
  /** The picture computed on the CPU, likewise. */
  expected?: string;
  /** The PNG of the pane as drawn: its path in the report's zip. */
  drawnFile?: string;
  /** The PNG of the picture computed on the CPU: its path in the zip. */
  expectedFile?: string;
  ms: number;
};

/** One layer of `viewport.getRenderPlan()`. */
export type PlanLayer = {
  displaySetId: string;
  role: string;
  reslice: string;
  slab: number;
  draw: string;
  backend: string;
  reason?: string;
};

export type PaneResult = {
  id: string;
  label: string;
  /** From the start of the mount to the first render of the pane. */
  firstRenderMs?: number;
  renderPlan: PlanLayer[];
  /** The check after the data loaded. */
  check?: PictureCheck;
  /** The check of the oblique plane after the scripted reformat. */
  obliqueCheck?: PictureCheck;
  /**
   * What the viewport says of its own picture (`getFidelityState()`): a
   * reduced or lossy picture can still match the expected one, so this is
   * the record of it.
   */
  fidelity?: PaneFidelity;
  /** The same record at the end of the test, after the scripted steps. */
  fidelityAtEnd?: PaneFidelity;
  passed: boolean;
};

/** One place of a DICOM SEG, read back after the import and the drawing. */
export type SegPlaceResult = {
  label: string;
  /** The segment that the file gives at the place; 0 for none. */
  segment: number;
  world: number[];
  /** The segment in the labelmap that the import made, at the place. */
  imported?: number;
  /** The colour the pane drew at the place, RGB. */
  drawn?: number[];
  /** The pane drew a label there: the drawn colour is not a grey. */
  labelDrawn?: boolean;
  passed: boolean;
};

/** The places of a DICOM SEG on its CT slices, checked on the axial pane. */
export type SegPlacesCheck = {
  passed: boolean;
  /** Places where the import and the drawing agree with the file. */
  right: number;
  total: number;
  slices: Array<{
    through: string;
    z: number;
    /** How far the pane's plane was from the slice, in mm. */
    offMm?: number;
    places: SegPlaceResult[];
  }>;
  /** The import: frames, segments and time. */
  frames?: number;
  segments?: number;
  importMs?: number;
};

export type PaneFidelity = {
  shownState?: string;
  lossy?: boolean;
  cause?: string;
  magnitude?: number[];
  issues?: string[];
};

export type ScenarioResult = {
  schema: 2;
  runId: string;
  scenarioId: string;
  title: string;
  status: ScenarioStatus;
  /** One sentence when the scenario did not render. */
  reason?: string;
  /** When the test started; not in a device check's download. */
  startedAt?: string;
  durationMs: number;
  /** The tab went to the background: its timings are not comparable. */
  wasHidden: boolean;
  /** The address of the test; not in a device check's download. */
  url?: string;
  cornerstone?: Record<string, unknown>;
  timings: Record<string, number | undefined>;
  network?: {
    requests: number;
    transferredMB: number;
    bodyMB: number;
    fromCache: number;
  };
  interactions: {
    scroll?: StepStats;
    reformat?: StepStats;
    rotate?: StepStats;
    /** Frames longer than 50 ms while the scripted steps ran. */
    longFrames?: number;
  };
  memory: Record<string, unknown>;
  panes: PaneResult[];
  events: {
    contextLost: number;
    contextRestored: number;
    renderPathErrors: string[];
    imageLoadFailures: number;
    gpuMemoryFailures: number;
    planChanges: string[];
  };
  errors: string[];
  selfTest?: Record<string, unknown>;
  /** The places of a DICOM SEG, for a test that loads one. */
  segPlaces?: SegPlacesCheck;
  answer?: UserAnswer;
  /**
   * A scene of the device check, as its frame stores it in this browser: the
   * revision of what it stores, and the versions it tested. Not in a report.
   */
  deviceCheck?: { revision: number; cornerstone: string; checkVersion: number };
};
