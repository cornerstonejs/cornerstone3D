import type { Types } from '@cornerstonejs/core';
import type { Segment, Segmentation } from '../../types/SegmentationStateTypes';
import {
  getLabelValueForSegment,
  resolveLabelmapForSegment,
} from '../../stateManagement/segmentation/labelmapModel';
import { generateContourLayers } from '../contours/generateContourSetsFromLabelmap';
import findLargestBidirectional from './findLargestBidirectional';
import { createIsInSegmentMetadata } from './isLineInSegment';

/** Measure a segment in the displayed phase. With no index, use the first
 * non-empty segment in the segmentation's own order. */
export default async function contourAndFindLargestBidirectional(
  segmentation: Segmentation,
  {
    viewport,
    segmentIndex,
  }: { viewport?: Types.IViewport; segmentIndex?: number } = {}
) {
  const [layer] = await generateContourLayers({
    segmentation,
    viewport,
    segmentIndices: segmentIndex === undefined ? undefined : [segmentIndex],
  });
  if (!layer) return;

  const { set, volume, pixels } = layer;
  const index = set.segmentIndex;
  const segment = segmentation.segments[index] as Segment & {
    containedSegmentIndices?: Set<number>;
  };
  const stored = (id: number) => getLabelValueForSegment(segmentation, id);
  const source = resolveLabelmapForSegment(segmentation, index);
  const contained = Array.from(segment.containedSegmentIndices ?? [])
    .filter((id) => resolveLabelmapForSegment(segmentation, id) === source)
    .map(stored);
  const inside = createIsInSegmentMetadata({
    dimensions: volume.dimensions,
    imageData: volume.imageData,
    voxelManager: pixels as Types.IVoxelManager<number>,
    segmentIndex: stored(index),
    containedSegmentIndices: new Set(contained),
  });

  return findLargestBidirectional(set, inside, {
    ...segment,
    segmentIndex: index,
  });
}
