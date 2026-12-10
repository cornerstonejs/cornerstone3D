import cache from '../../../cache/cache';
import type BlendModes from '../../../enums/BlendModes';
import { Events } from '../../../enums';
import type { VOILUTFunctionType } from '../../../enums';
import { ActorRenderMode } from '../../../types';
import type {
  ActorEntry,
  ColormapPublic,
  IVolumeInput,
  VOILUTState,
} from '../../../types';
import triggerEvent from '../../../utilities/triggerEvent';
import { getValidVOILUTFunction } from '../../../utilities/voiLUTFunction';
import {
  findMatchingColormap,
  getMaxOpacity,
  getThresholdValue,
} from '../../../utilities/colormap';
import { getTransferFunctionNodes } from '../../../utilities/transferFunctionUtils';
import genericViewportDisplaySetMetadataProvider from '../../../utilities/genericViewportDisplaySetMetadataProvider';
import type { PlanarRendering } from './planarRuntimeTypes';
import {
  clonePlanarLegacyProperties,
  mergePlanarLegacyProperties,
  clonePlanarOrientation,
  type PlanarLegacyViewportProperties,
  toPlanarDataPresentation,
} from './planarLegacyCompatibility';
import { mapSlabTypeToBlendMode } from './planarVolumeSliceBlendMode';
import type {
  PlanarViewState,
  PlanarDataPresentation,
  PlanarRegisteredDataSet,
  PlanarSetDataOptions,
} from './PlanarViewportTypes';

export const PLANAR_LEGACY_PER_IMAGE_DEFAULT_PROPERTIES_LIMIT = 2048;

export type PlanarLegacyCompatibilityHost = {
  getElement(): HTMLDivElement;
  getViewportId(): string;
  getRequestedOrientation(): PlanarViewState['orientation'];
  prepareVolumeCompatibilityCamera(): void;
  setDisplaySets(
    ...entries: Array<{ displaySetId: string; options?: PlanarSetDataOptions }>
  ): Promise<void>;
  setImageIdIndex(imageIdIndex: number): Promise<string>;
  getCurrentImageId(): string | undefined;
  render(): void;
  removeBindingsExcept(keepDataIds: Set<string>): void;
  setCameraOrientation(orientation: PlanarViewState['orientation']): void;
  setDataPresentationState(
    dataId: string,
    presentation: PlanarDataPresentation
  ): void;
  setDisplaySetPresentation(
    displaySetId: string,
    presentation: Partial<PlanarDataPresentation>
  ): void;
  getDisplaySetPresentation(dataId: string): PlanarDataPresentation | undefined;
  getCameraOrientation(): PlanarViewState['orientation'];
  getCurrentPlanarRendering(): PlanarRendering | undefined;
  getActiveDataId(): string | undefined;
  getFirstBoundDataId(): string | undefined;
  findDataIdByVolumeId(volumeId: string): string | undefined;
  getBindingActor(dataId: string): unknown;
  getDefaultVOIRange(
    dataId: string
  ): { lower: number; upper: number } | undefined;
  getVOILUTState(dataId: string): VOILUTState;
  getDefaultVOILUTFunction(dataId: string): VOILUTFunctionType | undefined;
  getImageCount(): number;
  getMaxImageIdIndex(): number;
};

class PlanarLegacyCompatibilityController {
  private readonly managedDataIds = new Set<string>();
  // The data ids that a mount is currently applying to the viewport. See
  // mountVolumes and removeData.
  private readonly mountingDataIds = new Set<string>();
  private readonly volumeDataIds = new Map<string, string>();
  private stackSetRequestId = 0;
  private readonly properties = new Map<
    string,
    PlanarLegacyViewportProperties
  >();
  private readonly globalDefaultProperties = new Map<
    string,
    PlanarLegacyViewportProperties
  >();
  private readonly perImageIdDefaultProperties = new Map<
    string,
    PlanarLegacyViewportProperties
  >();

  private readonly onStackNewImage = (event: Event) => {
    if (this.perImageIdDefaultProperties.size === 0) {
      return;
    }

    const detail = (event as CustomEvent<{ imageId?: string }>).detail;
    const imageId = detail?.imageId;
    const targetDataId = this.resolveTargetDataId();

    if (!targetDataId) {
      return;
    }

    const perImageProps = imageId
      ? this.getPerImageDefaultProperties(imageId)
      : undefined;
    const globalProps = this.globalDefaultProperties.get(targetDataId);
    const propsToApply = perImageProps || globalProps;

    if (!propsToApply) {
      return;
    }

    this.setProperties(propsToApply);
  };

  constructor(private readonly host: PlanarLegacyCompatibilityHost) {
    host
      .getElement()
      .addEventListener(Events.STACK_NEW_IMAGE, this.onStackNewImage);
  }

  async setStack(imageIds: string[], currentImageIdIndex = 0): Promise<string> {
    if (!imageIds.length) {
      throw new Error('[PlanarViewport] Cannot set an empty stack');
    }

    const requestId = ++this.stackSetRequestId;
    const dataId = this.getLegacyStackDataId();
    const clampedImageIdIndex = Math.min(
      Math.max(0, currentImageIdIndex),
      imageIds.length - 1
    );
    let registered = false;

    try {
      this.host.removeBindingsExcept(new Set());
      this.registerDataSet(dataId, {
        imageIds,
        initialImageIdIndex: clampedImageIdIndex,
      });
      registered = true;

      await this.host.setDisplaySets({
        displaySetId: dataId,
        options: {
          orientation: this.host.getRequestedOrientation(),
        },
      });

      if (requestId !== this.stackSetRequestId) {
        return imageIds[clampedImageIdIndex];
      }

      const resolvedImageId =
        await this.host.setImageIdIndex(clampedImageIdIndex);

      this.prunePerImageDefaultProperties(new Set(imageIds));

      return this.host.getCurrentImageId() || resolvedImageId;
    } catch (error) {
      if (registered && requestId === this.stackSetRequestId) {
        this.removeData(dataId);
      }
      throw error;
    }
  }

  async setVolumes(
    volumeInputArray: IVolumeInput[],
    immediate = false,
    suppressEvents = false
  ): Promise<void> {
    await this.mountVolumes(volumeInputArray, true, suppressEvents);

    if (immediate) {
      this.host.render();
    }
  }

  async addVolumes(
    volumeInputArray: IVolumeInput[],
    immediate = false,
    suppressEvents = false
  ): Promise<void> {
    await this.mountVolumes(volumeInputArray, false, suppressEvents);

    if (immediate) {
      this.host.render();
    }
  }

  setProperties(
    properties: PlanarLegacyViewportProperties = {},
    volumeIdOrSuppressEvents?: string | boolean,
    suppressEvents = false
  ): void {
    const volumeId =
      typeof volumeIdOrSuppressEvents === 'string'
        ? volumeIdOrSuppressEvents
        : undefined;
    const targetDataId = this.resolveTargetDataId(volumeId);

    if (!targetDataId) {
      return;
    }

    const previousProperties = this.properties.get(targetDataId) || {};
    const nextProperties = mergePlanarLegacyProperties(
      previousProperties,
      properties
    );

    const currentDefaults =
      this.globalDefaultProperties.get(targetDataId) || {};
    this.globalDefaultProperties.set(
      targetDataId,
      mergePlanarLegacyProperties(properties, currentDefaults)
    );

    const wasSequenceApplied =
      properties.colormap !== undefined &&
      this.host.getVOILUTState(targetDataId).voiLUTSequenceApplied;
    this.properties.set(targetDataId, nextProperties);

    if (properties.orientation !== undefined) {
      this.host.setCameraOrientation(
        clonePlanarOrientation(properties.orientation)
      );
    }

    this.host.setDataPresentationState(
      targetDataId,
      toPlanarDataPresentation(nextProperties)
    );

    // Stack callers pass suppressEvents second, volume callers third.
    if (suppressEvents || volumeIdOrSuppressEvents === true) {
      return;
    }

    // A colormap replaces the VOI LUT Sequence: report the change in VOI_MODIFIED.
    const sequenceToggled =
      properties.colormap !== undefined &&
      this.host.getVOILUTState(targetDataId).voiLUTSequenceApplied !==
        wasSequenceApplied;

    if (
      properties.voiRange !== undefined ||
      properties.invert !== undefined ||
      sequenceToggled
    ) {
      this.emitVOIModified(
        targetDataId,
        volumeId,
        properties.invert !== undefined &&
          !!properties.invert !== !!previousProperties.invert
      );
    }

    if (properties.colormap !== undefined) {
      this.emitColormapModified(targetDataId, volumeId);
    }
  }

  setDefaultProperties(
    properties: PlanarLegacyViewportProperties = {},
    imageId?: string
  ): void {
    if (imageId == null) {
      const targetDataId = this.resolveTargetDataId();
      if (!targetDataId) {
        return;
      }
      this.globalDefaultProperties.set(
        targetDataId,
        clonePlanarLegacyProperties(properties)
      );
      return;
    }

    this.setPerImageDefaultProperties(
      imageId,
      clonePlanarLegacyProperties(properties)
    );

    if (this.host.getCurrentImageId() === imageId) {
      this.setProperties(properties);
    }
  }

  clearDefaultProperties(imageId?: string): void {
    if (imageId == null) {
      const targetDataId = this.resolveTargetDataId();
      if (targetDataId) {
        this.globalDefaultProperties.delete(targetDataId);
      }
      this.resetProperties();
      return;
    }

    this.perImageIdDefaultProperties.delete(imageId);
    this.resetToDefaultProperties();
  }

  resetToDefaultProperties(): void {
    const targetDataId = this.resolveTargetDataId();
    if (!targetDataId) {
      return;
    }

    const currentImageId = this.host.getCurrentImageId();
    const defaultProperties =
      (currentImageId
        ? this.getPerImageDefaultProperties(currentImageId)
        : undefined) ||
      this.globalDefaultProperties.get(targetDataId) ||
      {};

    this.properties.set(
      targetDataId,
      clonePlanarLegacyProperties(defaultProperties)
    );

    if (defaultProperties.orientation !== undefined) {
      this.host.setCameraOrientation(
        clonePlanarOrientation(defaultProperties.orientation)
      );
    }

    this.host.setDataPresentationState(
      targetDataId,
      toPlanarDataPresentation(defaultProperties)
    );
  }

  getProperties(volumeId?: string): PlanarLegacyViewportProperties {
    const targetDataId = this.resolveTargetDataId(volumeId);
    const dataPresentation = targetDataId
      ? this.host.getDisplaySetPresentation(targetDataId)
      : undefined;
    const legacyProperties = targetDataId
      ? this.properties.get(targetDataId)
      : undefined;
    const merged: PlanarLegacyViewportProperties = {
      ...clonePlanarLegacyProperties(legacyProperties || {}),
      ...(dataPresentation
        ? clonePlanarLegacyProperties(dataPresentation)
        : {}),
      ...(this.host.getCameraOrientation()
        ? {
            orientation: clonePlanarOrientation(
              this.host.getCameraOrientation()
            ),
          }
        : {}),
    };

    if (!merged.voiRange && targetDataId) {
      const defaultVOIRange = this.host.getDefaultVOIRange(targetDataId);
      if (defaultVOIRange) {
        merged.voiRange = { ...defaultVOIRange };
      }
    }

    if (targetDataId) {
      // As on the stack viewport: set by the user only when the function in
      // effect is different from the function of the file.
      const { VOILUTFunction } = this.host.getVOILUTState(targetDataId);
      merged.voiLUTFunctionSetByUser ??=
        VOILUTFunction !==
        getValidVOILUTFunction(
          this.host.getDefaultVOILUTFunction(targetDataId)
        );
      merged.VOILUTFunction = VOILUTFunction;
    }

    return merged;
  }

  resetProperties(volumeId?: string): void {
    const targetDataId = this.resolveTargetDataId(volumeId);

    if (!targetDataId) {
      return;
    }

    this.properties.set(targetDataId, {});
    this.host.setDataPresentationState(targetDataId, {});
  }

  getBlendMode(filterActorUIDs: string[] = []): BlendModes | undefined {
    const targetDataId = this.getBlendModeTargetDataIds(filterActorUIDs)[0];

    if (!targetDataId) {
      return;
    }

    const storedBlendMode =
      this.host.getDisplaySetPresentation(targetDataId)?.blendMode;

    if (storedBlendMode !== undefined) {
      return storedBlendMode;
    }

    const actor = this.host.getBindingActor(targetDataId) as
      | {
          getMapper?: () => {
            getBlendMode?: () => BlendModes;
            getSlabType?: () => number;
          };
        }
      | undefined;

    const mapper = actor?.getMapper?.();
    const blendMode = mapper?.getBlendMode?.();

    if (blendMode !== undefined) {
      return blendMode;
    }

    return mapSlabTypeToBlendMode(mapper?.getSlabType?.());
  }

  setBlendMode(
    blendMode: BlendModes,
    filterActorUIDs: string[] = [],
    immediate = false
  ): void {
    const targetDataIds = this.getBlendModeTargetDataIds(filterActorUIDs);

    if (!targetDataIds.length) {
      return;
    }

    targetDataIds.forEach((dataId) => {
      const nextProperties = mergePlanarLegacyProperties(
        this.properties.get(dataId) || {},
        { blendMode }
      );

      this.properties.set(dataId, nextProperties);
      this.host.setDisplaySetPresentation(dataId, { blendMode });
    });

    if (immediate) {
      this.host.render();
    }
  }

  getNumberOfSlices(): number {
    return Math.max(
      this.host.getImageCount(),
      this.host.getMaxImageIdIndex() + 1
    );
  }

  removeData(dataId: string): void {
    // A mount that is in progress keeps its registration. The viewport removes
    // every binding that it holds before the viewport mounts the new bindings,
    // and the mount then reads the registration of each data id back. A volume
    // that the caller mounts again therefore keeps the metadata that
    // mountVolumes wrote for it.
    if (this.mountingDataIds.has(dataId)) {
      return;
    }

    if (!this.managedDataIds.delete(dataId)) {
      return;
    }

    this.unregisterDataId(dataId);
  }

  destroy(): void {
    let cleanupError: unknown;

    this.host
      .getElement()
      .removeEventListener(Events.STACK_NEW_IMAGE, this.onStackNewImage);

    for (const dataId of Array.from(this.managedDataIds)) {
      try {
        this.unregisterDataId(dataId);
      } catch (error) {
        cleanupError ??= error;
      }
    }

    this.managedDataIds.clear();
    this.volumeDataIds.clear();
    this.properties.clear();
    this.globalDefaultProperties.clear();
    this.perImageIdDefaultProperties.clear();

    if (cleanupError !== undefined) {
      throw cleanupError;
    }
  }

  private getLegacyStackDataId(): string {
    return `__planar_v2__:${this.host.getViewportId()}:stack`;
  }

  private getLegacyVolumeDataId(volumeId: string): string {
    return `__planar_v2__:${this.host.getViewportId()}:volume:${volumeId}`;
  }

  private registerDataSet(
    dataId: string,
    dataSet: PlanarRegisteredDataSet
  ): void {
    genericViewportDisplaySetMetadataProvider.add(dataId, dataSet);
    this.managedDataIds.add(dataId);
  }

  private async mountVolumes(
    volumeInputArray: IVolumeInput[],
    replaceExisting: boolean,
    suppressEvents: boolean
  ): Promise<void> {
    if (!volumeInputArray.length) {
      return;
    }

    const dataIds: string[] = [];

    try {
      for (const volumeInput of volumeInputArray) {
        const cachedVolume = cache.getVolume(volumeInput.volumeId);

        if (!cachedVolume) {
          throw new Error(
            `imageVolume with id: ${volumeInput.volumeId} does not exist, you need to create/allocate the volume first`
          );
        }

        const dataId = this.getLegacyVolumeDataId(volumeInput.volumeId);

        this.registerDataSet(dataId, {
          imageIds: cachedVolume.imageIds,
          initialImageIdIndex: this.getInitialVolumeImageIdIndex(
            cachedVolume.imageIds.length
          ),
          reference: {
            kind: 'volume',
            volumeId: volumeInput.volumeId,
          },
          volumeId: volumeInput.volumeId,
        });
        this.volumeDataIds.set(volumeInput.volumeId, dataId);
        dataIds.push(dataId);
      }

      if (replaceExisting) {
        this.host.removeBindingsExcept(new Set(dataIds));
      }

      this.host.prepareVolumeCompatibilityCamera();

      const sharedOptions: PlanarSetDataOptions = {
        orientation: this.host.getRequestedOrientation(),
      };
      const existingSourceDataId = this.host.getActiveDataId();

      // setDisplaySets removes every binding that the viewport holds before it
      // mounts the new bindings. A volume that this call mounts again is still
      // bound at that moment, so the teardown must not remove the registration
      // that the loop above wrote for that volume. removeData reads this set.
      dataIds.forEach((dataId) => this.mountingDataIds.add(dataId));

      try {
        await this.host.setDisplaySets(
          ...dataIds.map((dataId, index) => {
            const shouldMountAsSource =
              index === 0 && (replaceExisting || !existingSourceDataId);

            return {
              displaySetId: dataId,
              options: {
                ...sharedOptions,
                role: shouldMountAsSource
                  ? ('source' as const)
                  : ('overlay' as const),
              },
            };
          })
        );
      } finally {
        // The catch of this method removes the data of a failed mount, so the
        // set must be clear before that cleanup runs.
        dataIds.forEach((dataId) => this.mountingDataIds.delete(dataId));
      }

      volumeInputArray.forEach((volumeInput, index) => {
        const dataId = dataIds[index];

        if (volumeInput.visibility !== undefined) {
          this.host.setDisplaySetPresentation(dataId, {
            visible: volumeInput.visibility,
          });
        }

        if (volumeInput.blendMode !== undefined) {
          const nextProperties = mergePlanarLegacyProperties(
            this.properties.get(dataId) || {},
            { blendMode: volumeInput.blendMode }
          );

          this.properties.set(dataId, nextProperties);
          this.host.setDisplaySetPresentation(dataId, {
            blendMode: volumeInput.blendMode,
          });
        }

        if (volumeInput.slabThickness !== undefined) {
          this.host.setDisplaySetPresentation(dataId, {
            slabThickness: volumeInput.slabThickness,
          });
        }

        const actor = this.host.getBindingActor(dataId);

        if (actor && volumeInput.callback) {
          const transferFunctionBefore = getActorTransferFunctionState(actor);

          volumeInput.callback({
            volumeActor: actor as never,
            volumeId: volumeInput.volumeId,
          });

          const volumePresentation = this.buildVolumePresentationFromActor(
            dataId,
            transferFunctionBefore
          );

          if (volumePresentation) {
            this.applyVolumePresentation(dataId, volumePresentation);
          }
        }
      });

      if (!suppressEvents) {
        triggerEvent(
          this.host.getElement(),
          Events.VOLUME_VIEWPORT_NEW_VOLUME,
          {
            viewportId: this.host.getViewportId(),
            volumeActors: this.buildVolumeActorEntries(
              volumeInputArray,
              dataIds
            ),
          }
        );
      }
    } catch (error) {
      dataIds.forEach((dataId) => {
        this.removeData(dataId);
      });

      throw error;
    }
  }

  private getInitialVolumeImageIdIndex(imageCount: number): number {
    const rendering = this.host.getCurrentPlanarRendering();

    if (
      rendering &&
      (rendering.renderMode === ActorRenderMode.CPU_VOLUME ||
        rendering.renderMode === ActorRenderMode.VTK_VOLUME_SLICE)
    ) {
      return Math.min(
        Math.max(0, rendering.currentImageIdIndex),
        Math.max(imageCount - 1, 0)
      );
    }

    // Match legacy VolumeViewport startup behavior: resetCamera positions
    // the focal point at the center of the volume snapped to the nearest
    // integer voxel center along the slice axis. For even slice counts this
    // leans up (Math.floor(d / 2)), matching getVolumeCenterIJK in Viewport.ts.
    return Math.floor(imageCount / 2);
  }

  private getBlendModeTargetDataIds(filterActorUIDs: string[]): string[] {
    const volumeDataIds = Array.from(new Set(this.volumeDataIds.values()));

    if (!filterActorUIDs.length) {
      return volumeDataIds;
    }

    return volumeDataIds.filter((dataId) => {
      const actor = this.host.getBindingActor(dataId) as
        | {
            get?: (propertyName?: string) => unknown;
            getUID?: () => string;
            uid?: string;
          }
        | undefined;
      const actorUid =
        actor?.getUID?.() ||
        actor?.uid ||
        ((actor?.get?.('uid') as { uid?: string } | undefined)?.uid ??
          undefined);

      return actorUid ? filterActorUIDs.includes(actorUid) : false;
    });
  }

  private resolveTargetDataId(volumeId?: string): string | undefined {
    if (volumeId) {
      const dataId =
        this.volumeDataIds.get(volumeId) ||
        this.host.findDataIdByVolumeId(volumeId);

      if (dataId) {
        return dataId;
      }
    }

    return this.host.getActiveDataId() || this.host.getFirstBoundDataId();
  }

  /**
   * Sends VOI_MODIFIED with the same detail fields as the legacy viewports and
   * the native planar event. A change of `invert` alone has no stored range, so
   * the event gives the default range. `invertStateChanged` lets the VOI
   * synchronizer copy the invert state, as from the legacy volume viewport.
   */
  private emitVOIModified(
    dataId: string,
    requestedVolumeId?: string,
    invertStateChanged = false
  ): void {
    const properties = this.properties.get(dataId);
    const range = properties?.voiRange ?? this.host.getDefaultVOIRange(dataId);

    if (!range) {
      return;
    }

    triggerEvent(this.host.getElement(), Events.VOI_MODIFIED, {
      viewportId: this.host.getViewportId(),
      volumeId: requestedVolumeId || this.resolveVolumeIdForDataId(dataId),
      range,
      ...this.host.getVOILUTState(dataId),
      invert: properties?.invert,
      invertStateChanged,
      colormap: properties?.colormap,
    });
  }

  private emitColormapModified(
    dataId: string,
    requestedVolumeId?: string
  ): void {
    const volumeId = requestedVolumeId || this.resolveVolumeIdForDataId(dataId);
    const colormap =
      (volumeId ? this.buildVolumeColormap(dataId) : undefined) ||
      this.properties.get(dataId)?.colormap;

    if (!colormap) {
      return;
    }

    triggerEvent(this.host.getElement(), Events.COLORMAP_MODIFIED, {
      viewportId: this.host.getViewportId(),
      volumeId,
      colormap,
    });
  }

  private applyVolumePresentation(
    dataId: string,
    volumePresentation: PlanarLegacyViewportProperties
  ): void {
    const nextProperties = mergePlanarLegacyProperties(
      this.properties.get(dataId) || {},
      volumePresentation
    );

    this.properties.set(dataId, nextProperties);

    const currentDefaults = this.globalDefaultProperties.get(dataId) || {};
    this.globalDefaultProperties.set(
      dataId,
      mergePlanarLegacyProperties(nextProperties, currentDefaults)
    );

    this.host.setDataPresentationState(
      dataId,
      toPlanarDataPresentation(nextProperties)
    );
  }

  private buildVolumeActorEntries(
    volumeInputArray: IVolumeInput[],
    dataIds: string[]
  ): ActorEntry[] {
    return volumeInputArray.flatMap((volumeInput, index) => {
      const actor = this.host.getBindingActor(dataIds[index]) as
        | ActorEntry['actor']
        | undefined;

      if (!actor) {
        return [];
      }

      const { actorUID, slabThickness, volumeId, ...rest } = volumeInput;

      return [
        {
          uid: actorUID || volumeId,
          actor,
          slabThickness,
          referencedId: volumeId,
          ...rest,
        },
      ];
    });
  }

  private buildVolumeColormap(dataId: string): ColormapPublic | undefined {
    const actor = this.host.getBindingActor(dataId) as
      | {
          getProperty?: () => {
            getRGBTransferFunction?: (index: number) => {
              getNodeValue?: (index: number, values: number[]) => void;
              getSize?: () => number;
            };
          };
        }
      | undefined;

    const transferFunction = actor?.getProperty?.().getRGBTransferFunction?.(0);

    if (!actor || !transferFunction) {
      return;
    }

    const rgbPoints = getTransferFunctionNodes(transferFunction).reduce(
      (points, node) => {
        points.push(node[0], node[1], node[2], node[3]);
        return points;
      },
      [] as number[]
    );
    const matchedColormap =
      findMatchingColormap(rgbPoints, actor as never) || {};
    const threshold = getThresholdValue(actor as never);

    if (matchedColormap.opacity === undefined) {
      matchedColormap.opacity = getMaxOpacity(actor as never);
    }

    if (threshold !== null) {
      matchedColormap.threshold = threshold;
    }

    return Object.keys(matchedColormap).length ? matchedColormap : undefined;
  }

  /**
   * The presentation that a legacy volume callback put on the actor. The VOI
   * range is read only when the callback changed the transfer function: the
   * default transfer function of a SIGMOID volume spans about c +/- 1.733 w,
   * and that span is not the window of the file.
   */
  private buildVolumePresentationFromActor(
    dataId: string,
    transferFunctionBefore?: ReturnType<typeof getActorTransferFunctionState>
  ): PlanarLegacyViewportProperties | undefined {
    const actor = this.host.getBindingActor(dataId) as
      | {
          getMapper?: () => {
            getBlendMode?: () => BlendModes;
            getSlabType?: () => number;
          };
          getProperty?: () => {
            getRGBTransferFunction?: (index: number) => {
              getRange?: () => [number, number];
              getMTime?: () => number;
            };
          };
        }
      | undefined;

    const transferFunction = actor?.getProperty?.().getRGBTransferFunction?.(0);
    const volumeColormap = this.buildVolumeColormap(dataId);
    const mapper = actor?.getMapper?.();
    const blendMode =
      mapper?.getBlendMode?.() ??
      mapSlabTypeToBlendMode(mapper?.getSlabType?.());
    const range = transferFunction?.getRange?.();
    const volumePresentation: PlanarLegacyViewportProperties = {};

    if (volumeColormap) {
      volumePresentation.colormap = volumeColormap;
    }

    const transferFunctionChanged =
      !transferFunctionBefore ||
      transferFunctionBefore.transferFunction !== transferFunction ||
      transferFunctionBefore.mTime !== getMTime(transferFunction);

    if (transferFunctionChanged && range && range[1] > range[0]) {
      volumePresentation.voiRange = {
        lower: range[0],
        upper: range[1],
      };
    }

    if (blendMode !== undefined) {
      volumePresentation.blendMode = blendMode;
    }

    return Object.keys(volumePresentation).length
      ? volumePresentation
      : undefined;
  }

  private resolveVolumeIdForDataId(dataId: string): string | undefined {
    for (const [volumeId, mappedDataId] of this.volumeDataIds.entries()) {
      if (mappedDataId === dataId) {
        return volumeId;
      }
    }
  }

  private getPerImageDefaultProperties(
    imageId: string
  ): PlanarLegacyViewportProperties | undefined {
    const properties = this.perImageIdDefaultProperties.get(imageId);

    if (properties) {
      this.perImageIdDefaultProperties.delete(imageId);
      this.perImageIdDefaultProperties.set(imageId, properties);
    }

    return properties;
  }

  private setPerImageDefaultProperties(
    imageId: string,
    properties: PlanarLegacyViewportProperties
  ): void {
    if (this.perImageIdDefaultProperties.has(imageId)) {
      this.perImageIdDefaultProperties.delete(imageId);
    }

    this.perImageIdDefaultProperties.set(imageId, properties);
    this.evictPerImageDefaultProperties();
  }

  private prunePerImageDefaultProperties(validImageIds: Set<string>): void {
    for (const imageId of this.perImageIdDefaultProperties.keys()) {
      if (!validImageIds.has(imageId)) {
        this.perImageIdDefaultProperties.delete(imageId);
      }
    }

    this.evictPerImageDefaultProperties();
  }

  private evictPerImageDefaultProperties(): void {
    while (
      this.perImageIdDefaultProperties.size >
      PLANAR_LEGACY_PER_IMAGE_DEFAULT_PROPERTIES_LIMIT
    ) {
      const oldestImageId = this.perImageIdDefaultProperties
        .keys()
        .next().value;

      if (oldestImageId === undefined) {
        return;
      }

      this.perImageIdDefaultProperties.delete(oldestImageId);
    }
  }

  private unregisterDataId(dataId: string): void {
    try {
      genericViewportDisplaySetMetadataProvider.remove(dataId);
    } finally {
      this.properties.delete(dataId);
      this.globalDefaultProperties.delete(dataId);
      this.removeVolumeDataId(dataId);
    }
  }

  private removeVolumeDataId(dataId: string): void {
    for (const [volumeId, mappedDataId] of this.volumeDataIds.entries()) {
      if (mappedDataId === dataId) {
        this.volumeDataIds.delete(volumeId);
      }
    }
  }
}

type TransferFunctionLike = { getMTime?: () => number } | undefined;

function getMTime(transferFunction: TransferFunctionLike): number | undefined {
  return transferFunction?.getMTime?.();
}

function getActorTransferFunctionState(actor: unknown) {
  const transferFunction = (
    actor as {
      getProperty?: () => {
        getRGBTransferFunction?: (index: number) => TransferFunctionLike;
      };
    }
  )
    ?.getProperty?.()
    .getRGBTransferFunction?.(0);

  return { transferFunction, mTime: getMTime(transferFunction) };
}

export default PlanarLegacyCompatibilityController;
