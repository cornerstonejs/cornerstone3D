import { Events } from '../../../enums';
import eventTarget from '../../../eventTarget';
import type { IImageVolume, Point3 } from '../../../types';
import triggerEvent from '../../../utilities/triggerEvent';
import type PlanarMountedData from './PlanarMountedData';
import type { PlanarDataBinding } from './PlanarMountedData';
import {
  createRenderPlanLayer,
  isSameRenderPlanLayer,
} from './planarRenderPlan';
import type {
  PlanarDisplaySetAppearance,
  PlanarEffectiveRenderMode,
  RenderPlanChangedEventDetail,
  RenderPlanLayer,
  RenderPlanReason,
} from './PlanarViewportTypes';

export type PlanarRenderPlanHost = {
  viewportId: string;
  renderingEngineId: string;
  element: HTMLDivElement;
  bindings: ReadonlyMap<string, PlanarDataBinding>;
  mountedData: Pick<PlanarMountedData, 'getCurrentBinding'>;
  /**
   * The appearance that a binding draws: the slab that it keeps while a remount
   * for a new slab is pending, else its stored appearance.
   */
  getDrawnAppearance(
    displaySetId: string,
    binding: PlanarDataBinding
  ): Pick<PlanarDisplaySetAppearance, 'slabThickness'> | undefined;
  /** The normal of the plane of the view that the source draws. */
  getViewPlaneNormal(): Point3 | undefined;
};

/**
 * The render plan of a planar viewport: why each mounted display set has the
 * render mode that it has, and the entry of each that the last
 * `RENDER_PLAN_CHANGED` gave. The entries are read from the bindings at each
 * question, so they never lag behind what is mounted.
 */
class PlanarRenderPlanTracker {
  /**
   * The reason of the decision behind the mounted render mode of each display
   * set, undefined for a plain path. A display set has an entry once its
   * decision is stored.
   */
  private readonly reasonByDisplaySetId = new Map<
    string,
    RenderPlanReason | undefined
  >();
  /** The render plan entry of each display set that the last event gave. */
  private readonly layerByDisplaySetId = new Map<string, RenderPlanLayer>();

  constructor(private readonly host: PlanarRenderPlanHost) {}

  /** The entry of each mounted layer, the source first. */
  getLayers(): RenderPlanLayer[] {
    const source = this.host.mountedData.getCurrentBinding();
    const plan: RenderPlanLayer[] = [];

    for (const [displaySetId, binding] of this.host.bindings) {
      const layer = this.getLayer(displaySetId);

      if (!layer) {
        continue;
      }

      if (binding === source) {
        plan.unshift(layer);
      } else {
        plan.push(layer);
      }
    }

    return plan;
  }

  /** The reason of the decision behind the mounted render mode. */
  getReason(displaySetId: string): RenderPlanReason | undefined {
    return this.reasonByDisplaySetId.get(displaySetId);
  }

  /**
   * Stores the reason of the decision behind the mounted render mode of a
   * display set, when a decision is given, and fires `RENDER_PLAN_CHANGED` on
   * the element and on the event target when its entry differs from the entry
   * of the last event.
   */
  update(displaySetId: string, decision?: { reason?: RenderPlanReason }): void {
    if (decision) {
      this.reasonByDisplaySetId.set(displaySetId, decision.reason);
    }

    const previous = this.layerByDisplaySetId.get(displaySetId);
    const current = this.getLayer(displaySetId);

    if (!current || isSameRenderPlanLayer(previous, current)) {
      return;
    }

    this.layerByDisplaySetId.set(displaySetId, current);

    const detail: RenderPlanChangedEventDetail = {
      renderingEngineId: this.host.renderingEngineId,
      viewportId: this.host.viewportId,
      displaySetId,
      previous,
      current,
      reason: current.reason,
    };

    triggerEvent(this.host.element, Events.RENDER_PLAN_CHANGED, detail);
    triggerEvent(eventTarget, Events.RENDER_PLAN_CHANGED, detail);
  }

  /** Forgets a display set that is no longer mounted. */
  forget(displaySetId: string): void {
    this.reasonByDisplaySetId.delete(displaySetId);
    this.layerByDisplaySetId.delete(displaySetId);
  }

  /**
   * The render plan entry of one mounted display set. A layer drawn from a
   * volume is read with its volume, the slab that it draws and the plane of the
   * view that the source draws.
   */
  private getLayer(displaySetId: string): RenderPlanLayer | undefined {
    const binding = this.host.bindings.get(displaySetId);

    if (!binding || !this.reasonByDisplaySetId.has(displaySetId)) {
      return;
    }

    const { rendering } = binding as {
      rendering: {
        renderMode: PlanarEffectiveRenderMode;
        slabTooLarge?: boolean;
        imageVolume?: IImageVolume;
        sliceSourceGrid?: Pick<IImageVolume, 'direction' | 'spacing'>;
      };
    };
    const grid = rendering.imageVolume ?? rendering.sliceSourceGrid;
    const drawnSlab = this.host.getDrawnAppearance(displaySetId, binding);

    return createRenderPlanLayer(
      displaySetId,
      binding.role,
      rendering.renderMode,
      rendering.slabTooLarge
        ? 'slabTooLarge'
        : this.reasonByDisplaySetId.get(displaySetId),
      grid && {
        volume: grid,
        preparedFrame: !!rendering.sliceSourceGrid,
        slabThickness: drawnSlab?.slabThickness,
        viewPlaneNormal: this.host.getViewPlaneNormal(),
      }
    );
  }
}

export default PlanarRenderPlanTracker;
