import type { IDynamicImageVolume } from '../../../types';
import { isImageRenderMode } from '../../helpers/renderBackendRegistry';
import type { LoadedData } from '../ViewportArchitectureTypes';
import {
  getOwnDimensionGroupNumber,
  getShownDimensionGroupNumber,
  notifyDimensionGroup,
} from '../volumeDimensionGroup';
import type PlanarMountedData from './PlanarMountedData';
import type { PlanarDataBinding } from './PlanarMountedData';
import type { PlanarPayload, PlanarViewState } from './PlanarViewportTypes';

export type PlanarDimensionGroupHost = {
  /** What an event of the viewport names. */
  viewport: { element: HTMLDivElement; id: string; renderingEngineId: string };
  bindings: ReadonlyMap<string, PlanarDataBinding>;
  mountedData: Pick<PlanarMountedData, 'getCurrentBinding'>;
  getViewState(): PlanarViewState;
  /** Whether the viewport was made with the `suppressEvents` option. */
  suppressesEvents(): boolean;
};

/** The dimension group that a viewport shows at one moment. */
type ShownDimensionGroup = {
  volume: IDynamicImageVolume;
  dimensionGroupNumber: number;
};

/**
 * The dimension group (time point) of a planar viewport over dynamic (4D)
 * volumes: which volume and which group show, and the event that tells of a
 * change. It keeps nothing: the group of its own is in the view state of the
 * viewport, and the group of the volume is in the volume.
 */
class PlanarDimensionGroup {
  constructor(private readonly host: PlanarDimensionGroupHost) {}

  /**
   * The dynamic volume whose dimension group the viewport shows, and that
   * dimension group (`getShownDimensionGroupNumber`): the volume of the
   * source when it is dynamic, else the first dynamic volume of an overlay,
   * as the PET of a fusion. Undefined when the viewport shows no dynamic
   * volume; a display set drawn as images shows every image of every
   * dimension group, and no volume.
   */
  getShown(): ShownDimensionGroup | undefined {
    const bindings = [
      this.host.mountedData.getCurrentBinding(),
      ...this.host.bindings.values(),
    ];

    for (const binding of bindings) {
      if (!binding || isImageRenderMode(binding.rendering?.renderMode)) {
        continue;
      }

      const volume = (binding.data as LoadedData<PlanarPayload>).imageVolume;
      const dimensionGroupNumber = getShownDimensionGroupNumber(
        this.host.getViewState(),
        volume
      );

      if (dimensionGroupNumber) {
        return {
          volume: volume as IDynamicImageVolume,
          dimensionGroupNumber,
        };
      }
    }
  }

  /**
   * Remembers the dimension group on display before a change of the view
   * state.
   *
   * @returns A function that fires the event when the viewport shows another
   * group since, or began or ceased to have a group of its own.
   */
  watchChange(): () => void {
    const before = this.getShown();
    const hasOwnGroup = () =>
      !!getOwnDimensionGroupNumber(this.host.getViewState(), before?.volume);
    const hadOwnGroup = hasOwnGroup();

    return () => {
      if (
        this.getShown()?.dimensionGroupNumber !==
          before?.dimensionGroupNumber ||
        hadOwnGroup !== hasOwnGroup()
      ) {
        this.announce();
      }
    };
  }

  /**
   * A change of the dimension group of a dynamic volume moves a viewport
   * that shows the volume and has no dimension group of its own: the
   * viewport tells it with its own event.
   */
  followVolume(volumeId: string | undefined): void {
    const shown = this.getShown();

    if (
      shown &&
      shown.volume.volumeId === volumeId &&
      getOwnDimensionGroupNumber(this.host.getViewState(), shown.volume) ===
        undefined
    ) {
      this.announce();
    }
  }

  /**
   * Fires {@link Events.VIEWPORT_DIMENSION_GROUP_CHANGED} on the element of
   * the viewport and on the event target with the dimension group that the
   * viewport shows now, unless the viewport was made with the
   * `suppressEvents` option.
   */
  private announce(): void {
    const shown = this.getShown();

    if (!shown || this.host.suppressesEvents()) {
      return;
    }

    notifyDimensionGroup(
      this.host.viewport,
      shown.volume,
      this.host.getViewState()
    );
  }
}

export default PlanarDimensionGroup;
