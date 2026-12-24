import { cache, metaData, utilities, type Types } from '@cornerstonejs/core';
import {
  holdsImagesNearTheirPlace,
  ImagesByPlace,
} from '@cornerstonejs/core/utilities/imagesByPlace';
import type { LabelmapLayer } from '../../../types/LabelmapTypes';
import { getDrawnVolumeIds } from '../../../internal/viewportDrawing';
import { getIrregularLabelmapFrames } from './labelmapImageIdMapping';
import { oneImagePerSource } from './mergedLabelmap';

/** The mask images of one series with missing or uneven slices. */
export type UnevenLabelmapFrames = {
  imageIds: string[];
  /** The source image of each mask image. */
  sources: string[];
  /** Which of them lies on a plane, as core places the images of a layer. */
  places: ImagesByPlace;
};

/** The frames of a list of mask images, or null when nothing says that their
 * sources are one series with missing or uneven slices. */
const framesByImageIds = new WeakMap<
  string[],
  { length: number; frames: UnevenLabelmapFrames | null }
>();

/**
 * The frames of a labelmap that a viewport has to show one by one, each where
 * its source image was acquired: those of a series with missing or uneven
 * slices, of which no evenly spaced volume holds the images in their place.
 * Undefined for any other labelmap, and in a viewport that draws the
 * reconstruction of that series, which keeps its mask.
 */
export function getUnevenFramesForViewport(
  layer: LabelmapLayer,
  viewport: Types.IViewport
): UnevenLabelmapFrames | undefined {
  const frames = getUnevenFrames(
    layer.volumeId
      ? getIrregularLabelmapFrames(layer)
      : oneImagePerSource(layer)
  );

  if (!frames) {
    return;
  }

  const { sources } = frames;
  const drawsReconstruction = getDrawnVolumeIds(viewport).some((volumeId) => {
    const imageIds = cache.getVolume(volumeId)?.imageIds;

    return (
      imageIds?.length === sources.length &&
      sources.every((source) => imageIds.includes(source))
    );
  });

  return drawsReconstruction ? undefined : frames;
}

function getUnevenFrames(
  layer: LabelmapLayer | undefined
): UnevenLabelmapFrames | undefined {
  const { imageIds, referencedImageIds } = layer ?? {};

  if (!(imageIds?.length > 1)) {
    return;
  }

  let known = framesByImageIds.get(imageIds);

  if (known?.length !== imageIds.length) {
    const sources = imageIds.map(
      (imageId, k) =>
        referencedImageIds?.[k] ??
        cache.getImage(imageId)?.referencedImageId ??
        imageId
    );
    const isPlaced = sources.every(
      (source) => metaData.get('imagePlaneModule', source)?.imagePositionPatient
    );

    known = {
      length: imageIds.length,
      frames:
        !isPlaced ||
        new Set(sources).size !== sources.length ||
        // Images that state no series can still lie on an even grid.
        !utilities.isValidVolume(sources) ||
        holdsImagesNearTheirPlace(sources)
          ? null
          : { imageIds, sources, places: new ImagesByPlace(sources) },
    };

    if (isPlaced) {
      framesByImageIds.set(imageIds, known);
    }
  }

  return known.frames ?? undefined;
}
