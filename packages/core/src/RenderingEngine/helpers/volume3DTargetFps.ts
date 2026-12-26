import type EngineViewport from '../EngineViewport';
import {
  getEnabledElementByIds,
  getEnabledElementByViewportId,
} from '../../getEnabledElement';
import { getConfiguration, getLossyDownsampling } from '../../init';
import ViewportType from '../../enums/ViewportType';
import RenderingEngineModeEnum from '../../enums/RenderingEngineModeEnum';
import clamp from '../../utilities/clamp';
import type { IViewport } from '../../types/IViewport';
import type { ActorEntry } from '../../types/IActor';
import {
  AGGRESSIVE_START_BUDGET_FRAC,
  createFpsBudget,
  HARD_MIN_BUDGET_PX,
  normalizeTargetFps,
  resolveTargetedLod,
  updateEmaMs,
  type FpsBudget,
  type LodProfile,
  type ResolvedLod,
} from './fpsBudgetController';

export {
  VOLUME_3D_DEFAULT_TARGET_FPS,
  VOLUME_3D_MIN_TARGET_FPS,
  VOLUME_3D_MAX_TARGET_FPS,
} from './fpsBudgetController';

/** Fixed interactive sample-distance factor (legacy rotate ×2). */
export const VOLUME_3D_DEFAULT_INTERACTIVE_SAMPLE_DISTANCE_FACTOR = 2;

/** The policy that is in effect; derived from the enabled flag and the engine. */
export type Volume3DInteractiveQualityPolicy =
  | 'fixedSampleDistance'
  | 'targetFps';

export type Volume3DTargetFpsPhase =
  | 'idle'
  | 'learn'
  | 'hold'
  | 'steer'
  | 'settled';

export type Volume3DTargetFpsSnapshot = {
  enabled: boolean;
  policy: Volume3DInteractiveQualityPolicy;
  interacting: boolean;
  phase: Volume3DTargetFpsPhase;
  targetFps: number;
  targetMs: number;
  /** Frame rate that the measured render cost allows (1000 / emaMs). */
  emaFps: number;
  /** EMA of the render cost of one interactive frame. */
  emaMs: number;
  budgetPx: number;
  minPx: number;
  maxPx: number;
  lastGoodBudgetPx: number;
  scale: number;
  steps: number;
  sampleDistance: number;
  dragFrames: number;
  budgetHoldFrames: number;
};

/** Throttle budget steering while still sampling every frame. */
const BUDGET_UPDATE_INTERVAL_MS = 500;
/** After resume, only allow shrink for this many budget samples. */
const RESUME_SHRINK_ONLY_FRAMES = 4;
/** Freeze budget this many frames after a large shrink. */
const BUDGET_HOLD_AFTER_SHRINK = 2;
/** Aggressive learn window after target FPS changes. */
const AGGRESSIVE_WINDOW_MS = 2000;

/** Nominal interactive step count for VTK sample-distance LOD. */
const INTERACTIVE_FULL_STEPS = 136;
const INTERACTIVE_MIN_SCALE = 0.35;

type ShaderReplacement = {
  shaderType: string;
  originalValue: string;
  replacementValue: string;
  replaceFirst: boolean;
  replaceAll: boolean;
};

type VolumeMapperLike = {
  getSampleDistance?: () => number;
  setSampleDistance?: (distance: number) => void;
  getInputData?: () => { getBounds?: () => number[] } | undefined;
  getViewSpecificProperties?: () => {
    OpenGL?: { ShaderReplacements?: ShaderReplacement[] };
  };
};

type MapperSampleDistance = {
  mapper: VolumeMapperLike;
  baselineSampleDistance: number;
  /** The pin of the shader sample count while a drag runs; null when none. */
  pin: ShaderReplacement | null;
};

type PresentSize = { renderWidth: number; renderHeight: number; scale: number };

type Volume3DTargetFpsEntry = {
  /** Per-viewport override; undefined follows the rendering configuration. */
  targetFpsOverride: number | undefined;
  /** The target that the budget uses now; a change re-arms learning. */
  appliedTargetFps: number;
  /** True when Target FPS is on (the default); false selects the fixed factor. */
  enabled: boolean;
  interacting: boolean;
  fpsBudget: FpsBudget;
  emaMs: number;
  /** True after a Target FPS frame was drawn and before its cost is recorded. */
  timedFrame: boolean;
  lastBudgetUpdateAtMs: number;
  /** Render samples since the last budget.update in this drag. */
  samplesSinceUpdate: number;
  dragFrameCount: number;
  budgetHoldFrames: number;
  lastGoodBudgetPx: number;
  aggressiveUntilMs: number;
  skipNextSample: boolean;
  lastUpdateSettled: boolean;
  baselineMappers: MapperSampleDistance[];
  lastLod: ResolvedLod;
  lastPresentSize: PresentSize | null;
};

/**
 * State per viewport instance. A re-created viewport with the same id gets a
 * new entry, and two rendering engines with the same viewport id never share.
 */
const entries = new WeakMap<IViewport, Volume3DTargetFpsEntry>();

const interactiveProfile: LodProfile = {
  minimumScale: INTERACTIVE_MIN_SCALE,
  maximumScale: 1,
  steps: INTERACTIVE_FULL_STEPS,
};

function isVolume3DViewport(viewport: IViewport | undefined): boolean {
  return viewport?.type === ViewportType.VOLUME_3D;
}

function resolveViewport(
  viewportId: string,
  renderingEngineId?: string
): IViewport | undefined {
  const enabledElement = renderingEngineId
    ? getEnabledElementByIds(viewportId, renderingEngineId)
    : getEnabledElementByViewportId(viewportId);
  const viewport = enabledElement?.viewport;
  return isVolume3DViewport(viewport) ? viewport : undefined;
}

/** `rendering.volumeRendering.interactiveTargetFps`, clamped to 1–60. */
function getConfiguredTargetFps(): number {
  return normalizeTargetFps(
    getConfiguration().rendering?.volumeRendering?.interactiveTargetFps
  );
}

function resolveTargetFps(entry: Volume3DTargetFpsEntry): number {
  return entry.targetFpsOverride ?? getConfiguredTargetFps();
}

/** Apply a changed target (override or configuration) to the budget. */
function syncTargetFps(entry: Volume3DTargetFpsEntry) {
  const fps = resolveTargetFps(entry);
  if (fps === entry.appliedTargetFps) {
    return;
  }
  entry.appliedTargetFps = fps;
  entry.fpsBudget.targetMs = 1000 / fps;
  rearmLearning(entry);
}

function nativePixelsOf(viewport: IViewport): number {
  const { sWidth, sHeight } = viewport as EngineViewport;
  return Math.max(1, (sWidth || 1) * (sHeight || 1));
}

function ensureEntry(
  viewport: IViewport | undefined
): Volume3DTargetFpsEntry | undefined {
  if (!isVolume3DViewport(viewport)) {
    return undefined;
  }
  const existing = entries.get(viewport);
  if (existing) {
    return existing;
  }

  const maxPx = nativePixelsOf(viewport);
  const minPx = HARD_MIN_BUDGET_PX;
  const startPx = Math.max(
    minPx,
    Math.round(maxPx * AGGRESSIVE_START_BUDGET_FRAC)
  );
  const targetFps = getConfiguredTargetFps();
  const entry: Volume3DTargetFpsEntry = {
    targetFpsOverride: undefined,
    appliedTargetFps: targetFps,
    enabled: true,
    interacting: false,
    fpsBudget: createFpsBudget({
      targetMs: 1000 / targetFps,
      minPx,
      maxPx,
      startPx,
    }),
    emaMs: 0,
    timedFrame: false,
    lastBudgetUpdateAtMs: 0,
    samplesSinceUpdate: 0,
    dragFrameCount: 0,
    budgetHoldFrames: 0,
    lastGoodBudgetPx: 0,
    aggressiveUntilMs: 0,
    skipNextSample: false,
    lastUpdateSettled: false,
    baselineMappers: [],
    lastLod: {
      scale: 1,
      steps: INTERACTIVE_FULL_STEPS,
      budgetPx: startPx,
    },
    lastPresentSize: null,
  };
  entries.set(viewport, entry);
  return entry;
}

function syncBudgetLimits(entry: Volume3DTargetFpsEntry, viewport: IViewport) {
  const budget = entry.fpsBudget;
  budget.maxPx = Math.max(HARD_MIN_BUDGET_PX, nativePixelsOf(viewport));
  budget.minPx = HARD_MIN_BUDGET_PX;
  budget.budgetPx = clamp(budget.budgetPx, budget.minPx, budget.maxPx);
  if (entry.lastGoodBudgetPx > 0) {
    entry.lastGoodBudgetPx = clamp(
      entry.lastGoodBudgetPx,
      budget.minPx,
      budget.maxPx
    );
  }
}

/** Volume mappers of the viewport that support a sample distance. */
function getSampleDistanceMappers(viewport: IViewport): VolumeMapperLike[] {
  const actors =
    (viewport as { getActors?: () => ActorEntry[] }).getActors?.() ?? [];
  const mappers: VolumeMapperLike[] = [];
  for (const actorEntry of actors) {
    const actor = actorEntry?.actor as
      | { getMapper?: () => VolumeMapperLike }
      | undefined;
    const mapper = actor?.getMapper?.();
    if (mapper?.getSampleDistance && mapper?.setSampleDistance) {
      mappers.push(mapper);
    }
  }
  return mappers;
}

/** Live VTK sample distance for overlays (first volume mapper). */
function resolveSampleDistance(
  entry: Volume3DTargetFpsEntry,
  viewport: IViewport
): number {
  const mapper =
    entry.baselineMappers[0]?.mapper ?? getSampleDistanceMappers(viewport)[0];
  const distance = mapper?.getSampleDistance?.();
  return Number.isFinite(distance) && distance > 0 ? distance : 0;
}

/**
 * Resolve the fixed-policy interactive sample-distance multiplier.
 * Accepts a finite number > 0; otherwise returns the default ×2.
 */
export function resolveFixedSampleDistanceFactor(
  sampleDistanceFactor?: number
): number {
  const factor = Number(sampleDistanceFactor);
  if (Number.isFinite(factor) && factor > 0) {
    return factor;
  }
  return VOLUME_3D_DEFAULT_INTERACTIVE_SAMPLE_DISTANCE_FACTOR;
}

function setSampleDistanceFactor(
  entry: Volume3DTargetFpsEntry,
  factor: number
) {
  for (const { mapper, baselineSampleDistance } of entry.baselineMappers) {
    mapper.setSampleDistance?.(baselineSampleDistance * factor);
  }
}

function setShaderReplacements(
  mapper: VolumeMapperLike,
  update: (list: ShaderReplacement[]) => ShaderReplacement[]
) {
  const properties = mapper.getViewSpecificProperties?.();
  if (!properties) {
    return;
  }
  const openGL = properties.OpenGL ?? {};
  // A new array: vtk.js keeps the old list to compare, so an in-place change would hide the change.
  properties.OpenGL = {
    ...openGL,
    ShaderReplacements: update(openGL.ShaderReplacements ?? []),
  };
}

const pins = new WeakSet<object>();

/** Whether a drag has set this number of samples, and no application. */
export const isSampleCountPin = (replacement: object) => pins.has(replacement);

/**
 * Keep the volume shader source fixed while a drag changes the sample
 * distance. vtk.js writes `ceil(rayLength / sampleDistance)` into the fragment
 * shader as the loop bound, so each new sample distance compiles a new shader.
 * A compile can take a second or more on ANGLE/D3D11, and it grows with the
 * ray length. The pin keeps the baseline count, whose shader is already
 * compiled; the ray loop still ends where the ray leaves the volume.
 * `minimumFactor` is the smallest sample-distance factor of the drag, so the
 * bound always covers the samples that the drag needs.
 */
function pinShaderSampleCount(
  entry: Volume3DTargetFpsEntry,
  minimumFactor: number
) {
  for (const item of entry.baselineMappers) {
    const bounds = item.mapper.getInputData?.()?.getBounds?.();
    const distance = item.baselineSampleDistance * Math.min(1, minimumFactor);
    if (!bounds || !(distance > 0)) {
      continue;
    }
    const rayLength = Math.hypot(
      bounds[1] - bounds[0],
      bounds[3] - bounds[2],
      bounds[5] - bounds[4]
    );
    const pin: ShaderReplacement = {
      shaderType: 'Fragment',
      originalValue: '//VTK::MaximumNumberOfSamples',
      replacementValue: String(Math.ceil(rayLength / distance)),
      replaceFirst: true,
      replaceAll: false,
    };
    pins.add(pin);
    item.pin = pin;
    setShaderReplacements(item.mapper, (list) => [...list, pin]);
  }
}

function unpinShaderSampleCount(entry: Volume3DTargetFpsEntry) {
  for (const item of entry.baselineMappers) {
    const { pin } = item;
    if (pin) {
      setShaderReplacements(item.mapper, (list) =>
        list.filter((replacement) => replacement !== pin)
      );
      item.pin = null;
    }
  }
}

function applySampleDistanceForLod(
  entry: Volume3DTargetFpsEntry,
  lod: ResolvedLod
) {
  setSampleDistanceFactor(
    entry,
    lod.steps > 0 ? INTERACTIVE_FULL_STEPS / lod.steps : 1
  );
}

function computeLod(
  entry: Volume3DTargetFpsEntry,
  viewport: IViewport
): ResolvedLod {
  syncBudgetLimits(entry, viewport);
  return resolveTargetedLod(
    interactiveProfile,
    nativePixelsOf(viewport),
    entry.fpsBudget.budgetPx
  );
}

function rearmLearning(entry: Volume3DTargetFpsEntry) {
  entry.emaMs = 0;
  entry.lastBudgetUpdateAtMs = 0;
  entry.samplesSinceUpdate = 0;
  entry.dragFrameCount = 0;
  entry.budgetHoldFrames = 0;
  entry.lastGoodBudgetPx = 0;
  entry.aggressiveUntilMs = performance.now() + AGGRESSIVE_WINDOW_MS;
  entry.skipNextSample = true;
  entry.lastUpdateSettled = false;
}

function isInteractiveLodAllowed(): boolean {
  return Boolean(getLossyDownsampling().interactive);
}

/**
 * Only the ContextPool engine calls the present-size and timing hooks.
 * shortcut: reads the configured engine mode, not the viewport's engine; fine
 * while the mode is set once at init.
 */
function isTargetFpsEngine(): boolean {
  return (
    getConfiguration().rendering?.renderingEngineMode !==
    RenderingEngineModeEnum.Tiled
  );
}

function isTargetFpsPolicyActive(entry: Volume3DTargetFpsEntry): boolean {
  // Honor the global interactive LOD kill-switch from lossyDownsampling.
  return entry.enabled && isInteractiveLodAllowed() && isTargetFpsEngine();
}

function resolvePhase(entry: Volume3DTargetFpsEntry): Volume3DTargetFpsPhase {
  if (!entry.interacting) {
    return 'idle';
  }
  if (
    entry.aggressiveUntilMs > 0 &&
    performance.now() < entry.aggressiveUntilMs
  ) {
    return 'learn';
  }
  if (entry.budgetHoldFrames > 0) {
    return 'hold';
  }
  if (entry.lastUpdateSettled) {
    return 'settled';
  }
  return 'steer';
}

/**
 * Override the Target FPS of one Volume3D viewport. Clamps to 1–60.
 * Pass `undefined` to follow `rendering.volumeRendering.interactiveTargetFps`
 * again. Returns false when the viewport is not a Volume3D viewport.
 * Pass `renderingEngineId` when more than one engine uses the same viewport id.
 */
export function setVolume3DTargetFps(
  viewportId: string,
  fps: number | undefined,
  renderingEngineId?: string
): boolean {
  const viewport = resolveViewport(viewportId, renderingEngineId);
  const entry = ensureEntry(viewport);
  if (!entry) {
    return false;
  }
  entry.targetFpsOverride =
    fps === undefined ? undefined : normalizeTargetFps(fps);
  syncTargetFps(entry);
  syncBudgetLimits(entry, viewport);
  return true;
}

/** The Target FPS that the viewport uses: its override, else the configuration. */
export function getVolume3DTargetFps(
  viewportId: string,
  renderingEngineId?: string
): number | undefined {
  const viewport = resolveViewport(viewportId, renderingEngineId);
  if (!viewport) {
    return undefined;
  }
  const entry = entries.get(viewport);
  return entry ? resolveTargetFps(entry) : getConfiguredTargetFps();
}

/**
 * Turn Target FPS on (the default) or off for a Volume3D viewport.
 *
 * - On: interactive LOD is steered toward the Target FPS (ContextPool engine
 *   only; the Tiled engine uses the fixed factor).
 * - Off: the fixed sample-distance factor applies during a drag (the tool's
 *   `rotateSampleDistanceFactor`, else ×2), and an active interaction ends.
 */
export function setVolume3DTargetFpsEnabled(
  viewportId: string,
  enabled: boolean,
  renderingEngineId?: string
): boolean {
  const viewport = resolveViewport(viewportId, renderingEngineId);
  const entry = ensureEntry(viewport);
  if (!entry) {
    return false;
  }
  const next = Boolean(enabled);
  if (next === entry.enabled) {
    return true;
  }
  if (entry.interacting) {
    endVolume3DInteraction(viewport);
  }
  entry.enabled = next;
  if (next) {
    rearmLearning(entry);
  }
  return true;
}

export function getVolume3DTargetFpsEnabled(
  viewportId: string,
  renderingEngineId?: string
): boolean | undefined {
  const viewport = resolveViewport(viewportId, renderingEngineId);
  if (!viewport) {
    return undefined;
  }
  return entries.get(viewport)?.enabled ?? true;
}

/**
 * Begin interactive LOD for a Volume3D viewport. Returns true when
 * interaction quality was armed.
 *
 * With Target FPS off (or on the Tiled engine), `sampleDistanceFactor`
 * multiplies the baseline sample distance when it is a finite number > 0;
 * otherwise the default ×2 is used. With Target FPS on, the factor is ignored.
 * When `rendering.lossyDownsampling.interactive` is false, the drag keeps full
 * quality (factor ×1).
 */
export function beginVolume3DInteraction(
  viewport: IViewport,
  options?: { sampleDistanceFactor?: number }
): boolean {
  const entry = ensureEntry(viewport);
  if (!entry) {
    return false;
  }

  if (entry.interacting) {
    // Already armed for this interaction. Re-capturing the
    // baseline here would store a degraded sample distance.
    return true;
  }

  entry.baselineMappers = getSampleDistanceMappers(viewport).map((mapper) => ({
    mapper,
    baselineSampleDistance: mapper.getSampleDistance(),
    pin: null,
  }));
  if (!entry.baselineMappers.length) {
    return false;
  }

  entry.interacting = true;
  entry.lastPresentSize = null;
  entry.timedFrame = false;

  if (isTargetFpsPolicyActive(entry)) {
    // A configuration change takes effect at the next drag.
    syncTargetFps(entry);
    syncBudgetLimits(entry, viewport);
    if (entry.lastGoodBudgetPx > 0) {
      entry.fpsBudget.budgetPx = Math.min(
        entry.fpsBudget.budgetPx,
        entry.lastGoodBudgetPx
      );
    }
    entry.skipNextSample = true;
    entry.dragFrameCount = 0;
    entry.lastBudgetUpdateAtMs = 0;
    entry.samplesSinceUpdate = 0;
    entry.emaMs = 0;
    entry.lastUpdateSettled = false;
    // Target FPS only raises the sample distance (factor >= 1).
    pinShaderSampleCount(entry, 1);
    entry.lastLod = computeLod(entry, viewport);
    applySampleDistanceForLod(entry, entry.lastLod);
  } else {
    const factor = isInteractiveLodAllowed()
      ? resolveFixedSampleDistanceFactor(options?.sampleDistanceFactor)
      : 1;
    pinShaderSampleCount(entry, factor);
    setSampleDistanceFactor(entry, factor);
    entry.lastLod = {
      scale: 1,
      steps: INTERACTIVE_FULL_STEPS,
      budgetPx: entry.fpsBudget.budgetPx,
    };
  }

  return true;
}

/**
 * End interactive LOD and restore full-quality sample distances.
 */
export function endVolume3DInteraction(viewport: IViewport): boolean {
  const entry = entries.get(viewport);
  if (!entry?.interacting) {
    return false;
  }

  // Skip when no frame arrived since the last update: the same EMA would apply twice.
  if (
    isTargetFpsPolicyActive(entry) &&
    entry.emaMs > 0 &&
    entry.samplesSinceUpdate > 0
  ) {
    const result = entry.fpsBudget.update(entry.emaMs, { allowGrow: true });
    entry.lastUpdateSettled = result.settled;
    if (result.settled) {
      entry.lastGoodBudgetPx = entry.fpsBudget.budgetPx;
    }
  }

  setSampleDistanceFactor(entry, 1);
  unpinShaderSampleCount(entry);
  entry.baselineMappers = [];
  entry.interacting = false;
  entry.skipNextSample = false;
  entry.timedFrame = false;
  entry.lastPresentSize = null;
  entry.lastLod = {
    scale: 1,
    steps: INTERACTIVE_FULL_STEPS,
    budgetPx: entry.fpsBudget.budgetPx,
  };
  return true;
}

/**
 * Interactive present size for ContextPool (smaller GL rect during Target FPS).
 * Called just before the VTK render; it marks the frame as timed.
 * Returns null when Target FPS is not active or the viewport is not dragged.
 */
export function getVolume3DInteractivePresentSize(
  viewport: IViewport,
  sWidth: number,
  sHeight: number
): PresentSize | null {
  const entry = entries.get(viewport);
  if (!entry?.interacting || !isTargetFpsPolicyActive(entry)) {
    return null;
  }

  entry.timedFrame = true;
  const lod = computeLod(entry, viewport);
  entry.lastLod = lod;
  applySampleDistanceForLod(entry, lod);

  if (!(lod.scale < 0.999)) {
    entry.lastPresentSize = null;
    return null;
  }

  const present = {
    renderWidth: Math.max(1, Math.round(sWidth * lod.scale)),
    renderHeight: Math.max(1, Math.round(sHeight * lod.scale)),
    scale: lod.scale,
  };
  entry.lastPresentSize = present;
  return present;
}

/**
 * Present size used for the most recent interactive VTK draw (for matching blit).
 */
export function peekVolume3DInteractivePresentSize(
  viewport: IViewport
): PresentSize | null {
  const entry = entries.get(viewport);
  if (!entry || !isTargetFpsPolicyActive(entry)) {
    return null;
  }
  return entry.lastPresentSize ?? null;
}

/** True when the viewport drew a Target FPS frame whose cost is not recorded yet. */
export function isVolume3DFrameTimed(viewport: IViewport): boolean {
  const entry = entries.get(viewport);
  return Boolean(
    entry?.timedFrame && entry.interacting && isTargetFpsPolicyActive(entry)
  );
}

/**
 * Record the cost of the render loop that drew a Target FPS frame, and steer
 * budgetPx. The engine measures `frameMs` from the start of its render loop to
 * the end of that loop, after the GPU finished every context the loop drew on.
 * So the cost includes every viewport of the frame and the GPU time. Every
 * timed frame is a sample (only the first frame of a drag is skipped), so a
 * fast machine measures its low cost and grows the budget. Idle time between
 * frames is not counted.
 */
export function recordVolume3DPresent(
  viewport: IViewport,
  frameMs: number
): void {
  const entry = entries.get(viewport);
  if (!entry?.interacting || !isTargetFpsPolicyActive(entry)) {
    return;
  }

  const timed = entry.timedFrame;
  entry.timedFrame = false;
  const renderMs = frameMs;
  if (!timed || !(renderMs > 0) || !Number.isFinite(renderMs)) {
    return;
  }
  const now = performance.now();
  if (entry.skipNextSample) {
    // The first frame of a drag carries one-time setup cost.
    entry.skipNextSample = false;
    return;
  }

  entry.dragFrameCount += 1;
  entry.samplesSinceUpdate += 1;
  entry.emaMs = updateEmaMs(entry.emaMs, renderMs);

  const aggressive =
    entry.aggressiveUntilMs > 0 && now < entry.aggressiveUntilMs;
  if (!aggressive && entry.aggressiveUntilMs > 0) {
    entry.aggressiveUntilMs = 0;
  }

  if (entry.budgetHoldFrames > 0 && !aggressive) {
    entry.budgetHoldFrames -= 1;
    return;
  }

  if (!entry.lastBudgetUpdateAtMs) {
    entry.lastBudgetUpdateAtMs = now;
    return;
  }
  if (now - entry.lastBudgetUpdateAtMs < BUDGET_UPDATE_INTERVAL_MS) {
    return;
  }
  entry.lastBudgetUpdateAtMs = now;
  entry.samplesSinceUpdate = 0;

  const allowGrow =
    !aggressive && entry.dragFrameCount > RESUME_SHRINK_ONLY_FRAMES;
  const result = entry.fpsBudget.update(entry.emaMs, {
    allowGrow,
    aggressive,
  });

  entry.lastUpdateSettled = result.settled;

  if (result.settled) {
    entry.lastGoodBudgetPx = entry.fpsBudget.budgetPx;
    if (aggressive) {
      entry.aggressiveUntilMs = 0;
    }
  }
  if (result.bigShrink && !aggressive) {
    entry.budgetHoldFrames = BUDGET_HOLD_AFTER_SHRINK;
  }
}

/**
 * Read-only snapshot of Target FPS controller state for overlays / debugging.
 * Returns undefined until the viewport has Target FPS state (after a setter
 * call or the first drag).
 */
export function getVolume3DTargetFpsSnapshot(
  viewportId: string,
  renderingEngineId?: string
): Volume3DTargetFpsSnapshot | undefined {
  const viewport = resolveViewport(viewportId, renderingEngineId);
  const entry = viewport && entries.get(viewport);
  if (!entry) {
    return undefined;
  }

  const emaMs = entry.emaMs;
  return {
    enabled: entry.enabled,
    policy: isTargetFpsPolicyActive(entry)
      ? 'targetFps'
      : 'fixedSampleDistance',
    interacting: entry.interacting,
    phase: resolvePhase(entry),
    targetFps: entry.appliedTargetFps,
    targetMs: 1000 / entry.appliedTargetFps,
    emaFps: emaMs > 0 ? 1000 / emaMs : 0,
    emaMs,
    budgetPx: entry.fpsBudget.budgetPx,
    minPx: entry.fpsBudget.minPx,
    maxPx: entry.fpsBudget.maxPx,
    lastGoodBudgetPx: entry.lastGoodBudgetPx,
    scale: entry.lastLod.scale,
    steps: entry.lastLod.steps,
    sampleDistance: resolveSampleDistance(entry, viewport),
    dragFrames: entry.dragFrameCount,
    budgetHoldFrames: entry.budgetHoldFrames,
  };
}

/** Restore full quality and drop the state of a viewport that is removed. */
export function unregisterVolume3DTargetFps(viewport: IViewport): void {
  const entry = entries.get(viewport);
  if (!entry) {
    return;
  }
  if (entry.interacting) {
    setSampleDistanceFactor(entry, 1);
    unpinShaderSampleCount(entry);
  }
  entries.delete(viewport);
}
