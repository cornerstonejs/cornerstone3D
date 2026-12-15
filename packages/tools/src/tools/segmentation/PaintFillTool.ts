import {
  cache,
  getEnabledElement,
  utilities,
  type Types,
  type PlanarViewport,
} from '@cornerstonejs/core';
import { LabelmapDraft } from '../../display/draft';
import { check } from '../../display/evaluation';
import { rejectChange } from '../../stateManagement/records';
import { getActiveSegmentation } from '../../stateManagement/segmentation/getActiveSegmentation';
import { getActiveSegmentIndex } from '../../stateManagement/segmentation/getActiveSegmentIndex';
import { getCurrentLabelmapImageIdForViewport } from '../../stateManagement/segmentation/getCurrentLabelmapImageIdForViewport';
import getViewportLabelmapRenderMode from '../../stateManagement/segmentation/helpers/getViewportLabelmapRenderMode';
import {
  getOrCreateLabelmapVolume,
  getLabelValueForSegment,
  resolveLabelmapForSegment,
} from '../../stateManagement/segmentation/labelmapModel';
import { getLabelmapPixels } from '../../stateManagement/segmentation/labelmapModel/dynamicLabelmapVolume';
import { BaseTool } from '../base';
import type { PublicToolProps, ToolProps, EventTypes } from '../../types';
import floodFill from '../../utilities/segmentation/floodFill';
import getViewportICamera from '../../utilities/getViewportICamera';

const logger = utilities.logger.toolsLog.getLogger(
  'tools.segmentation.PaintFillTool'
);

/** Fill a connected region of the displayed plane as a single edit. */
class PaintFillTool extends BaseTool {
  static toolName = 'PaintFill';

  constructor(
    toolProps: PublicToolProps = {},
    defaultToolProps: ToolProps = {
      supportedInteractionTypes: ['Mouse', 'Touch'],
    }
  ) {
    super(toolProps, defaultToolProps);
  }

  preMouseDownCallback = (evt: EventTypes.InteractionEventType): boolean => {
    const { currentPoints, element } = evt.detail;
    const viewport = getEnabledElement(element).viewport as PlanarViewport;
    const mask = getActiveSegmentation(viewport);
    if (!mask) return rejectChange('noTarget', undefined, viewport);
    const { segmentationId } = mask;
    const segmentIndex = getActiveSegmentIndex(segmentationId);
    const target = { segmentationId, segmentIndex };
    const decision = check(viewport, 'paint', target);
    if ('reason' in decision)
      return rejectChange(decision.reason, target, viewport);

    const layer = resolveLabelmapForSegment(mask, segmentIndex);
    if (!layer) return rejectChange('noTarget', target, viewport);
    const volumeMode = getViewportLabelmapRenderMode(viewport) === 'volume';
    const volume = volumeMode ? getOrCreateLabelmapVolume(layer) : undefined;
    const imageId = volumeMode
      ? undefined
      : getCurrentLabelmapImageIdForViewport(viewport, segmentationId);
    const image =
      imageId && layer.imageIds?.includes(imageId)
        ? cache.getImage(imageId)
        : undefined;
    const pixels = volume
      ? getLabelmapPixels(volume, viewport)
      : (image?.voxelManager as Types.IVoxelManager<number>);
    if (!pixels) return rejectChange('noTarget', target, viewport);
    const imageData = volume?.imageData ?? viewport.getImageData().imageData;
    const seed = utilities.transformWorldToIndex(
      imageData,
      currentPoints.world
    );
    const [width, height, depth = 1] = pixels.dimensions;
    const size = [width, height, depth];
    if (seed.some((value, axis) => value < 0 || value >= size[axis]))
      return false;

    const { viewPlaneNormal } = getViewportICamera(viewport);
    const direction = imageData.getDirection();
    const axes = [0, 1, 2];
    const fixed = axes.find((axis) => {
      const offset = axis * 3;
      const dot =
        viewPlaneNormal[0] * direction[offset] +
        viewPlaneNormal[1] * direction[offset + 1] +
        viewPlaneNormal[2] * direction[offset + 2];
      return utilities.isEqual(Math.abs(dot), 1);
    });
    if (fixed === undefined) {
      logger.warn('Oblique paint fill not yet supported');
      return false;
    }

    // Keep the fixed coordinate of the click. The two remaining strides
    // work for axial, sagittal and coronal planes in either direction.
    const [u, v] = axes.filter((axis) => axis !== fixed);
    const stride = [1, width, width * height];
    const start = seed[fixed] * stride[fixed];
    const index = (x: number, y: number) =>
      start + x * stride[u] + y * stride[v];
    const read = (x: number, y: number) => {
      if (x >= 0 && y >= 0 && x < size[u] && y < size[v])
        return pixels.getAtIndex(index(x, y)) ?? 0;
    };
    const label = getLabelValueForSegment(mask, segmentIndex);
    if (read(seed[u], seed[v]) === label) return false;
    const changes = new Map<number, number>();
    floodFill(read, [seed[u], seed[v]], {
      onFlood: (x, y) => changes.set(index(x, y), label),
    });
    return LabelmapDraft.commit(
      { target, viewport, pixels, imageId, volumeId: volume?.volumeId },
      changes
    );
  };
}

export default PaintFillTool;
