import type { Point3 } from '../../../types';
import type { EffectiveRenderBackend } from '../../../types/RenderBackendRegistry';
import {
  getRenderBackendForRenderMode,
  isImageRenderMode,
  isVolumeRenderMode,
} from '../../helpers/renderBackendRegistry';
import type { LoadedData } from '../ViewportArchitectureTypes';
import type PlanarDataLoader from './PlanarDataLoader';
import type { PlanarDataBinding } from './PlanarMountedData';
import { getMountedOptions } from './planarMountOptions';
import type PlanarMountRecords from './PlanarMountRecords';
import { defaultPlanarRenderPathDecisionService } from './PlanarRenderPathDecisionService';
import type PlanarRenderPathErrors from './PlanarRenderPathErrors';
import type PlanarRenderPlanTracker from './PlanarRenderPlanTracker';
import { getPlanarViewStateOnVolumePath } from './planarSliceState';
import type {
  PlanarDisplaySetAppearance,
  PlanarEffectiveRenderMode,
  PlanarMountOptions,
  PlanarPayload,
  PlanarViewState,
  RenderPlanReason,
} from './PlanarViewportTypes';
import type { PlanarScene } from './planarScene';
import type PlanarVolumeMoves from './PlanarVolumeMoves';
import { getViewProps, keepViewPropPlace } from './planarViewPropOrder';
import type PlanarWithheldSlabs from './PlanarWithheldSlabs';

export type PlanarRemountsHost = Pick<
  PlanarScene,
  | 'getBindings'
  | 'getCurrentBinding'
  | 'getRenderContext'
  | 'getViewState'
  | 'isDestroyed'
> & {
  records: PlanarMountRecords;
  renderPlan: PlanarRenderPlanTracker;
  volumeMoves: PlanarVolumeMoves;
  withheldSlabs: PlanarWithheldSlabs;
  loader: Pick<PlanarDataLoader, 'load'>;
  errors: PlanarRenderPathErrors;
  /** Writes a view state patch with no draw and no event. */
  stageViewState(patch: Partial<PlanarViewState>): void;
  getCurrentImageIdIndex(): number;
  getFocalPoint(): Point3 | undefined;
  /** Runs one pass: `remountBindings`, and what the viewport does around it. */
  runPass(modes: Map<string, PlanarEffectiveRenderMode>): Promise<void>;
  /** Replaces a binding (`BaseViewport.addLoadedData`). */
  bind(
    displaySetId: string,
    data: LoadedData<PlanarPayload>,
    options: Pick<PlanarMountOptions, 'role'> & {
      renderMode: PlanarEffectiveRenderMode;
    },
    isStale: () => boolean
  ): Promise<boolean>;
  /**
   * Remembers the look of a display set. The function that it gives tells of
   * each default that changed since.
   */
  watchAppearance(displaySetId: string): () => void;
  /** What a binding draws with now. */
  getAppliedAppearance(
    displaySetId: string
  ): PlanarDisplaySetAppearance | undefined;
  /** Ends the requested move of a display set, made or failed. */
  endVolumeMove(displaySetId: string, moved: boolean): void;
  render(): void;
};

/** A pass that has not settled yet, and the render modes that it decided. */
type PendingPass = {
  update: Promise<void>;
  modes: Map<string, PlanarEffectiveRenderMode>;
};

/**
 * Mounts the display sets of a planar viewport again in place when their render
 * mode changes: after a switch of the render backend, for a slab, and to move
 * images to their volume. The viewport, its view, the appearance and the
 * annotations stay. A newer pass makes an older one stale.
 */
class PlanarRemounts {
  private passId = 0;
  private pending?: PendingPass;

  constructor(private readonly host: PlanarRemountsHost) {}

  /** The render modes that the pending pass decided so far, if one runs. */
  getPendingModes():
    | ReadonlyMap<string, PlanarEffectiveRenderMode>
    | undefined {
    return this.pending?.modes;
  }

  /**
   * Starts a pass and keeps it as the pending pass (the pass that has not
   * settled yet) until it settles. A pass decides the render mode of a display
   * set before it awaits the data and mounts after, so an appearance change
   * while a pass is pending starts a new pass, which makes the pending one
   * stale and decides again for the final appearance.
   */
  start(): void {
    const modes = new Map<string, PlanarEffectiveRenderMode>();
    const update = this.host.runPass(modes);

    this.pending = { update, modes };
    void update.finally(() => {
      if (this.pending?.update === update) {
        this.pending = undefined;
      }
    });
  }

  /** The end of the pending pass, also of one that failed, if one runs. */
  getPendingPass(): Promise<void> | undefined {
    return this.pending?.update.catch(() => undefined);
  }

  /**
   * Decides, loads and mounts the bindings of one pass. The pass first decides
   * and loads the data of every binding, then mounts the bindings whose render
   * mode changes, one after the other. A binding whose decision, load or mount
   * throws keeps its render path and gets the stored appearance
   * (`releaseWithheldSlabAfterError`). An overlay that has no backend of its
   * own follows the backend of the render mode that the pass chose for the
   * source, as it follows the mounted source otherwise. Each remounted binding
   * keeps the place of the one it replaces in the draw order
   * (`keepViewPropPlace`). A binding whose render mode stays gets the stored
   * appearance when it drew a withheld slab.
   *
   * A display set keeps the path that it is mounted on: one on the volume path
   * stays there, and one on the frame path stays on its images whatever its
   * slab and the cache say now, unless its move was asked for
   * (`PlanarVolumeMoves.request`). An overlay of other images is on its own
   * volume from its mount on when its images form one (`drawsFromOwnVolume`),
   * so a move of the source moves no overlay. A display set that moves is
   * mounted on the volume in place (`stageMove`). A move that fails keeps the
   * frame path and puts back the orientation that the request replaced.
   *
   * @param pendingModes - Takes the render mode of each display set as soon as
   * the pass has decided it.
   * @returns Whether the pass is still the current one and changed a binding.
   */
  async remountBindings(
    pendingModes: Map<string, PlanarEffectiveRenderMode>
  ): Promise<boolean> {
    const passId = ++this.passId;
    const isStale = () => passId !== this.passId || this.host.isDestroyed();
    const { records, renderPlan, volumeMoves, errors } = this.host;
    let changed = false;

    // Remount the source binding first: overlays without an explicit
    // renderBackend inherit the source's mounted backend, so the source must
    // resolve to the new backend before the overlays re-run their decisions
    // (the source is not guaranteed to be first in insertion order after a
    // promoteSourceDisplaySetId).
    const sourceBinding = this.host.getCurrentBinding();
    const bindingEntries = Array.from(this.host.getBindings().entries());
    const orderedEntries = [
      ...bindingEntries.filter(([, binding]) => binding === sourceBinding),
      ...bindingEntries.filter(([, binding]) => binding !== sourceBinding),
    ];
    const mounts: Array<{
      displaySetId: string;
      binding: PlanarDataBinding;
      data: LoadedData<PlanarPayload>;
      renderMode: PlanarEffectiveRenderMode;
      reason?: RenderPlanReason;
    }> = [];
    let sourceRenderBackend: EffectiveRenderBackend | undefined;

    for (const [displaySetId, binding] of orderedEntries) {
      if (isStale()) {
        return false;
      }

      // Skip bindings that were removed or replaced (e.g. by a concurrent
      // setDisplaySets) since this pass started.
      if (this.host.getBindings().get(displaySetId) !== binding) {
        continue;
      }

      const mounted = records.get(displaySetId);

      if (!mounted) {
        continue;
      }

      const { options } = mounted;
      const movesToVolumePath =
        !mounted.onVolumePath && volumeMoves.has(displaySetId);

      try {
        const { data, selectedPath } = await this.host.loader.load(
          displaySetId,
          {
            ...options,
            volumeId: options.volumeId ?? mounted.requestedVolumeId,
            orientation: this.host.getViewState().orientation,
            role: binding.role,
            renderBackend:
              binding === sourceBinding
                ? options.renderBackend
                : (options.renderBackend ?? sourceRenderBackend),
          },
          {
            pendingModes,
            descriptor: mounted.descriptor,
            preferVolumePath: mounted.onVolumePath || movesToVolumePath,
            keepsFramePath: !mounted.onVolumePath && !movesToVolumePath,
          }
        );

        if (binding === sourceBinding) {
          sourceRenderBackend = getRenderBackendForRenderMode(
            selectedPath.renderMode
          );
        }

        if (
          isStale() ||
          this.host.getBindings().get(displaySetId) !== binding
        ) {
          continue;
        }

        if (selectedPath.renderMode === binding.rendering.renderMode) {
          renderPlan.update(displaySetId, selectedPath);
          this.releaseWithheldSlab(displaySetId, binding);
          this.host.endVolumeMove(displaySetId, false);
          continue;
        }

        mounts.push({
          displaySetId,
          binding,
          data,
          renderMode: selectedPath.renderMode,
          reason: selectedPath.reason,
        });
      } catch (error) {
        errors.report(error, displaySetId);
        this.releaseWithheldSlabAfterError(displaySetId, binding);
        this.host.endVolumeMove(displaySetId, false);
      }
    }

    for (const { displaySetId, binding, data, renderMode, reason } of mounts) {
      if (isStale()) {
        return false;
      }

      if (this.host.getBindings().get(displaySetId) !== binding) {
        continue;
      }

      const moves =
        isImageRenderMode(binding.rendering.renderMode) &&
        isVolumeRenderMode(renderMode);
      let undoMove: (() => void) | undefined;
      let added = false;

      try {
        const announceAppearance = this.host.watchAppearance(displaySetId);

        undoMove = moves
          ? this.stageMove(displaySetId, binding, data)
          : undefined;

        const { renderer } = this.host.getRenderContext().vtk;
        const propsBefore = getViewProps(renderer);

        added = await this.host.bind(
          displaySetId,
          data,
          { renderMode, role: binding.role },
          () =>
            isStale() || this.host.getBindings().get(displaySetId) !== binding
        );

        if (added) {
          keepViewPropPlace(
            renderer,
            propsBefore,
            this.host.getBindings().get(displaySetId)
          );
          renderPlan.update(displaySetId, { reason });
          announceAppearance();
        }

        changed = changed || added;
      } catch (error) {
        errors.report(error, displaySetId);
        this.releaseWithheldSlabAfterError(displaySetId, binding);
      }

      if (!added) {
        undoMove?.();
      }

      if (moves && (added || !isStale())) {
        this.host.endVolumeMove(displaySetId, added);
      }
    }

    return changed && !isStale();
  }

  /**
   * Prepares the mount of a display set that moves from the frame path to the
   * volume path, before its new binding takes the view state and the
   * appearance, so its first draw shows the image on display in its place:
   * - the mount record says that it is on the volume path, with the id of the
   *   volume that it shows;
   * - the overrides of its appearance stay as they are: a window, an invert or
   *   a VOI LUT function that the user or the application set stays on display,
   *   and a key without one takes the default of the volume, the one of its
   *   canonical middle image, in place of the default of the image on display;
   * - for the source, the view state gets the slice and the orientation of
   *   `getPlanarViewStateOnVolumePath`.
   *
   * @returns A function that puts the mount record and the view state back for
   * a mount that did not bind.
   */
  private stageMove(
    displaySetId: string,
    binding: PlanarDataBinding,
    data: LoadedData<PlanarPayload>
  ): () => void {
    const { records } = this.host;
    const mounted = records.get(displaySetId);
    const { slice, orientation } = this.host.getViewState();

    if (binding === this.host.getCurrentBinding()) {
      const { imageIds } = binding.data as LoadedData<PlanarPayload>;

      this.host.stageViewState(
        getPlanarViewStateOnVolumePath({
          viewState: this.host.getViewState(),
          imageVolume: data.imageVolume,
          imageId: imageIds[this.host.getCurrentImageIdIndex()],
          showsPlaneOfImages: (name) =>
            !!mounted &&
            defaultPlanarRenderPathDecisionService.showsPlaneOfImages(
              mounted.descriptor,
              name
            ),
          getFocalPoint: () => this.host.getFocalPoint(),
        })
      );
    }

    const restoreRecord =
      mounted &&
      records.stage(displaySetId, {
        ...mounted,
        onVolumePath: true,
        options: getMountedOptions(
          { ...mounted.options, volumeId: mounted.requestedVolumeId },
          true,
          data.volumeId
        ),
      });

    return () => {
      // A mount that came meanwhile has a record of its own, which stays.
      restoreRecord?.();

      if (this.host.getBindings().get(displaySetId) === binding) {
        this.host.stageViewState({ slice, orientation });
      }
    };
  }

  /**
   * Gives a binding the stored appearance when it drew a withheld slab and
   * keeps its render mode after all. Its entry of the render plan then reads
   * the stored slab.
   */
  private releaseWithheldSlab(
    displaySetId: string,
    binding: PlanarDataBinding
  ): void {
    if (!this.host.withheldSlabs.release(binding)) {
      return;
    }

    const props = this.host.getAppliedAppearance(displaySetId);

    if (props !== undefined) {
      binding.updateAppearance(props);
      this.host.render();
    }

    this.host.renderPlan.update(displaySetId);
  }

  /**
   * Gives the mounted binding of a display set the stored appearance after its
   * remount failed, so the render path that works draws the new slab and no
   * binding keeps a withheld slab.
   */
  private releaseWithheldSlabAfterError(
    displaySetId: string,
    binding: PlanarDataBinding
  ): void {
    if (
      !this.host.isDestroyed() &&
      this.host.getBindings().get(displaySetId) === binding
    ) {
      this.releaseWithheldSlab(displaySetId, binding);
    }
  }
}

export default PlanarRemounts;
