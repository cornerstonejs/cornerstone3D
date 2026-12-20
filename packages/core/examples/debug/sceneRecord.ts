/**
 * The stored result of a scene of the rendering check, as the device check
 * reads it, and the mark its frame writes while it runs. Both come from this
 * browser's storage, where an older page, another run or another script may
 * have left other fields: the device check reads a result only of its own
 * revision and of the versions the run tests, and rebuilds each from the
 * properties it names, each of a known form, and uses nothing else. A text
 * is kept only in closed words: the scene's reason as the report takes it,
 * its errors as codes, the display sets, roles and issues the scene has.
 * Memory comes in whole megabytes, times in whole ms, and the scene's
 * address, start time, renderer string and the parts of its GPU ledger are
 * not kept.
 */
import type { ActiveScenario } from '../renderingCheck/protocol';
import { DEVICE_CHECK_SCENE_REVISION } from '../renderingCheck/protocol';
import { pictureFolder } from '../renderingCheck/pictures';
import { CHECK_VERSION, SERIES } from '../renderingCheck/scenarios';
import type { ScenarioSpec } from '../renderingCheck/scenarios';
import type {
  PaneFidelity,
  PaneResult,
  PictureCheck,
  PlanLayer,
  ScenarioResult,
  StepStats,
} from '../renderingCheck/types';
import {
  ERROR_CODES,
  ERROR_NAMES,
  SCENE_PREFIX,
  SCENE_STAGES,
  acceptsRow,
  isErrorWords,
  isVersionWords,
} from './shared/reportFormat';
import type { SceneCatalog } from './shared/reportFormat';

type Loose = Record<string, unknown>;

const isObject = (value: unknown): value is Loose =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A finite number within bounds, or undefined. */
function numberOf(value: unknown, min = 0, max = 1e12): number | undefined {
  return typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= min &&
    value <= max
    ? value
    : undefined;
}

const booleanOf = (value: unknown) =>
  typeof value === 'boolean' ? value : undefined;

/** A time or count that the frame rounds, whole and within bounds. */
function wholeOf(value: unknown, max = 3_600_000): number | undefined {
  return Number.isInteger(value) &&
    (value as number) >= 0 &&
    (value as number) <= max
    ? (value as number)
    : undefined;
}

/** A text that is one of these, or undefined. */
function oneOf<T extends string>(value: unknown, texts: readonly T[]) {
  return (texts as readonly unknown[]).includes(value)
    ? (value as T)
    : undefined;
}

/** An object with only the keys whose values are defined. */
function defined<T extends object>(value: T): T {
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== undefined)
  ) as T;
}

/** Bytes to whole megabytes, still in bytes. */
const wholeMegabytes = (value: unknown) => {
  const bytes = numberOf(value, 0, 1e15);

  return bytes === undefined ? undefined : Math.round(bytes / 1e6) * 1e6;
};

const STATUSES = [
  'rendered',
  'partial',
  'failed',
  'stopped',
  'skipped',
] as const;
const VERDICTS = [
  'match',
  'weak',
  'mismatch',
  'blank',
  'flat',
  'noCanvas',
] as const;
const RESLICES = ['none', 'gather', 'resample', 'texture3d'] as const;
const DRAWS = ['webgl', 'canvas'] as const;
const PLAN_REASONS = [
  'slab',
  'slabWork',
  'texture2d',
  'texture3d',
  'notSampled',
  'floatFilter',
  'textureSize',
  'textureReduced',
  'textureFailed',
  'slabTooLarge',
  'pinned',
  'noWebGL',
  'contextLost',
] as const;
const TIMINGS = [
  'initMs',
  'selfTestMs',
  'metadataMs',
  'mountMs',
  'firstRenderMs',
  'firstPictureMs',
  'loadedMs',
  'imagesLoaded',
  'labelmapMs',
  'dicomSegMs',
  'checkMs',
  'readyMs',
];
const MEMORY_MOMENTS = ['afterLoad', 'afterInteractions', 'atEnd'];
/** The flags and limits of Cornerstone's capabilities a download keeps. */
const CAPABILITIES = [
  'webgl',
  'maxTextureSize',
  'max3DTextureSize',
  'softwareRasterizer',
  'webglBlocked',
  'webglCanvasCopy',
  'norm16',
  'norm16Linear',
  'unorm16',
  'unorm16Linear',
  'float',
  'floatLinear',
  'halfFloat',
  'halfFloatLinear',
];
const STAGES: readonly string[] = SCENE_STAGES;
/** The display sets a scene draws: its series, and the labelmap of one. */
const DISPLAY_SET = new RegExp(
  `^renderingCheck:(?:${Object.keys(SERIES).join('|')}|labelmap-Labelmap-renderingCheck:labelmap-storage-\\d{1,3})$`
);
const ROLES = ['source', 'overlay'] as const;
/** The issues of a picture that Cornerstone names (`fidelityIssues.ts`). */
const ISSUES = ['unknownVOILUTFunction'] as const;
/** The flags of Cornerstone's capabilities, and its limits, by their type. */
const CAPABILITY_LIMITS = ['maxTextureSize', 'max3DTextureSize'];

const escape = (text: string) => text.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
const CODES = [...ERROR_CODES, ...ERROR_NAMES].map(escape).join('|');
/** A scene's own error, as a kind and a code (`runScenario`'s `errorEntry`). */
const ERROR_ENTRY = new RegExp(
  `^(?:console error|uncaught error|unhandled rejection): (?:${CODES})$`
);

/** A picture of a pane as the scene names it in the zip. */
function pictureFileOf(
  value: unknown,
  scenarioId: string,
  paneId: string,
  oblique: boolean,
  kind: 'drawn' | 'expected'
): string | undefined {
  const base = `${pictureFolder(scenarioId)}/${paneId}${oblique ? '-oblique' : ''}-${kind}`;

  return value === `${base}.png` || value === `${base}.jpg`
    ? (value as string)
    : undefined;
}

/** A picture kept in the result where IndexedDB was refused. */
const dataUrlOf = (value: unknown) =>
  typeof value === 'string' &&
  value.length <= 3_000_000 &&
  /^data:image\/(?:png|jpeg);base64,[A-Za-z\d+/]+={0,2}$/.test(value)
    ? value
    : undefined;

function pictureCheckOf(
  value: unknown,
  scenarioId: string,
  paneId: string,
  oblique: boolean
): PictureCheck | undefined {
  if (!isObject(value)) {
    return undefined;
  }

  const verdict = oneOf(value.verdict, VERDICTS);

  if (!verdict) {
    return undefined;
  }

  return defined({
    width: numberOf(value.width, 0, 100000) ?? 0,
    height: numberOf(value.height, 0, 100000) ?? 0,
    cssWidth: numberOf(value.cssWidth, 0, 100000) ?? 0,
    cssHeight: numberOf(value.cssHeight, 0, 100000) ?? 0,
    blank: booleanOf(value.blank) ?? false,
    flat: booleanOf(value.flat) ?? false,
    lumaStd: numberOf(value.lumaStd, 0, 1000) ?? 0,
    distinctLevels: numberOf(value.distinctLevels, 0, 100000) ?? 0,
    coverage: numberOf(value.coverage, 0, 1) ?? 0,
    correlation: numberOf(value.correlation, -1, 1),
    meanError: numberOf(value.meanError, 0, 1000),
    labelmapDice: numberOf(value.labelmapDice, 0, 1),
    backgroundMatch: numberOf(value.backgroundMatch, 0, 1),
    verdict,
    thumbnail: dataUrlOf(value.thumbnail),
    expected: dataUrlOf(value.expected),
    drawnFile: pictureFileOf(
      value.drawnFile,
      scenarioId,
      paneId,
      oblique,
      'drawn'
    ),
    expectedFile: pictureFileOf(
      value.expectedFile,
      scenarioId,
      paneId,
      oblique,
      'expected'
    ),
    ms: numberOf(value.ms, 0, 3_600_000) ?? 0,
  });
}

function planLayerOf(value: unknown): PlanLayer | undefined {
  if (!isObject(value)) {
    return undefined;
  }

  const reslice = oneOf(value.reslice, RESLICES);
  const draw = oneOf(value.draw, DRAWS);

  if (!reslice || !draw) {
    return undefined;
  }

  return defined({
    // The scene's own display sets: a series or a labelmap made of one.
    displaySetId:
      typeof value.displaySetId === 'string' &&
      value.displaySetId.length <= 120 &&
      DISPLAY_SET.test(value.displaySetId)
        ? value.displaySetId
        : 'unknown',
    role: oneOf(value.role, ROLES) ?? 'unknown',
    reslice,
    slab: numberOf(value.slab, 0, 100000) ?? 0,
    draw,
    backend: oneOf(value.backend, ['gpu', 'cpu'] as const) ?? 'gpu',
    reason: oneOf(value.reason, PLAN_REASONS),
  });
}

function fidelityOf(value: unknown): PaneFidelity | undefined {
  if (!isObject(value)) {
    return undefined;
  }

  return defined({
    shownState: oneOf(value.shownState, [
      'hidden',
      'done',
      'loading',
      'lod',
      'lossy',
    ] as const),
    lossy: booleanOf(value.lossy),
    cause: oneOf(value.cause, [
      'deviceTextureLimit',
      'memoryBudget',
      'performanceTarget',
      'incompleteLoad',
      'missingFrames',
      'lossyDecode',
      'displayIssue',
    ] as const),
    magnitude: Array.isArray(value.magnitude)
      ? value.magnitude.slice(0, 3).map((entry) => numberOf(entry, 0, 1e6) ?? 0)
      : undefined,
    issues: Array.isArray(value.issues)
      ? value.issues
          .slice(0, 10)
          .filter((code): code is string => !!oneOf(code, ISSUES))
      : undefined,
  });
}

function paneOf(
  value: unknown,
  scenarioId: string,
  spec: ScenarioSpec['panes'][number]
): PaneResult {
  const pane = isObject(value) ? value : {};

  return defined({
    id: spec.id,
    label: spec.label,
    firstRenderMs: wholeOf(pane.firstRenderMs),
    renderPlan: Array.isArray(pane.renderPlan)
      ? pane.renderPlan
          .slice(0, 8)
          .map(planLayerOf)
          .filter((layer): layer is PlanLayer => !!layer)
      : [],
    check: pictureCheckOf(pane.check, scenarioId, spec.id, false),
    obliqueCheck: pictureCheckOf(pane.obliqueCheck, scenarioId, spec.id, true),
    fidelity: fidelityOf(pane.fidelity),
    fidelityAtEnd: fidelityOf(pane.fidelityAtEnd),
    passed: booleanOf(pane.passed) ?? false,
  });
}

/** Step times as the frame rounds them, in whole ms; none of another form. */
function stepsOf(value: unknown): StepStats | undefined {
  if (!isObject(value)) {
    return undefined;
  }

  const steps = {
    steps: wholeOf(value.steps, 100000),
    medianMs: wholeOf(value.medianMs),
    p95Ms: wholeOf(value.p95Ms),
    maxMs: wholeOf(value.maxMs),
    totalMs: wholeOf(value.totalMs),
    noRender: wholeOf(value.noRender, 100000),
  };

  return Object.values(steps).every((entry) => entry !== undefined)
    ? (steps as StepStats)
    : undefined;
}

function memoryOf(value: unknown): Record<string, unknown> {
  const memory = isObject(value) ? value : {};
  const kept: Record<string, unknown> = {};

  for (const moment of MEMORY_MOMENTS) {
    const at = memory[moment];

    if (isObject(at)) {
      kept[moment] = defined({
        gpuLedgerBytes: wholeMegabytes(at.gpuLedgerBytes),
        cacheBytes: wholeMegabytes(at.cacheBytes),
        jsHeapUsedBytes: wholeMegabytes(at.jsHeapUsedBytes),
        jsHeapLimitBytes: wholeMegabytes(at.jsHeapLimitBytes),
      });
    }
  }

  const pageBytes = wholeMegabytes(memory.pageBytes);

  return pageBytes === undefined ? kept : { ...kept, pageBytes };
}

/** What a download keeps of Cornerstone's choices: no renderer, no ledger. */
function cornerstoneOf(value: unknown): Record<string, unknown> | undefined {
  if (!isObject(value)) {
    return undefined;
  }

  const capabilities = isObject(value.capabilities) ? value.capabilities : {};

  return defined({
    version: isVersionWords(value.version) ? value.version : undefined,
    renderBackend: oneOf(value.renderBackend, ['auto', 'gpu', 'cpu'] as const),
    effectiveRenderBackend: oneOf(value.effectiveRenderBackend, [
      'gpu',
      'cpu',
    ] as const),
    textureMode: oneOf(value.textureMode, ['auto', '2d', '3d'] as const),
    renderingEngineMode: oneOf(value.renderingEngineMode, [
      'tiled',
      'contextPool',
    ] as const),
    // Each flag a boolean, each limit a whole number of pixels.
    capabilities: Object.fromEntries(
      CAPABILITIES.map((key) => [key, capabilities[key]]).filter(
        ([key, entry]) =>
          CAPABILITY_LIMITS.includes(key as string)
            ? wholeOf(entry, 65536) !== undefined
            : typeof entry === 'boolean'
      )
    ),
  });
}

/** The entries of a list that a pattern takes, at most `max`. */
const textsOf = (value: unknown, pattern: RegExp, max: number) =>
  Array.isArray(value)
    ? value
        .slice(0, max)
        .filter(
          (entry): entry is string =>
            typeof entry === 'string' &&
            entry.length <= 300 &&
            pattern.test(entry)
        )
    : [];

/**
 * A scene's stored result rebuilt from the properties the device check
 * names, or undefined when it is not one of this run's scene: of another
 * run, another scene, of no known status, or not stored by a frame of the
 * device check of this revision (`deviceCheck`) for the versions the run
 * tests: `cornerstone`, and the scenes' own. The rebuilt result is of the
 * rendering check's own form, which its comparison reads.
 */
export function sceneRecordOf(
  value: unknown,
  runId: string,
  spec: ScenarioSpec,
  scenes: SceneCatalog,
  cornerstone: string
): ScenarioResult | undefined {
  if (
    !isObject(value) ||
    value.schema !== 2 ||
    value.runId !== runId ||
    value.scenarioId !== spec.id ||
    !isObject(value.deviceCheck) ||
    value.deviceCheck.revision !== DEVICE_CHECK_SCENE_REVISION ||
    value.deviceCheck.cornerstone !== cornerstone ||
    value.deviceCheck.checkVersion !== CHECK_VERSION ||
    (isObject(value.cornerstone) &&
      value.cornerstone.version !== undefined &&
      value.cornerstone.version !== cornerstone)
  ) {
    return undefined;
  }

  const status = oneOf(value.status, STATUSES);

  if (!status) {
    return undefined;
  }

  const panes = Array.isArray(value.panes) ? value.panes : [];
  const paneIds = spec.panes.map((pane) => escape(pane.id)).join('|');
  const events = isObject(value.events) ? value.events : {};
  const timings = isObject(value.timings) ? value.timings : {};
  const interactions = isObject(value.interactions) ? value.interactions : {};
  const network = isObject(value.network) ? value.network : undefined;
  const reason =
    typeof value.reason === 'string' &&
    acceptsRow(`${SCENE_PREFIX}${spec.id}`, 'Why', value.reason, scenes)
      ? value.reason
      : undefined;

  return defined({
    schema: 2 as const,
    runId,
    scenarioId: spec.id,
    title: spec.title,
    status,
    reason,
    durationMs: wholeOf(value.durationMs) ?? 0,
    wasHidden: booleanOf(value.wasHidden) ?? false,
    cornerstone: cornerstoneOf(value.cornerstone),
    timings: Object.fromEntries(
      TIMINGS.map((key) => [key, wholeOf(timings[key])]).filter(
        ([, entry]) => entry !== undefined
      )
    ),
    network: network && {
      requests: numberOf(network.requests, 0, 1e7) ?? 0,
      transferredMB: numberOf(network.transferredMB, 0, 1e6) ?? 0,
      bodyMB: numberOf(network.bodyMB, 0, 1e6) ?? 0,
      fromCache: numberOf(network.fromCache, 0, 1e7) ?? 0,
    },
    interactions: defined({
      scroll: stepsOf(interactions.scroll),
      reformat: stepsOf(interactions.reformat),
      rotate: stepsOf(interactions.rotate),
      longFrames: numberOf(interactions.longFrames, 0, 1e6),
    }),
    memory: memoryOf(value.memory),
    // The panes of the scene's spec, by id: no other pane is kept.
    panes: spec.panes
      .map((pane) =>
        panes.find((entry) => isObject(entry) && entry.id === pane.id)
      )
      .map((entry, index) =>
        entry === undefined
          ? undefined
          : paneOf(entry, spec.id, spec.panes[index])
      )
      .filter((pane): pane is PaneResult => !!pane),
    events: {
      contextLost: numberOf(events.contextLost, 0, 1e6) ?? 0,
      contextRestored: numberOf(events.contextRestored, 0, 1e6) ?? 0,
      // A pane of the scene and what it said of the error, in closed words.
      renderPathErrors: textsOf(
        events.renderPathErrors,
        new RegExp(`^(?:${paneIds}): .{1,160}$`),
        10
      ).filter((entry) => isErrorWords(entry.slice(entry.indexOf(': ') + 2))),
      imageLoadFailures: numberOf(events.imageLoadFailures, 0, 1e6) ?? 0,
      gpuMemoryFailures: numberOf(events.gpuMemoryFailures, 0, 1e6) ?? 0,
      planChanges: textsOf(
        events.planChanges,
        new RegExp(
          `^(?:${paneIds}): (?:${RESLICES.join('|')})/(?:${DRAWS.join('|')}) -> (?:${RESLICES.join('|')})/(?:${DRAWS.join('|')})(?: \\((?:${PLAN_REASONS.join('|')})\\))?$`
        ),
        40
      ),
    },
    errors: textsOf(value.errors, ERROR_ENTRY, 30),
  }) as ScenarioResult;
}

/**
 * The mark a scene's frame writes while it runs, as the device check reads
 * it after a reload: its stage, the count of images loaded and its memory,
 * or undefined for a mark of another run or scene, or of another form.
 */
export function sceneMarkOf(
  value: unknown,
  runId: string,
  scenarioId: string
): ActiveScenario | undefined {
  if (
    !isObject(value) ||
    value.runId !== runId ||
    value.scenarioId !== scenarioId ||
    typeof value.stage !== 'string'
  ) {
    return undefined;
  }

  const [attempt, ...rest] = value.stage.split(':');
  const stage = rest.join(':');
  const startedAt = numberOf(value.startedAt, 0, 1e15);
  const heartbeatAt = numberOf(value.heartbeatAt, 0, 1e15);

  if (
    !/^\d{1,20}$/.test(attempt) ||
    !STAGES.includes(stage) ||
    startedAt === undefined ||
    heartbeatAt === undefined
  ) {
    return undefined;
  }

  return defined({
    runId,
    scenarioId,
    startedAt,
    heartbeatAt,
    visible: booleanOf(value.visible) ?? false,
    stage: `${attempt}:${stage}`,
    detail:
      typeof value.detail === 'string' &&
      /^\d{1,6} of \d{1,6} images$/.test(value.detail)
        ? value.detail
        : undefined,
    cacheBytes: numberOf(value.cacheBytes, 0, 1e15),
    gpuLedgerBytes: numberOf(value.gpuLedgerBytes, 0, 1e15),
  });
}
