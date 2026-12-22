/**
 * Cornerstone itself: what `init()` found and chose, the draw self-test, and
 * real draws of synthetic data, each checked against the picture computed on
 * the CPU from the same voxels (the rendering check's picture check). The
 * rendering check's scenarios run in a frame of this page; each lets go of
 * its memory before the frame goes (`endFrame`).
 */
import type { PlanarViewport, Types } from '@cornerstonejs/core';
import {
  Enums,
  RenderingEngine,
  cache,
  canRenderFloatTextures,
  displaySetRegistry,
  eventTarget,
  getActiveGpuSettings,
  getConfiguration,
  getEffectiveRenderBackend,
  getGpuMemoryByKind,
  getGpuMemoryStatus,
  getGpuMemoryTotal,
  getRenderBackend,
  getRenderingCapabilities,
  getStoredRenderingCapabilities,
  getWebWorkerManager,
  isWebGLBlocked,
  utilities,
  version,
  volumeLoader,
} from '@cornerstonejs/core';
import {
  Enums as toolsEnums,
  segmentation,
  unload,
} from '@cornerstonejs/tools';
import { initDemo } from '../../../../utils/demo/helpers';
import type {
  PaneReference,
  ReferenceLayer,
} from '../renderingCheck/pictureCheck';
import { checkPicture } from '../renderingCheck/pictureCheck';
import type { ActiveScenario } from '../renderingCheck/protocol';
import { getActive, loadResult } from '../renderingCheck/protocol';
import { planWords } from '../renderingCheck/report';
import { getScenario } from '../renderingCheck/scenarios';
import type { PictureCheck } from '../renderingCheck/types';
import { scenarioUrl } from '../renderingCheck/urls';
import { liveContextsSince } from './contextSpy';
import { setReportingFrame } from './pageErrors';
import { SCENES } from './report';
import { sceneMarkOf, sceneRecordOf } from './sceneRecord';
import {
  PROBE_PAIRS,
  probeAgreement,
  probeLinearDisagreement,
} from './shared/reportFormat';
import {
  SYNTHETIC,
  registerSyntheticSeries,
  syntheticImageIds,
  voxelCentre,
} from './synthetic';
import type { CheckContext, CheckOutcome, Row } from './types';
import {
  CheckError,
  errorText,
  megabytes,
  milliseconds,
  nextFrame,
  plain,
  sleep,
  timeStats,
  withTimeout,
} from './util';

const { ViewportType, OrientationAxis, BlendModes, Events, RenderBackends } =
  Enums;

const CT_VOLUME = 'cornerstoneStreamingImageVolume:cs3dDebug_ct';
const OVERLAY_VOLUME = 'cornerstoneStreamingImageVolume:cs3dDebug_overlay';
const CT_SET = 'cs3dDebug:ct';
const OVERLAY_SET = 'cs3dDebug:overlay';
const SEGMENTATION_ID = 'cs3dDebug:labelmap';

/** A window that shows air, lung and fat black, soft tissue grey, bone white. */
const CT_LOOK = { voiRange: { lower: -300, upper: 700 } };
const OVERLAY_LOOK = {
  voiRange: { lower: 0, upper: 1000 },
  colormap: {
    name: 'hsv',
    opacityMapping: [
      { value: 0, opacity: 0 },
      { value: 60, opacity: 0.6 },
      { value: 1000, opacity: 0.9 },
    ],
  },
};

/** Set by the page from `?cpu=1`: every draw then asks for the CPU. */
let cpuAsked = false;

export function setCpuAsked(value: boolean): void {
  cpuAsked = value;
}

let initPromise: Promise<number> | undefined;

/** Whether a check of this page load has started Cornerstone. */
export const cornerstoneStarted = (): boolean => initPromise !== undefined;

/** Starts Cornerstone once; resolves the time `init` took. */
export function ensureCornerstone(): Promise<number> {
  initPromise ??= (async () => {
    const started = performance.now();

    // As the rendering check: each pane shows the only segmentation that
    // fits it, with no call of the page.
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
    registerSyntheticSeries();

    return performance.now() - started;
  })();

  return initPromise;
}

let volumesPromise: Promise<number> | undefined;

/** Builds the two synthetic volumes once; resolves the time it took. */
function ensureVolumes(): Promise<number> {
  volumesPromise ??= (async () => {
    await ensureCornerstone();

    const started = performance.now();

    for (const [volumeId, displaySetId, kind] of [
      [CT_VOLUME, CT_SET, 'ct'],
      [OVERLAY_VOLUME, OVERLAY_SET, 'overlay'],
    ] as const) {
      const imageIds = syntheticImageIds(kind);
      const volume = await volumeLoader.createAndCacheVolume(volumeId, {
        imageIds,
      });

      displaySetRegistry.add(displaySetId, { imageIds, volumeId });
      volume.load();
    }

    const loaded = () =>
      [CT_VOLUME, OVERLAY_VOLUME].every(
        (volumeId) =>
          (cache.getVolume(volumeId) as { loadStatus?: { loaded?: boolean } })
            ?.loadStatus?.loaded
      );

    for (let i = 0; i < 300 && !loaded(); i++) {
      await sleep(50);
    }

    if (!loaded()) {
      throw new CheckError('the synthetic volumes did not finish loading');
    }

    // The last image lands a few microtasks after the event; one task more.
    await sleep(0);

    return performance.now() - started;
  })();

  return volumesPromise;
}

/** Panes of the stage, one per label, each with its element for a viewport. */
function makePanes(stage: HTMLElement, labels: string[]): HTMLDivElement[] {
  stage.replaceChildren();

  return labels.map((label) => {
    const cell = document.createElement('div');
    const element = document.createElement('div');
    const caption = document.createElement('div');

    cell.className = 'dbg-pane';
    caption.className = 'dbg-pane-label';
    caption.textContent = label;
    // Inline, because a planar viewport sets `position: relative` on an
    // element that has no inline position.
    element.style.position = 'absolute';
    element.style.inset = '0';
    cell.append(element, caption);
    stage.append(cell);

    return element;
  });
}

/** Resolves true at the next render of the element, false after the wait. */
function waitForRender(element: HTMLElement, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (rendered: boolean) => {
      clearTimeout(timer);
      element.removeEventListener(Events.IMAGE_RENDERED, onRender);
      resolve(rendered);
    };
    const onRender = () => done(true);
    const timer = setTimeout(() => done(false), ms);

    element.addEventListener(Events.IMAGE_RENDERED, onRender);
  });
}

/** Resolves at the next event of the library, or rejects after the wait. */
function waitForEvent(name: string, ms: number): Promise<void> {
  let listener: () => void;

  return withTimeout(
    new Promise<void>((resolve) => {
      listener = () => resolve();
      eventTarget.addEventListener(name, listener);
    }),
    ms,
    name
  ).finally(() => eventTarget.removeEventListener(name, listener));
}

async function settle(): Promise<void> {
  await nextFrame();
  await nextFrame();
}

/**
 * The backend a draw asks for: none (the configured one, `auto` unless the
 * page has `?cpu=1`), or the CPU pinned.
 */
function backendOption(pinCpu: boolean) {
  return pinCpu || cpuAsked ? { renderBackend: RenderBackends.CPU } : {};
}

type Pane = {
  viewport: PlanarViewport;
  label: string;
  firstRenderMs?: number;
};

/** Mounts planar viewports showing display sets, and waits for their draws. */
async function mountPlanar(
  engine: RenderingEngine,
  elements: HTMLDivElement[],
  panes: Array<{
    label: string;
    displaySets: string[];
    orientation?: Enums.OrientationAxis;
    pinCpu?: boolean;
    looks?: Record<string, unknown>;
  }>
): Promise<Pane[]> {
  engine.setViewports(
    panes.map((pane, index) => ({
      viewportId: `pane${index}`,
      type: ViewportType.PLANAR,
      element: elements[index],
      defaultOptions: {
        orientation: pane.orientation ?? OrientationAxis.AXIAL,
        background: [0, 0, 0] as Types.Point3,
      },
    }))
  );

  return Promise.all(
    panes.map(async (pane, index) => {
      const viewport = engine.getViewport<PlanarViewport>(`pane${index}`);
      const started = performance.now();
      const rendered = waitForRender(viewport.element, 15000);

      await viewport.setDisplaySets(
        ...pane.displaySets.map((displaySetId) => ({
          displaySetId,
          options: {
            orientation: pane.orientation ?? OrientationAxis.AXIAL,
            ...backendOption(!!pane.pinCpu),
          },
        }))
      );

      for (const [displaySetId, look] of Object.entries(pane.looks ?? {})) {
        viewport.setDisplaySetAppearance(displaySetId, look);
      }

      viewport.render();
      const drew = await rendered;

      return {
        viewport,
        label: pane.label,
        firstRenderMs: drew ? performance.now() - started : undefined,
      };
    })
  );
}

function ctLayer(): ReferenceLayer {
  return { volume: cache.getVolume(CT_VOLUME), voiRange: CT_LOOK.voiRange };
}

function overlayLayer(): ReferenceLayer {
  return {
    volume: cache.getVolume(OVERLAY_VOLUME),
    voiRange: OVERLAY_LOOK.voiRange,
    colormap: {
      name: OVERLAY_LOOK.colormap.name,
      opacity: OVERLAY_LOOK.colormap.opacityMapping,
    },
  };
}

function reference(
  viewport: PlanarViewport,
  layers: ReferenceLayer[],
  extra: Partial<PaneReference> = {}
): PaneReference {
  return { viewport, layers, background: [0, 0, 0], ...extra };
}

/** The render paths of a viewport in a few words. */
function planOf(viewport: PlanarViewport): string {
  const layers = viewport.getRenderPlan?.() ?? [];

  return planWords({
    panes: [{ renderPlan: plain(layers) ?? [] }],
  } as unknown as Parameters<typeof planWords>[0]);
}

function backendOf(viewport: PlanarViewport): string {
  const draws = new Set(
    (viewport.getRenderPlan?.() ?? []).map((layer) => layer.draw)
  );

  return [...draws].join(', ') || 'nothing drawn';
}

function checkWords(check: PictureCheck): string {
  const parts: string[] = [check.verdict];

  if (check.correlation !== undefined) {
    parts.push(`correlation ${check.correlation}`);
  }

  if (check.meanError !== undefined) {
    parts.push(`mean error ${check.meanError}`);
  }

  if (check.labelmapDice !== undefined) {
    parts.push(`labelmap overlap ${check.labelmapDice}`);
  }

  return parts.join(', ');
}

/** The luma of a canvas at a common size, for comparing two panes. */
function lumaOf(canvas: HTMLCanvasElement, size = 128): Float32Array {
  const copy = document.createElement('canvas');
  copy.width = copy.height = size;
  const context = copy.getContext('2d', { willReadFrequently: true });
  context.drawImage(canvas, 0, 0, size, size);
  const data = context.getImageData(0, 0, size, size).data;
  const luma = new Float32Array(size * size);

  for (let i = 0; i < luma.length; i++) {
    luma[i] = (data[i * 4] + data[i * 4 + 1] + data[i * 4 + 2]) / 3;
  }

  return luma;
}

/** How alike two panes are: correlation, mean difference, share far off. */
function parity(a: HTMLCanvasElement, b: HTMLCanvasElement) {
  const x = lumaOf(a);
  const y = lumaOf(b);
  let meanX = 0;
  let meanY = 0;

  for (let i = 0; i < x.length; i++) {
    meanX += x[i];
    meanY += y[i];
  }

  meanX /= x.length;
  meanY /= y.length;

  let covariance = 0;
  let varianceX = 0;
  let varianceY = 0;
  let difference = 0;
  let far = 0;

  for (let i = 0; i < x.length; i++) {
    const dx = x[i] - meanX;
    const dy = y[i] - meanY;
    covariance += dx * dy;
    varianceX += dx * dx;
    varianceY += dy * dy;
    difference += Math.abs(x[i] - y[i]);

    if (Math.abs(x[i] - y[i]) > 16) {
      far++;
    }
  }

  return {
    correlation:
      varianceX && varianceY
        ? Number((covariance / Math.sqrt(varianceX * varianceY)).toFixed(3))
        : 0,
    meanDifference: Number((difference / x.length).toFixed(1)),
    farShare: Number((far / x.length).toFixed(3)),
  };
}

function engineId(name: string): string {
  return `cs3dDebug-${name}-${Math.random().toString(36).slice(2, 8)}`;
}

/** The ledger of GPU memory that Cornerstone keeps, and its image cache. */
export function ledger() {
  return {
    totalBytes: getGpuMemoryTotal(),
    byKind: getGpuMemoryByKind(),
    cacheBytes: cache.getCacheSize(),
  };
}

let ledgerAtStart: ReturnType<typeof ledger> | undefined;
/** The ledger at the end of each draw check, before its engine goes. */
const ledgerWithDraws = new Map<string, ReturnType<typeof ledger>>();
/** The draws of each engine, as the report names them. */
const ENGINE_LABELS: Record<string, string> = {
  planar: 'planar viewports',
  reformat: 'oblique planes',
  mip: 'MIPs',
  labelmap: 'labelmap',
  fusion: 'fusion',
  volume3d: '3D viewport',
  surface: 'surface',
  contextLoss: 'context loss',
  speed: 'draw benchmarks',
};

export function ledgerBeforeDraws() {
  return ledgerAtStart;
}

export function ledgersWithDraws() {
  return ledgerWithDraws;
}

/**
 * Cornerstone's own probe of its texture formats (a 3D texture sampled with
 * `texture()` into an RGBA8 target) against the page's 3D format check: a
 * format one finds working and the other not points at a fault of one probe,
 * which the rows of both name. A format the page failed for LINEAR alone,
 * which Cornerstone's probe reads right without filtering and does not pass
 * with linear filtering (`floatLinear` false for R32F), is one both probes
 * read alike: they agree, and the row says so.
 */
function compareWithPageProbes(
  capabilities: ReturnType<typeof getRenderingCapabilities>,
  results: CheckContext['results']
): { row: Row; disagreements: string[] } | undefined {
  const verdicts = results['textures.3d']?.facts?.verdicts as
    | Record<string, string>
    | undefined;

  if (!verdicts) {
    return undefined;
  }

  const flags = capabilities as unknown as Record<string, boolean>;
  const disagreements: string[] = [];
  const linearAgreements: string[] = [];

  for (const [name, flag, linearFlag] of PROBE_PAIRS) {
    const verdict = verdicts[name];
    const works = !!flags[flag];

    if (!verdict) {
      continue;
    }

    if (verdict === 'failed: LINEAR wrong' && works) {
      // Both read it right without filtering; only linear filtering is in
      // question, which Cornerstone's profile says whether it uses.
      if (flags[linearFlag]) {
        disagreements.push(probeLinearDisagreement(name, linearFlag));
      } else {
        linearAgreements.push(probeAgreement(name, flag, linearFlag));
      }
    } else if (works !== verdict.startsWith('passed')) {
      disagreements.push(
        `${name}: Cornerstone's probe ${works ? 'finds it working' : 'does not use it'} (${flag}), the page's ${verdict}`
      );
    }
  }

  return {
    row: {
      name: "Cornerstone's probe vs the page's 3D formats",
      ok: disagreements.length ? undefined : true,
      warn: disagreements.length > 0 || undefined,
      value: [
        disagreements.length ? disagreements.join('; ') : 'agree',
        ...linearAgreements,
      ].join('; '),
    },
    disagreements,
  };
}

/** What `init()` found and chose, and why. */
export async function checkCornerstoneInit(
  context?: CheckContext
): Promise<CheckOutcome> {
  const initMs = await ensureCornerstone();
  const capabilities = getRenderingCapabilities();
  const asked = getRenderBackend();
  const effective = getEffectiveRenderBackend();
  const configuration = getConfiguration();
  const planar = configuration.rendering?.planar ?? {};
  const status = getGpuMemoryStatus();
  const stored = getStoredRenderingCapabilities();
  const blocked = isWebGLBlocked();
  let why: string;

  if (asked !== 'auto') {
    why = `pinned '${asked}'${cpuAsked ? ' (?cpu=1)' : ''}`;
  } else if (!capabilities.webgl) {
    why = 'auto -> CPU (no WebGL2)';
  } else if (blocked) {
    why = 'auto -> CPU (WebGL blocked after crash)';
  } else {
    why = `auto -> GPU${capabilities.softwareRasterizer ? ' (software)' : ''}`;
  }

  ledgerAtStart = ledger();

  const formats: Array<[string, boolean]> = [
    ['norm16 (R16_SNORM)', capabilities.norm16],
    ['norm16 linear', capabilities.norm16Linear],
    ['unorm16 (R16)', capabilities.unorm16],
    ['unorm16 linear', capabilities.unorm16Linear],
    ['float (R32F)', capabilities.float],
    ['float linear', capabilities.floatLinear],
    ['half float (R16F)', capabilities.halfFloat],
    ['half float linear', capabilities.halfFloatLinear],
  ];
  const settings = getActiveGpuSettings() as unknown as Record<string, unknown>;
  const rows: Row[] = [
    { name: 'Version', value: version },
    { name: 'Init time', value: milliseconds(initMs) },
    { name: 'Backend requested', value: String(asked) },
    {
      name: 'Backend used',
      ok: effective === 'gpu' || cpuAsked,
      value: `${effective} (${why})`,
    },
    {
      name: 'Texture mode',
      value: String((planar as { textureMode?: string }).textureMode ?? 'auto'),
    },
    {
      name: 'Engine mode',
      value: String(configuration.rendering?.renderingEngineMode ?? 'default'),
    },
    {
      name: 'WebGL2 probe',
      ok: capabilities.webgl,
      value: String(capabilities.webgl),
    },
    {
      name: 'Software rasterizer',
      ok: !capabilities.softwareRasterizer,
      value: String(capabilities.softwareRasterizer),
    },
    { name: 'Max texture size', value: capabilities.maxTextureSize },
    { name: 'Max 3D texture size', value: capabilities.max3DTextureSize },
    {
      name: 'Fast canvas copy',
      value: String(capabilities.webglCanvasCopy),
    },
    {
      name: 'Drawable float textures',
      value: String(canRenderFloatTextures()),
    },
    ...formats.map(([name, value]) => ({
      name: `Format: ${name}`,
      ok: value,
      value: value ? 'used' : 'not used',
    })),
    { name: 'Renderer class', value: String(status.rendererClass) },
    {
      name: 'GPU memory limit',
      value: status.applies
        ? `${megabytes(status.limitBytes)} (${status.source}${status.hard ? ', hard' : ''})`
        : 'none',
    },
    { name: 'WebGL crash block', value: String(blocked) },
    {
      // The named decisions, the texture memory in whole MB: the exact
      // configured budget is a setting, not a measure of this device.
      name: 'GPU settings',
      value: settings
        ? [
            `id ${String(settings.id)}`,
            `maxTextureEdge ${Number(settings.maxTextureEdge)}`,
            `textureMemory ${Math.round(Number(settings.textureMemoryBytes) / 1e6)} MB`,
            `speed ${Number(settings.speed)}`,
          ].join(', ')
        : '',
    },
  ];

  const compared =
    context && capabilities.webgl
      ? compareWithPageProbes(capabilities, context.results)
      : undefined;

  if (compared) {
    rows.push(compared.row);
  }

  if (stored) {
    rows.push({
      name: 'Cached capabilities',
      value: `v${stored.probeVersion}; edge ${stored.edge?.reliable?.value ?? 'none'}${stored.edge?.failed ? `, failed ${stored.edge.failed.value}` : ''}`,
    });
  }

  const warnings: string[] = [];

  if (!cpuAsked && effective !== 'gpu') {
    warnings.push(`Cornerstone uses CPU rendering: ${why}.`);
  }

  if (capabilities.webgl && !capabilities.norm16 && !capabilities.halfFloat) {
    warnings.push(
      'Neither norm16 nor half-float textures work; 16-bit data uses 32-bit floats (2x memory).'
    );
  }

  // Real disagreements only: a format both probes read alike is none.
  if (compared?.disagreements.length) {
    warnings.push(
      "Cornerstone's own texture probe and the page's 3D format check disagree; one of the two probes is at fault, and their rows say how each read."
    );
  }

  return {
    status: warnings.length ? 'warning' : 'passed',
    summary: `${version}; ${why}`,
    rows,
    warnings,
    evidence: compared?.disagreements.length
      ? [compared.disagreements.join('; ')]
      : undefined,
    facts: {
      version,
      asked,
      effective,
      why,
      capabilities: plain(capabilities),
      ledgerBefore: ledgerAtStart,
    },
  };
}

/** A number to three significant figures, as the report gives an error. */
const significant = (value: number) => Number(value.toPrecision(3));

/** The library's own draw self-test of its texture formats. */
export async function checkSelfTest(): Promise<CheckOutcome> {
  await ensureCornerstone();

  const result = await utilities.runDrawSelfTest();
  const rows: Row[] = result.cases.map((testCase) => ({
    name: `${testCase.dataType} as ${testCase.textureFormat} (${testCase.filter})`,
    ok: testCase.passed,
    value: testCase.passed
      ? `ok (max err ${significant(testCase.maxError)})`
      : `${testCase.pixelsOff}/${testCase.pixelsChecked} px off, max err ${significant(testCase.maxError)}${testCase.note ? `; ${testCase.note}` : ''}`,
  }));

  rows.push(
    {
      name: 'Screen copy',
      ok: result.screenCopy?.passed,
      value: result.screenCopy
        ? `${result.screenCopy.method}, ${result.screenCopy.passed ? 'ok' : 'fail'}`
        : 'no 2D canvas',
    },
    {
      name: 'norm16 hidden on probe fail',
      value: String(result.norm16Hidden),
    },
    { name: 'Time', value: milliseconds(result.durationMs) }
  );

  // The library's error message is not kept: it is an exception's text.
  const stopped = result.error ? 'stopped with an error' : '';

  if (stopped) {
    rows.push({ name: 'Error', ok: false, value: stopped });
  }

  const failed = result.cases.filter((testCase) => !testCase.passed);

  return {
    status: result.passed ? 'passed' : 'failed',
    summary: result.passed
      ? `passed: ${result.cases.map((testCase) => testCase.textureFormat).join(', ')}`
      : `failed: ${failed.map((testCase) => testCase.dataType).join(', ') || stopped}`,
    rows,
    warnings: result.passed
      ? []
      : [
          `Cornerstone draw self-test failed${failed.length ? ` (${failed.map((testCase) => `${testCase.dataType} ${testCase.textureFormat}`).join(', ')})` : ''}${stopped ? `: ${stopped}` : ''}.`,
        ],
    facts: { passed: result.passed },
  };
}

/** Runs a draw check with an engine of its own and removes it after. */
async function withEngine(
  name: string,
  run: (engine: RenderingEngine) => Promise<CheckOutcome>
): Promise<CheckOutcome> {
  await ensureVolumes();

  const engine = new RenderingEngine(engineId(name));

  try {
    const outcome = await run(engine);

    ledgerWithDraws.set(ENGINE_LABELS[name] ?? name, ledger());

    return outcome;
  } finally {
    engine.destroy();
  }
}

/** A row of a picture check and whether it counts as drawn right. */
function pictureRow(name: string, pane: Pane, check: PictureCheck): Row {
  return {
    name,
    ok: check.verdict === 'match',
    value: `${checkWords(check)}; ${planOf(pane.viewport)}${pane.firstRenderMs !== undefined ? `; draw ${milliseconds(pane.firstRenderMs)}` : '; no draw'}`,
  };
}

/** A picture check in a few words: `match 0.994`, `overlap 0.99`. */
function shortWords(value: Row['value']): string {
  return String(value)
    .split(';')[0]
    .replace(', correlation ', ' ')
    .replace(/, mean error [\d.]+/, '')
    .replace('labelmap overlap', 'overlap');
}

function outcomeOf(
  rows: Row[],
  what: string,
  facts: Record<string, unknown> = {},
  summary?: string
): CheckOutcome {
  const failed = rows.filter((row) => row.ok === false);
  const judged = rows.filter((row) => row.ok !== undefined);

  return {
    status: failed.length ? 'failed' : 'passed',
    summary: failed.length
      ? `${failed.length}/${judged.length} failed: ${failed.map((row) => row.name).join(', ')}`
      : (summary ??
        judged
          .map((row) => `${row.name}: ${shortWords(row.value)}`)
          .join('; ')),
    rows,
    warnings: failed.map(
      (row) => `${what}: ${row.name} failed (${row.value}).`
    ),
    facts,
  };
}

/** A planar viewport on the backend `auto` chose and on the CPU, compared. */
export async function checkPlanarDraw(
  context: CheckContext
): Promise<CheckOutcome> {
  return withEngine('planar', async (engine) => {
    const elements = makePanes(context.stage, ['Chosen', 'CPU']);
    const [chosen, cpu] = await mountPlanar(engine, elements, [
      { label: 'chosen', displaySets: [CT_SET], looks: { [CT_SET]: CT_LOOK } },
      {
        label: 'cpu',
        displaySets: [CT_SET],
        pinCpu: true,
        looks: { [CT_SET]: CT_LOOK },
      },
    ]);

    await settle();

    const chosenCheck = checkPicture(
      reference(chosen.viewport, [ctLayer()]),
      false
    );
    const cpuCheck = checkPicture(reference(cpu.viewport, [ctLayer()]), false);
    const same = parity(chosen.viewport.getCanvas(), cpu.viewport.getCanvas());
    const rows: Row[] = [
      pictureRow(`Axial (${backendOf(chosen.viewport)})`, chosen, chosenCheck),
      pictureRow('Axial (CPU)', cpu, cpuCheck),
      {
        name: 'Backend vs CPU parity',
        ok: same.correlation >= 0.95,
        value: `corr ${same.correlation}, mean diff ${same.meanDifference}/255, ${Math.round(same.farShare * 100)}% >16 apart`,
      },
    ];

    return outcomeOf(rows, 'Planar viewport', {
      backend: backendOf(chosen.viewport),
      parity: same,
    });
  });
}

/** Rotates a vector about a unit axis (Rodrigues), the angle in degrees. */
function rotate(vector: Types.Point3, axis: Types.Point3, degrees: number) {
  const angle = (degrees * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const dot = axis[0] * vector[0] + axis[1] * vector[1] + axis[2] * vector[2];
  const cross = [
    axis[1] * vector[2] - axis[2] * vector[1],
    axis[2] * vector[0] - axis[0] * vector[2],
    axis[0] * vector[1] - axis[1] * vector[0],
  ];

  return [0, 1, 2].map(
    (i) => vector[i] * cos + cross[i] * sin + axis[i] * dot * (1 - cos)
  ) as Types.Point3;
}

/** Turns the plane of a pane about its up direction. */
function turn(viewport: PlanarViewport, degrees: number): void {
  const camera = viewport.getResolvedView()?.toICamera();
  const normal = camera.viewPlaneNormal as Types.Point3;
  const up = camera.viewUp as Types.Point3;

  viewport.setViewState({
    orientation: { viewPlaneNormal: rotate(normal, up, degrees), viewUp: up },
  });
}

/** An oblique plane, on the chosen backend and on the CPU. */
export async function checkReformat(
  context: CheckContext
): Promise<CheckOutcome> {
  return withEngine('reformat', async (engine) => {
    const elements = makePanes(context.stage, [
      'Oblique, chosen',
      'Oblique, CPU',
    ]);
    const panes = await mountPlanar(engine, elements, [
      {
        label: 'chosen',
        displaySets: [CT_SET],
        orientation: OrientationAxis.SAGITTAL,
        looks: { [CT_SET]: CT_LOOK },
      },
      {
        label: 'cpu',
        displaySets: [CT_SET],
        orientation: OrientationAxis.SAGITTAL,
        pinCpu: true,
        looks: { [CT_SET]: CT_LOOK },
      },
    ]);

    for (const pane of panes) {
      const started = performance.now();
      const rendered = waitForRender(pane.viewport.element, 8000);
      turn(pane.viewport, 25);
      pane.viewport.render();
      await rendered;
      pane.firstRenderMs = performance.now() - started;
    }

    await settle();

    const rows = panes.map((pane, index) =>
      pictureRow(
        index
          ? 'Oblique 25° (CPU)'
          : `Oblique 25° (${backendOf(pane.viewport)})`,
        pane,
        checkPicture(reference(pane.viewport, [ctLayer()]), false)
      )
    );

    return outcomeOf(rows, 'Oblique reformat');
  });
}

/** The diagonal of the CT phantom: a slab this thick covers all of it. */
function diagonal(): number {
  const spec = SYNTHETIC.ct;

  return Math.hypot(
    spec.columns * spec.spacing[0],
    spec.rows * spec.spacing[1],
    spec.slices * spec.spacing[2]
  );
}

/** A maximum intensity projection through the whole volume, both backends. */
export async function checkSlabMip(
  context: CheckContext
): Promise<CheckOutcome> {
  return withEngine('mip', async (engine) => {
    const thickness = diagonal();
    const look = {
      ...CT_LOOK,
      blendMode: BlendModes.MAXIMUM_INTENSITY_BLEND,
      slabThickness: thickness,
    };
    const elements = makePanes(context.stage, ['MIP, chosen', 'MIP, CPU']);
    const panes = await mountPlanar(engine, elements, [
      {
        label: 'chosen',
        displaySets: [CT_SET],
        orientation: OrientationAxis.CORONAL,
        looks: { [CT_SET]: look },
      },
      {
        label: 'cpu',
        displaySets: [CT_SET],
        orientation: OrientationAxis.CORONAL,
        pinCpu: true,
        looks: { [CT_SET]: look },
      },
    ]);

    await settle();
    // The look may land after the first draw: draw once more and wait.
    await Promise.all(
      panes.map((pane) => {
        const rendered = waitForRender(pane.viewport.element, 8000);
        pane.viewport.render();
        return rendered;
      })
    );
    await settle();

    const rows = panes.map((pane, index) =>
      pictureRow(
        index ? 'MIP (CPU)' : `MIP (${backendOf(pane.viewport)})`,
        pane,
        checkPicture(
          reference(pane.viewport, [ctLayer()], {
            mipSlabThickness: thickness,
          }),
          false
        )
      )
    );

    return outcomeOf(rows, 'MIP');
  });
}

/**
 * A labelmap of two segments on the CT grid, a ball and a shell round it,
 * for the time of one check: once added, it shows in every pane of the CT.
 */
async function withLabelmap<T>(run: () => Promise<T>): Promise<T> {
  await ensureVolumes();
  await addLabelmap();

  try {
    return await run();
  } finally {
    try {
      unload({ segmentationId: SEGMENTATION_ID });
    } catch {
      // Not added.
    }

    cache.removeVolumeLoadObject(SEGMENTATION_ID);
  }
}

async function addLabelmap(): Promise<void> {
  volumeLoader.createAndCacheDerivedLabelmapVolume(CT_VOLUME, {
    volumeId: SEGMENTATION_ID,
  });
  segmentation.addSegmentations([
    {
      segmentationId: SEGMENTATION_ID,
      segments: { 1: { label: 'Ball' }, 2: { label: 'Shell' } },
      representation: {
        type: toolsEnums.SegmentationRepresentations.Labelmap,
        data: { volumeId: SEGMENTATION_ID },
      },
    },
  ]);

  const shell =
    (inner: number, outer: number) =>
    ({ mask, dimensions }: { mask: Uint8Array; dimensions: Types.Point3 }) => {
      const [nx, ny, nz] = dimensions;

      for (let k = 0; k < nz; k++) {
        for (let j = 0; j < ny; j++) {
          for (let i = 0; i < nx; i++) {
            const radius = Math.hypot(
              (i - nx * 0.42) / (nx * 0.3),
              (j - ny * 0.5) / (ny * 0.3),
              (k - nz * 0.5) / (nz * 0.35)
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
      { target: mask.segment(1), operation: 'set', input: shell(0, 0.5) },
      { target: mask.segment(2), operation: 'set', input: shell(0.5, 1) },
    ],
    { recordHistory: false }
  );
}

/** A labelmap drawn with fill and outline, then with smooth edges. */
export async function checkLabelmap(
  context: CheckContext
): Promise<CheckOutcome> {
  return withLabelmap(() =>
    withEngine('labelmap', async (engine) => {
      const elements = makePanes(context.stage, ['Labelmap']);
      const [pane] = await mountPlanar(engine, elements, [
        {
          label: 'labelmap',
          displaySets: [CT_SET],
          looks: { [CT_SET]: CT_LOOK },
        },
      ]);
      const mask = segmentation
        .get(SEGMENTATION_ID)
        .display.forViewport(pane.viewport);
      const labelmap = cache.getVolume(SEGMENTATION_ID);
      const draw = async (style: Record<string, unknown>) => {
        const rendered = waitForRender(pane.viewport.element, 8000);
        mask.setStyle(style, toolsEnums.SegmentationRepresentations.Labelmap);
        pane.viewport.render();
        await rendered;
        await sleep(100);
        await settle();

        return checkPicture(
          reference(pane.viewport, [ctLayer()], { labelmap }),
          false
        );
      };
      const filled = await draw({
        renderFill: true,
        fillAlpha: 0.6,
        renderOutline: true,
        outlineWidth: 2,
        smoothEdges: false,
      });
      const smooth = await draw({ smoothEdges: true });

      return outcomeOf(
        [
          pictureRow('Fill and outline', pane, filled),
          pictureRow('Smooth edges', pane, smooth),
        ],
        'Labelmap'
      );
    })
  );
}

/** A colour layer over a grey one, as a PET over a CT. */
export async function checkFusion(
  context: CheckContext
): Promise<CheckOutcome> {
  return withEngine('fusion', async (engine) => {
    const elements = makePanes(context.stage, ['Fusion']);
    const [pane] = await mountPlanar(engine, elements, [
      {
        label: 'fusion',
        displaySets: [CT_SET, OVERLAY_SET],
        looks: { [CT_SET]: CT_LOOK, [OVERLAY_SET]: OVERLAY_LOOK },
      },
    ]);

    // The slice of the warm spot, so the colour shows.
    const rendered = waitForRender(pane.viewport.element, 8000);
    pane.viewport.scroll(10);
    pane.viewport.render();
    await rendered;
    await settle();

    const check = checkPicture(
      reference(pane.viewport, [ctLayer(), overlayLayer()]),
      false
    );

    return outcomeOf([pictureRow('Color over gray', pane, check)], 'Fusion');
  });
}

/** Statistics of a canvas that need no reference: one colour or a picture. */
function canvasStatistics(canvas: HTMLCanvasElement) {
  const luma = lumaOf(canvas, 96);
  let sum = 0;
  let sumSquares = 0;

  for (const value of luma) {
    sum += value;
    sumSquares += value * value;
  }

  const mean = sum / luma.length;

  return {
    mean: Number(mean.toFixed(1)),
    std: Number(
      Math.sqrt(Math.max(0, sumSquares / luma.length - mean * mean)).toFixed(1)
    ),
  };
}

type Viewport3D = Types.IViewport & {
  setDisplaySets: (
    ...entries: Array<{ displaySetId: string }>
  ) => Promise<unknown>;
  setDisplaySetAppearance: (id: string, look: Record<string, unknown>) => void;
  getCanvas: () => HTMLCanvasElement;
};

/** Mounts a 3D viewport with the phantom in a preset and waits for it. */
async function mountVolume3d(
  engine: RenderingEngine,
  element: HTMLDivElement
): Promise<{ viewport: Viewport3D; drew: boolean; ms: number }> {
  engine.setViewports([
    {
      viewportId: 'volume3d',
      type: ViewportType.VOLUME_3D,
      element,
      defaultOptions: {
        orientation: OrientationAxis.CORONAL,
        background: [0, 0, 0] as Types.Point3,
      },
    },
  ]);

  const viewport = engine.getViewport('volume3d') as unknown as Viewport3D;
  const started = performance.now();
  const rendered = waitForRender(viewport.element, 15000);

  await viewport.setDisplaySets({ displaySetId: CT_SET });
  viewport.setDisplaySetAppearance(CT_SET, { preset: 'CT-Bone' });
  viewport.render();

  const drew = await rendered;
  const ms = performance.now() - started;

  await sleep(200);
  await settle();

  return { viewport, drew, ms };
}

/** A 3D viewport (always WebGL2) that renders the phantom with a preset. */
export async function checkVolume3d(
  context: CheckContext
): Promise<CheckOutcome> {
  if (!getRenderingCapabilities().webgl) {
    return { status: 'skipped', summary: 'needs WebGL2' };
  }

  return withEngine('volume3d', async (engine) => {
    const [element] = makePanes(context.stage, ['3D']);
    const { viewport, drew, ms } = await mountVolume3d(engine, element);
    const statistics = canvasStatistics(viewport.getCanvas());
    const picture = statistics.std > 4;

    return {
      status: drew && picture ? 'passed' : 'failed',
      summary: drew
        ? `${picture ? 'rendered' : 'blank'} in ${milliseconds(ms)}`
        : 'did not render',
      rows: [
        {
          name: 'Rendered',
          ok: drew,
          value: drew ? milliseconds(ms) : 'no render event',
        },
        {
          name: 'Non-blank',
          ok: picture,
          value: `mean ${statistics.mean} +/- ${statistics.std}`,
        },
      ],
      warnings:
        drew && picture
          ? []
          : ['3D viewport failed to draw; volume rendering unavailable.'],
    };
  });
}

/**
 * The labelmap turned into a surface by PolySeg in a 3D viewport. The time
 * is the conversion and the first draw of the surface.
 */
export async function checkSurface(
  context: CheckContext
): Promise<CheckOutcome> {
  if (!getRenderingCapabilities().webgl) {
    return {
      status: 'skipped',
      summary: 'needs WebGL2',
    };
  }

  return withLabelmap(() =>
    withEngine('surface', async (engine) => {
      const [element] = makePanes(context.stage, ['Surface']);
      const { viewport } = await mountVolume3d(engine, element);
      const before = lumaOf(viewport.getCanvas(), 96);
      const started = performance.now();
      const mask = segmentation.get(SEGMENTATION_ID);

      context.progress('PolySeg: converting');
      mask.display
        .forViewport(viewport as unknown as PlanarViewport)
        .setRepresentation(toolsEnums.SegmentationRepresentations.Surface);

      const surfaceIds = () =>
        (
          segmentation.state.getSegmentation(SEGMENTATION_ID)
            ?.representationData as {
            Surface?: { geometryIds?: Map<number, string> };
          }
        )?.Surface?.geometryIds;

      while (!surfaceIds()?.size && context.timeLeft() > 4000) {
        await sleep(50);
      }

      const converted = performance.now() - started;
      const ids = surfaceIds();

      if (!ids?.size) {
        return {
          status: 'failed',
          summary: `no surface after ${milliseconds(converted)}`,
          rows: [
            {
              name: 'PolySeg conversion',
              ok: false,
              value: 'no surface created',
            },
          ],
          warnings: ['PolySeg failed to convert labelmap to surface.'],
        };
      }

      const rendered = waitForRender(viewport.element, 8000);
      viewport.render();
      await rendered;
      await sleep(200);
      await settle();

      const drawn = performance.now() - started;
      const after = lumaOf(viewport.getCanvas(), 96);
      let changed = 0;

      for (let i = 0; i < after.length; i++) {
        if (Math.abs(after[i] - before[i]) > 12) {
          changed++;
        }
      }

      const share = changed / after.length;
      let points = 0;

      for (const geometryId of ids.values()) {
        const surface = cache.getGeometry(geometryId)?.data as
          | { points?: ArrayLike<number> }
          | undefined;
        points += (surface?.points?.length ?? 0) / 3;
      }

      const shows = share > 0.01;

      return {
        status: shows ? 'passed' : 'failed',
        summary: `PolySeg ${milliseconds(converted)}; ${shows ? 'visible' : 'not visible'}`,
        rows: [
          {
            name: 'PolySeg conversion',
            ok: true,
            value: `${ids.size} surfaces, ${points} points, ${milliseconds(converted)}`,
          },
          {
            name: 'Visible in 3D',
            ok: shows,
            value: `${Math.round(share * 100)}% pixels changed; drawn at ${milliseconds(drawn)}`,
          },
        ],
        warnings: shows
          ? []
          : ['PolySeg surface did not appear in 3D viewport.'],
        facts: { polySegMs: converted },
      };
    })
  );
}

/**
 * Loses the WebGL contexts of a rendering engine with WEBGL_lose_context,
 * holds them lost, restores them, and checks that Cornerstone draws the
 * same picture again by itself.
 */
export async function checkCornerstoneContextLoss(
  context: CheckContext
): Promise<CheckOutcome> {
  if (cpuAsked || !getRenderingCapabilities().webgl) {
    return { status: 'skipped', summary: 'no GPU context' };
  }

  await ensureVolumes();

  const since = performance.now();

  return withEngine('contextLoss', async (engine) => {
    const elements = makePanes(context.stage, ['Context loss']);
    const [pane] = await mountPlanar(engine, elements, [
      { label: 'loss', displaySets: [CT_SET], looks: { [CT_SET]: CT_LOOK } },
    ]);

    await settle();

    const before = checkPicture(reference(pane.viewport, [ctLayer()]), false);
    const extensions = liveContextsSince(since)
      .map((gl) => gl.getExtension('WEBGL_lose_context'))
      .filter(Boolean);
    const rows: Row[] = [pictureRow('Before', pane, before)];

    if (!extensions.length) {
      return {
        status: 'skipped',
        summary: 'no WebGL context found',
        rows,
      };
    }

    try {
      const lostEvent = waitForEvent(Events.WEBGL_CONTEXT_LOST, 5000);
      const lostAt = performance.now();
      extensions.forEach((extension) => extension.loseContext());
      await lostEvent;
      rows.push({
        name: 'Lost',
        ok: true,
        value: `${extensions.length} contexts, ${milliseconds(performance.now() - lostAt)}`,
      });

      // While the GPU is gone a render must not throw; 'auto' draws on the CPU.
      pane.viewport.render();
      await sleep(600);
      rows.push({
        name: 'While lost',
        value: `plan: ${planOf(pane.viewport)}`,
      });

      const restoredEvent = waitForEvent(Events.WEBGL_CONTEXT_RESTORED, 8000);
      const restoredAt = performance.now();
      const redrawn = waitForRender(pane.viewport.element, 8000);
      extensions.forEach((extension) => extension.restoreContext());
      await restoredEvent;

      const byItself = await redrawn;

      if (!byItself) {
        pane.viewport.render();
        await waitForRender(pane.viewport.element, 4000);
      }

      await sleep(200);
      await settle();

      const after = checkPicture(reference(pane.viewport, [ctLayer()]), false);
      rows.push(
        {
          name: 'Restored',
          ok: true,
          value: milliseconds(performance.now() - restoredAt),
        },
        {
          name: 'Auto-redraw',
          ok: byItself,
          value: byItself ? 'yes' : 'no (needed manual render)',
        },
        pictureRow('After', pane, after)
      );
    } catch (error) {
      rows.push({
        name: 'Loss and restore',
        ok: false,
        value: errorText(error),
      });
    }

    const after = rows.find((row) => row.name === 'After');
    const byItself = rows.find((row) => row.name === 'Auto-redraw');

    return outcomeOf(
      rows,
      'Context loss',
      {},
      `restored; auto-redraw ${byItself?.ok ? 'yes' : 'no'}; after: ${after ? shortWords(after.value) : 'none'}`
    );
  });
}

/**
 * How far a scenario got, from the mark that its frame writes every second:
 * the stage, its detail ("812 of 1232 images") and the image cache.
 */
export function markWords(mark: ActiveScenario): string {
  return [
    mark.stage.replace(/^\d+:/, ''),
    mark.detail,
    mark.cacheBytes !== undefined &&
      `image cache ${megabytes(mark.cacheBytes)}`,
  ]
    .filter(Boolean)
    .join(', ');
}

/**
 * The window in which CI runs the check page's tests. Every scene runs in a
 * frame of this size, shown scaled down, so its panes have the same size on
 * every device. In a phone's panel the panes of a whole-body series are too
 * small for the picture check: there a sagittal pane's verdict changed with
 * one pixel of width (0.896 to 0.99 against the 0.9 rule), while at this
 * size every pane scores 0.999.
 */
const TAB_WIDTH = 1280;
const TAB_HEIGHT = 800;

/** Shows the frame at the size of that window, in a box of its scaled size. */
function showInTabSize(frame: HTMLIFrameElement, stage: HTMLElement): void {
  const box = document.createElement('div');

  frame.classList.add('dbg-frame-tab');
  frame.style.width = `${TAB_WIDTH}px`;
  frame.style.height = `${TAB_HEIGHT}px`;
  box.className = 'dbg-frame-box';
  box.append(frame);
  // In the stage first: an empty stage is not shown, so it has no width.
  stage.replaceChildren(box);

  // Kept in view at the bottom of the screen, as Safari pauses a frame out
  // of view: no taller than most of the window.
  const scale = Math.min(
    1,
    stage.clientWidth / TAB_WIDTH,
    (innerHeight * 0.6) / TAB_HEIGHT
  );

  frame.style.transform = `scale(${scale})`;
  box.style.width = `${Math.floor(TAB_WIDTH * scale)}px`;
  box.style.height = `${Math.floor(TAB_HEIGHT * scale)}px`;
}

/** How long the scene of a frame may take to let go of what it holds. */
const RELEASE_LIMIT_MS = 3000;
/** How long about:blank may take to replace the scene in its frame. */
const BLANK_LIMIT_MS = 2000;
/**
 * How long after a scene's frame is gone the next scene starts: the browser
 * collects the old scene's page then, not while the new scene starts.
 */
const SCENE_SETTLE_MS = 1000;

/** When the frame of the last scene was removed (`performance.now()`). */
let frameEndedAt: number | undefined;

/**
 * Ends the frame of a scene: it waits until the scene has let go of its
 * engine, its images and its workers (`renderingCheckReleased`; a scene that
 * timed out may never say so), loads about:blank in the frame, which unloads
 * the scene's page, and removes the frame. A removed frame stays in memory
 * until the browser collects it, seconds later.
 */
async function endFrame(frame: HTMLIFrameElement): Promise<void> {
  const released = () => {
    try {
      return (
        frame.contentDocument?.body?.dataset.renderingCheckReleased === 'yes'
      );
    } catch {
      return false;
    }
  };

  for (
    let waited = 0;
    waited < RELEASE_LIMIT_MS && !released();
    waited += 100
  ) {
    await sleep(100);
  }

  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, BLANK_LIMIT_MS);

    frame.addEventListener(
      'load',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true }
    );
    frame.src = 'about:blank';
  });
  frame.remove();
  frameEndedAt = performance.now();
}

/**
 * Makes room before a scene, which loads a real series: this page's decode
 * workers go, idle since the decode checks and each holding its own copy of
 * the scripts and codecs (a later decode of this page makes them again), and
 * the scene waits until the frame of the scene before it has been gone for
 * `SCENE_SETTLE_MS`. On an iPhone the next scene's start on top of the
 * memory of the last one stopped the tab.
 */
async function makeRoomForScene(): Promise<void> {
  if (cornerstoneStarted()) {
    getWebWorkerManager().terminate('dicomImageLoader');
  }

  const left =
    frameEndedAt === undefined
      ? 0
      : SCENE_SETTLE_MS - (performance.now() - frameEndedAt);

  if (left > 0) {
    await sleep(left);
  }
}

/** The run under which the rendering check's scenarios store results. */
let scenarioRunId: string | undefined;

export function setScenarioRunId(runId: string): void {
  scenarioRunId = runId;
}

/**
 * Runs one scenario of the rendering check in a frame of this page and reads
 * its stored result. The frame goes when the scenario ends.
 */
export function scenarioCheck(scenarioId: string) {
  return async (context: CheckContext): Promise<CheckOutcome> => {
    const scenario = getScenario(scenarioId);
    const runId = scenarioRunId ?? 'debug';

    if (!scenario) {
      return { status: 'skipped', summary: 'no such scenario' };
    }

    await makeRoomForScene();

    const frame = document.createElement('iframe');

    frame.className = 'dbg-frame';
    frame.title = scenario.title;
    frame.src = scenarioUrl(scenario.id, {
      runId,
      queue: [],
      auto: true,
      cpu: cpuAsked,
      texture3d: false,
      returnToList: false,
    });
    showInTabSize(frame, context.stage);

    // The page takes error codes from this frame alone while it runs.
    setReportingFrame(frame);

    const started = performance.now();
    // The stored result rebuilt from what the check keeps of it, and only
    // the result of this run's scene, stored by a frame of this version:
    // anything else of it is not read.
    const read = () =>
      sceneRecordOf(
        loadResult(runId, scenario.id),
        runId,
        scenario,
        SCENES,
        version
      );
    let result = read();

    while (!result && context.timeLeft() > 1000) {
      await sleep(500);
      result = read();

      const active = sceneMarkOf(
        getActive(runId, scenario.id),
        runId,
        scenario.id
      );

      if (active) {
        context.progress(markWords(active));
      }
    }

    await endFrame(frame);
    setReportingFrame(undefined);

    if (!result) {
      return {
        status: 'failed',
        summary: `no result after ${milliseconds(performance.now() - started)}`,
        warnings: [`Scenario "${scenario.title}" timed out.`],
      };
    }

    const { timings, interactions } = result;
    const memory = result.memory.afterLoad as
      | { gpuLedgerBytes?: number; cacheBytes?: number }
      | undefined;
    const rows: Row[] = [
      {
        name: 'Status',
        ok: result.status === 'rendered',
        value: result.status,
      },
      ...(result.reason ? [{ name: 'Why', value: result.reason }] : []),
      {
        name: 'Times',
        value: [
          timings.metadataMs !== undefined &&
            `metadata ${milliseconds(timings.metadataMs)}`,
          timings.firstPictureMs !== undefined &&
            `first picture ${milliseconds(timings.firstPictureMs)}`,
          timings.loadedMs !== undefined &&
            `loaded ${milliseconds(timings.loadedMs)}`,
          timings.selfTestMs !== undefined &&
            `self-test ${milliseconds(timings.selfTestMs)}`,
          `whole ${milliseconds(result.durationMs)}`,
        ]
          .filter(Boolean)
          .join(', '),
      },
      {
        name: 'Step median',
        value:
          [
            interactions.scroll && `scroll ${interactions.scroll.medianMs} ms`,
            interactions.reformat &&
              `oblique ${interactions.reformat.medianMs} ms`,
            interactions.rotate &&
              `MIP turn ${interactions.rotate.medianMs} ms`,
          ]
            .filter(Boolean)
            .join(', ') || 'none',
      },
      ...(result.panes.length
        ? [{ name: 'Render paths', value: planWords(result) }]
        : []),
      ...result.panes.map((pane) => ({
        name: `Pane ${pane.label}`,
        ok: pane.passed,
        value: `${pane.check?.verdict ?? 'no check'}${pane.check?.correlation !== undefined ? ` ${pane.check.correlation}` : ''}${pane.obliqueCheck ? `; oblique ${pane.obliqueCheck.verdict}${pane.obliqueCheck.correlation !== undefined ? ` ${pane.obliqueCheck.correlation}` : ''}` : ''}`,
      })),
      ...(memory
        ? [
            {
              name: 'Memory after load',
              value: `GPU ledger ${megabytes(memory.gpuLedgerBytes)}, image cache ${megabytes(memory.cacheBytes)}`,
            },
          ]
        : []),
      {
        name: 'Events',
        value: `context lost ${result.events.contextLost}, render path errors ${result.events.renderPathErrors.length}, image load failures ${result.events.imageLoadFailures}, errors ${result.errors.length}`,
      },
    ];

    if (result.wasHidden) {
      rows.push({
        name: 'Note',
        value: 'tab was hidden; timings unreliable',
      });
    }

    const status =
      result.status === 'rendered'
        ? 'passed'
        : result.status === 'partial'
          ? 'warning'
          : 'failed';

    return {
      status,
      summary: `${result.status}${timings.firstPictureMs !== undefined ? `; first picture ${milliseconds(timings.firstPictureMs)}` : ''}${timings.loadedMs !== undefined ? `, loaded ${milliseconds(timings.loadedMs)}` : ''}`,
      rows,
      warnings:
        status === 'passed'
          ? []
          : [
              `Scenario "${scenario.title}": ${result.status}${result.reason ? ` (${result.reason})` : ''}`,
            ],
      facts: { scenarioId: scenario.id, status: result.status },
    };
  };
}

/**
 * Times of drawing: scroll steps and turns of a MIP on the chosen backend and
 * on the CPU, each from the call to the next render.
 */
export async function checkDrawSpeed(
  context: CheckContext
): Promise<CheckOutcome> {
  return withEngine('speed', async (engine) => {
    const elements = makePanes(context.stage, ['Steps, chosen', 'Steps, CPU']);
    const panes = await mountPlanar(engine, elements, [
      { label: 'chosen', displaySets: [CT_SET], looks: { [CT_SET]: CT_LOOK } },
      {
        label: 'cpu',
        displaySets: [CT_SET],
        pinCpu: true,
        looks: { [CT_SET]: CT_LOOK },
      },
    ]);
    const rows: Row[] = [];
    const steps = async (
      pane: Pane,
      count: number,
      step: (index: number) => void
    ) => {
      const times: number[] = [];
      let missed = 0;

      for (let index = 0; index < count; index++) {
        const started = performance.now();
        const rendered = waitForRender(pane.viewport.element, 3000);
        step(index);
        pane.viewport.render();

        if (!(await rendered)) {
          missed++;
        }

        times.push(performance.now() - started);
      }

      const stats = timeStats(times);

      return `median ${milliseconds(stats.median)}, p95 ${milliseconds(stats.p95)}, max ${milliseconds(stats.max)}${missed ? `, ${missed} missed` : ''}`;
    };

    for (const [index, pane] of panes.entries()) {
      const name = index ? 'CPU' : backendOf(pane.viewport);

      context.progress(`scroll on ${name}`);
      rows.push({
        name: `Scroll ${name} (30 steps)`,
        value: await steps(pane, 30, (step) =>
          pane.viewport.scroll(step < 15 ? 1 : -1)
        ),
      });
    }

    for (const [index, pane] of panes.entries()) {
      pane.viewport.setDisplaySetAppearance(CT_SET, {
        ...CT_LOOK,
        blendMode: BlendModes.MAXIMUM_INTENSITY_BLEND,
        slabThickness: diagonal(),
      });

      const name = index ? 'CPU' : backendOf(pane.viewport);

      context.progress(`MIP turn on ${name}`);
      rows.push({
        name: `MIP turn ${name} (12 x 15°)`,
        value: await steps(pane, 12, () => turn(pane.viewport, 15)),
      });
    }

    return {
      status: 'passed',
      summary: rows
        .map(
          (row) =>
            `${row.name.split(' (')[0]}: ${String(row.value).split(',')[0]}`
        )
        .join('; '),
      rows,
    };
  });
}

/**
 * The volume sampler that draws planes on the CPU, on an oblique plane: wide
 * enough for its WebAssembly vector path, and narrower than that path takes
 * (under 128 pixels), so the second time is the scalar path.
 */
export async function checkReslicer(): Promise<CheckOutcome> {
  await ensureVolumes();

  const volume = cache.getVolume(CT_VOLUME);
  const spec = SYNTHETIC.ct;
  const centre = voxelCentre(
    spec,
    (spec.columns - 1) / 2,
    (spec.rows - 1) / 2,
    (spec.slices - 1) / 2
  );
  const angle = (20 * Math.PI) / 180;
  const xDirection: Types.Point3 = [Math.cos(angle), 0, -Math.sin(angle)];
  const yDirection: Types.Point3 = [0, 1, 0];
  const zDirection: Types.Point3 = [Math.sin(angle), 0, Math.cos(angle)];
  const sample = (width: number, height: number) => {
    const spacing = 1.2;
    const origin = [0, 1, 2].map(
      (axis) =>
        centre[axis] -
        xDirection[axis] * spacing * (width / 2) -
        yDirection[axis] * spacing * (height / 2)
    ) as Types.Point3;
    const geometry = {
      origin,
      xDirection,
      yDirection,
      zDirection,
      spacing: [spacing, spacing] as Types.Point2,
      width,
      height,
      sliceIndex: Math.round((spec.slices - 1) / 2),
    };
    const times: number[] = [];

    for (let i = 0; i < 12; i++) {
      const started = performance.now();
      utilities.sampleVolumeSlice({
        volume,
        geometry,
        interpolationType: Enums.InterpolationType.LINEAR,
      });
      times.push(performance.now() - started);
    }

    const { median } = timeStats(times.slice(2));

    return { median, perMegapixel: (median / (width * height)) * 1e6 };
  };
  const vector = sample(256, 256);
  const scalar = sample(112, 256);
  const ratio = scalar.perMegapixel / (vector.perMegapixel || 1);

  return {
    status: 'passed',
    summary: `${milliseconds(vector.perMegapixel)}/MP wide, ${milliseconds(scalar.perMegapixel)}/MP narrow (${ratio.toFixed(1)}x)`,
    rows: [
      {
        name: 'Oblique 256 x 256 (SIMD vector)',
        value: `${milliseconds(vector.median)}/plane, ${milliseconds(vector.perMegapixel)}/MP`,
      },
      {
        name: 'Oblique 112 x 256 (scalar)',
        value: `${milliseconds(scalar.median)}/plane, ${milliseconds(scalar.perMegapixel)}/MP`,
      },
      {
        name: 'Scalar / vector ratio',
        value: `${ratio.toFixed(2)}x${ratio < 1.2 ? ' (no speedup)' : ''}`,
      },
    ],
  };
}
