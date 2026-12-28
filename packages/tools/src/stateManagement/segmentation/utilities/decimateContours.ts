import decimate from '../../../utilities/math/polyline/decimate';
import { contourPlane } from '../../../utilities/contourSegmentation/contourPlanes';
import type { ContourEditOptions } from './contourEdits';
import { reshape } from './reshape';

/** Simplify outlines on their own planes. Epsilon is a distance in millimetres. */
export default function decimateContours(
  segmentationId: string,
  segmentIndex: number,
  options: ContourEditOptions & { epsilon?: number } = {}
) {
  const epsilon = options.epsilon ?? 0.1;
  if (!(epsilon > 0 && Number.isFinite(epsilon))) return false;
  return reshape({ segmentationId, segmentIndex }, options, (annotation) => {
    const { polyline } = annotation.data.contour;
    const plane = contourPlane(annotation);
    if (!plane) return polyline;
    const projected = polyline.map(plane.project);
    // Decimation keeps existing vertices. Retain the exact source coordinates.
    const keep = new Set(decimate(projected, epsilon));
    return polyline.filter((_, i) => keep.has(projected[i]));
  });
}
