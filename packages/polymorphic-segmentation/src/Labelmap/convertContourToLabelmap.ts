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
import { contourPhase } from '@cornerstonejs/tools/utilities/contourSegmentation/contourPhases';
import { regionContours } from '@cornerstonejs/tools/utilities/contourSegmentation/regionContours';
import type { PolySegConversionOptions } from '../types';
import { runPolySegTask } from '../utilities/runPolySegTask';
import { inPhase, selectPhase } from '../utilities/selectPhase';
import { contourTask } from '../workers/contourData';
import type { Destination } from './referenceGrid';

type Options = Pick<
  PolySegConversionOptions,
  'viewport' | 'dimensionGroupNumber' | 'isCurrent'
> & {
  /** The source images of the destination. They tell its phase. */
  imageIds?: string[];
  source?: ToolTypes.Segmentation['source'];
};

/**
 * Fills contours into the voxels of a destination. A destination on a phase of
 * a 4D series takes the contours of that phase only.
 *
 * @param options.isCurrent - Checked again when the worker is free. An outdated
 * request then ends without a result, and packs no coordinates.
 */
export async function convertContourToLabelmap(
  data: ToolTypes.ContourSegmentationData,
  segmentIndices: number[],
  destination: Destination,
  options: Options = {}
) {
  const { isCurrent } = options;
  const method =
    'segmentationsInfo' in destination
      ? 'convertContourToStackLabelmap'
      : 'convertContourToVolumeLabelmap';
  // Transfer a private snapshot. Without a revision guard take it now, so later
  // edits to the annotation store cannot change a queued request.
  const pack = () =>
    contourTask({
      ...destination,
      ...regionsFor(data, segmentIndices, destination, options),
    });
  const snapshot = isCurrent ? undefined : pack();
  function report(progress: number, error?: string) {
    triggerEvent(eventTarget, Enums.Events.WEB_WORKER_PROGRESS, {
      progress,
      type: ToolEnums.WorkerTypes.POLYSEG_CONTOUR_TO_LABELMAP,
      ...(error && { error }),
    });
  }
  // Filling is quick. It goes before the surfaces of another segmentation, which
  // can keep the worker busy for minutes.
  return runPolySegTask(async () => {
    if (isCurrent && !isCurrent()) return;
    report(0);
    try {
      const result = await getWebWorkerManager().executeTask(
        'polySeg',
        method,
        snapshot ?? pack(),
        { callbacks: [report] }
      );
      report(100);
      return result;
    } catch (error) {
      report(100, String(error));
      throw error;
    }
  }, true);
}

/** The contours of each segment that enclose a region of the destination. */
function regionsFor(
  data: ToolTypes.ContourSegmentationData,
  requested: number[],
  destination: Destination,
  options: Options
) {
  const { segmentIndices, annotationUIDsInSegmentMap: contours } =
    segmentation.utilities.getAnnotationMapFromSegmentation(data, {
      segmentIndices: requested,
    });
  const accepts = phaseFilter([...contours.values()].flat(), options);
  const grids =
    'segmentationsInfo' in destination
      ? [...destination.segmentationsInfo.values()]
      : [destination];
  return {
    segmentIndices,
    annotationUIDsInSegmentMap: new Map(
      segmentIndices.map((index) => [
        index,
        regionContours(contours.get(index), grids).filter(accepts),
      ])
    ),
  };
}

type PhasedContour = Parameters<ReturnType<typeof inPhase>>[0] & {
  annotationUID: string;
  referencedImageId?: string;
};

function phaseFilter(
  contours: PhasedContour[],
  { imageIds = [], source, ...options }: Options
) {
  if (options.dimensionGroupNumber === undefined) {
    // The images of the destination can belong to one phase or to several, each
    // with its own voxels.
    const images = new Set(imageIds);
    const phases = new Set(
      imageIds.map((id) => contourPhase({ referencedImageId: id }))
    );
    for (const { dimensionGroupNumber, referencedImageId } of contours)
      if (images.has(referencedImageId)) phases.add(dimensionGroupNumber);
    phases.delete(undefined);
    if (phases.size)
      return ({ dimensionGroupNumber: own }: PhasedContour) =>
        own === undefined || phases.has(own);
  }
  return inPhase(selectPhase(contours, options, source));
}
