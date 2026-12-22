import type { Types } from '@cornerstonejs/core';
import { transfer } from 'comlink';
import {
  Enums,
  eventTarget,
  triggerEvent,
  getWebWorkerManager,
} from '@cornerstonejs/core';
import type { Types as ToolsTypes } from '@cornerstonejs/tools';
import * as cornerstoneTools from '@cornerstonejs/tools';
import { contourPhase } from '@cornerstonejs/tools/utilities/contourSegmentation/contourPhases';
import { regionContours } from '@cornerstonejs/tools/utilities/contourSegmentation/regionContours';
import { runPolySegTask } from '../utilities/runPolySegTask';
import { inPhase, selectPhase } from '../utilities/selectPhase';

const { WorkerTypes } = cornerstoneTools.Enums;
const { getAnnotation } = cornerstoneTools.annotation.state;

const workerManager = getWebWorkerManager();

const triggerWorkerProgress = (eventTarget, progress, id, error?: string) => {
  triggerEvent(eventTarget, Enums.Events.WEB_WORKER_PROGRESS, {
    progress,
    type: WorkerTypes.POLYSEG_CONTOUR_TO_SURFACE,
    id,
    ...(error && { error }),
  });
};

/**
 * Converts a contour representation to a surface representation. The contours
 * of at least 3 points that enclose a region are converted (`regionContours`);
 * a point or an open line encloses nothing. A segment without such a contour
 * gives no surface. The conversion is sent to the worker when an
 * instance of it is free (`runPolySegTask`), in the order of the calls.
 *
 * @param contourRepresentationData - The contour segmentation data.
 * @param segmentIndex - The index of the segment to convert.
 * @param options.isCurrent - Check for a changed input before dispatching
 * queued work.
 * @param options.dimensionGroupNumber - The phase of a 4D series whose contours
 * to convert. Needed when the contours belong to several phases.
 * @returns Surface geometry or undefined for empty or superseded input.
 */
export async function convertContourToSurface(
  contourRepresentationData: ToolsTypes.ContourSegmentationData,
  segmentIndex: number,
  options: { isCurrent?: () => boolean; dimensionGroupNumber?: number } = {}
): Promise<Types.SurfaceData | undefined> {
  if (options.isCurrent && !options.isCurrent()) return;
  // Unguarded, standalone calls take their coordinate snapshot now. A plan
  // with a revision guard can defer allocation until its worker becomes free.
  const snapshot = options.isCurrent
    ? undefined
    : packContours(contourRepresentationData, segmentIndex, options);
  if (!snapshot && !options.isCurrent) return;
  const results = await runPolySegTask(async () => {
    if (options.isCurrent && !options.isCurrent()) return;
    const request =
      snapshot ??
      packContours(contourRepresentationData, segmentIndex, options);
    if (!request) return;
    const { polylines, numPointsArray } = request;
    triggerWorkerProgress(eventTarget, 0, segmentIndex);

    return workerManager.executeTask(
      'polySeg',
      'convertContourToSurface',
      transfer({ polylines, numPointsArray }, [
        polylines.buffer,
        numPointsArray.buffer,
      ]),
      {
        callbacks: [
          (progress) => {
            triggerWorkerProgress(eventTarget, progress, segmentIndex);
          },
        ],
      }
    );
  }).catch((error) => {
    triggerWorkerProgress(eventTarget, 100, segmentIndex, String(error));
    throw error;
  });

  if (results) triggerWorkerProgress(eventTarget, 100, segmentIndex);

  return results;
}

function packContours(
  contourRepresentationData: ToolsTypes.ContourSegmentationData,
  segmentIndex: number,
  { dimensionGroupNumber }: { dimensionGroupNumber?: number }
) {
  const { annotationUIDsMap } = contourRepresentationData;

  const rings: Types.Point3[][] = [];
  let count = 0;
  const annotationUIDs = annotationUIDsMap.get(segmentIndex);
  if (!annotationUIDs) {
    return;
  }

  const contours = [];
  for (const annotationUID of annotationUIDs) {
    const annotation = getAnnotation(
      annotationUID
    ) as ToolsTypes.ContourSegmentationAnnotation;
    const contour = annotation?.data.contour;

    if (contour) {
      contours.push({
        annotationUID,
        polyline: contour.polyline,
        holes: contour.holes ?? [],
        isClosed: contour.closed,
        referencedImageId: annotation.metadata?.referencedImageId,
        dimensionGroupNumber: contourPhase(annotation.metadata),
      });
    }
  }

  const phase = selectPhase(contours, { dimensionGroupNumber });
  for (const { polyline, holes } of regionContours(contours).filter(
    inPhase(phase)
  )) {
    if (polyline.length < 3) continue;
    for (const ring of [polyline, ...holes.map((hole) => hole.polyline)]) {
      rings.push(ring);
      count += ring.length;
    }
  }

  if (!count) {
    return;
  }

  // Match the native input precision and transfer only this call's snapshot.
  // The annotation store keeps its original coordinate buffers.
  const polylines = new Float32Array(3 * count);
  const numPointsArray = new Int32Array(rings.length);
  let offset = 0;
  for (let i = 0; i < rings.length; i++) {
    const ring = rings[i];
    numPointsArray[i] = ring.length;
    for (const point of ring) {
      polylines[offset++] = point[0];
      polylines[offset++] = point[1];
      polylines[offset++] = point[2];
    }
  }

  return { polylines, numPointsArray };
}
