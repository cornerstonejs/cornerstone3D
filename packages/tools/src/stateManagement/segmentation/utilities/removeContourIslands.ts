import { contours, editable, type ContourEditOptions } from './contourEdits';
import { removeContours } from '../../../utilities/contourSegmentation/replaceContours';
import {
  contourPlane,
  ring,
} from '../../../utilities/contourSegmentation/contourPlanes';
import getSignedArea from '../../../utilities/math/polyline/getSignedArea';

/** Remove closed islands smaller than threshold square centimetres. */
export default function removeContourIslands(
  segmentationId: string,
  segmentIndex: number,
  options: ContourEditOptions & { threshold?: number } = {}
) {
  const target = { segmentationId, segmentIndex };
  if (!editable(target, options.viewport)) return false;
  const minimum = (options.threshold ?? 3) * 100;
  const islands = contours(target, options.viewport).filter((annotation) => {
    const { polyline, closed } = annotation.data.contour;
    if (!closed) return false;
    const plane = contourPlane(annotation);
    return (
      plane &&
      Math.abs(getSignedArea(ring(polyline.map(plane.project)))) -
        (annotation.data.contour.holes ?? []).reduce(
          (area, h) =>
            area + Math.abs(getSignedArea(h.polyline.map(plane.project))),
          0
        ) <
        minimum
    );
  });
  return removeContours(target, islands, options);
}
