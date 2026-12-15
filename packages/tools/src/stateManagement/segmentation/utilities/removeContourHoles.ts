import type { ContourEditOptions } from './contourEdits';
import { fillRegions } from './contourHoles';

/** Fill holes on each plane of the segment, including contained islands. */
export default function removeContourHoles(
  segmentationId: string,
  segmentIndex: number,
  options: ContourEditOptions = {}
) {
  return !!fillRegions({ segmentationId, segmentIndex }, options);
}
