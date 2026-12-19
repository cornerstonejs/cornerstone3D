import type { Types } from '@cornerstonejs/core';
import { getSegmentation } from '../../stateManagement/segmentation/getSegmentation';
import { labelAt } from '../../stateManagement/segmentation/labelmapModel/labelmapGrid';
import { labelmapHits } from './labelmapHits';

type Options = { viewport?: Types.IViewport; searchRadius?: number };

/** Read committed mask pixels in the displayed plane, within a radius in canvas pixels. */
export function getSegmentIndexAtLabelmapBorder(
  segmentationId: string,
  worldPoint: Types.Point3,
  { viewport, searchRadius = 1 }: Options
): number | undefined {
  const mask = getSegmentation(segmentationId);
  if (!mask || !viewport || !Number.isFinite(searchRadius) || searchRadius < 1)
    return;
  const radius = Math.floor(searchRadius);
  const [x, y] = viewport.worldToCanvas(worldPoint);
  for (const { grid, value, segmentIndex } of labelmapHits(
    mask,
    worldPoint,
    viewport
  )) {
    for (let i = -radius; i <= radius; i++) {
      for (let j = -radius; j <= radius; j++) {
        if (!i && !j) continue;
        const neighbor = viewport.canvasToWorld([x + i, y + j]);
        if (labelAt(grid, neighbor) !== value) return segmentIndex;
      }
    }
  }
}
