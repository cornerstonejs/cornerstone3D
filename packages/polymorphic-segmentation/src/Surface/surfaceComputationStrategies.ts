import type { PolySegConversionOptions } from '../types';
import * as cornerstoneTools from '@cornerstonejs/tools';

import { convertContourToSurface } from './convertContourToSurface';
import { createAndCacheSurfacesFromRaw } from './createAndCacheSurfacesFromRaw';
import {
  convertLabelmapToSurfaces,
  type RawSurface,
} from './convertLabelmapToSurface';
import { selectPhase } from '../utilities/selectPhase';
import type {
  Enums as ToolsEnums,
  Types as ToolsTypes,
} from '@cornerstonejs/tools';
import { utilities as cornerstoneUtilities } from '@cornerstonejs/core';

const cs3dLogger = cornerstoneUtilities.logger.polySegLog.getLogger(
  'Surface.surfaceComputationStrategies'
);

const { getUniqueSegmentIndices } = cornerstoneTools.utilities.segmentation;
const { getSegmentation } = cornerstoneTools.segmentation.state;
const { SegmentationRepresentations } = cornerstoneTools.Enums;

export type RawSurfacesData = {
  segmentIndex: number;
  data: RawSurface;
}[];

/**
 * Computes surface data for a given segmentation.
 * A segment without voxels gets no surface and no entry in the geometry map:
 * an empty surface is not cached, as in `updateSurfaceData`, which adds the
 * surface of that segment once it has voxels.
 * Contours of a 4D series give the surfaces of one phase: the one that the
 * viewport shows, or `dimensionGroupNumber`.
 * @param segmentationId - The ID of the segmentation.
 * @param options - Additional options for surface computation.
 * @returns A promise that resolves to the computed surface data.
 * @throws An error if there is no surface data available for the segmentation,
 * or the error of the conversion, which the caller reports.
 */
export async function computeSurfaceData(
  segmentationId: string,
  options: PolySegConversionOptions = {}
) {
  const current =
    options.isCurrent ??
    cornerstoneTools.utilities.captureRevision(
      { segmentationId },
      options.viewport
    );
  const segmentIndices = options.segmentIndices?.length
    ? options.segmentIndices
    : undefined;

  let rawSurfacesData: RawSurfacesData;
  let source: ToolsEnums.SegmentationRepresentations;
  const segmentation = getSegmentation(segmentationId);
  const representationData = segmentation.representationData;

  if (
    representationData.Contour &&
    (!segmentation.sourceRepresentation ||
      segmentation.sourceRepresentation === SegmentationRepresentations.Contour)
  ) {
    source = SegmentationRepresentations.Contour;
    rawSurfacesData = await computeSurfaceFromContourSegmentation(
      segmentationId,
      {
        ...options,
        segmentIndices,
        isCurrent: current,
      }
    );
  } else if (
    representationData.Labelmap as ToolsTypes.LabelmapSegmentationData
  ) {
    source = SegmentationRepresentations.Labelmap;
    // convert volume labelmap to surface
    rawSurfacesData = await computeSurfaceFromLabelmapSegmentation(
      segmentation.segmentationId,
      {
        ...options,
        segmentIndices,
        isCurrent: current,
      }
    );
  }

  if (!rawSurfacesData) {
    throw new Error(
      'Not enough data to convert to surface, currently only support converting volume labelmap to surface if available'
    );
  }

  if (!current()) return;
  const surfacesData = await createAndCacheSurfacesFromRaw(
    segmentationId,
    rawSurfacesData.filter(({ data }) => data.points?.length),
    { ...options, isCurrent: current },
    source
  );

  return surfacesData;
}

async function computeSurfaceFromLabelmapSegmentation(
  segmentationId,
  options: PolySegConversionOptions = {}
): Promise<RawSurfacesData> {
  // Todo: validate valid labelmap representation
  const segmentation = getSegmentation(segmentationId);

  if (!segmentation?.representationData?.Labelmap) {
    cs3dLogger.warn('Only support surface update from labelmaps');
    return;
  }

  const labelmapRepresentationData = segmentation.representationData.Labelmap;

  const segmentIndices =
    options.segmentIndices ||
    getUniqueSegmentIndices(segmentationId, options.viewport);

  let surfaces: (RawSurface | undefined)[];
  try {
    surfaces = await convertLabelmapToSurfaces(
      labelmapRepresentationData,
      segmentIndices,
      options.viewport
    );
  } catch (error) {
    cs3dLogger.error(error);
    throw new Error('Failed to convert labelmap to surface');
  }

  // A segment with no result keeps its last surface.
  return surfaces
    .map((data, index) => ({ segmentIndex: segmentIndices[index], data }))
    .filter(({ data }) => data);
}

/**
 * Computes the surface from contour segmentation.
 * This may return an empty array in cases where the surface is currently empty
 * @param segmentationId - The ID of the segmentation.
 * @param options - The options for surface computation.
 * @returns A promise that resolves to the raw surfaces data.
 */
async function computeSurfaceFromContourSegmentation(
  segmentationId: string,
  options: PolySegConversionOptions = {}
): Promise<RawSurfacesData> {
  const segmentation = getSegmentation(segmentationId);
  const { getAnnotationMapFromSegmentation } =
    cornerstoneTools.segmentation.utilities;

  const { annotationUIDsMap } = segmentation.representationData.Contour;
  // Read the committed membership once, including when every segment is requested.
  const contourRepresentationData = { annotationUIDsMap };

  // A derived labelmap can still be empty or describe an earlier edit.
  // Read the segment indices from the same committed rings we convert.
  const segmentIndices =
    options.segmentIndices ??
    Array.from(annotationUIDsMap.entries())
      .filter(([, ids]) => ids.size)
      .map(([index]) => index)
      .sort((a, b) => a - b);

  // One phase for all segments, also for one that has no contour in it.
  const dimensionGroupNumber = selectPhase(
    [
      ...getAnnotationMapFromSegmentation(
        segmentation.representationData.Contour
      ).annotationUIDsInSegmentMap.values(),
    ].flat(),
    options,
    segmentation.source
  );
  const promises = segmentIndices.map(async (index) => {
    const surface = await convertContourToSurface(
      contourRepresentationData as ToolsTypes.ContourSegmentationData,
      index,
      { isCurrent: options.isCurrent, dimensionGroupNumber }
    );

    return { segmentIndex: index, data: surface };
  });

  // Each rejected conversion already reported its ID through worker progress.
  const surfaces = await Promise.allSettled(promises);
  const available: RawSurfacesData = [];
  for (const result of surfaces) {
    if (result.status === 'fulfilled' && result.value.data) {
      available.push(result.value);
    }
  }
  const failure = surfaces.find((entry) => entry.status === 'rejected');
  if (!available.length && failure?.status === 'rejected') throw failure.reason;
  return available;
}

export {
  computeSurfaceFromContourSegmentation,
  computeSurfaceFromLabelmapSegmentation,
};
