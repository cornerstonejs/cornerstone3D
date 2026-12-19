import type { SegmentationTarget, SegmentTarget } from '../../../display/types';
import type { ContourEditOptions } from './contourEdits';
import { fillRegions } from './contourHoles';

/** Fill the source and make each cutout an independent contour in the
 * destination. Pass just a segmentation ID to create a new segment. */
export default function convertContourHoles({
  from,
  to = from,
  ...options
}: ContourEditOptions & {
  from: SegmentTarget;
  to?: SegmentTarget | SegmentationTarget;
}): number | false {
  return fillRegions(from, options, to);
}
