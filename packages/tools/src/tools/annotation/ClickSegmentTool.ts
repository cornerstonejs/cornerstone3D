import { getActiveSegmentation } from '../../stateManagement/segmentation/getActiveSegmentation';
import {
  cache,
  Enums as CoreEnums,
  eventTarget,
  utilities as csUtils,
  getEnabledElement,
} from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import type { EventTypes, PublicToolProps, ToolProps } from '../../types';

import GrowCutBaseTool from '../base/GrowCutBaseTool';
import type { GrowCutToolData } from '../base/GrowCutBaseTool';
import { runFloodFillSegmentation } from '../../utilities/segmentation/growCut/runFloodFillSegmentation';
import { floodFill3dSliceLazy } from '../../utilities/segmentation/floodFillSliceLazy';
import {
  probeAdaptiveRegion,
  resolveAdaptiveBandAtTolerance,
} from '../../utilities/segmentation/growCut/intensityRange/adaptiveRegionIntensityRange';
import type {
  AdaptiveRegionExpandContext,
  AdaptiveRegionProbeResult,
} from '../../utilities/segmentation/growCut/intensityRange/adaptiveRegionIntensityRange';
import type { FloodFillIntensityRangeOptions } from '../../utilities/segmentation/growCut/floodFillIntensityRangeTypes';
import { getViewportVoiMappingForVolume } from '../../utilities/segmentation/growCut/getViewportVoiMappingForVolume';
import { runLabelmapJob } from '../../utilities/segmentation/labelmapJob';
import { commitRegion } from '../../utilities/segmentation/floodMask';
import { check } from '../../display/evaluation';
import {
  PLUS_CURSOR,
  BLOCKED_CURSOR,
  PENDING_CURSOR,
} from './regionSegmentHoverCursors';
import { ToolModes } from '../../enums';

const { growCutLog } = csUtils.logger;

/** Coalesce hover probes to at most one per interval (leading + trailing). */
const HOVER_PROBE_THROTTLE_MS = 100;
/** A click within this canvas distance of the last probe reuses its verdict. */
const PROBE_REUSE_DISTANCE_PX = 6;
/** Probe verdicts older than this are ignored (slice may have changed). */
const PROBE_FRESH_MS = 1500;
/** Expand aims for the first curve step at least this much larger. */
const EXPAND_STEP_FACTOR = 1.15;
/** Shrink aims for the last curve step at least this much smaller. */
const SHRINK_STEP_FACTOR = 0.85;
/**
 * Lesion-ness is judged by SHAPE, not size: the would-be segment must be one
 * coherent entity. Its volume must fill at least this fraction of its 3D
 * bounding box — solid blobs (even large ones) score 0.2–0.6, while sprawling
 * webs like chained bones or noise score far below. Checked periodically as
 * the fill grows (early rejection) and on the final region.
 */
const MIN_COMPACTNESS = 0.08;
/** Compactness only applies past this volume (tiny fills are trivially ok). */
const COMPACTNESS_CHECK_MIN_VOLUME_MM3 = 2000;
/**
 * Pure compute safety, far above any plausible lesion (≈16 cm sphere).
 * Never the criterion — shape gates fire long before it.
 */
const COMPUTE_BUDGET_MM3 = 2_000_000;
/** Marker for shape/budget rejections so callers phrase the error correctly. */
const NOT_LESION_MESSAGE =
  'The region here does not form a self-contained, lesion-like shape; nothing was segmented.';
/** Dry-run flood yields (voxels) — coarse, it only checks the shape gate. */
const DRY_RUN_YIELD_EVERY = 10_000;
/** Neighbor votes (of 4, at ±1 voxel) required in addition to the center. */
const CONSENSUS_MIN_NEIGHBOR_VOTES = 2;
/**
 * Verdicts attach to REGIONS, not pixels, for this long: a confirmed lesion
 * is one contiguous plus zone (its actual 3D extent), and a rejected seed
 * blocks its whole neighborhood — so the cursor cannot flicker pixel to
 * pixel across the same structure.
 */
const VERDICT_CACHE_TTL_MS = 2500;
/** Max rejected regions remembered. */
const MAX_REJECTED_REGIONS = 8;

type HoverProbeVerdict = {
  viewport: Types.IViewport;
  current: () => boolean;
  canvas: Types.Point2;
  sliceIndex: number | null;
  ok: boolean;
  at: number;
};

type LastClickState = {
  expandContext: AdaptiveRegionExpandContext;
  /** Threshold depth the labelmap currently reflects. */
  toleranceBytes: number;
  owned: Set<number>;
  data: GrowCutToolData;
};

/**
 * Click-to-segment with a trustworthy grow/shrink workflow, built for
 * PET-style hot lesions but modality-agnostic:
 *
 * - **Hover** previews segmentability: plus cursor = a click here produces a
 *   meaningful segment; blocked cursor = it will not (flat area, noise speck,
 *   or an unbounded region). Clicks on blocked spots are no-ops.
 * - **Click** derives a one-sided intensity threshold dynamically (everything
 *   at least as intense as the clicked structure, connected to it), so the
 *   hottest core of a lesion is always included — no interior holes.
 * - **expand()/shrink()** step deterministically along the growth curve that
 *   was measured at click time: each step clears the previous result and
 *   refills at the next/previous stable threshold, so the segment visibly
 *   grows or shrinks with every step.
 *
 * There is nothing to configure: no disk radii, no strategies, no deltas.
 */
class ClickSegmentTool extends GrowCutBaseTool {
  static toolName = 'ClickSegment';
  private segmentationInProgress = false;
  private hoverThrottleTimer: number | null = null;
  private pendingHoverEvent: EventTypes.MouseMoveEventType | null = null;
  private lastHoverElement: HTMLDivElement | null = null;
  private lastProbe: HoverProbeVerdict | null = null;
  private probeSource?: Types.IImageVolume | Types.IImage;
  private probeViewport?: Types.IViewport;
  private lastClick: LastClickState | null = null;
  private dryRunToken: { cancelled: boolean } | null = null;
  private confirmedRegion: {
    viewportId: string;
    bbox: { min: Types.Point3; max: Types.Point3 };
    bandMin: number;
    bandMax: number;
    expiresAt: number;
  } | null = null;
  /**
   * Regions a dry-run rejected: their explored bbox + band. Any new seed on
   * the same structure (inside the box, matching intensity) is blocked
   * instantly — no re-run, no per-pixel re-evaluation across a bone.
   */
  private rejectedRegions: Array<{
    viewportId: string;
    bbox: { min: Types.Point3; max: Types.Point3 };
    bandMin: number;
    bandMax: number;
    expiresAt: number;
  }> = [];

  constructor(
    toolProps: PublicToolProps = {},
    defaultToolProps: ToolProps = {
      supportedInteractionTypes: ['Mouse', 'Touch'],
      configuration: {
        /** Through-slice safety bound for the 3D fill. */
        maxDeltaK: 25,
        /** In-plane safety bound for the 3D fill. */
        maxDeltaIJ: 512,
      },
    }
  ) {
    super(toolProps, defaultToolProps);
  }

  private notifySegmentationError(message: string): void {
    const event = new CustomEvent(CoreEnums.Events.ERROR_EVENT, {
      detail: {
        type: 'Segmentation',
        message,
      },
      cancelable: true,
    });
    eventTarget.dispatchEvent(event);
  }

  private clearHoverState(): void {
    if (this.hoverThrottleTimer !== null) {
      window.clearTimeout(this.hoverThrottleTimer);
      this.hoverThrottleTimer = null;
    }
    this.pendingHoverEvent = null;
    this.lastProbe = null;
    this.confirmedRegion = null;
    this.rejectedRegions = [];
    if (this.dryRunToken) {
      this.dryRunToken.cancelled = true;
      this.dryRunToken = null;
    }
    if (this.lastHoverElement) {
      this.lastHoverElement.style.cursor = '';
      this.lastHoverElement = null;
    }
  }

  /**
   * Fast path: the pointer sits on an entity a dry-run already confirmed —
   * inside its 3D bounding box and within its intensity band. The whole
   * lesion is one contiguous plus zone.
   */
  private pointerOnConfirmedRegion(
    refVolume: Types.IImageVolume,
    viewport: Types.IViewport,
    world: Types.Point3
  ): boolean {
    const region = this.confirmedRegion;
    if (
      !region ||
      region.viewportId !== viewport.id ||
      Date.now() > region.expiresAt
    ) {
      return false;
    }
    const ijk = csUtils
      .transformWorldToIndex(refVolume.imageData, world)
      .map(Math.round) as Types.Point3;
    for (let axis = 0; axis < 3; axis++) {
      if (
        ijk[axis] < region.bbox.min[axis] ||
        ijk[axis] > region.bbox.max[axis]
      ) {
        return false;
      }
    }
    const [width, height] = refVolume.dimensions;
    const scalar = Number(
      refVolume.voxelManager.getAtIndex(
        ijk[2] * width * height + ijk[1] * width + ijk[0]
      )
    );
    if (
      !Number.isFinite(scalar) ||
      scalar < region.bandMin ||
      scalar > region.bandMax
    ) {
      return false;
    }
    region.expiresAt = Date.now() + VERDICT_CACHE_TTL_MS;
    return true;
  }

  /**
   * Bands describe the same fill when their finite edges agree within a
   * relative tolerance (infinite sides must match exactly). This is the key
   * discriminator for verdict caching: a one-sided rejected band like
   * `[low, Inf)` CONTAINS every hotter structure inside its bounding box
   * (e.g. a lesion sitting in rejected background haze), so containment must
   * never be used to inherit a verdict — only same-threshold fills may.
   */
  private static bandsAreSimilar(
    aMin: number,
    aMax: number,
    bMin: number,
    bMax: number
  ): boolean {
    const edgeMatches = (a: number, b: number): boolean => {
      if (!Number.isFinite(a) || !Number.isFinite(b)) {
        return a === b;
      }
      const scale = Math.max(Math.abs(a), Math.abs(b), 1e-6);
      return Math.abs(a - b) <= 0.25 * scale;
    };
    return edgeMatches(aMin, bMin) && edgeMatches(aMax, bMax);
  }

  /**
   * True when the probe describes a fill a dry-run already rejected: its seed
   * is inside the rejected region's explored bounding box AND its band has
   * essentially the same threshold. A hotter structure inside the box (its
   * own, higher threshold) does NOT inherit the rejection — it gets its own
   * dry-run.
   */
  private matchesRejectedRegion(
    viewportId: string,
    range: NonNullable<AdaptiveRegionProbeResult['range']>
  ): boolean {
    const now = Date.now();
    this.rejectedRegions = this.rejectedRegions.filter(
      (entry) => entry.expiresAt > now
    );
    const seed = range.ijkStart;
    const match = this.rejectedRegions.find((entry) => {
      if (entry.viewportId !== viewportId) {
        return false;
      }
      for (let axis = 0; axis < 3; axis++) {
        if (
          seed[axis] < entry.bbox.min[axis] ||
          seed[axis] > entry.bbox.max[axis]
        ) {
          return false;
        }
      }
      return ClickSegmentTool.bandsAreSimilar(
        range.min,
        range.max,
        entry.bandMin,
        entry.bandMax
      );
    });
    if (match) {
      match.expiresAt = now + VERDICT_CACHE_TTL_MS;
      return true;
    }
    return false;
  }

  private rememberRejectedRegion(
    viewportId: string,
    bbox: { min: Types.Point3; max: Types.Point3 } | null,
    bandMin: number,
    bandMax: number
  ): void {
    if (!bbox) {
      return;
    }
    this.rejectedRegions.push({
      viewportId,
      bbox: {
        min: [...bbox.min] as Types.Point3,
        max: [...bbox.max] as Types.Point3,
      },
      bandMin,
      bandMax,
      expiresAt: Date.now() + VERDICT_CACHE_TTL_MS,
    });
    if (this.rejectedRegions.length > MAX_REJECTED_REGIONS) {
      this.rejectedRegions.splice(
        0,
        this.rejectedRegions.length - MAX_REJECTED_REGIONS
      );
    }
  }

  private safeSpacing(volume: Types.IImageVolume): [number, number, number] {
    const spacing = volume.spacing ?? [1, 1, 1];
    return [0, 1, 2].map((axis) =>
      Number.isFinite(spacing[axis]) && spacing[axis] > 0 ? spacing[axis] : 1
    ) as [number, number, number];
  }

  /** Compute-safety voxel budget for {@link COMPUTE_BUDGET_MM3}. */
  private computeVoxelBudget(volume: Types.IImageVolume): number {
    const [sx, sy, sz] = this.safeSpacing(volume);
    return Math.max(1000, Math.ceil(COMPUTE_BUDGET_MM3 / (sx * sy * sz)));
  }

  /**
   * Entity-coherence gate ("is this one lesion?"): the region must end on its
   * own inside the through-slice window (not be cut off by the safety clamp
   * on both sides) and stay compact — its volume filling a sensible fraction
   * of its own bounding box. No absolute size or extent limits: a large solid
   * lesion passes; chained bones, organs bleeding into neighbors, and noise
   * webs fail. Used both periodically while the fill grows and on the final
   * region, by the click, expand/shrink, and the hover dry-run alike.
   */
  private makeRegionShapeGate(
    volume: Types.IImageVolume
  ): (stats: {
    voxelCount: number;
    bbox: { min: Types.Point3; max: Types.Point3 };
  }) => boolean {
    const spacing = this.safeSpacing(volume);
    const voxelVolumeMm3 = spacing[0] * spacing[1] * spacing[2];
    const maxDeltaK = this.configuration.maxDeltaK;
    return ({ voxelCount, bbox }) => {
      // Negative maxDeltaK means "unbounded" (same convention as
      // floodFill3dSliceLazy) — no through-slice self-containment check then.
      if (typeof maxDeltaK === 'number' && maxDeltaK >= 0) {
        const kExtent = bbox.max[2] - bbox.min[2] + 1;
        if (kExtent >= 2 * maxDeltaK + 1) {
          return false;
        }
      }
      const volumeMm3 = voxelCount * voxelVolumeMm3;
      if (volumeMm3 < COMPACTNESS_CHECK_MIN_VOLUME_MM3) {
        return true;
      }
      let bboxMm3 = 1;
      for (let axis = 0; axis < 3; axis++) {
        bboxMm3 *= (bbox.max[axis] - bbox.min[axis] + 1) * spacing[axis];
      }
      return volumeMm3 / bboxMm3 >= MIN_COMPACTNESS;
    };
  }

  onSetToolPassive(): void {
    this.clearHoverState();
  }

  onSetToolDisabled(): void {
    this.clearHoverState();
  }

  private buildProbeOptions(
    viewport: Types.IViewport,
    element: HTMLDivElement,
    referencedVolumeId: string
  ): FloodFillIntensityRangeOptions {
    return {
      viewport,
      element,
      referencedVolumeId,
      voiMapping:
        getViewportVoiMappingForVolume(viewport, referencedVolumeId) ??
        undefined,
    };
  }

  mouseMoveCallback(evt: EventTypes.MouseMoveEventType) {
    if (this.mode !== ToolModes.Active) {
      return;
    }

    const { element } = evt.detail;
    this.lastHoverElement = element;

    if (this.segmentationInProgress) {
      element.style.cursor = 'wait';
      return;
    }

    this.queueHoverProbe(evt);
  }

  /**
   * Leading + trailing throttle so a moving pointer probes immediately, then
   * at most once per {@link HOVER_PROBE_THROTTLE_MS} while it keeps moving.
   */
  private queueHoverProbe(evt: EventTypes.MouseMoveEventType): void {
    this.pendingHoverEvent = evt;
    if (this.hoverThrottleTimer !== null) {
      return;
    }
    this.flushHoverProbe();
  }

  private flushHoverProbe(): void {
    const evt = this.pendingHoverEvent;
    this.pendingHoverEvent = null;
    if (!evt) {
      return;
    }
    void this.runHoverProbe(evt);
    this.hoverThrottleTimer = window.setTimeout(() => {
      this.hoverThrottleTimer = null;
      if (this.pendingHoverEvent) {
        this.flushHoverProbe();
      }
    }, HOVER_PROBE_THROTTLE_MS);
  }

  private getViewportSliceIndex(viewport: Types.IViewport): number | null {
    const getSliceIndex = (
      viewport as Types.IViewport & { getSliceIndex?: () => number }
    ).getSliceIndex;
    if (typeof getSliceIndex !== 'function') {
      return null;
    }
    try {
      const sliceIndex = getSliceIndex.call(viewport);
      return Number.isFinite(sliceIndex) ? sliceIndex : null;
    } catch {
      return null;
    }
  }

  /**
   * Probes the pointer with the same function a click would run and reflects
   * the verdict in the cursor: plus = meaningful segment here, blocked = not.
   */
  private async runHoverProbe(
    evt: EventTypes.MouseMoveEventType
  ): Promise<void> {
    if (this.mode !== ToolModes.Active || this.segmentationInProgress) {
      return;
    }
    const { element, currentPoints } = evt.detail;
    const enabledElement = getEnabledElement(element);
    const viewport = enabledElement?.viewport;
    if (!viewport) {
      return;
    }

    // Every probe invalidates any in-flight 3D dry-run for the previous spot.
    if (this.dryRunToken) {
      this.dryRunToken.cancelled = true;
      this.dryRunToken = null;
    }

    // Verdict states: 'plus' (confirmed lesion), 'blocked', 'pending'
    // (candidate awaiting 3D confirmation — plus is NEVER shown
    // optimistically, so it cannot flicker), 'unknown' (cannot evaluate).
    let state: 'plus' | 'blocked' | 'pending' | 'unknown' = 'unknown';
    let current = () => false;
    let dryRunInput: {
      refVolume: Types.IImageVolume;
      range: NonNullable<AdaptiveRegionProbeResult['range']>;
      release: () => void;
    } | null = null;
    let release: () => void;
    try {
      if (getActiveSegmentation(viewport)) {
        const labelmapData = this.getLabelmapSegmentationData(viewport);
        if (labelmapData) {
          const { referencedVolumeId, segmentationId, segmentIndex } =
            labelmapData;
          current = this.captureTarget(viewport, labelmapData);
          if (
            !check(viewport, 'paint', { segmentationId, segmentIndex }).allowed
          ) {
            this.lastProbe = null;
            element.style.cursor = BLOCKED_CURSOR;
            return;
          }
          release = this.holdReferenceVolume(labelmapData);
          if (!this._isOrthogonalView(viewport, referencedVolumeId)) {
            state = 'blocked';
          } else {
            const source = cache.getVolume(referencedVolumeId);
            const refVolume =
              source && csUtils.getViewportVolume(viewport, source);
            // The volume over a single image is a new one for each probe.
            const probeSource = labelmapData.referencedImageId
              ? cache.getImage(labelmapData.referencedImageId)
              : refVolume;
            if (
              this.probeViewport !== viewport ||
              this.probeSource !== probeSource
            ) {
              this.confirmedRegion = null;
              this.rejectedRegions = [];
              this.probeViewport = viewport;
              this.probeSource = probeSource;
            }
            if (refVolume) {
              // Fast path: still on an entity a dry-run already confirmed —
              // the whole lesion is one contiguous plus zone.
              if (
                this.pointerOnConfirmedRegion(
                  refVolume,
                  viewport,
                  currentPoints.world
                )
              ) {
                state = 'plus';
              } else {
                const options = this.buildProbeOptions(
                  viewport,
                  element,
                  referencedVolumeId
                );
                const probe = probeAdaptiveRegion(
                  refVolume,
                  currentPoints.world,
                  options
                );
                if (!probe.viable || !probe.range) {
                  state = 'blocked';
                } else if (
                  this.matchesRejectedRegion(viewport.id, probe.range)
                ) {
                  // This same fill was just rejected in 3D — same verdict,
                  // no flicker, no re-run. Different fills (e.g. a hotter
                  // lesion inside a rejected background box) re-evaluate.
                  state = 'blocked';
                } else if (!this.neighborsAgree(probe)) {
                  state = 'blocked';
                } else {
                  state = 'pending';
                  dryRunInput = {
                    refVolume,
                    range: probe.range,
                    release: this.holdReferenceVolume(labelmapData),
                  };
                }
              }
            }
          }
        }
      }
    } catch (err) {
      growCutLog.debug('hover probe: could not evaluate', {
        message: err instanceof Error ? err.message : String(err),
      });
      state = 'unknown';
    } finally {
      release?.();
    }

    // While pending/unknown the click stays allowed — the fill re-validates
    // everything anyway; only an explicit 'blocked' gates it.
    const verdict: HoverProbeVerdict | null =
      state === 'unknown'
        ? null
        : {
            viewport,
            current,
            canvas: [...currentPoints.canvas] as Types.Point2,
            sliceIndex: this.getViewportSliceIndex(viewport),
            ok: state !== 'blocked',
            at: Date.now(),
          };
    this.lastProbe = verdict;

    // Green is reserved for a CONFIRMED plus; pending/unknown show the gray
    // evaluating cursor so they can never be mistaken for "segmentable".
    element.style.cursor =
      state === 'plus'
        ? PLUS_CURSOR
        : state === 'blocked'
          ? BLOCKED_CURSOR
          : PENDING_CURSOR;

    // The 2D probe cannot see 3D connectivity (e.g. CT bones chaining across
    // slices). The plus cursor only appears once the budgeted 3D dry-run
    // confirms a coherent lesion-like entity.
    if (state === 'pending' && dryRunInput && verdict) {
      const token = { cancelled: false };
      this.dryRunToken = token;
      void this.runConfinementDryRun(
        dryRunInput.refVolume,
        dryRunInput.range,
        token,
        verdict,
        element
      ).finally(dryRunInput.release);
    }
  }

  /**
   * Consensus polling: requires at least
   * {@link CONSENSUS_MIN_NEIGHBOR_VOTES} of the click's 4 in-plane neighbors
   * (±1 voxel) to belong to the probed region at its chosen tolerance. A
   * lesion is a zone, so its plus verdict should be spatially stable — not
   * "plus here, blocked one pixel left and right". The votes are read off the
   * center probe's own threshold sweep (it records when each neighbor joined
   * the region), so no additional window analyses run per hover.
   */
  private neighborsAgree(probe: AdaptiveRegionProbeResult): boolean {
    const joinLevels = probe.clickNeighborJoinLevels;
    const tolerance = probe.toleranceBytes;
    if (!joinLevels || typeof tolerance !== 'number') {
      return true;
    }
    let votes = 0;
    let evaluated = 0;
    for (const joinLevel of joinLevels) {
      if (joinLevel === null) {
        // Outside the volume — not evaluable.
        continue;
      }
      evaluated++;
      if (joinLevel >= 0 && joinLevel <= tolerance) {
        votes++;
      }
    }
    // At the volume edge with too few evaluable neighbors, don't punish.
    return evaluated < CONSENSUS_MIN_NEIGHBOR_VOTES
      ? votes === evaluated
      : votes >= CONSENSUS_MIN_NEIGHBOR_VOTES;
  }

  /**
   * Shape-gated 3D flood (no painting) that verifies the would-be segment is
   * one coherent, lesion-like entity. On failure, downgrades the hover
   * verdict and cursor so the click is blocked before ever running.
   */
  private async runConfinementDryRun(
    refVolume: Types.IImageVolume,
    range: NonNullable<AdaptiveRegionProbeResult['range']>,
    token: { cancelled: boolean },
    verdict: HoverProbeVerdict,
    element: HTMLDivElement
  ): Promise<void> {
    const { dimensions } = refVolume;
    const [width, height, depth] = dimensions;
    const pixelsPerSlice = width * height;
    const voxelManager = refVolume.voxelManager as unknown as {
      getAtIndex: (index: number) => number;
    };
    const { min, max } = range;
    const shapeGate = this.makeRegionShapeGate(refVolume);

    try {
      const { truncated, voxelCount, bbox } = await floodFill3dSliceLazy(
        (x, y, z) =>
          Number(voxelManager.getAtIndex(z * pixelsPerSlice + y * width + x)),
        [...range.ijkStart] as Types.Point3,
        {
          width,
          height,
          depth,
          equals: (val) =>
            typeof val === 'number' &&
            Number.isFinite(val) &&
            val >= min &&
            val <= max,
          yieldEvery: DRY_RUN_YIELD_EVERY,
          maxDeltaK: this.configuration.maxDeltaK,
          maxDeltaIJ: this.configuration.maxDeltaIJ,
          isCancelled: () => token.cancelled,
          maxVoxels: this.computeVoxelBudget(refVolume),
          shouldContinue: shapeGate,
        }
      );
      if (token.cancelled) {
        return;
      }
      const lesionLike = !truncated && bbox && shapeGate({ voxelCount, bbox });
      if (lesionLike) {
        // Attach the plus verdict to the ENTITY: everything inside this
        // region shows plus without re-running (a contiguous plus zone).
        this.confirmedRegion = {
          viewportId: verdict.viewport.id,
          bbox,
          bandMin: min,
          bandMax: max,
          expiresAt: Date.now() + VERDICT_CACHE_TTL_MS,
        };
        if (this.lastProbe === verdict && verdict.current()) {
          verdict.ok = true;
          element.style.cursor = PLUS_CURSOR;
        }
      } else {
        this.rememberRejectedRegion(verdict.viewport.id, bbox, min, max);
        if (this.lastProbe === verdict && verdict.current()) {
          verdict.ok = false;
          element.style.cursor = BLOCKED_CURSOR;
        }
      }
    } catch (err) {
      growCutLog.debug('hover dry-run: could not evaluate', {
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      if (this.dryRunToken === token) {
        this.dryRunToken = null;
      }
    }
  }

  /**
   * True when the last hover probe evaluated (approximately) the click point
   * and is still current for the viewport's displayed slice.
   */
  private probeAppliesToClick(
    viewport: Types.IViewport,
    canvas: Types.Point2
  ): boolean {
    const probe = this.lastProbe;
    if (!probe || probe.viewport !== viewport || !probe.current()) {
      return false;
    }
    if (Date.now() - probe.at > PROBE_FRESH_MS) {
      return false;
    }
    if (probe.sliceIndex !== this.getViewportSliceIndex(viewport)) {
      return false;
    }
    const dx = canvas[0] - probe.canvas[0];
    const dy = canvas[1] - probe.canvas[1];
    return Math.sqrt(dx * dx + dy * dy) <= PROBE_REUSE_DISTANCE_PX;
  }

  async preMouseDownCallback(
    evt: EventTypes.MouseDownActivateEventType
  ): Promise<boolean> {
    if (this.segmentationInProgress) {
      return false;
    }

    const { currentPoints, element } = evt.detail;
    const { world: worldPoint, canvas: canvasPoint } = currentPoints;

    const enabledElement = element ? getEnabledElement(element) : undefined;
    if (
      enabledElement?.viewport &&
      this.probeAppliesToClick(enabledElement.viewport, canvasPoint) &&
      this.lastProbe?.ok === false
    ) {
      growCutLog.info('click ignored: hover probe reported no proper region', {
        canvasPoint,
      });
      return false;
    }

    // The base setup throws for unsupported views (e.g. 'Oblique view is not
    // supported yet'). The hover probe normally blocks such clicks already,
    // but a click without a fresh probe must fail cleanly, not as a rejected
    // promise.
    let setupOk = false;
    try {
      setupOk = await super.preMouseDownCallback(evt);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Click segmentation failed.';
      growCutLog.info('ClickSegment: click setup rejected', { message });
      this.notifySegmentationError(message);
      return false;
    }
    if (!setupOk || !this.growCutData) {
      return false;
    }

    const clickData = this.growCutData;
    this.growCutData = null;

    void this.runClick(clickData, worldPoint, element).catch((err) => {
      const message =
        err instanceof Error ? err.message : 'Click segmentation failed.';
      this.notifySegmentationError(message);
      growCutLog.error('ClickSegment: segmentation failed', { message });
    });

    return true;
  }

  /**
   * Touch entry point. Touch has no hover, so the plus-cursor arming that
   * gates mouse clicks can never have run. Instead, arm at tap time: run the
   * exact hover probe (awaited) at the tap point, which plants a fresh
   * lastProbe verdict for this point, then hand the event to the unchanged
   * mouse flow. A blocked verdict rejects the tap with the segmentation
   * error toast instead of silently ignoring it.
   */
  preTouchStartCallback = async (
    evt: EventTypes.TouchStartEventType
  ): Promise<boolean> => {
    if (this.mode !== ToolModes.Active || this.segmentationInProgress) {
      return false;
    }

    // TouchStartEventDetail carries element + currentPoints, which is all
    // runHoverProbe reads.
    await this.runHoverProbe(evt as unknown as EventTypes.MouseMoveEventType);

    if (this.lastProbe && !this.lastProbe.ok) {
      growCutLog.info('tap ignored: probe reported no proper region', {
        canvasPoint: this.lastProbe.canvas,
      });
      this.notifySegmentationError(
        'No meaningful region at the tapped location; nothing was segmented.'
      );
      return true;
    }

    return this.preMouseDownCallback(
      evt as unknown as EventTypes.MouseDownActivateEventType
    );
  };

  private async runClick(
    clickData: GrowCutToolData,
    worldPoint: Types.Point3,
    element: HTMLDivElement | undefined
  ): Promise<void> {
    const { segmentation, viewport, current } = clickData;
    if (!current()) return;
    const { referencedVolumeId } = segmentation;
    const release = this.holdReferenceVolume(segmentation);
    let probe: AdaptiveRegionProbeResult;
    try {
      const refVolume = csUtils.getViewportVolume(
        viewport,
        cache.getVolume(referencedVolumeId)
      );
      probe = probeAdaptiveRegion(
        refVolume,
        worldPoint,
        this.buildProbeOptions(viewport, viewport.element, referencedVolumeId)
      );
    } finally {
      release();
    }
    if (!probe.viable || !probe.range || !probe.expandContext) {
      growCutLog.info('ClickSegment: click found no meaningful region', {
        reason: probe.reason,
        regionAreaMm2: probe.regionAreaMm2,
      });
      this.notifySegmentationError(
        'No meaningful region at the clicked location. Move the pointer until the plus cursor appears.'
      );
      return;
    }

    growCutLog.info('ClickSegment: click', {
      worldPoint,
      toleranceBytes: probe.toleranceBytes,
      regionAreaMm2: probe.regionAreaMm2,
      band: { min: probe.range.min, max: probe.range.max },
    });

    // One click = one undoable history entry.
    const owned = await this.fillWithRange(probe.range, clickData, element);
    if (!owned) return;
    this.lastClick = {
      expandContext: probe.expandContext,
      toleranceBytes: probe.expandContext.chosenToleranceBytes,
      data: clickData,
      owned,
    };
  }

  private async fillWithRange(
    range: NonNullable<AdaptiveRegionProbeResult['range']>,
    data: GrowCutToolData,
    element?: HTMLDivElement,
    previous?: Set<number>
  ): Promise<Set<number> | undefined> {
    const { viewport, segmentation } = data;
    const { referencedVolumeId } = segmentation;
    let owned: Set<number> | undefined;
    await this.withEdit(data, async (edit) => {
      const reference = csUtils.getViewportVolume(
        viewport,
        cache.getVolume(referencedVolumeId)
      );
      this.segmentationInProgress = true;
      if (element) element.style.cursor = 'wait';
      let rejected = false;
      try {
        return await runLabelmapJob(
          edit,
          (signal) =>
            runFloodFillSegmentation({
              referencedVolumeId,
              viewport,
              labelmapVolume: edit.volume,
              worldPosition: csUtils.transformIndexToWorld(
                reference.imageData,
                range.ijkStart
              ),
              options: {
                getIntensityRange: () => range,
                element: viewport.element,
                maxDeltaK: this.configuration.maxDeltaK,
                maxDeltaIJ: this.configuration.maxDeltaIJ,
                isCancelled: () => signal.aborted,
                maxVoxels: this.computeVoxelBudget(reference),
                shouldContinueRegion: this.makeRegionShapeGate(reference),
                onRejected: () => {
                  rejected = true;
                },
              },
            }),
          (indices) => {
            if (!data.current()) return false;
            if (!indices?.size) {
              if (rejected) throw new Error(NOT_LESION_MESSAGE);
              return false;
            }
            owned = commitRegion(edit, indices, previous);
            if (!owned) return false;
            data.current = this.captureTarget(viewport, segmentation);
            return true;
          }
        );
      } finally {
        this.segmentationInProgress = false;
        if (element && getEnabledElement(element)?.viewport === viewport)
          element.style.cursor = PENDING_CURSOR;
      }
    });
    return owned;
  }

  /** Region size (in-plane px) the growth curve predicts for a tolerance. */
  private curveSizeAt(
    context: AdaptiveRegionExpandContext,
    toleranceBytes: number
  ): number {
    let size = 0;
    for (const [level, levelSize] of context.growthCurve) {
      if (level > toleranceBytes) {
        break;
      }
      size = levelSize;
    }
    return size;
  }

  /**
   * Picks the next tolerance along the click-time growth curve, requiring a
   * visible region change (at least ~15% larger / smaller). Returns null when
   * there is no further step in that direction.
   */
  private pickNextTolerance(direction: 1 | -1): number | null {
    const lastClick = this.lastClick;
    if (!lastClick) {
      return null;
    }
    const { expandContext, toleranceBytes } = lastClick;
    const currentSize = this.curveSizeAt(expandContext, toleranceBytes);

    if (direction > 0) {
      for (const [level, size] of expandContext.growthCurve) {
        if (level <= toleranceBytes) {
          continue;
        }
        if (
          size >= Math.max(currentSize + 1, currentSize * EXPAND_STEP_FACTOR)
        ) {
          return level;
        }
      }
      return null;
    }

    for (
      let index = expandContext.growthCurve.length - 1;
      index >= 0;
      index--
    ) {
      const [level, size] = expandContext.growthCurve[index];
      if (level >= toleranceBytes) {
        continue;
      }
      if (size <= Math.min(currentSize - 1, currentSize * SHRINK_STEP_FACTOR)) {
        return level;
      }
    }
    return null;
  }

  public expand(): void {
    this.stepTolerance(1);
  }

  public shrink(): void {
    this.stepTolerance(-1);
  }

  public refresh(): void {
    const lastClick = this.lastClick;
    if (!lastClick || this.segmentationInProgress) {
      return;
    }
    void this.refillAtTolerance(lastClick.toleranceBytes).catch((err) => {
      growCutLog.error('ClickSegment: refresh failed', {
        message: err instanceof Error ? err.message : String(err),
      });
    });
  }

  private stepTolerance(direction: 1 | -1): void {
    if (this.segmentationInProgress) {
      return;
    }
    const lastClick = this.lastClick;
    if (!lastClick) {
      growCutLog.info('ClickSegment: no click to expand/shrink yet');
      return;
    }
    const next = this.pickNextTolerance(direction);
    if (next === null) {
      growCutLog.info('ClickSegment: no further step available', {
        direction: direction > 0 ? 'expand' : 'shrink',
        toleranceBytes: lastClick.toleranceBytes,
      });
      return;
    }
    growCutLog.info('ClickSegment: stepping tolerance', {
      direction: direction > 0 ? 'expand' : 'shrink',
      fromToleranceBytes: lastClick.toleranceBytes,
      toToleranceBytes: next,
      predictedRegionPx: this.curveSizeAt(lastClick.expandContext, next),
    });
    const previousTolerance = lastClick.toleranceBytes;
    void this.refillAtTolerance(next).catch((err) => {
      const message = err instanceof Error ? err.message : String(err);
      if (message === NOT_LESION_MESSAGE && direction > 0) {
        // A rejected expansion leaves the last accepted region intact.
        growCutLog.info(
          'ClickSegment: expand blocked by the lesion shape gate; previous result kept',
          { previousTolerance }
        );
        this.notifySegmentationError(
          'Expanding further would leak beyond a lesion-like shape; kept the previous result.'
        );
        return;
      }
      growCutLog.error('ClickSegment: expand/shrink failed', { message });
    });
  }

  /** A failed or canceled refill never clears the previous region. */
  private async refillAtTolerance(toleranceBytes: number): Promise<void> {
    const last = this.lastClick;
    if (!last) return;
    const range = resolveAdaptiveBandAtTolerance(
      last.expandContext,
      toleranceBytes
    );
    const owned = await this.fillWithRange(
      range,
      last.data,
      last.data.viewport.element,
      last.owned
    );
    if (owned) {
      last.owned = owned;
      last.toleranceBytes = toleranceBytes;
    }
  }
}

export default ClickSegmentTool;
