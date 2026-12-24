import { getActiveSegmentation } from '../../stateManagement/segmentation/getActiveSegmentation';
import {
  getEnabledElement,
  utilities as csUtils,
  cache,
  type Types,
} from '@cornerstonejs/core';
import type { PlanarViewport } from '@cornerstonejs/core';
import { BaseTool } from '../base';
import getViewportICamera from '../../utilities/getViewportICamera';
import { check } from '../../display/evaluation';
import { rejectChange } from '../../stateManagement/records';
import { captureRevision } from '../../utilities/captureRevision';
import { volumeEdit } from '../../utilities/segmentation/labelmapWrite';
import { prepareTarget } from '../segmentation/prepareTarget';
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
import { getCurrentLabelmapImageIdForViewport } from '../../stateManagement/segmentation/getCurrentLabelmapImageIdForViewport';
import { drawsFromVolume } from '../../internal/viewportDrawing';
import { resolveLabelmapForSegment } from '../../stateManagement/segmentation/labelmapModel';
import { resolveLabelmapGrid } from '../../stateManagement/segmentation/labelmapModel/labelmapGrid';
import { getShownLabelmap } from '../../stateManagement/segmentation/labelmapModel/shownLabelmap';
import type { GrowCutOneClickOptions } from '../../utilities/segmentation/growCut/runOneClickGrowCut';
import {
  holdSliceVolumes,
  removeHelperVolume,
  sliceVolumeId,
} from '../../utilities/segmentation/growCut/helperVolumes';
import type { OpenLabelmapEdit } from '../../utilities/segmentation/labelmapWrite';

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
    referencedVolumeId: string;
    /**
     * The mask image and its source image, for a stack that makes no regular
     * volume. The two volumes are then in the cache only while an edit or
     * `holdReferenceVolume` keeps them there.
     */
    imageId?: string;
    referencedImageId?: string;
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
  static toolName: string;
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
    prepareTarget(viewport, target);
    const segmentation = this.getLabelmapSegmentationData(viewport);
    if (!segmentation) return rejectChange('noTarget', target, viewport);
    const { referencedVolumeId } = segmentation;
    const release = this.holdReferenceVolume(segmentation);

    try {
      if (!this._isOrthogonalView(viewport, referencedVolumeId)) {
        throw new Error('Oblique view is not supported yet');
      }
    } finally {
      release();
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

  /**
   * Makes the labels of one run. The tool reads them and then removes the
   * volume and its images from the cache, so give it a volume of its own.
   */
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
    const run = (increment: number) =>
      this.withEdit(data, (edit) => refine(edit, increment));
    const refine = async (edit: OpenLabelmapEdit, increment: number) => {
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
      let output: Types.IImageVolume | undefined;
      try {
        return await runLabelmapJob(
          edit,
          async () => {
            output = await this.getGrowCutLabelmap(request);
          },
          () => {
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
        // The job has ended here, also when it was aborted meanwhile.
        removeHelperVolume(output);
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
    const {
      segmentationId,
      segmentIndex,
      referencedVolumeId,
      imageId,
      referencedImageId,
    } = selection;
    const current = captureRevision({ segmentationId, segmentIndex }, viewport);
    const source = cache.getVolume(referencedVolumeId);
    return () =>
      current() &&
      (referencedImageId
        ? !!cache.getImage(referencedImageId)
        : cache.getVolume(referencedVolumeId) === source) &&
      getEnabledElement(viewport.element)?.viewport === viewport &&
      (!imageId ||
        getCurrentLabelmapImageIdForViewport(viewport, segmentationId) ===
          imageId) &&
      getActiveSegmentation(viewport)?.segmentationId === segmentationId &&
      segmentIndexController.getActiveSegmentIndex(segmentationId) ===
        segmentIndex;
  }

  /**
   * Keeps the reference volume of `segmentation` in the cache until the
   * returned function runs. Only a stack without a regular volume needs it:
   * other volumes belong to the segmentation or to the viewport.
   */
  protected holdReferenceVolume({
    referencedImageId,
  }: GrowCutToolData['segmentation']): () => void {
    return holdSliceVolumes(referencedImageId ? [referencedImageId] : []);
  }

  /** Opens an edit of the target and keeps its volumes until `use` has ended.
   * Gives false without an edit. */
  protected async withEdit<T>(
    data: GrowCutToolData,
    use: (edit: OpenLabelmapEdit) => Promise<T>
  ): Promise<T | false> {
    const { viewport, segmentation, current } = data;
    const {
      segmentationId,
      segmentIndex,
      imageId,
      referencedImageId,
      labelmapVolumeId,
    } = segmentation;
    const target = { segmentationId, segmentIndex };
    if (!current()) {
      return rejectChange('changedWhileRunning', target, viewport);
    }
    const release = holdSliceVolumes(
      imageId ? [imageId, referencedImageId] : []
    );
    try {
      const singleImage = imageId
        ? { id: imageId, volume: cache.getVolume(labelmapVolumeId) }
        : undefined;
      const edit = volumeEdit(target, { viewport, singleImage });
      return edit ? await use(edit) : false;
    } finally {
      release();
    }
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
    const layer = resolveLabelmapForSegment(active, segmentIndex);
    const grid = resolveLabelmapGrid(active, layer, viewport);
    // The pane shows no mask image here, so there is none to change.
    if (!grid) return;
    if (grid.volume) {
      const reference = getReferenceVolumeForSegmentation(segmentationId, {
        viewport,
        segmentIndex,
      });
      if (!reference) return;
      return {
        segmentationId,
        segmentIndex,
        labelmapVolumeId: grid.volume.volumeId,
        referencedVolumeId: reference.volumeId,
      };
    }

    // One image, for a mask without a volume. The seeds lie on the image on
    // display, so the mask has to be the one of that image.
    const { imageId } = grid;
    const referencedImageId = (
      viewport as PlanarViewport
    ).getCurrentImageId?.();
    if (
      drawsFromVolume(viewport) ||
      getShownLabelmap(active, layer, viewport)?.source !== referencedImageId ||
      !cache.getImage(referencedImageId) ||
      !cache.getImage(imageId)
    )
      return;
    return {
      segmentationId,
      segmentIndex,
      imageId,
      referencedImageId,
      labelmapVolumeId: sliceVolumeId(imageId),
      referencedVolumeId: sliceVolumeId(referencedImageId),
    };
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
