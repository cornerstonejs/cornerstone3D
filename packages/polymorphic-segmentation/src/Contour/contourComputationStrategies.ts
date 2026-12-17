import type { Types } from '@cornerstonejs/core';
import { cache } from '@cornerstonejs/core';
import { segmentation, utilities } from '@cornerstonejs/tools';
import { extractContourData } from './utils/extractContourData';

import type { PolySegConversionOptions } from '../types';
import { computeSurfaceFromLabelmapSegmentation } from '../Surface/surfaceComputationStrategies';
import type { SurfaceClipResult } from '../utilities/clipAndCacheSurfacesForViewport';
import { clipAndCacheSurfacesForViewport } from '../utilities/clipAndCacheSurfacesForViewport';
const { getUniqueSegmentIndices } = utilities.segmentation;
const { getSegmentation } = segmentation.state;

// the map between segment index and the intersection points and lines
export type RawContourData = Map<number, SurfaceClipResult[]>;

/**
 * Computes contour data for a given segmentation.
 * @param segmentationId - The ID of the segmentation.
 * @param options - The viewport defines the cutting planes. Supply segment indices to limit the cuts.
 * @returns Clipped polylines by segment. They do not enter annotation state.
 * @throws Error if there is not enough data to convert to contour.
 */
export async function computeContourCuts(
  segmentationId: string,
  options: PolySegConversionOptions & { viewport: Types.IViewport }
): Promise<RawContourData> {
  if (!options?.viewport)
    throw new TypeError('computeContourCuts requires a viewport');
  const segmentIndices = options.segmentIndices?.length
    ? options.segmentIndices
    : getUniqueSegmentIndices(segmentationId, options.viewport);

  const mask = getSegmentation(segmentationId);
  const source =
    mask?.sourceRepresentation ??
    (mask?.representationData.Surface ? 'Surface' : 'Labelmap');
  const input = { ...options, segmentIndices };
  if (source === 'Surface')
    return computeContourFromSurfaceSegmentation(segmentationId, input);
  if (source === 'Labelmap' && mask?.representationData.Labelmap) {
    return computeContourFromLabelmapSegmentation(segmentationId, input);
  }
  throw new Error('Expected a surface or labelmap source');
}

/**
 * Computes the contour from a labelmap segmentation.
 * @param segmentationId - The ID of the segmentation.
 * @param options - The options for the contour computation.
 * @returns The raw contour data.
 */
async function computeContourFromLabelmapSegmentation(
  segmentationId,
  options: PolySegConversionOptions = {}
) {
  if (!options.viewport) {
    throw new Error('Viewport is required to compute contour from labelmap');
  }

  const results = await computeSurfaceFromLabelmapSegmentation(
    segmentationId,
    options
  );

  if (!results?.length) {
    return new Map() as RawContourData;
  }

  const { viewport } = options;

  const pointsAndPolys = results.map((surface) => {
    return {
      id: `${segmentationId}-${surface.segmentIndex}`,
      points: surface.data.points,
      polys: surface.data.polys,
      segmentIndex: surface.segmentIndex,
    };
  });

  const polyDataCache = await clipAndCacheSurfacesForViewport(
    pointsAndPolys,
    viewport as Types.IViewport
  );

  const rawResults = extractContourData(polyDataCache);

  return rawResults;
}

/**
 * Computes the contour from a surface segmentation.
 * @param segmentationId - The ID of the segmentation.
 * @param options - The options for the contour computation.
 * @returns A promise that resolves to the raw contour data.
 * @throws An error if the viewport is not provided.
 */
async function computeContourFromSurfaceSegmentation(
  segmentationId,
  options: PolySegConversionOptions = {}
): Promise<RawContourData> {
  if (!options.viewport) {
    throw new Error('Viewport is required to compute contour from surface');
  }
  const { viewport } = options;

  const segmentIndices = options.segmentIndices?.length
    ? options.segmentIndices
    : getUniqueSegmentIndices(segmentationId, options.viewport);

  const segmentation = getSegmentation(segmentationId);
  const representationData = segmentation.representationData.Surface;
  const surfacesInfo = [];
  representationData.geometryIds.forEach((geometryId, segmentIndex) => {
    if (segmentIndices.includes(segmentIndex)) {
      const surface = cache.getGeometry(geometryId)?.data as Types.ISurface;
      if (surface) {
        surfacesInfo.push({
          id: geometryId,
          points: surface.points,
          polys: surface.polys,
          segmentIndex,
        });
      }
    }
  });

  const polyDataCache = await clipAndCacheSurfacesForViewport(
    surfacesInfo,
    viewport as Types.IViewport
  );
  const rawResults = extractContourData(polyDataCache);

  return rawResults;
}

export { computeContourFromLabelmapSegmentation };
