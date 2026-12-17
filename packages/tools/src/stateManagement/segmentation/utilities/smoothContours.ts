import type { Types } from '@cornerstonejs/core';
import interpolateSegmentPoints from '../../../utilities/planarFreehandROITool/interpolation/interpolateSegmentPoints';
import type { ContourEditOptions } from './contourEdits';
import { reshape } from './reshape';

/** Smooth the stored outlines with a percentage of their vertices as knots. */
export default function smoothContours(
  segmentationId: string,
  segmentIndex: number,
  options: ContourEditOptions & { knotsRatioPercentage?: number } = {}
) {
  const ratio = options.knotsRatioPercentage ?? 30;
  if (!(ratio > 0 && ratio <= 100)) return false;
  return reshape({ segmentationId, segmentIndex }, options, (annotation) => {
    const points = annotation.data.contour.polyline;
    return interpolateSegmentPoints(
      points,
      0,
      points.length - 1,
      ratio
    ) as Types.Point3[];
  });
}
