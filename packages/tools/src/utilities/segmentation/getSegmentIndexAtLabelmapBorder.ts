import type { Types } from '@cornerstonejs/core';
import { getSegmentation } from '../../stateManagement/segmentation/getSegmentation';
import { indexInGrid } from '../../stateManagement/segmentation/labelmapModel/labelmapGrid';
import { labelmapHits } from './labelmapHits';

type Options = { viewport?: Types.IViewport; searchRadius?: number };

/**
 * Read committed mask pixels in the displayed plane, within a radius in canvas
 * pixels. A radius below 1 still tests the pixels next to the point.
 */
export function getSegmentIndexAtLabelmapBorder(
  segmentationId: string,
  worldPoint: Types.Point3,
  { viewport, searchRadius = 1 }: Options
): number | undefined {
  const mask = getSegmentation(segmentationId);
  if (!mask || !viewport || !Number.isFinite(searchRadius) || searchRadius <= 0)
    return;
  const radius = Math.max(1, Math.floor(searchRadius));
  const [x, y] = viewport.worldToCanvas(worldPoint);
  for (const { grid, value, segmentIndex } of labelmapHits(
    mask,
    worldPoint,
    viewport
  )) {
    for (let i = -radius; i <= radius; i++) {
      for (let j = -radius; j <= radius; j++) {
        if (!i && !j) continue;
        const neighbor = indexInGrid(
          grid,
          viewport.canvasToWorld([x + i, y + j])
        );
        // The edge of the mask is no border. Test the position and not the
        // value: an unpainted voxel of a run-length mask reads undefined too.
        if (neighbor && grid.voxelManager.getAtIJK(...neighbor) !== value)
          return segmentIndex;
      }
    }
  }
}
