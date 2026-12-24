import {
  getRenderBackendSlotForRenderMode,
  isImageRenderMode,
} from '../../helpers/renderBackendRegistry';
import type { LoadedData } from '../ViewportArchitectureTypes';
import type PlanarGpuSlabHolds from './PlanarGpuSlabHolds';
import type { PlanarDataBinding } from './PlanarMountedData';
import type PlanarMountRecords from './PlanarMountRecords';
import type {
  PlanarRenderModeDecision,
  PlanarRenderPathDecisionOptions,
} from './PlanarRenderPathDecisionService';
import { selectPlanarRenderPath } from './planarRenderPathSelector';
import type PlanarRenderPlanTracker from './PlanarRenderPlanTracker';
import type {
  PlanarDisplaySetAppearance,
  PlanarEffectiveRenderMode,
  PlanarMountOptions,
  PlanarPayload,
} from './PlanarViewportTypes';
import type PlanarVolumeMoves from './PlanarVolumeMoves';
import { resolveSlabThickness } from './planarVolumeSliceBlendMode';

export type PlanarLayerRoutingHost = {
  bindings: ReadonlyMap<string, PlanarDataBinding>;
  records: PlanarMountRecords;
  renderPlan: PlanarRenderPlanTracker;
  volumeMoves: PlanarVolumeMoves;
  gpuSlabHolds: PlanarGpuSlabHolds;
  isDestroyed(): boolean;
  /** The stored appearance of a display set. */
  getAppearance(displaySetId: string): PlanarDisplaySetAppearance | undefined;
  /** The inputs of the decision for the plane on display. */
  getDecisionOptions(
    displaySetId: string,
    options: PlanarMountOptions,
    appearance: PlanarDisplaySetAppearance | undefined
  ): PlanarRenderPathDecisionOptions;
  /** Ends a requested move that no pass will make. */
  dropVolumeMove(displaySetId: string): void;
  /** The render modes that the pending remount pass chose so far, by id. */
  getPendingModes(): ReadonlyMap<string, PlanarEffectiveRenderMode> | undefined;
  /** Starts a remount pass, which decides for every layer again. */
  startRemount(): void;
};

/**
 * Finds out whether a mounted layer needs another render mode after a change:
 * of its slab, of the plane, of the size of the canvas, of its volume or of
 * the room for textures. It runs the decision of
 * `PlanarRenderPathDecisionService` for the layers that the change can touch,
 * and starts a remount when one of them has to move.
 */
class PlanarLayerRouting {
  constructor(private readonly host: PlanarLayerRoutingHost) {}

  /**
   * The render mode, and its reason, that a mounted display set needs for an
   * appearance: a slab moves a sampled slice to the
   * GPU volume path, and back, and a slab moves a display set that is drawn
   * from its images to the volume path (`PlanarVolumeMoves.request`). Returns
   * undefined for a display set that is not mounted
   * and for images that form no regular grid, which keep the frame
   * path. The caller starts the remount when
   * the mode differs from the mounted one, and also while a pass is pending,
   * because the pending pass may mount the mode that an older appearance
   * chose. Otherwise it stores the reason in the render plan, whose entry
   * reads the new slab.
   */
  decide(
    displaySetId: string,
    props: PlanarDisplaySetAppearance | undefined
  ): PlanarRenderModeDecision | undefined {
    const { bindings, records, volumeMoves } = this.host;
    const binding = bindings.get(displaySetId);
    const mounted = records.get(displaySetId);

    if (this.host.isDestroyed() || !binding || !mounted) {
      return;
    }

    if (
      !mounted.onVolumePath &&
      (resolveSlabThickness(props?.slabThickness) === 0 ||
        !volumeMoves.request(displaySetId))
    ) {
      return;
    }

    const options = {
      ...mounted.options,
      volumeId: mounted.options.volumeId ?? mounted.requestedVolumeId,
      role: binding.role,
    };

    try {
      const { renderMode, reason } = selectPlanarRenderPath(
        mounted.descriptor,
        {
          ...this.host.getDecisionOptions(displaySetId, options, props),
          preferVolumePath: true,
        }
      );

      return { renderMode, reason };
    } catch {
      this.host.dropVolumeMove(displaySetId);
      volumeMoves.clearDuePass();

      return;
    }
  }

  /**
   * Keeps the 3D texture of a display set while its slab changes: when the
   * plane, slab thickness or blend mode of a display set that draws a slab from
   * the 3D texture (render plan reason `slab` or `slabWork`) changes to
   * another slab, the render path decision holds the 3D texture
   * (`PlanarRenderPathDecisionOptions.holdsGpuSlab`), also for a slab that
   * the CPU would compute, until the slab has not changed for
   * CPU_SLAB_RETURN_DELAY_MS (`slabRested`). So a slab handle dragged
   * over `rendering.planar.cpuSlab.maxThicknessMm` and back mounts the 3D
   * texture once, and its 3D texture is freed only when the drag rests on a
   * slab that the CPU computes. A change to no slab ends the hold at once.
   */
  holdGpuSlab(
    displaySetId: string,
    props: PlanarDisplaySetAppearance | undefined
  ): void {
    const { bindings, gpuSlabHolds, renderPlan } = this.host;
    const binding = bindings.get(displaySetId);
    const reason = renderPlan.getReason(displaySetId);
    const holds =
      !this.host.isDestroyed() &&
      !!binding &&
      resolveSlabThickness(props?.slabThickness) > 0 &&
      getRenderBackendSlotForRenderMode(binding.rendering.renderMode) ===
        'gpuVolume' &&
      (reason === 'slab' || reason === 'slabWork');

    if (holds) {
      gpuSlabHolds.start(displaySetId);
    } else {
      gpuSlabHolds.end(displaySetId);
    }
  }

  /**
   * The hold of the 3D texture of a display set ended because its slab has
   * rested (`holdGpuSlab`): when the decision without the hold gives
   * another render mode, the display set is mounted again, and a slab that the
   * CPU computes frees the 3D texture.
   */
  slabRested(displaySetId: string): void {
    const binding = this.host.bindings.get(displaySetId);
    const decision = this.decide(
      displaySetId,
      this.host.getAppearance(displaySetId)
    );

    if (
      binding &&
      decision &&
      decision.renderMode !== binding.rendering.renderMode
    ) {
      this.host.startRemount();
    }
  }

  /** A turn to another plane can change the cost of a slab. */
  planeChanged(): void {
    // A cardinal axis briefly costs less than either neighbouring oblique
    // plane. Keep the active GPU path through that crossing. Arm all
    // layers before a remount of the first one can return from this pass.
    for (const displaySetId of this.host.bindings.keys()) {
      const props = this.host.getAppearance(displaySetId);

      if (props?.slabThickness) {
        this.holdGpuSlab(displaySetId, props);
      }
    }

    this.rerouteSlabs();
  }

  /** Another size of the canvas can change the cost of a slab. */
  canvasResized(): void {
    this.rerouteSlabs();
  }

  /**
   * A completed volume can lift the original filtering or texture memory
   * constraint.
   */
  volumeLoaded(volumeId: string): void {
    this.reroute((displaySetId, binding) => {
      const reason = this.host.renderPlan.getReason(displaySetId);

      return (
        (reason === 'floatFilter' || reason === 'textureReduced') &&
        !isImageRenderMode(binding.rendering.renderMode) &&
        (binding.data as LoadedData<PlanarPayload>).volumeId === volumeId
      );
    }, true);
  }

  /**
   * Moves each layer that the texture budget has no room for off its 3D texture,
   * and back when there is room: after a change of the dimension group, whose
   * texture the pane alone needs, and when the limits change or another pane
   * gives a texture back. The pane draws nothing until the layer has moved, so
   * no frame shows another dimension group.
   */
  textureRoomChanged(): void {
    if (this.host.isDestroyed()) {
      return;
    }

    this.reroute(
      (displaySetId, { rendering }) =>
        !!rendering.unavailable ||
        this.host.renderPlan.getReason(displaySetId) === 'textureBudget'
    );
  }

  /**
   * Another pane can take the last room for a texture between the decision and
   * the mount of a layer. The layer then takes the path without one.
   */
  moveUnavailableLayers(): void {
    for (const { rendering } of this.host.bindings.values()) {
      if (rendering.unavailable) {
        this.textureRoomChanged();
        return;
      }
    }
  }

  /** Decides again for the layers with a slab. */
  private rerouteSlabs(): void {
    this.reroute(
      (displaySetId) => !!this.host.getAppearance(displaySetId)?.slabThickness
    );
  }

  /**
   * Decides again for each layer on the volume path that a change touches, and
   * starts a remount at the first one that needs another render mode.
   *
   * @param isTouched - Whether the change can move a layer.
   * @param updatesPlan - Whether the reason of a layer that stays can change.
   */
  private reroute(
    isTouched: (displaySetId: string, binding: PlanarDataBinding) => boolean,
    updatesPlan = false
  ): void {
    for (const [displaySetId, binding] of this.host.bindings) {
      if (
        !this.host.records.get(displaySetId)?.onVolumePath ||
        !isTouched(displaySetId, binding)
      ) {
        continue;
      }

      // A pass decides each layer just before loading it. A layer not yet
      // reached will read the latest view. For one already loading, restart
      // only if the new view actually changes its destination.
      const pendingModes = this.host.getPendingModes();
      const mode = pendingModes
        ? pendingModes.get(displaySetId)
        : binding.rendering.renderMode;

      if (mode === undefined) {
        continue;
      }

      const decision = this.decide(
        displaySetId,
        this.host.getAppearance(displaySetId)
      );

      if (decision && decision.renderMode !== mode) {
        this.host.startRemount();
        return;
      }

      if (updatesPlan && !pendingModes && decision) {
        this.host.renderPlan.update(displaySetId, decision);
      }
    }
  }
}

export default PlanarLayerRouting;
