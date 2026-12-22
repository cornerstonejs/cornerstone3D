import type { PlanarViewport, Types } from '@cornerstonejs/core';
import {
  RenderingEngine,
  Enums,
  volumeLoader,
  cache,
  displaySetRegistry,
  eventTarget,
  getRenderingCapabilities,
  getEffectiveRenderBackend,
  getConfiguration,
  getGpuMemoryTotal,
  getGpuMemoryByKind,
  getGpuMemoryStatus,
  getActiveGpuSettings,
  getWebWorkerManager,
  utilities,
  version,
} from '@cornerstonejs/core';
import { segmentation, Enums as toolsEnums } from '@cornerstonejs/tools';
import {
  initDemo,
  createImageIdsAndCacheMetaData,
  setTitleAndDescription,
} from '../../../../utils/demo/helpers';
import {
  ctPresentation,
  petPresentation,
  petColorMapPresentation,
} from '../../../../utils/demo/helpers/volumePresentationRecipes';
import {
  SCENE_STAGES,
  errorCode,
  errorSource,
  errorTextOf,
  errorWords,
  stackFrames,
  uncaughtMessage,
} from '../debug/shared/reportFormat';
import type { ErrorKind } from '../debug/shared/reportFormat';
import type { PaneReference, ReferenceLayer } from './pictureCheck';
import { checkPicture } from './pictureCheck';
import { deletePictures, storePictures } from './pictures';
import { checkSegPlaces, loadDicomSeg } from './segCheck';
import {
  DEVICE_CHECK_SCENE_REVISION,
  emptyResult,
  getMark,
  isFresh,
  isOpening,
  isResultOf,
  isUnsaved,
  isoTime,
  loadResult,
  loadRun,
  markOpening,
  markUnsaved,
  opensNow,
  post,
  removeMark,
  saveAnswer,
  saveResult,
  setActive,
  startedSince,
  takeTurn,
} from './protocol';
import type { ActiveScenario } from './protocol';
import type { PaneSpec, ScenarioSpec, SeriesKey } from './scenarios';
import { CHECK_VERSION, SERIES, WADO_RS_ROOT } from './scenarios';
import type {
  PaneResult,
  PictureCheck,
  ScenarioResult,
  StepStats,
  UserAnswer,
} from './types';
import { attemptTime, listUrl, newAttempt, scenarioUrl } from './urls';

const { ViewportType, OrientationAxis, BlendModes } = Enums;

export type RunParams = {
  runId: string;
  attempt: string;
  /** The scenarios still to run after this one. */
  queue: string[];
  auto: boolean;
  cpu: boolean;
  /** 3D textures asked (`?textureMode=3d`), which `initDemo` applies. */
  texture3d: boolean;
  /** Go back to the check page in this tab at the end of the queue. */
  returnToList: boolean;
  /**
   * A scene of the device check, in a frame of its page: the result keeps
   * only what the device check reads (`lessToStore`).
   */
  forDeviceCheck?: boolean;
};

/** The scenes of this page run for the device check (`RunParams`). */
let forDeviceCheck = false;

/** The rendering engine of the scene, which `releaseScene` destroys. */
let sceneEngine: RenderingEngine | undefined;

/** The flags and limits of Cornerstone's capabilities the device check reads. */
const CAPABILITY_KEYS = [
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

/** Bytes to whole megabytes, still in bytes. */
const toWholeMegabytes = (bytes: unknown) =>
  typeof bytes === 'number' && Number.isFinite(bytes)
    ? Math.round(bytes / 1e6) * 1e6
    : undefined;

/**
 * What a scene of the device check stores in this browser: no address of the
 * scene or start time, Cornerstone's choices without the renderer's name or
 * the GPU's settings, and memory in whole megabytes without the ledger's
 * parts; with the revision of this form and the versions it tested. The
 * check page keeps its own results whole.
 */
function lessToStore(result: ScenarioResult): ScenarioResult {
  if (!forDeviceCheck) {
    return result;
  }

  const {
    url: _url,
    startedAt: _startedAt,
    cornerstone,
    memory,
    ...rest
  } = result;
  const capabilities = (cornerstone?.capabilities ?? {}) as Record<
    string,
    unknown
  >;
  const moments = Object.fromEntries(
    Object.entries(memory ?? {}).map(([moment, value]) => {
      if (value && typeof value === 'object') {
        const at = value as Record<string, unknown>;

        return [
          moment,
          {
            gpuLedgerBytes: toWholeMegabytes(at.gpuLedgerBytes),
            cacheBytes: toWholeMegabytes(at.cacheBytes),
            jsHeapUsedBytes: toWholeMegabytes(at.jsHeapUsedBytes),
            jsHeapLimitBytes: toWholeMegabytes(at.jsHeapLimitBytes),
          },
        ];
      }

      return [moment, toWholeMegabytes(value)];
    })
  );

  return {
    ...rest,
    deviceCheck: {
      revision: DEVICE_CHECK_SCENE_REVISION,
      cornerstone: version,
      checkVersion: CHECK_VERSION,
    },
    cornerstone: cornerstone && {
      version: cornerstone.version,
      renderBackend: cornerstone.renderBackend,
      effectiveRenderBackend: cornerstone.effectiveRenderBackend,
      textureMode: cornerstone.textureMode,
      renderingEngineMode: cornerstone.renderingEngineMode,
      capabilities: Object.fromEntries(
        CAPABILITY_KEYS.filter((key) => key in capabilities).map((key) => [
          key,
          capabilities[key],
        ])
      ),
    },
    memory: moments,
  };
}

type LivePane = {
  spec: PaneSpec;
  viewport: PlanarViewport;
  firstRenderAt?: number;
  firstPictureAt?: number;
};

const volumeIdOf = (series: SeriesKey) =>
  `cornerstoneStreamingImageVolume:renderingCheck_${series}`;
const displaySetIdOf = (series: SeriesKey) => `renderingCheck:${series}`;
const SEGMENTATION_ID = 'renderingCheck:labelmap';
/** The volume over the labelmap images that a DICOM SEG import makes. */
const DICOM_SEG_VOLUME_ID = 'renderingCheck:dicomSegLabelmap';
const SCROLL_STEPS = 30;
const REFORMAT_STEPS = 12;
const REFORMAT_DEGREES = 5;
const ROTATE_STEPS = 12;
const ROTATE_DEGREES = 15;
/** How long a scripted step waits for the render it caused. */
const RENDER_WAIT_MS = 4000;
/** How long the page waits for every pane to show a picture. */
const FIRST_PICTURE_LIMIT_MS = 90000;

const nextFrame = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));
const round = (value: number | undefined) =>
  value === undefined ? undefined : Math.round(value);

/** Resolves true at the next render of the element, false after the wait. */
function waitForRender(element: HTMLDivElement, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (rendered: boolean) => {
      clearTimeout(timer);
      element.removeEventListener(Enums.Events.IMAGE_RENDERED, onRender);
      resolve(rendered);
    };
    const onRender = () => done(true);
    const timer = setTimeout(() => done(false), ms);
    element.addEventListener(Enums.Events.IMAGE_RENDERED, onRender);
  });
}

async function waitUntil(
  predicate: () => boolean,
  ms: number,
  interval = 150
): Promise<boolean> {
  const end = performance.now() + ms;

  while (performance.now() < end) {
    if (predicate()) {
      return true;
    }

    await sleep(interval);
  }

  return predicate();
}

function stepStats(times: number[], noRender: number): StepStats {
  const sorted = [...times].sort((a, b) => a - b);
  const at = (share: number) =>
    sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))];

  return {
    steps: times.length,
    medianMs: round(at(0.5)),
    p95Ms: round(at(0.95)),
    maxMs: round(sorted[sorted.length - 1]),
    totalMs: round(times.reduce((sum, time) => sum + time, 0)),
    noRender,
  };
}

const ERROR_WORDS: Partial<Record<ErrorKind, string>> = {
  error: 'console error',
  uncaught: 'uncaught error',
  rejection: 'unhandled rejection',
};

/**
 * An error of the test as a fixed code, such as `uncaught error: WebGL
 * error`, or undefined for an error that is not the page's own (a browser
 * extension's, another site's, or one that names no script) or of no known
 * kind. `where` holds its stack or file, or `checked` when the caller has
 * found it the page's own. Its text and stack are read for the code and
 * never kept: they can name files, addresses and identifiers.
 */
function errorEntry(
  kind: ErrorKind,
  values: unknown[],
  name: unknown,
  where: unknown[] | 'checked'
): string | undefined {
  if (where !== 'checked' && errorSource(location.origin, where) !== 'page') {
    return undefined;
  }

  const code = errorCode(
    kind,
    errorTextOf(values),
    '',
    typeof name === 'string' ? name : undefined
  );

  return code && `${ERROR_WORDS[kind] ?? kind}: ${code}`;
}

/**
 * The entry of an error event or a caught error, or undefined when reading
 * its fields throws: such an error is not read.
 */
function entryOf(read: () => string | undefined): string | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

/** Rotates a vector about a unit axis (Rodrigues), the angle in degrees. */
function rotate(
  vector: Types.Point3,
  axis: Types.Point3,
  degrees: number
): Types.Point3 {
  const angle = (degrees * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const [x, y, z] = vector;
  const [u, v, w] = axis;
  const dot = u * x + v * y + w * z;
  const cross = [v * z - w * y, w * x - u * z, u * y - v * x];

  return [0, 1, 2].map(
    (i) => vector[i] * cos + cross[i] * sin + axis[i] * dot * (1 - cos)
  ) as Types.Point3;
}

/** A copy of a value that JSON can hold (no functions, no cycles). */
function plain<T>(value: T): T {
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return undefined;
  }
}

/** The look of a layer as the page sets it, and as the reference reads it. */
function appearanceOf(
  look: PaneSpec['layers'][number]['look'],
  mipSlab?: number
) {
  if (look === 'ct') {
    return ctPresentation();
  }

  if (look === 'pet') {
    return mipSlab
      ? {
          ...petPresentation(),
          blendMode: BlendModes.MAXIMUM_INTENSITY_BLEND,
          slabThickness: mipSlab,
        }
      : petPresentation();
  }

  return petColorMapPresentation();
}

function referenceLayer(
  series: SeriesKey,
  look: PaneSpec['layers'][number]['look']
): ReferenceLayer {
  const volume = cache.getVolume(volumeIdOf(series));
  const appearance = appearanceOf(look) as {
    voiRange: { lower: number; upper: number };
    invert?: boolean;
    colormap?: {
      name: string;
      opacityMapping: Array<{ value: number; opacity: number }>;
    };
  };

  return {
    volume,
    voiRange: appearance.voiRange,
    invert: appearance.invert,
    colormap: appearance.colormap && {
      name: appearance.colormap.name,
      opacity: appearance.colormap.opacityMapping,
    },
  };
}

/**
 * Every n-th image of a series in the order of position along its normal,
 * so the slices stay evenly spaced whatever the instance numbers say.
 */
function everyNthByPosition(imageIds: string[], step: number): string[] {
  const { sortedImageIds } = utilities.sortImageIdsAndGetSpacing(imageIds);

  return sortedImageIds.filter((_, index) => index % step === 0);
}

/** The diagonal of a volume in mm: a slab that thick covers all of it. */
function diagonalOf(series: SeriesKey): number {
  const volume = cache.getVolume(volumeIdOf(series));
  const [x, y, z] = volume.dimensions.map(
    (size, axis) => size * volume.spacing[axis]
  );

  return Math.hypot(x, y, z);
}

/** Builds the page of a scenario: a status bar and the grid of panes. */
function buildLayout(spec: ScenarioSpec) {
  const content = document.getElementById('content');
  const status = document.createElement('div');
  const grid = document.createElement('div');
  const panel = document.createElement('div');
  const elements = new Map<string, HTMLDivElement>();

  status.className = 'rc-status';
  status.id = 'rc-status';
  grid.className = 'rc-grid';
  grid.style.setProperty('--rc-columns', String(spec.columns));
  grid.style.setProperty('--rc-rows', String(spec.rows));
  panel.className = 'rc-panel';
  panel.id = 'rc-panel';

  spec.panes.forEach((pane) => {
    const cell = document.createElement('div');
    const label = document.createElement('div');
    const element = document.createElement('div');

    cell.className = 'rc-pane';
    // The colour of the viewport's own background, so no edge shows.
    cell.style.background = pane.layers.every((layer) => layer.look === 'pet')
      ? '#fff'
      : '#000';
    cell.style.gridRow = `${pane.row} / span ${pane.rowSpan ?? 1}`;
    cell.style.gridColumn = String(pane.column);
    label.className = 'rc-pane-label';
    label.textContent = pane.label;
    // Inline, because a planar viewport sets `position: relative` on an
    // element that has no inline position, over any CSS class.
    element.style.position = 'absolute';
    element.style.inset = '0';
    element.oncontextmenu = (event) => event.preventDefault();
    cell.append(element, label);
    grid.appendChild(cell);
    elements.set(pane.id, element);
  });

  content.append(status, grid, panel);

  return { status, grid, panel, elements };
}

/**
 * The stage of this very attempt of a scenario that the browser stopped, by
 * the mark it left; undefined for no mark of it. The mark comes from this
 * browser's storage: it is read only when it is of this run, scenario and
 * attempt and names a stage the page marks.
 */
function stoppedStage(
  mark: unknown,
  runId: string,
  scenarioId: string,
  attempt: string
): string | undefined {
  const {
    runId: run,
    scenarioId: scenario,
    stage,
  } = (typeof mark === 'object' && mark !== null ? mark : {}) as {
    runId?: unknown;
    scenarioId?: unknown;
    stage?: unknown;
  };

  if (
    run !== runId ||
    scenario !== scenarioId ||
    typeof stage !== 'string' ||
    !stage.startsWith(`${attempt}:`)
  ) {
    return undefined;
  }

  const name = stage.slice(attempt.length + 1);

  return (SCENE_STAGES as readonly string[]).includes(name) ? name : undefined;
}

/**
 * Runs one scenario in this tab, stores its result and goes on to the next
 * scenario of the queue.
 */
export async function runScenarioPage(
  spec: ScenarioSpec,
  params: RunParams
): Promise<void> {
  const { runId, attempt } = params;

  forDeviceCheck = !!params.forDeviceCheck;

  setTitleAndDescription(`Rendering check: ${spec.title}`, spec.proves);

  // The scenarios of a run take turns, in any tab: one attempt of the run is
  // live at a time, from its start until its tab leaves it (an answer, the
  // next test, or the end). A scene of the device check runs in its page's
  // turn.
  let waiting: HTMLElement | undefined;
  const say = (text: string) => {
    waiting?.remove();
    waiting = Object.assign(document.createElement('p'), {
      className: 'rc-status',
      textContent: text,
    });
    document.getElementById('content')?.append(waiting);
  };
  const turn = params.forDeviceCheck
    ? () => {}
    : await takeTurn(runId, () =>
        say(
          'Waiting: another test of this run is running in another tab of this browser.'
        )
      );
  const endTurn = turn ?? (() => {});
  // A test of a check page's run, which the list opened.
  const listRun = !params.forDeviceCheck && /^[\da-f]{12}$/.test(runId);
  // This attempt's own mark: the list's, written when it opened the test,
  // or the test's own, of a start of before.
  let own = getMark(runId, attempt);
  // This tab took the attempt up before: the tab was reloaded, or the
  // browser restored or copied it.
  const mine = tabAttempt() === attempt;

  // Without locks, a copy of this tab (the same address) is told from a
  // reload by the mark: a live test still writes it every second. The mark
  // is taken for this tab's own, which the browser reloaded, only once it
  // is no longer fresh with no write meanwhile: until then every list takes
  // its test for live too, and a test whose timers the browser slowed or
  // paused a moment writes it again.
  if (
    !turn &&
    !params.forDeviceCheck &&
    own &&
    !isOpening(own) &&
    isFresh(own)
  ) {
    const heartbeat = own.heartbeatAt;

    say(
      'Checking whether this test still runs in another tab of this browser...'
    );

    while (own?.heartbeatAt === heartbeat && isFresh(own)) {
      await sleep(500);
      own = getMark(runId, attempt);
    }

    if (own?.heartbeatAt !== heartbeat) {
      say('This test is running in another tab of this browser.');
      return;
    }
  }

  // It runs only while that run is the page's current one, read after the
  // last wait: one that was started again stores nothing more.
  if (listRun && loadRun()?.runId !== runId) {
    say(
      'This test’s run was started again on the check page, so it does not run. Close this tab, or run it from the check page.'
    );
    endTurn();
    return;
  }

  waiting?.remove();

  // A test of the list runs once, when the list opened it: one this tab
  // never took up runs or ran in another tab, or is of an address opened
  // again later.
  if (
    listRun &&
    !(own && opensNow(own)) &&
    (!mine || (own && isOpening(own)))
  ) {
    say(
      own && !isOpening(own)
        ? 'This test runs, or ran, in another tab of this browser, so it does not run here. Run it from the check page.'
        : 'The check page did not open this test just now, so it does not run. Reload the check page, and run it from there.'
    );
    endTurn();
    return;
  }

  const stoppedAt = stoppedStage(own, runId, spec.id, attempt);

  // This tab's attempt of the list got to its end before the tab loaded
  // again: it does not run again, and the tab goes on with its queue. Its
  // mark says when the browser refused its result, and so does the end.
  if (listRun && mine && !stoppedAt) {
    await leaveTest(params, spec, true, endTurn, !(own && isUnsaved(own)));
    return;
  }

  // The mark of this very attempt is still there: the browser reloaded the
  // tab while the test ran, which is what a tab that stopped looks like. It
  // is stored only when no result of this attempt, or of a later one of the
  // scene, is stored.
  if (stoppedAt) {
    const stopped = emptyResult(runId, spec.id, spec.title, location.href);
    const at = (own as ActiveScenario).startedAt;
    const stored = loadResult(runId, spec.id);

    stopped.status = 'stopped';
    stopped.reason = `The tab stopped during "${stoppedAt}" and the browser reloaded it. A tab that runs out of memory stops this way.`;
    stopped.startedAt = isoTime(at) ?? stopped.startedAt;

    const kept =
      Date.parse(stored?.startedAt ?? '') >= at ||
      saveResult(lessToStore(stopped));

    post({ type: 'result', runId, scenarioId: spec.id });

    // A stop the browser refuses to store leaves the mark, for the list to
    // store once there is room, and the tests stop here.
    if (!kept && listRun) {
      showEnd(params, STOP_NOT_KEPT);
      endTurn();
      return;
    }

    await leaveTest(params, spec, true, endTurn);
    return;
  }

  const result = emptyResult(runId, spec.id, spec.title, location.href);
  const started = performance.now();
  const startedAt = Date.now();

  // The start of this attempt, in its result and its mark alike.
  result.startedAt = new Date(startedAt).toISOString();
  let stage = 'start';
  let stageDetail = '';
  // The mark is written every second until this tab leaves the test (an
  // answer, the next test, the end): while it is fresh, no list takes the
  // tab away. A scene of the device check, which its page reads, stops at
  // its result.
  let marking = true;
  // A scene of the device check keeps its memory in whole megabytes here too.
  const bytes = (value: number) =>
    forDeviceCheck ? toWholeMegabytes(value) : value;
  // This attempt is still this tab's to write: its run is the list's current
  // one, and its mark the one this tab wrote. A list that started the run
  // again, or settled the test while this tab did not answer, took it away,
  // and this tab writes nothing more of it.
  const ours = () =>
    !listRun ||
    (loadRun()?.runId === runId &&
      getMark(runId, attempt)?.startedAt === startedAt);
  // The mark as this tab last wrote it whole. A mark that the full storage
  // refuses, as its stage or numbers grew, is written again as that one
  // with the time new: as long as it, or a character longer for a tab that
  // went hidden, it fits where it was, so every list still sees the test
  // live, at the stage it last could say.
  let written: ActiveScenario | undefined;
  const write = () => {
    const now: ActiveScenario = {
      runId,
      scenarioId: spec.id,
      startedAt,
      heartbeatAt: Date.now(),
      visible: !document.hidden,
      stage: `${attempt}:${stage}`,
      detail: stageDetail,
      cacheBytes: bytes(cache.getCacheSize()),
      gpuLedgerBytes: bytes(getGpuMemoryTotal()),
    };

    if (setActive(now)) {
      written = now;
      return true;
    }

    return (
      !!written &&
      (setActive({
        ...written,
        heartbeatAt: now.heartbeatAt,
        visible: now.visible,
      }) ||
        setActive({ ...written, heartbeatAt: now.heartbeatAt }))
    );
  };
  const mark = () => marking && ours() && write();

  // The first mark takes up the list's. A test whose mark the browser
  // refuses does not run, as no list could tell that it runs: the list's
  // mark goes, and the tab says why.
  if (!write() && listRun) {
    removeMark(runId, attempt);
    say(
      'This browser’s storage for this site is full, so the test cannot start. Clear this site’s data to fix it.'
    );
    endTurn();
    return;
  }

  if (listRun) {
    keepTabAttempt(attempt);
  }

  const layout = buildLayout(spec);
  const setStage = (name: string, detail = '') => {
    layout.status.textContent = `${spec.title}: ${name}${detail ? ` (${detail})` : ''}`;
    // The next heartbeat writes it, so a tab that stops says how far it got.
    stageDetail = detail;

    if (name === stage) {
      return;
    }

    // The mark is written at once, so a tab that stops names its stage.
    stage = name;
    mark();
    document.body.dataset.renderingCheckStage = name;
    post({ type: 'progress', runId, scenarioId: spec.id, stage: name });
  };
  const heartbeat = setInterval(mark, 1000);
  const recordError = (entry: string | undefined) => {
    if (entry && result.errors.length < 30) {
      result.errors.push(entry);
    }
  };
  const onWindowError = (event: ErrorEvent) =>
    recordError(
      entryOf(() =>
        errorEntry(
          'uncaught',
          [event.error ?? uncaughtMessage(event.message)],
          event.error?.name,
          [event.filename, stackFrames(event.error)]
        )
      )
    );
  const onRejection = (event: PromiseRejectionEvent) =>
    recordError(
      entryOf(() =>
        errorEntry('rejection', [event.reason], event.reason?.name, [
          stackFrames(event.reason),
        ])
      )
    );
  // A hidden tab may be paused by the browser: the mark says so at once, so
  // the check page does not take the silence for a crash.
  const onVisibility = () => {
    if (document.hidden) {
      result.wasHidden = true;
    }

    mark();
  };
  const consoleError = console.error;
  // The device check's hook keeps the browser's own method: a call that no
  // frame of the page's own makes goes there, unread by either.
  const nativeError =
    (consoleError as { native?: typeof console.error }).native ?? consoleError;

  window.addEventListener('error', onWindowError);
  window.addEventListener('unhandledrejection', onRejection);
  document.addEventListener('visibilitychange', onVisibility);
  onVisibility();
  console.error = (...args: unknown[]) => {
    // This wrapper's own frame first, then the frames that called it.
    if (
      errorSource(location.origin, [stackFrames(new Error())], 1) !== 'page'
    ) {
      nativeError.apply(console, args);
      return;
    }

    // A code only for a message that names a failure: no error's name.
    recordError(errorEntry('error', args, undefined, 'checked'));
    consoleError.apply(console, args);
  };
  // The default buffer of 250 entries is too small for a series of images.
  performance.setResourceTimingBufferSize?.(20000);

  const work = spec.selfTest
    ? runSelfTest(result, setStage)
    : runLayout(spec, result, layout, setStage);
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), spec.timeoutMs);
  });

  try {
    const outcome = await Promise.race([work, timeout]);

    if (outcome === 'timeout') {
      result.status = 'failed';
      result.reason = `The test did not finish within ${Math.round(spec.timeoutMs / 1000)} s; it was at "${stage}".`;
    }
  } catch (error) {
    result.status = 'failed';
    result.reason = `The test threw during "${stage}": ${errorWords(error)}`;
    recordError(
      entryOf(() =>
        errorEntry('uncaught', [error], (error as Error)?.name, [
          stackFrames(error),
        ])
      )
    );
  } finally {
    clearTimeout(timer);
  }

  result.durationMs = round(performance.now() - started);
  result.network = networkOf();
  result.memory.atEnd = memoryOf();
  console.error = consoleError;
  window.removeEventListener('error', onWindowError);
  window.removeEventListener('unhandledrejection', onRejection);
  document.removeEventListener('visibilitychange', onVisibility);

  const stopMarking = () => {
    marking = false;
    clearInterval(heartbeat);
  };

  if (forDeviceCheck) {
    stopMarking();
  }

  // A test that is this tab's no more stores no pictures and no result:
  // read before the pictures and again before the result, as the pictures
  // take a while. Pictures stored for a run that went meanwhile go again.
  const lost = async () => {
    stopMarking();

    if (loadRun()?.runId !== runId) {
      await deletePictures(runId);
    }

    showEnd(params, notOurs(runId));
    endTurn();
  };

  if (!ours()) {
    await lost();
    return;
  }

  const pictured = await storePictures(result);

  if (!ours()) {
    await lost();
    return;
  }

  const stored = lessToStore(pictured);
  // Only this attempt's own: where the browser has no locks to take turns,
  // a later attempt of the scene may have stored its result first.
  const later =
    Date.parse(loadResult(runId, spec.id)?.startedAt ?? '') > startedAt;
  // Pictures that stayed in the result (no IndexedDB) can fill the storage.
  const kept =
    later || saveResult(stored) || saveResult(withoutThumbnails(stored));

  if (forDeviceCheck) {
    removeMark(runId, attempt);
  }

  // A result the browser refuses is said in this tab before it is left, and
  // the test's mark says so in place of its last, for the list to say too.
  if (!kept && listRun) {
    stopMarking();
    markUnsaved(runId, spec.id, attempt, startedAt);
  }

  post({ type: 'result', runId, scenarioId: spec.id });
  document.body.dataset.renderingCheck = 'done';
  (
    window as unknown as { renderingCheckResult: ScenarioResult }
  ).renderingCheckResult = result;
  setStage(`finished: ${result.status}`);

  // In the device check's frame only: a scene opened on its own keeps its
  // panes for whoever looks at them, and no scene follows it.
  if (forDeviceCheck && window.parent !== window) {
    releaseScene(layout);
  }

  // A test that is this tab's no more goes on with nothing of its run.
  const leave = async () => {
    stopMarking();

    if (ours()) {
      await leaveTest(params, spec, false, endTurn, kept);
    } else {
      showEnd(params, notOurs(runId));
      endTurn();
    }
  };
  const notKept = kept ? undefined : RESULT_NOT_KEPT;

  if (params.auto) {
    // A moment on the finished page, for whoever watches or screenshots it.
    layout.panel.replaceChildren(notice(notKept));
    await sleep(1500);
    await leave();
    return;
  }

  addPageMemoryLater(runId, spec.id, result.startedAt, ours);
  showAnswerPanel(layout.panel, result, notKept, async (answer) => {
    // Into this attempt's result only, not a later attempt's. An answer the
    // browser refuses is said, and the tab stays until the person skips.
    if (answer && kept) {
      if (!ours()) {
        return notOurs(runId);
      }

      if (!saveAnswer(runId, spec.id, answer, result.startedAt)) {
        return ANSWER_NOT_KEPT;
      }

      post({ type: 'answer', runId, scenarioId: spec.id });
    }

    await leave();
  });
}

/**
 * What a test says that is its tab's no more: its run was started again on
 * the check page, or the check page took it for stopped while its tab did
 * not answer.
 */
const notOurs = (runId: string) =>
  loadRun()?.runId === runId
    ? 'The check page took this test for stopped while this tab did not answer, so its result is not kept. Run it again from the check page.'
    : 'This test’s run was started again on the check page, so its result is not kept. Run it from the check page.';

/** What a test says when the browser refused to store what it measured. */
const RESULT_NOT_KEPT =
  'This browser’s storage for this site is full, so this result could not be kept for the check page. Clear this site’s data to fix it.';
const ANSWER_NOT_KEPT =
  'This browser’s storage for this site is full, so your answer could not be kept. Clear this site’s data to fix it, or skip the question.';
const STOP_NOT_KEPT =
  'This test stopped, and this browser’s storage for this site is full, so its stop could not be kept for the check page. Clear this site’s data to fix it.';

/** A line of the panel that says what could not be kept; none for none. */
function notice(text: string | undefined): HTMLElement {
  return Object.assign(document.createElement('p'), {
    className: 'rc-verdict rc-failed',
    hidden: !text,
    textContent: text ?? '',
  });
}

/**
 * Lets go of what a scene of the device check holds, once its result is
 * stored, so that the device check's next scene does not start on top of
 * it: a browser collects a removed frame only seconds later, and on an
 * iPhone the two together stopped the tab. It destroys the rendering engine
 * (its viewports, textures and WebGL contexts), takes the panes off the
 * page, whose listeners hold the scene's volumes, deletes the probe that
 * holds them too, lets the cache's images and volumes go, and ends the
 * decode workers of the image loader, each with its own copy of the scripts
 * and codecs. The page says it is done through `renderingCheckReleased`.
 */
function releaseScene(layout: ReturnType<typeof buildLayout>): void {
  const engine = sceneEngine;

  sceneEngine = undefined;
  layout.grid.remove();
  delete (window as unknown as { renderingCheckProbe?: unknown })
    .renderingCheckProbe;

  // The engine comes after Cornerstone and its loaders started: without it
  // the scene loaded nothing to let go.
  if (engine) {
    try {
      engine.destroy();
    } catch {
      // An engine that failed half-way still lets the rest go.
    }

    // A scene that timed out may still load: no decode outlives the workers.
    cache
      .getVolumes()
      .forEach((volume) =>
        (volume as { cancelLoading?: () => void }).cancelLoading?.()
      );
    cache.purgeCache();
    getWebWorkerManager().terminate('dicomImageLoader');
  }

  document.body.dataset.renderingCheckReleased = 'yes';
}

function withoutThumbnails(result: ScenarioResult): ScenarioResult {
  const strip = (check?: PictureCheck) =>
    check && { ...check, thumbnail: undefined, expected: undefined };

  return {
    ...result,
    panes: result.panes.map((pane) => ({
      ...pane,
      check: strip(pane.check),
      obliqueCheck: strip(pane.obliqueCheck),
    })),
  };
}

async function runSelfTest(
  result: ScenarioResult,
  setStage: (name: string, detail?: string) => void
): Promise<void> {
  setStage('init');
  const initStarted = performance.now();
  await initDemo();
  result.timings.initMs = round(performance.now() - initStarted);
  result.cornerstone = cornerstoneFacts();
  setStage('self-test');
  const selfTest = await utilities.runDrawSelfTest();

  result.selfTest = {
    passed: selfTest.passed,
    durationMs: round(selfTest.durationMs),
    norm16Hidden: selfTest.norm16Hidden,
    maxTextureSize: selfTest.maxTextureSize,
    max3DTextureSize: selfTest.max3DTextureSize,
    screenCopy: selfTest.screenCopy,
    // Each case without the details of its single draws.
    cases: selfTest.cases.map(
      ({ draws: _draws, error: caseError, ...testCase }) => ({
        ...testCase,
        ...(caseError ? { error: 'stopped with an error' } : {}),
      })
    ),
    // The library's error message is an exception's text: not kept.
    error: selfTest.error ? 'stopped with an error' : undefined,
  };
  result.timings.selfTestMs = round(selfTest.durationMs);
  result.status = selfTest.passed ? 'rendered' : 'failed';

  if (!selfTest.passed) {
    const failed = selfTest.cases
      .filter((testCase) => !testCase.passed)
      .map((testCase) => testCase.dataType);
    result.reason = selfTest.error
      ? 'The self-test stopped with an error.'
      : `The GPU drew these test images wrong: ${failed.join(', ') || 'the screen copy'}.`;
  }
}

function cornerstoneFacts(): Record<string, unknown> {
  const configuration = getConfiguration();

  return plain({
    version,
    renderBackend: configuration.rendering?.planar?.renderBackend,
    effectiveRenderBackend: getEffectiveRenderBackend(),
    textureMode: configuration.rendering?.planar?.textureMode,
    renderingEngineMode: configuration.rendering?.renderingEngineMode,
    capabilities: getRenderingCapabilities(),
    gpuSettings: getActiveGpuSettings(),
    gpuMemoryStatus: getGpuMemoryStatus(),
  });
}

async function runLayout(
  spec: ScenarioSpec,
  result: ScenarioResult,
  layout: ReturnType<typeof buildLayout>,
  setStage: (name: string, detail?: string) => void
): Promise<void> {
  const { events, timings } = result;

  setStage('init');
  let time = performance.now();
  // Stated here because the labelmap tests rely on it: each pane shows the
  // only segmentation that fits it, with no call of the page.
  await initDemo({
    tools: {
      display: {
        scope: {
          annotation: { displaySet: 'same', dimensionGroup: 'same' },
          segmentation: { dimensionGroup: 'same' },
        },
        defaultRepresentation: 'source',
      },
    },
  });
  timings.initMs = round(performance.now() - time);
  result.cornerstone = cornerstoneFacts();

  const listeners: Array<[string, (event: CustomEvent) => void]> = [
    [Enums.Events.WEBGL_CONTEXT_LOST, () => events.contextLost++],
    [Enums.Events.WEBGL_CONTEXT_RESTORED, () => events.contextRestored++],
    [Enums.Events.GPU_MEMORY_FAILURE, () => events.gpuMemoryFailures++],
    [Enums.Events.IMAGE_LOAD_FAILED, () => events.imageLoadFailures++],
    [
      Enums.Events.RENDER_PATH_ERROR,
      (event) =>
        events.renderPathErrors.length < 10 &&
        events.renderPathErrors.push(
          `${event.detail?.viewportId}: ${errorWords(event.detail?.error)}`
        ),
    ],
    [
      Enums.Events.RENDER_PLAN_CHANGED,
      (event) => {
        const { viewportId, current, previous } = event.detail ?? {};

        // The first entry of a layer is its plan; later entries are changes.
        if (previous && events.planChanges.length < 40) {
          events.planChanges.push(
            `${viewportId}: ${previous.reslice}/${previous.draw} -> ${current.reslice}/${current.draw}${current.reason ? ` (${current.reason})` : ''}`
          );
        }
      },
    ],
  ];
  let imagesLoaded = 0;
  const loadedVolumes = new Map<string, number>();
  const onImageLoaded = () => imagesLoaded++;
  const onVolumeLoaded = (event: CustomEvent) =>
    loadedVolumes.set(event.detail?.volumeId, performance.now());

  listeners.forEach(([name, handler]) =>
    eventTarget.addEventListener(name, handler)
  );
  eventTarget.addEventListener(Enums.Events.IMAGE_LOADED, onImageLoaded);
  eventTarget.addEventListener(
    Enums.Events.IMAGE_VOLUME_LOADING_COMPLETED,
    onVolumeLoaded
  );

  setStage('metadata');
  time = performance.now();
  const imageIds = new Map<SeriesKey, string[]>();

  for (const key of spec.series) {
    const series = SERIES[key];
    const all = await createImageIdsAndCacheMetaData({
      StudyInstanceUID: series.StudyInstanceUID,
      SeriesInstanceUID: series.SeriesInstanceUID,
      wadoRsRoot: WADO_RS_ROOT,
    });

    imageIds.set(
      key,
      series.sliceStep ? everyNthByPosition(all, series.sliceStep) : all
    );
  }

  timings.metadataMs = round(performance.now() - time);

  setStage('mount');
  const mountStarted = performance.now();
  const volumes: Types.IImageVolume[] = [];

  for (const key of spec.series) {
    const volume = await volumeLoader.createAndCacheVolume(volumeIdOf(key), {
      imageIds: imageIds.get(key),
    });

    displaySetRegistry.add(displaySetIdOf(key), {
      imageIds: imageIds.get(key),
      volumeId: volumeIdOf(key),
    });
    volumes.push(volume);
  }

  const renderingEngine = new RenderingEngine('renderingCheck');

  sceneEngine = renderingEngine;
  renderingEngine.setViewports(
    spec.panes.map((pane) => ({
      viewportId: pane.id,
      type: ViewportType.PLANAR,
      element: layout.elements.get(pane.id),
      defaultOptions: {
        orientation: {
          axial: OrientationAxis.AXIAL,
          sagittal: OrientationAxis.SAGITTAL,
          coronal: OrientationAxis.CORONAL,
        }[pane.orientation],
        background: (pane.layers.every((layer) => layer.look === 'pet')
          ? [1, 1, 1]
          : [0, 0, 0]) as Types.Point3,
      },
    }))
  );

  const panes: LivePane[] = spec.panes.map((paneSpec) => ({
    spec: paneSpec,
    viewport: renderingEngine.getViewport<PlanarViewport>(paneSpec.id),
  }));

  panes.forEach((pane) => {
    pane.viewport.element.addEventListener(Enums.Events.IMAGE_RENDERED, () => {
      if (!pane.firstRenderAt && pane.viewport.getRenderPlan().length) {
        pane.firstRenderAt = performance.now();
      }
    });
  });

  volumes.forEach((volume) => volume.load());

  await Promise.all(
    panes.map(async ({ spec: paneSpec, viewport }) => {
      await viewport.setDisplaySets(
        ...paneSpec.layers.map(({ series }) => ({
          displaySetId: displaySetIdOf(series),
        }))
      );
      paneSpec.layers.forEach(({ series, look }) => {
        viewport.setDisplaySetAppearance(
          displaySetIdOf(series),
          appearanceOf(look, paneSpec.mip ? diagonalOf(series) : undefined)
        );
      });
    })
  );

  if (spec.labelmap) {
    addLabelmap(spec.labelmap.series);
  }

  renderingEngine.render();
  timings.mountMs = round(performance.now() - mountStarted);

  setStage('first picture');
  const totalImages = spec.series.reduce(
    (total, key) => total + SERIES[key].slices,
    0
  );
  await waitUntil(
    () => {
      panes.forEach((pane) => {
        if (!pane.firstPictureAt && pane.firstRenderAt) {
          const quick = quickLook(pane.viewport);

          if (quick) {
            pane.firstPictureAt = performance.now();
          }
        }
      });
      setStage('first picture', `${imagesLoaded} of ${totalImages} images`);
      return panes.every((pane) => pane.firstPictureAt);
    },
    FIRST_PICTURE_LIMIT_MS,
    200
  );
  const firstRenders = panes.map((pane) => pane.firstRenderAt);
  const firstPictures = panes.map((pane) => pane.firstPictureAt);

  timings.firstRenderMs = firstRenders.every(Boolean)
    ? round(Math.max(...firstRenders) - mountStarted)
    : undefined;
  timings.firstPictureMs = firstPictures.every(Boolean)
    ? round(Math.max(...firstPictures) - mountStarted)
    : undefined;

  setStage('loading');
  await waitUntil(
    () => {
      setStage('loading', `${imagesLoaded} of ${totalImages} images`);
      return volumes.every((volume) => loadedVolumes.has(volume.volumeId));
    },
    Math.max(0, spec.timeoutMs - (performance.now() - mountStarted) - 30000),
    250
  );
  timings.loadedMs = volumes.every((volume) =>
    loadedVolumes.has(volume.volumeId)
  )
    ? round(
        Math.max(
          ...volumes.map((volume) => loadedVolumes.get(volume.volumeId))
        ) - mountStarted
      )
    : undefined;
  timings.imagesLoaded = imagesLoaded;

  // The labels are written after the first picture, so that writing them
  // does not count as drawing time; the threshold needs the loaded PET.
  if (spec.labelmap) {
    setStage('labelmap');
    time = performance.now();

    if (spec.labelmap.kind === 'ellipsoid') {
      await fillEllipsoid();
    } else {
      await fillPetThreshold(spec.labelmap.series);
    }

    timings.labelmapMs = round(performance.now() - time);
  }

  // Read after the CT loaded, so that its frames are not decoded while the
  // CT's are and the import does not count as drawing time.
  if (spec.dicomSeg) {
    setStage('DICOM SEG');
    time = performance.now();
    const seg = await loadDicomSeg(
      spec.dicomSeg,
      imageIds.get(spec.dicomSeg.series),
      SEGMENTATION_ID,
      DICOM_SEG_VOLUME_ID
    );

    timings.dicomSegMs = round(performance.now() - time);
    result.segPlaces = {
      passed: false,
      right: 0,
      total: 0,
      slices: [],
      frames: seg.frames,
      segments: seg.segments,
      importMs: timings.dicomSegMs,
    };
  }

  setStage('settle');
  renderingEngine.render();
  // A pane with nothing new to draw sends no render, so the wait is short.
  await Promise.all(
    panes.map(({ viewport }) => waitForRender(viewport.element, 1500))
  );
  await nextFrame();
  await nextFrame();

  setStage('check');
  time = performance.now();
  const references = new Map(
    panes.map((pane) => [pane.spec.id, referenceOf(pane, spec)])
  );
  const paneResults = new Map<string, PaneResult>();

  panes.forEach((pane) => {
    const check = checkPicture(references.get(pane.spec.id));

    paneResults.set(pane.spec.id, {
      id: pane.spec.id,
      label: pane.spec.label,
      firstRenderMs: round(
        pane.firstRenderAt && pane.firstRenderAt - mountStarted
      ),
      renderPlan: plain(pane.viewport.getRenderPlan()),
      check,
      fidelity: fidelityOf(pane.viewport),
      passed: check.verdict === 'match',
    });
  });
  timings.checkMs = round(performance.now() - time);
  timings.readyMs = round(performance.now() - mountStarted);
  // For a script that tests the check itself: it can spoil a canvas on
  // purpose and ask for a new verdict.
  (
    window as unknown as {
      renderingCheckProbe: (paneId: string) => PictureCheck;
    }
  ).renderingCheckProbe = (paneId) =>
    checkPicture(references.get(paneId), false);
  result.panes = [...paneResults.values()];
  result.memory = { afterLoad: memoryOf() };

  const byId = (id?: string) => panes.find((pane) => pane.spec.id === id);

  // On the axial pane, which the scroll then starts from where it was.
  if (spec.dicomSeg) {
    setStage('SEG places');
    const axial = panes.find((pane) => pane.spec.orientation === 'axial');
    const places = await checkSegPlaces(
      axial.viewport,
      spec.dicomSeg,
      cache.getVolume(DICOM_SEG_VOLUME_ID),
      () => drawAndWait(axial.viewport)
    );

    result.segPlaces = { ...result.segPlaces, ...places };
  }

  const longFrames = watchLongFrames();
  const scrollPane = byId(spec.scrollPane);

  if (scrollPane) {
    setStage('scroll');
    // Half the steps forward and half back: the pane ends on the slice that
    // was checked, which the user then compares.
    result.interactions.scroll = await timeSteps(
      scrollPane,
      SCROLL_STEPS,
      (index) => scrollPane.viewport.scroll(index < SCROLL_STEPS / 2 ? 1 : -1)
    );
  }

  const reformatPane = byId(spec.reformatPane);

  if (reformatPane) {
    setStage('reformat');
    result.interactions.reformat = await turnPane(
      reformatPane,
      REFORMAT_STEPS,
      REFORMAT_DEGREES
    );
    await nextFrame();
    const oblique = checkPicture(references.get(reformatPane.spec.id));
    const entry = paneResults.get(reformatPane.spec.id);
    entry.obliqueCheck = oblique;
    entry.passed = entry.passed && oblique.verdict === 'match';
    reformatPane.viewport.resetViewState();
    reformatPane.viewport.render();
  }

  const rotatePane = byId(spec.rotatePane);

  if (rotatePane) {
    setStage('rotate MIP');
    result.interactions.rotate = await turnPane(
      rotatePane,
      ROTATE_STEPS,
      ROTATE_DEGREES
    );
    rotatePane.viewport.resetViewState();
    rotatePane.viewport.render();
  }

  result.interactions.longFrames = longFrames.stop();
  result.memory.afterInteractions = memoryOf();
  // The record can lag a draw: the state at the end is the settled one.
  panes.forEach((pane) => {
    paneResults.get(pane.spec.id).fidelityAtEnd = fidelityOf(pane.viewport);
  });
  result.panes = [...paneResults.values()];
  decideStatus(result);

  listeners.forEach(([name, handler]) =>
    eventTarget.removeEventListener(name, handler)
  );
  eventTarget.removeEventListener(Enums.Events.IMAGE_LOADED, onImageLoaded);
  eventTarget.removeEventListener(
    Enums.Events.IMAGE_VOLUME_LOADING_COMPLETED,
    onVolumeLoaded
  );
}

/** The viewport's own record of a reduced, lossy or incomplete picture. */
function fidelityOf(viewport: PlanarViewport): PaneResult['fidelity'] {
  if (!viewport.canReportFidelity()) {
    return undefined;
  }

  const state = viewport.getFidelityState();

  return {
    shownState: state.shownState,
    lossy: state.lossy,
    cause: state.cause,
    magnitude: state.magnitude && [...state.magnitude],
    issues: state.issues?.map((issue) => issue.code),
  };
}

/** A pane shows a picture: its canvas is neither one colour nor flat. */
function quickLook(viewport: PlanarViewport): boolean {
  const canvas = viewport.getCanvas();

  if (!canvas?.width || !canvas.height) {
    return false;
  }

  const small = document.createElement('canvas');
  small.width = 64;
  small.height = 64;
  const context = small.getContext('2d', { willReadFrequently: true });
  context.drawImage(canvas, 0, 0, 64, 64);
  const pixels = context.getImageData(0, 0, 64, 64).data;
  let sum = 0;
  let sumSquares = 0;

  for (let i = 0; i < pixels.length; i += 4) {
    const luma = (pixels[i] + pixels[i + 1] + pixels[i + 2]) / 3;
    sum += luma;
    sumSquares += luma * luma;
  }

  const count = pixels.length / 4;
  const mean = sum / count;

  return Math.sqrt(Math.max(0, sumSquares / count - mean * mean)) > 4;
}

function referenceOf(pane: LivePane, spec: ScenarioSpec): PaneReference {
  const { layers, mip } = pane.spec;
  const labelmapId = spec.dicomSeg ? DICOM_SEG_VOLUME_ID : SEGMENTATION_ID;

  return {
    viewport: pane.viewport,
    layers: layers.map(({ series, look }) => referenceLayer(series, look)),
    mipSlabThickness: mip ? diagonalOf(layers[0].series) : undefined,
    labelmap:
      spec.labelmap || spec.dicomSeg ? cache.getVolume(labelmapId) : undefined,
    background: layers.every((layer) => layer.look === 'pet')
      ? [1, 1, 1]
      : [0, 0, 0],
  };
}

/** Draws a pane and waits until its picture is on the canvas. */
async function drawAndWait(viewport: PlanarViewport): Promise<void> {
  const rendered = waitForRender(viewport.element, RENDER_WAIT_MS);

  viewport.render();
  await rendered;
  await nextFrame();
  await nextFrame();
}

/** Times steps of one pane: each from the call to the next render. */
async function timeSteps(
  pane: LivePane,
  count: number,
  step: (index: number) => unknown
): Promise<StepStats> {
  const times: number[] = [];
  let noRender = 0;

  for (let index = 0; index < count; index++) {
    const started = performance.now();
    const rendered = waitForRender(pane.viewport.element, RENDER_WAIT_MS);

    await step(index);

    if (!(await rendered)) {
      noRender++;
    }

    times.push(performance.now() - started);
  }

  return stepStats(times, noRender);
}

/** Turns the plane of a pane about its up direction, in steps. */
function turnPane(
  pane: LivePane,
  steps: number,
  degreesPerStep: number
): Promise<StepStats> {
  const camera = pane.viewport.getResolvedView()?.toICamera();
  const normal = camera.viewPlaneNormal as Types.Point3;
  const up = camera.viewUp as Types.Point3;

  return timeSteps(pane, steps, (index) =>
    pane.viewport.setViewState({
      orientation: {
        viewPlaneNormal: rotate(normal, up, (index + 1) * degreesPerStep),
        viewUp: up,
      },
    })
  );
}

/** Counts frames longer than 50 ms until stopped. */
function watchLongFrames(): { stop: () => number } {
  let running = true;
  let last = performance.now();
  let count = 0;
  const tick = (now: number) => {
    if (now - last > 50) {
      count++;
    }

    last = now;

    if (running) {
      requestAnimationFrame(tick);
    }
  };

  requestAnimationFrame(tick);

  return {
    stop: () => {
      running = false;
      return count;
    },
  };
}

function addLabelmap(series: SeriesKey): void {
  volumeLoader.createAndCacheDerivedLabelmapVolume(volumeIdOf(series), {
    volumeId: SEGMENTATION_ID,
  });
  segmentation.addSegmentations([
    {
      segmentationId: SEGMENTATION_ID,
      segments: {
        1: { label: 'Inner' },
        2: { label: 'Ring' },
      },
      representation: {
        type: toolsEnums.SegmentationRepresentations.Labelmap,
        data: { volumeId: SEGMENTATION_ID },
      },
    },
  ]);
}

/**
 * Two segments in the middle of the volume: an ellipsoid over a quarter of
 * each axis, and a shell round it out to half of each axis.
 */
async function fillEllipsoid(): Promise<void> {
  const shell =
    (inner: number, outer: number) =>
    ({ mask, dimensions }: { mask: Uint8Array; dimensions: Types.Point3 }) => {
      const [nx, ny, nz] = dimensions;

      for (let k = 0; k < nz; k++) {
        for (let j = 0; j < ny; j++) {
          for (let i = 0; i < nx; i++) {
            const radius = Math.hypot(
              (i - nx / 2) / (nx / 2),
              (j - ny / 2) / (ny / 2),
              (k - nz / 2) / (nz / 2)
            );
            mask[i + nx * (j + ny * k)] =
              radius >= inner && radius < outer ? 1 : 0;
          }
        }
      }

      return mask;
    };

  const mask = segmentation.get(SEGMENTATION_ID);

  await segmentation.modifySegments(
    [
      { target: mask.segment(1), operation: 'set', input: shell(0, 0.25) },
      { target: mask.segment(2), operation: 'set', input: shell(0.25, 0.5) },
    ],
    { recordHistory: false }
  );
}

/** The usual total tumour volume threshold: every voxel of SUV 2.5 or more. */
async function fillPetThreshold(series: SeriesKey): Promise<void> {
  const pet = cache.getVolume(volumeIdOf(series));
  const voxels = pet.voxelManager as Types.IVoxelManager<number>;

  await segmentation.modifySegment(
    segmentation.get(SEGMENTATION_ID).segment(1),
    'set',
    ({ mask }) => {
      for (let index = 0; index < mask.length; index++) {
        mask[index] = Number(voxels.getAtIndex(index)) >= 2.5 ? 1 : 0;
      }

      return mask;
    },
    { recordHistory: false }
  );
}

/**
 * Sets the status of a scenario from the checks of its panes, the places of
 * its DICOM SEG and its events.
 */
function decideStatus(result: ScenarioResult): void {
  const { panes, events, segPlaces } = result;
  const failing = panes.filter((pane) => !pane.passed);
  const wrongPlaces = segPlaces?.slices.flatMap((slice) =>
    slice.places
      .filter((place) => !place.passed)
      .map((place) => `${place.label} on the ${slice.through} slice`)
  );
  const describe = (pane: PaneResult) => {
    const check =
      pane.obliqueCheck && pane.obliqueCheck.verdict !== 'match'
        ? pane.obliqueCheck
        : pane.check;
    const what = pane.obliqueCheck === check ? 'after the oblique turn, ' : '';
    const score =
      check?.correlation === undefined
        ? ''
        : `, correlation ${check.correlation}`;

    return `${pane.label} (${what}${check?.verdict ?? 'no check'}${score})`;
  };

  if (!panes.length) {
    result.status = 'failed';
    result.reason = 'No pane was created.';
  } else if (
    !failing.length &&
    !wrongPlaces?.length &&
    !events.contextLost &&
    !events.renderPathErrors.length
  ) {
    result.status = 'rendered';
  } else if (failing.length < panes.length) {
    result.status = 'partial';
  } else {
    result.status = 'failed';
  }

  const problems = [
    failing.length &&
      `${failing.length} of ${panes.length} panes did not match the expected picture: ${failing.map(describe).join('; ')}.`,
    wrongPlaces?.length &&
      `At ${wrongPlaces.length} of ${segPlaces.total} places the import or the drawing of the DICOM SEG differs from the file: ${wrongPlaces.join('; ')}.`,
    events.contextLost &&
      `The WebGL context was lost ${events.contextLost} times.`,
    events.renderPathErrors.length &&
      `A render path failed: ${events.renderPathErrors[0]}.`,
    events.imageLoadFailures &&
      `${events.imageLoadFailures} images failed to load.`,
  ].filter(Boolean);

  if (problems.length) {
    result.reason = problems.join(' ');
  }
}

/** What the browser says about the DICOMweb requests of this page. */
function networkOf(): ScenarioResult['network'] {
  const entries = performance
    .getEntriesByType('resource')
    .filter((entry) =>
      entry.name.startsWith(WADO_RS_ROOT)
    ) as PerformanceResourceTiming[];

  return {
    requests: entries.length,
    // Zero when the server sends no Timing-Allow-Origin: sizes are hidden then.
    transferredMB: Number(
      (
        entries.reduce((sum, entry) => sum + entry.transferSize, 0) / 1e6
      ).toFixed(1)
    ),
    bodyMB: Number(
      (
        entries.reduce((sum, entry) => sum + entry.encodedBodySize, 0) / 1e6
      ).toFixed(1)
    ),
    fromCache: entries.filter(
      (entry) => entry.transferSize === 0 && entry.encodedBodySize > 0
    ).length,
  };
}

type MemoryPerformance = Performance & {
  memory?: {
    usedJSHeapSize: number;
    totalJSHeapSize: number;
    jsHeapSizeLimit: number;
  };
  measureUserAgentSpecificMemory?: () => Promise<{ bytes: number }>;
};

/** The memory that the page can read at once. */
function memoryOf(): Record<string, unknown> {
  const perf = performance as MemoryPerformance;

  return {
    gpuLedgerBytes: getGpuMemoryTotal(),
    gpuByKind: getGpuMemoryByKind(),
    cacheBytes: cache.getCacheSize(),
    jsHeapUsedBytes: perf.memory?.usedJSHeapSize,
    jsHeapLimitBytes: perf.memory?.jsHeapSizeLimit,
  };
}

/**
 * The memory of the whole page, from Chromium on a cross-origin isolated
 * page (the docs site is one). It answers after a garbage collection, which
 * can take many seconds, so it runs while the user answers and is added to
 * the stored result when it comes.
 */
function addPageMemoryLater(
  runId: string,
  scenarioId: string,
  startedAt: string,
  ours: () => boolean
): void {
  const perf = performance as MemoryPerformance;

  if (!perf.measureUserAgentSpecificMemory || !window.crossOriginIsolated) {
    return;
  }

  perf
    .measureUserAgentSpecificMemory()
    .then(({ bytes }) => {
      const stored = loadResult(runId, scenarioId);

      // The result of this attempt, not of a later one, while it is this
      // tab's.
      if (isResultOf(stored, startedAt) && ours()) {
        stored.memory = { ...stored.memory, pageBytes: bytes };
        saveResult(lessToStore(stored));
        post({ type: 'result', runId, scenarioId });
      }
    })
    .catch(() => undefined);
}

/**
 * Shows what the page decided and asks the user what they saw. `note` says
 * that the result could not be kept: then there is nothing to keep an answer
 * with, and the panel asks nothing and goes on at a tap. What `done` gives
 * back says what else could not be kept, and the panel stays.
 */
function showAnswerPanel(
  panel: HTMLElement,
  result: ScenarioResult,
  note: string | undefined,
  done: (answer?: UserAnswer) => Promise<string | void>
): void {
  panel.replaceChildren();

  const verdict = document.createElement('p');
  const said = notice(note);
  const answered = async (answer?: UserAnswer) => {
    const problem = await done(answer);

    if (problem) {
      said.textContent = problem;
      said.hidden = false;
    }
  };

  verdict.className = `rc-verdict rc-${result.status}`;
  verdict.textContent = `${statusWords(result.status)}${result.reason ? `: ${result.reason}` : '.'}`;
  panel.append(verdict, said);

  if (result.panes.length) {
    const pairs = document.createElement('div');
    pairs.className = 'rc-pairs';

    result.panes.forEach((pane) => {
      const figure = document.createElement('figure');
      const caption = document.createElement('figcaption');
      const shown = document.createElement('img');
      const expected = document.createElement('img');

      shown.src = pane.check?.thumbnail ?? '';
      shown.alt = `${pane.label} as drawn`;
      expected.src = pane.check?.expected ?? '';
      expected.alt = `${pane.label} as expected`;
      caption.textContent = `${pane.label}: ${pane.check?.verdict ?? 'no check'}${
        pane.check?.correlation === undefined
          ? ''
          : ` (${pane.check.correlation})`
      }. Left: drawn. Right: expected.`;
      figure.append(shown, expected, caption);
      pairs.appendChild(figure);
    });
    panel.appendChild(pairs);
  }

  if (note) {
    const goOn = document.createElement('button');

    goOn.textContent = 'Continue';
    goOn.onclick = () => answered();
    panel.append(
      Object.assign(document.createElement('p'), {
        textContent:
          'As the result could not be kept, there is nothing to add your answer to.',
      }),
      goOn
    );
    panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }

  const question = document.createElement('fieldset');
  const legend = document.createElement('legend');
  const comment = document.createElement('textarea');
  const buttons = document.createElement('div');

  legend.textContent =
    'Did every pane above show an image like its expected picture?';
  comment.placeholder =
    'Optional: what did you see? For example "the sagittal pane stayed black".';
  comment.rows = 2;
  comment.id = 'rc-comment';
  buttons.className = 'rc-buttons';

  const answers: Array<[UserAnswer['saw'], string]> = [
    ['yes', 'Yes, all of them'],
    ['partly', 'Some of them'],
    ['no', 'No'],
  ];

  answers.forEach(([saw, text]) => {
    const button = document.createElement('button');
    button.textContent = text;
    button.dataset.answer = saw;
    button.onclick = () =>
      answered({
        saw,
        comment: comment.value.trim(),
        at: new Date().toISOString(),
      });
    buttons.appendChild(button);
  });

  const skip = document.createElement('button');
  skip.textContent = 'Skip the question';
  skip.className = 'rc-secondary';
  skip.onclick = () => answered();
  buttons.appendChild(skip);
  question.append(legend, comment, buttons);
  panel.appendChild(question);
  panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

export function statusWords(status: string): string {
  return (
    {
      rendered: 'Rendered',
      partial: 'Partly rendered',
      failed: 'Did not render',
      stopped: 'The tab stopped',
      skipped: 'Skipped',
    }[status] ?? status
  );
}

/**
 * This tab leaves a test that ended, and its mark goes. The next test of the
 * queue takes the tab, its mark written first as opened, so that no list
 * takes the tab while it loads; the turn goes once the tab has left.
 */
async function leaveTest(
  params: RunParams,
  spec: ScenarioSpec,
  replaceNow: boolean,
  endTurn: () => void,
  kept = true
): Promise<void> {
  const { runId, attempt } = params;
  // The tests of the queue that no tab started or opened since this test
  // was opened. A tab reloaded, restored or copied after another tab went
  // on with the queue, or after the person ran a test of it from the check
  // page, leaves those alone, with their results and answers.
  const since = attemptTime(attempt);
  const queue = params.queue.filter(
    (scenarioId) => !startedSince(runId, scenarioId, since)
  );
  const next = queue.length ? newAttempt() : undefined;
  const opened = !next || markOpening(runId, queue[0], next);
  const own = getMark(runId, attempt);

  // The mark of a test whose result the browser refused stays.
  if (!own || !isUnsaved(own)) {
    removeMark(runId, attempt);
  }

  if (opened) {
    await goNext(
      { ...params, queue },
      spec,
      replaceNow,
      next,
      kept,
      queue.length < params.queue.length
    );
  } else {
    showEnd(
      params,
      'This browser’s storage for this site is full, so the next test cannot start. Clear this site’s data to fix it.'
    );
  }

  endTurn();
}

/**
 * Opens the next scenario of the queue in this tab, or ends the run;
 * `skipped` when tests of the queue were left out, as they ran elsewhere.
 */
async function goNext(
  params: RunParams,
  spec: ScenarioSpec,
  replaceNow: boolean,
  attempt: string | undefined,
  kept: boolean,
  skipped: boolean
): Promise<void> {
  const [next, ...rest] = params.queue;

  if (!replaceNow) {
    await sleep(100);
  }

  if (next) {
    location.replace(
      scenarioUrl(next, {
        runId: params.runId,
        attempt,
        queue: rest,
        auto: params.auto,
        cpu: params.cpu,
        texture3d: params.texture3d,
        returnToList: params.returnToList,
      })
    );
    return;
  }

  if (params.returnToList) {
    location.replace(listUrl(params.runId, params));
    return;
  }

  showEnd(
    params,
    `${
      skipped
        ? `The tests after ${spec.title} ran in another tab meanwhile, or run there now, so this tab stops here.`
        : `That was the last test (${spec.title}).`
    } ${kept ? 'The results are on the check page.' : RESULT_NOT_KEPT}`
  );
}

/** Ends the tests of this tab with a few words, and a way back to the list. */
function showEnd(params: RunParams, text: string): void {
  const panel = document.getElementById('rc-panel') ?? document.body;
  const end = document.createElement('p');
  const back = document.createElement('button');

  end.className = 'rc-verdict';
  end.textContent = text;
  back.textContent = 'Close this tab';
  back.onclick = () => {
    window.close();
    // A tab that the user opened cannot close itself: show the list here.
    setTimeout(() => location.replace(listUrl(params.runId, params)), 300);
  };
  panel.replaceChildren(end, back);
}

/** Where a tab keeps the attempt it took up last: its own sessionStorage. */
const TAB_ATTEMPT_KEY = 'cs3dRenderingCheck:tabAttempt';

/** The attempt this tab took up last, if any. */
function tabAttempt(): string | null {
  try {
    return window.sessionStorage.getItem(TAB_ATTEMPT_KEY);
  } catch {
    return null;
  }
}

/** Keeps the attempt this tab takes up, for a reload, a restore or a copy. */
function keepTabAttempt(attempt: string): void {
  try {
    window.sessionStorage.setItem(TAB_ATTEMPT_KEY, attempt);
  } catch {
    // Without it, a reload of this tab takes its own mark for another tab's.
  }
}
