import {
  Enums,
  getWebWorkerManager,
  triggerEvent,
  eventTarget,
} from '@cornerstonejs/core';
import {
  segmentation,
  Enums as ToolEnums,
  type Types as ToolTypes,
} from '@cornerstonejs/tools';
import { regionContours } from '../utilities/regionContours';
import { runPolySegTask } from '../utilities/runPolySegTask';
import { contourTask } from '../workers/contourData';
import type { Destination } from './referenceGrid';

export async function convertContourToLabelmap(
  data: ToolTypes.ContourSegmentationData,
  segmentIndices: number[],
  destination: Destination
) {
  const contours = segmentation.utilities.getAnnotationMapFromSegmentation(
    data,
    { segmentIndices }
  );
  const grids =
    'segmentationsInfo' in destination
      ? [...destination.segmentationsInfo.values()]
      : [destination];
  const annotationUIDsInSegmentMap = new Map(
    contours.annotationUIDsInSegmentMap
  );
  for (const [index, items] of annotationUIDsInSegmentMap)
    annotationUIDsInSegmentMap.set(index, regionContours(items, grids));
  const method =
    'segmentationsInfo' in destination
      ? 'convertContourToStackLabelmap'
      : 'convertContourToVolumeLabelmap';
  // Transfer a private snapshot. Later edits to the annotation store cannot
  // change a queued request.
  const input = contourTask({
    ...destination,
    segmentIndices: contours.segmentIndices,
    annotationUIDsInSegmentMap,
  });
  function report(progress: number, error?: string) {
    triggerEvent(eventTarget, Enums.Events.WEB_WORKER_PROGRESS, {
      progress,
      type: ToolEnums.WorkerTypes.POLYSEG_CONTOUR_TO_LABELMAP,
      ...(error && { error }),
    });
  }
  return runPolySegTask(async () => {
    report(0);
    try {
      const result = await getWebWorkerManager().executeTask(
        'polySeg',
        method,
        input,
        { callbacks: [report] }
      );
      report(100);
      return result;
    } catch (error) {
      report(100, String(error));
      throw error;
    }
  });
}
