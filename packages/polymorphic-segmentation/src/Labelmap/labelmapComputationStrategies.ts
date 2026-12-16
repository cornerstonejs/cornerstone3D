import {
  cache,
  imageLoader,
  volumeLoader,
  utilities as coreUtils,
} from '@cornerstonejs/core';
import {
  segmentation,
  utilities,
  type Types as ToolsTypes,
} from '@cornerstonejs/tools';
import type { PolySegConversionOptions } from '../types';
import { labelArray } from '../workers/labelArray';
import { convertContourToLabelmap } from './convertContourToLabelmap';
import { convertSurfaceToLabelmap } from './convertSurfaceToLabelmap';
import {
  frameGrids,
  referenceGrid,
  type Destination,
  type FrameGrid,
} from './referenceGrid';

export type RawLabelmapData =
  | ToolsTypes.LabelmapSegmentationDataVolume
  | ToolsTypes.LabelmapSegmentationDataStack;

/** Rasterize the source into its reference grid. Publish a derived mask only
 * after a successful conversion while the source is still current. */
export async function computeLabelmapData(
  segmentationId: string,
  options: PolySegConversionOptions = {}
): Promise<RawLabelmapData | undefined> {
  const record = segmentation.state.getSegmentation(segmentationId);
  if (!record) throw new Error('Unknown segmentation: ' + segmentationId);
  const segmentIndices = options.segmentIndices?.length
    ? options.segmentIndices
    : utilities.segmentation.getUniqueSegmentIndices(
        segmentationId,
        options.viewport
      );
  const { Contour, Surface } = record.representationData;
  const { viewport } = options;
  const isCurrent =
    options.isCurrent ??
    utilities.captureRevision({ segmentationId }, viewport);
  if (!isCurrent()) return;
  const reference = referenceGrid(record, options);
  const wide = labelArray(segmentIndices) === Uint16Array;
  const targetBuffer = { type: 'Uint16Array' as const };

  function rasterize(destination: Destination) {
    if (
      Contour &&
      (!record.sourceRepresentation ||
        record.sourceRepresentation === 'Contour')
    ) {
      return convertContourToLabelmap(Contour, segmentIndices, destination);
    }
    if (Surface)
      return convertSurfaceToLabelmap(Surface, segmentIndices, destination);
    throw new Error('A contour or surface is required to create a labelmap');
  }

  if (reference.volumeId) {
    const { volumeId } = reference;
    const source = cache.getVolume(volumeId);
    if (!source) throw new Error('Reference volume is not loaded: ' + volumeId);
    // Resolve the phase of the originating pane, even if another pane uses
    // the same volume with a different phase.
    const current = () =>
      viewport && source.isDynamicVolume()
        ? coreUtils.getViewportVolume(viewport, source)
        : source;
    const grid = current();
    const phase = coreUtils.getViewportDimensionGroup(viewport, source);
    if (
      phase !== undefined &&
      record.source?.dimensionGroupNumber !== undefined &&
      phase !== record.source.dimensionGroupNumber
    ) {
      throw new Error('The reference volume is on a different dimension group');
    }
    const { dimensions, origin, direction, spacing } = grid;
    const pixels = await rasterize({ dimensions, origin, direction, spacing });
    if (
      !isCurrent() ||
      phase !== coreUtils.getViewportDimensionGroup(viewport, source) ||
      cache.getVolume(volumeId) !== source ||
      current() !== grid
    )
      return;

    const mask = volumeLoader.createAndCacheDerivedLabelmapVolume(volumeId, {
      viewport,
      ...(wide && { targetBuffer }),
    });
    mask.voxelManager.setCompleteScalarDataArray(pixels);
    mask.modified();
    return { volumeId: mask.volumeId };
  }

  const { imageIds } = reference;
  const { frames, current } = frameGrids(imageIds);
  const result: Map<string, FrameGrid> = await rasterize({
    segmentationsInfo: frames,
  });
  if (!isCurrent() || !current()) return;
  const images = wide
    ? imageLoader.createAndCacheDerivedImages(imageIds, {
        targetBuffer,
        voxelRepresentation:
          imageLoader.getDefaultLabelmapVoxelRepresentation(),
      })
    : imageLoader.createAndCacheDerivedLabelmapImages(imageIds);
  images.forEach((image, i) => {
    const pixels = result.get(imageIds[i])?.scalarData;
    if (!pixels) return;
    // A labelmap can be RLE-backed. Writing its expanded array is insufficient.
    image.voxelManager.setFromScalarData(pixels);
    image.imageFrame?.pixelData?.set(pixels);
  });
  return {
    imageIds: images.map((image) => image.imageId),
    referencedImageIds: imageIds,
  };
}
