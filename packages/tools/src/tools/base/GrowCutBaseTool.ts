import { getActiveSegmentation } from '../../stateManagement/segmentation/getActiveSegmentation';
import {
  getEnabledElement,
  utilities as csUtils,
  cache,
  type Types,
  imageLoader,
  ImageVolume,
} from '@cornerstonejs/core';
import type { PlanarViewport } from '@cornerstonejs/core';
import { BaseTool } from '../base';
import getViewportICamera from '../../utilities/getViewportICamera';
import { check } from '../../display/evaluation';
import { rejectChange } from '../../stateManagement/records';
import { captureRevision } from '../../utilities/captureRevision';
import { volumeEdit } from '../../utilities/segmentation/labelmapWrite';
import { getReferenceVolumeForSegmentation } from '../../utilities/segmentation/getReferenceVolumeForSegmentation';
import type { EventTypes, PublicToolProps, ToolProps } from '../../types';
import { segmentIndex as segmentIndexController } from '../../stateManagement/segmentation';
import { runLabelmapJob } from '../../utilities/segmentation/labelmapJob';
import {
  commitRegion,
  floodMask,
} from '../../utilities/segmentation/floodMask';
import {
  DEFAULT_POSITIVE_STD_DEV_MULTIPLIER,
  DEFAULT_NEGATIVE_SEED_MARGIN,
} from '../../utilities/segmentation/growCut/constants';

import { getSVGStyleForSegment } from '../../utilities/segmentation/getSVGStyleForSegment';
import IslandRemoval from '../../utilities/segmentation/islandRemoval';
import { getOrCreateSegmentationVolume } from '../../utilities/segmentation';
import { getCurrentLabelmapImageIdForViewport } from '../../stateManagement/segmentation/getCurrentLabelmapImageIdForViewport';
import type { GrowCutOneClickOptions } from '../../utilities/segmentation/growCut/runOneClickGrowCut';

const { transformWorldToIndex, transformIndexToWorld } = csUtils;

type GrowCutToolData = {
  viewport: Types.IViewport;
  current: () => boolean;
  metadata: Types.ViewReference & {
    viewUp?: Types.Point3;
  };
  segmentation: {
    segmentationId: string;
    segmentIndex: number;
    labelmapVolumeId: string;
    imageId?: string;
    referencedVolumeId: string;
  };
  options?: Partial<GrowCutOneClickOptions>;
};

/**
 * Island removal data which currently includes only coordinates from islands
 * that should not be removed by `IslandRemoval` class. Coordinates my be provided
 * in world space, index space or theirs indices in the data array.
 */
type RemoveIslandData = {
  // Coordinates in world space from islands that should not be removed
  worldIslandPoints?: Types.Point3[];
  // Coordinates in index space from islands that should not be removed
  ijkIslandPoints?: Types.Point3[];
  // Coordinate indices from islands that should not be removed
  islandPointIndexes?: number[];
};

class GrowCutBaseTool extends BaseTool {
  static toolName;
  protected growCutData: GrowCutToolData | null;
  private lastGrowCutCommand?: (increment: number) => Promise<boolean>;
  private running?: AbortController;

  constructor(toolProps: PublicToolProps, defaultToolProps: ToolProps) {
    const baseToolProps = csUtils.deepMerge(
      {
        configuration: {
          positiveStdDevMultiplier: DEFAULT_POSITIVE_STD_DEV_MULTIPLIER,
          shrinkExpandIncrement: 0.1,
          islandRemoval: {
            /**
             * Enable/disable island removal
             */
            enabled: false,
          },
        },
      },
      defaultToolProps
    );

    super(toolProps, baseToolProps);
  }

  async preMouseDownCallback(
    evt: EventTypes.MouseDownActivateEventType
  ): Promise<boolean> {
    const eventData = evt.detail;
    const { element, currentPoints } = eventData;
    const { world: worldPoint } = currentPoints;
    const enabledElement = getEnabledElement(element);
    const { viewport } = enabledElement;

    // Native ("next") viewports expose no getCamera; read orientation via the bridge.
    const { viewUp } = getViewportICamera(viewport);
    const active = getActiveSegmentation(viewport);
    if (!active) return rejectChange('noTarget', undefined, viewport);
    const { segmentationId } = active;
    const segmentIndex =
      segmentIndexController.getActiveSegmentIndex(segmentationId);
    const target = { segmentationId, segmentIndex };
    const result = check(viewport, 'paint', target);
    if ('reason' in result)
      return rejectChange(result.reason, target, viewport);
    const segmentation = this.getLabelmapSegmentationData(viewport);
    if (!segmentation) return rejectChange('noTarget', target, viewport);
    const { referencedVolumeId } = segmentation;

    if (!this._isOrthogonalView(viewport, referencedVolumeId)) {
      throw new Error('Oblique view is not supported yet');
    }

    this.growCutData = {
      metadata: {
        ...viewport.getViewReference({ points: [worldPoint] }),
        viewUp,
      },
      segmentation,
      viewport,
      current: this.captureTarget(viewport, segmentation),
    };

    evt.preventDefault();

    return true;
  }

  public shrink() {
    void this.lastGrowCutCommand?.(-this.configuration.shrinkExpandIncrement);
  }

  public expand() {
    void this.lastGrowCutCommand?.(this.configuration.shrinkExpandIncrement);
  }

  public refresh() {
    void this.lastGrowCutCommand?.(0);
  }

  protected async getGrowCutLabelmap(
    _growCutData: GrowCutToolData
  ): Promise<Types.IImageVolume> {
    throw new Error('Not implemented');
  }

  protected async runGrowCut() {
    const { growCutData: data, configuration: config } = this;
    if (!data) return false;
    this.growCutData = null;
    const { viewport, segmentation } = data;
    let adjustment = 0;
    let previous: Set<number>;
    // Commands belong to the tool instance and retain the original target.
    // A failed refinement never clears an earlier result.
    const run = async (increment: number) => {
      const edit = this.editFor(data);
      if (!edit) return false;
      this.running?.abort();
      const controller = (this.running = new AbortController());
      const next = adjustment + increment;
      const request: GrowCutToolData = {
        ...data,
        options: {
          ...data.options,
          seeds: next === 0 ? data.options?.seeds : undefined,
          viewport,
          // These values are private to the algorithm. The actual segment
          // can have any label (including 255) or a private backing layer.
          positiveSeedValue: 1,
          negativeSeedValue: 2,
          positiveStdDevMultiplier: Math.max(
            0.1,
            config.positiveStdDevMultiplier + next
          ),
          negativeSeedMargin: Math.max(
            1,
            DEFAULT_NEGATIVE_SEED_MARGIN + next * 3
          ),
        },
      };
      try {
        return await runLabelmapJob(
          edit,
          () => this.getGrowCutLabelmap(request),
          (output) => {
            if (!output || !data.current()) return false;
            const indices = this.region(edit.volume, output, request);
            if (!indices.size) return false;
            const owned = commitRegion(edit, indices, previous);
            if (!owned) return false;
            previous = owned;
            adjustment = next;
            data.current = this.captureTarget(viewport, segmentation);
            this.lastGrowCutCommand = run;
            return true;
          },
          { controller }
        );
      } finally {
        if (this.running === controller) this.running = undefined;
      }
    };
    this.lastGrowCutCommand = undefined;
    return run(0);
  }

  /** The output has the source orientation and may be a cropped subvolume.
   * Clip its rows to the destination before forming a binary candidate. */
  private region(
    target: Types.IImageVolume,
    source: Types.IImageVolume,
    data: GrowCutToolData
  ) {
    const values = source.voxelManager.getCompleteScalarDataArray();
    const [width, height, depth] = source.dimensions;
    const [cols, rows, frames] = target.dimensions;
    const mask = floodMask(target.dimensions, {
      sliceMasks: new Map(),
      bbox: null,
    });
    const offset = transformWorldToIndex(
      target.imageData,
      transformIndexToWorld(source.imageData, [0, 0, 0])
    );
    const [x, y, z] = offset;
    for (let k = Math.max(0, -z); k < Math.min(depth, frames - z); k++) {
      for (let j = Math.max(0, -y); j < Math.min(height, rows - y); j++) {
        const from = (k * height + j) * width;
        const to = ((k + z) * rows + j + y) * cols + x;
        for (let i = Math.max(0, -x); i < Math.min(width, cols - x); i++) {
          if (values[from + i] === data.options.positiveSeedValue)
            mask.pixels.setAtIndex(to + i, 1);
        }
      }
    }
    if (this.configuration.islandRemoval?.enabled)
      this._removeIslands(data, mask.pixels);
    return mask.indices();
  }

  protected captureTarget(
    viewport: Types.IViewport,
    selection: GrowCutToolData['segmentation']
  ) {
    const { segmentationId, segmentIndex, referencedVolumeId, imageId } =
      selection;
    const current = captureRevision({ segmentationId, segmentIndex }, viewport);
    const source = cache.getVolume(referencedVolumeId);
    return () =>
      current() &&
      cache.getVolume(referencedVolumeId) === source &&
      getEnabledElement(viewport.element)?.viewport === viewport &&
      (!imageId ||
        getCurrentLabelmapImageIdForViewport(viewport, segmentationId) ===
          imageId) &&
      getActiveSegmentation(viewport)?.segmentationId === segmentationId &&
      segmentIndexController.getActiveSegmentIndex(segmentationId) ===
        segmentIndex;
  }

  protected editFor(data: GrowCutToolData) {
    const { viewport, segmentation, current } = data;
    const { segmentationId, segmentIndex, imageId, labelmapVolumeId } =
      segmentation;
    const target = { segmentationId, segmentIndex };
    if (!current()) {
      rejectChange('changedWhileRunning', target, viewport);
      return;
    }
    const singleImage = imageId
      ? { id: imageId, volume: cache.getVolume(labelmapVolumeId) }
      : undefined;
    return volumeEdit(target, { viewport, singleImage, recordHistory: true });
  }

  protected getLabelmapSegmentationData(
    viewport: Types.IViewport
  ): GrowCutToolData['segmentation'] | undefined {
    const active = getActiveSegmentation(viewport);
    if (!active?.representationData.Labelmap) return;
    const { segmentationId } = active;
    const segmentIndex =
      segmentIndexController.getActiveSegmentIndex(segmentationId);
    if (!segmentIndex) return;
    const volume = getOrCreateSegmentationVolume(segmentationId, segmentIndex);
    if (volume) {
      const reference = getReferenceVolumeForSegmentation(segmentationId, {
        viewport,
        segmentIndex,
      });
      if (!reference) return;
      return {
        segmentationId,
        segmentIndex,
        labelmapVolumeId: volume.volumeId,
        referencedVolumeId: reference.volumeId,
      };
    }

    // Keep the single-image path for stacks without reconstructable geometry.
    const referenceId = (viewport as PlanarViewport).getCurrentImageId?.();
    const imageId = getCurrentLabelmapImageIdForViewport(
      viewport,
      segmentationId
    );
    if (!referenceId || !imageId) return;
    return {
      segmentationId,
      segmentIndex,
      imageId,
      labelmapVolumeId: this.singleSliceVolume(imageId).volumeId,
      referencedVolumeId: this.singleSliceVolume(referenceId).volumeId,
    };
  }

  private readonly singleSlices = new WeakMap<
    Types.IImage,
    Types.IImageVolume
  >();

  private singleSliceVolume(imageId: string) {
    const image = cache.getImage(imageId);
    const cached = this.singleSlices.get(image);
    if (cached && cache.getVolume(cached.volumeId) === cached) return cached;
    const padding = imageLoader.createAndCacheDerivedImage(imageId);
    const volume = this._createFakeVolume([imageId, padding.imageId]);
    this.singleSlices.set(image, volume);
    return volume;
  }

  private _createFakeVolume(imageIds: string[]) {
    const volumeId = cache.generateVolumeId(imageIds);

    const cachedVolume = cache.getVolume(volumeId);

    if (cachedVolume) {
      return cachedVolume;
    }

    // Todo: implement rle based voxel manager here for ultrasound later

    const volumeProps = csUtils.generateVolumePropsFromImageIds(
      imageIds,
      volumeId
    );

    const spacing = volumeProps.spacing;
    if (spacing[2] === 0) {
      spacing[2] = 1;
    }

    const derivedVolume = new ImageVolume({
      volumeId,
      dataType: volumeProps.dataType,
      metadata: csUtils.deepClone(volumeProps.metadata),
      dimensions: volumeProps.dimensions,
      spacing: volumeProps.spacing,
      origin: volumeProps.origin,
      direction: volumeProps.direction,
      referencedVolumeId: volumeProps.referencedVolumeId,
      imageIds: volumeProps.imageIds,
      referencedImageIds: volumeProps.referencedImageIds,
    });

    cache.putVolumeSync(volumeId, derivedVolume);

    return derivedVolume;
  }

  protected _isOrthogonalView(
    viewport: Types.IViewport,
    referencedVolumeId: string
  ) {
    const volume = cache.getVolume(referencedVolumeId);
    const volumeImageData = volume.imageData;
    // Native ("next") viewports expose no getCamera; read orientation via the bridge.
    const camera = getViewportICamera(viewport);
    const { ijkVecColDir, ijkVecSliceDir } = csUtils.getVolumeDirectionVectors(
      volumeImageData,
      camera
    );

    return [ijkVecColDir, ijkVecSliceDir].every(
      (vec) =>
        csUtils.isEqual(Math.abs(vec[0]), 1) ||
        csUtils.isEqual(Math.abs(vec[1]), 1) ||
        csUtils.isEqual(Math.abs(vec[2]), 1)
    );
  }

  protected getRemoveIslandData(
    _growCutData: GrowCutToolData,
    _pixels: Types.IVoxelManager<number>
  ): RemoveIslandData {
    // Child class with island removal enabled needs to override this method
    return;
  }

  private _removeIslands(
    growCutData: GrowCutToolData,
    pixels: Types.IVoxelManager<number>
  ) {
    const {
      viewport,
      segmentation: { labelmapVolumeId },
    } = growCutData;
    const labelmap = cache.getVolume(labelmapVolumeId);
    const removeIslandData = this.getRemoveIslandData(growCutData, pixels);
    if (!removeIslandData) {
      return;
    }

    const [width, height] = labelmap.dimensions;
    const numPixelsPerSlice = width * height;
    const { worldIslandPoints = [], islandPointIndexes = [] } =
      removeIslandData;
    let ijkIslandPoints = [...(removeIslandData?.ijkIslandPoints ?? [])];
    const islandRemoval = new IslandRemoval();

    ijkIslandPoints = ijkIslandPoints.concat(
      worldIslandPoints.map((worldPoint) =>
        transformWorldToIndex(labelmap.imageData, worldPoint)
      )
    );

    ijkIslandPoints = ijkIslandPoints.concat(
      islandPointIndexes.map((pointIndex) => {
        const x = pointIndex % width;
        const y = Math.floor(pointIndex / width) % height;
        const z = Math.floor(pointIndex / numPixelsPerSlice);

        return [x, y, z];
      })
    );

    if (
      !islandRemoval.initialize(viewport, pixels, { points: ijkIslandPoints })
    )
      return;
    islandRemoval.floodFillSegmentIsland();
    islandRemoval.removeExternalIslands();
    islandRemoval.removeInternalIslands();
  }

  protected getSegmentStyle({ segmentationId, viewportId, segmentIndex }) {
    return getSVGStyleForSegment({
      segmentationId,
      segmentIndex,
      viewportId,
    });
  }
}

GrowCutBaseTool.toolName = 'GrowCutBaseTool';

export default GrowCutBaseTool;
export type { GrowCutToolData, RemoveIslandData };
