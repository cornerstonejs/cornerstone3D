import {
  cache,
  imageLoader,
  volumeLoader,
  utilities as coreUtils,
  type Types,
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
  gridOf,
  referenceGrid,
  type Destination,
  type FrameGrid,
  type Grid,
} from './referenceGrid';

export type RawLabelmapData =
  | ToolsTypes.LabelmapSegmentationDataVolume
  | ToolsTypes.LabelmapSegmentationDataStack;

type Pixels = Uint8Array | Uint16Array;

/**
 * Rasterize the source into its reference grid. Publish a derived mask only
 * after a successful conversion while the source is still current.
 *
 * A mask of a 4D series holds one phase, with the contours of that phase: the
 * phase of the reference, or `dimensionGroupNumber`.
 */
export async function computeLabelmapData(
  segmentationId: string,
  options: PolySegConversionOptions = {}
): Promise<RawLabelmapData | undefined> {
  const record = segmentation.state.getSegmentation(segmentationId);
  if (!record) throw new Error('Unknown segmentation: ' + segmentationId);
  const { Contour, Surface } = record.representationData;
  const segmentIndices = options.segmentIndices?.length
    ? options.segmentIndices
    : utilities.segmentation.getUniqueSegmentIndices(
        segmentationId,
        options.viewport
      );
  const { viewport, dimensionGroupNumber } = options;
  const isCurrent =
    options.isCurrent ??
    utilities.captureRevision({ segmentationId }, viewport);
  if (!isCurrent()) return;
  const reference = referenceGrid(record, options);
  const wide = labelArray(segmentIndices) === Uint16Array;
  const targetBuffer = { type: 'Uint16Array' as const };

  function rasterize(destination: Destination, imageIds?: string[]) {
    if (
      Contour &&
      (!record.sourceRepresentation ||
        record.sourceRepresentation === 'Contour')
    ) {
      return convertContourToLabelmap(Contour, segmentIndices, destination, {
        imageIds,
        viewport,
        dimensionGroupNumber,
        source: record.source,
        isCurrent,
      });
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
    const pixels: Pixels = await rasterize(gridOf(grid), phaseImageIds(grid));
    if (
      !pixels ||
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
    try {
      mask.voxelManager.setCompleteScalarDataArray(pixels);
      mask.modified();
    } catch (error) {
      cache.removeVolumeLoadObject(mask.volumeId);
      throw error;
    }
    return { volumeId: mask.volumeId };
  }

  const { imageIds, grid } = reference;
  let pixelsOf: (index: number) => Pixels | undefined;
  if (grid) {
    const pixels: Pixels = await rasterize(grid, imageIds);
    if (!pixels || !isCurrent()) return;
    pixelsOf = slicesOf(pixels, grid);
  } else {
    const { frames, current } = frameGrids(imageIds);
    const result: Map<string, FrameGrid> = await rasterize(
      { segmentationsInfo: frames },
      imageIds
    );
    if (!result || !isCurrent() || !current()) return;
    pixelsOf = (index) => result.get(imageIds[index])?.scalarData;
  }
  const images = wide
    ? imageLoader.createAndCacheDerivedImages(imageIds, {
        targetBuffer,
        voxelRepresentation:
          imageLoader.getDefaultLabelmapVoxelRepresentation(),
      })
    : imageLoader.createAndCacheDerivedLabelmapImages(imageIds);
  try {
    images.forEach((image, i) => {
      const pixels = pixelsOf(i);
      if (!pixels) return;
      // A labelmap can be RLE-backed. Writing its expanded array is insufficient.
      image.voxelManager.setFromScalarData(pixels);
      image.imageFrame?.pixelData?.set(pixels);
    });
  } catch (error) {
    for (const { imageId } of images)
      cache.removeImageLoadObject(imageId, { force: true });
    throw error;
  }
  return {
    imageIds: images.map((image) => image.imageId),
    referencedImageIds: imageIds,
  };
}

/** The images of the phase that a volume shows, or of a 3D volume. */
const phaseImageIds = (
  volume: Types.IImageVolume & { getCurrentDimensionGroupImageIds?(): string[] }
) => volume.getCurrentDimensionGroupImageIds?.() ?? volume.imageIds;

function slicesOf(pixels: Pixels, { dimensions: [width, height] }: Grid) {
  const size = width * height;
  return (index: number) => pixels.subarray(index * size, (index + 1) * size);
}
