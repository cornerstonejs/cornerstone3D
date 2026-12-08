import { RENDERING_DEFAULTS } from '../constants';
import type { BlendModes } from '../enums';
import { OrientationAxis, Events } from '../enums';
import cache from '../cache/cache';
import triggerEvent from '../utilities/triggerEvent';
import { actorIsA } from '../utilities/actorCheck';
import type { ViewportInput } from '../types/IViewport';
import type { ResetCameraOptions } from '../types/ICamera';
import BaseVolumeViewport from './BaseVolumeViewport';
import {
  sampleDistanceOf,
  setIdleSampleDistanceMultiplier,
} from './helpers/createVolumeMapper';
import type { Types } from '@cornerstonejs/core';
/**
 * An object representing a 3-dimensional volume viewport. VolumeViewport3Ds are used to render
 * 3D volumes in their entirety, and not just load a single slice at a time.
 *
 * For setting volumes on viewports you need to use addVolumesToViewports
 * which will add volumes to the specified viewports.
 */
class VolumeViewport3D extends BaseVolumeViewport {
  constructor(props: ViewportInput) {
    super(props);

    const { parallelProjection, orientation } = this.options;

    const activeCamera = this.getVtkActiveCamera();

    if (parallelProjection != null) {
      activeCamera.setParallelProjection(parallelProjection);
    }

    if (orientation && orientation !== OrientationAxis.ACQUISITION) {
      this.applyViewOrientation(orientation);
    }
  }

  public setSampleDistanceMultiplier = (multiplier: number): void => {
    const actors = this.getActors();
    actors.forEach((actorEntry) => {
      if (actorIsA(actorEntry, 'vtkVolume')) {
        const actor = actorEntry.actor as Types.VolumeActor;
        const mapper = actor.getMapper();

        if (mapper && mapper.getInputData) {
          const imageData = mapper.getInputData();

          if (imageData && mapper.setSampleDistance) {
            setIdleSampleDistanceMultiplier(mapper, multiplier || 1);
            const texture = (
              mapper as unknown as { getScalarTexture?: () => unknown }
            ).getScalarTexture?.();

            mapper.setSampleDistance(
              sampleDistanceOf(imageData, texture, multiplier || 1)
            );
          }
        }
      }
    });

    this.render();
  };

  public getNumberOfSlices = (): number => {
    return 1;
  };

  public isInAcquisitionPlane(): boolean {
    return false;
  }

  public resetCamera({
    resetPan = true,
    resetZoom = true,
    resetToCenter = true,
    resetAspectRatio = true,
    storeAsInitialCamera = true,
  }: ResetCameraOptions = {}): boolean {
    super.resetCamera({
      resetPan,
      resetZoom,
      resetToCenter,
      resetAspectRatio,
      storeAsInitialCamera,
    });
    const activeCamera = this.getVtkActiveCamera();

    if (activeCamera.getParallelProjection()) {
      activeCamera.setClippingRange(
        -RENDERING_DEFAULTS.MAXIMUM_RAY_DISTANCE,
        RENDERING_DEFAULTS.MAXIMUM_RAY_DISTANCE
      );
    } else {
      activeCamera.setClippingRange(
        RENDERING_DEFAULTS.MINIMUM_SLAB_THICKNESS,
        RENDERING_DEFAULTS.MAXIMUM_RAY_DISTANCE
      );
    }

    // reset camera clipping range
    const renderer = this.getRenderer();
    renderer.resetCameraClippingRange();
    return true;
  }

  getRotation = (): number => 0;

  getCurrentImageIdIndex = (): number => {
    return 0;
  };

  getCurrentImageId = (): string => {
    return null;
  };

  setSlabThickness(slabThickness: number, filterActorUIDs?: string[]): void {
    return null;
  }

  setBlendMode(
    blendMode: BlendModes,
    filterActorUIDs?: string[],
    immediate?: boolean
  ): void {
    return null;
  }

  /**
   * Resets the properties of the volume to their default values.
   *
   * @param [volumeId] - The id of the volume to reset. If not provided, the default volume will be reset.
   * @returns A promise that resolves when the default VOI is on the actor and
   * VOI_MODIFIED fired. The camera reset is synchronous. A missing actor or
   * volume rejects the promise.
   */
  async resetProperties(volumeId?: string): Promise<void> {
    const volumeActor = volumeId
      ? this.getActor(volumeId)
      : this.getDefaultActor();

    if (!volumeActor) {
      throw new Error(`No actor found for the given volumeId: ${volumeId}`);
    }

    // if a custom slabThickness was set, we need to reset it
    if (volumeActor.slabThickness) {
      volumeActor.slabThickness = RENDERING_DEFAULTS.MINIMUM_SLAB_THICKNESS;
      this.viewportProperties.slabThickness = undefined;
      this.updateClippingPlanesForActors(this.getCamera());
    }

    volumeId ||= this.getVolumeId();
    const imageVolume = cache.getVolume(volumeId);

    if (!imageVolume) {
      throw new Error(
        `imageVolume with id: ${volumeId} does not exist in cache`
      );
    }

    this.setCamera(this.initialCamera);

    if (await this._resetVolumeVOI(volumeActor, volumeId, imageVolume)) {
      triggerEvent(
        this.element,
        Events.VOI_MODIFIED,
        super.getVOIModifiedEventDetail(volumeId)
      );
    }
  }

  public resetCameraForResize = (): boolean => {
    return this.resetCamera({
      resetPan: true,
      resetZoom: true,
      resetToCenter: true,
    });
  };

  public getSliceIndex(): number {
    return null;
  }

  public setCamera(props) {
    super.setCamera(props);
    this.getRenderer().resetCameraClippingRange();
    this.render();
  }

  protected setCameraClippingRange() {
    const activeCamera = this.getVtkActiveCamera();
    if (activeCamera.getParallelProjection()) {
      activeCamera.setClippingRange(
        -RENDERING_DEFAULTS.MAXIMUM_RAY_DISTANCE,
        RENDERING_DEFAULTS.MAXIMUM_RAY_DISTANCE
      );
    } else {
      activeCamera.setClippingRange(
        RENDERING_DEFAULTS.MINIMUM_SLAB_THICKNESS,
        RENDERING_DEFAULTS.MAXIMUM_RAY_DISTANCE
      );
    }
  }

  resetSlabThickness(): void {
    return null;
  }
}

export default VolumeViewport3D;
