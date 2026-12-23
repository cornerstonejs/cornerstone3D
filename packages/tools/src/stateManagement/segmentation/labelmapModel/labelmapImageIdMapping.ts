import {
  cache,
  metaData,
  utilities,
  type Types,
  type PlanarViewport,
} from '@cornerstonejs/core';
import type { LabelmapLayer } from '../../../types/LabelmapTypes';

const sourcesByVolume = new WeakMap<
  Types.IImageVolume,
  { imageIds: string[]; length: number; sources?: string[] }
>();
const framesByLayer = new WeakMap<
  LabelmapLayer,
  { imageIds: string[]; sources: string[]; frames: LabelmapLayer }
>();

export const sameList = (
  a: readonly string[] | undefined,
  b: readonly string[] | undefined
) =>
  a === b ||
  (!!a && a.length === b?.length && a.every((value, i) => value === b[i]));

/** The source image of each frame, when the sources are not one regular grid
 * (the test and tolerance that decide a reconstruction in core). */
function irregularSources(volume: Types.IImageVolume): string[] | undefined {
  const { imageIds } = volume;
  if (!(imageIds?.length > 1) || volume.isDynamicVolume?.()) return;
  const known = sourcesByVolume.get(volume);
  if (known?.imageIds === imageIds && known.length === imageIds.length)
    return known.sources;
  const sources = imageIds.map(
    (imageId, k) =>
      volume.referencedImageIds?.[k] ??
      cache.getImage(imageId)?.referencedImageId
  );
  // Without a position for every source, the grid is the only geometry.
  if (
    !sources.every(
      (id) => id && metaData.get('imagePlaneModule', id)?.imagePositionPatient
    )
  )
    return;
  const irregular =
    new Set(sources).size === sources.length &&
    !utilities.isRegularVolumeGrid(sources);
  sourcesByVolume.set(volume, {
    imageIds,
    length: imageIds.length,
    sources: irregular ? sources : undefined,
  });
  return irregular ? sources : undefined;
}

/**
 * A labelmap volume has one frame for each of its source images. When those
 * images are not one regular grid, the even grid of the volume is only a
 * reconstruction to draw: an edit of an image belongs in its frame, on the
 * plane of that image. This gives such a layer's frames as a layer of
 * images, which the frame routes pair and edit by reference. Undefined when
 * the layer has no volume, or the grid of its volume holds its frames.
 */
function getIrregularLabelmapFrames(
  layer: LabelmapLayer
): LabelmapLayer | undefined {
  const volume = layer?.volumeId && cache.getVolume(layer.volumeId);
  const sources = volume && irregularSources(volume);
  if (!sources) return;
  let entry = framesByLayer.get(layer);
  if (entry?.imageIds !== volume.imageIds || entry.sources !== sources) {
    entry = {
      imageIds: volume.imageIds,
      sources,
      frames: {
        labelmapId: layer.labelmapId,
        storageKind: 'stack',
        imageIds: volume.imageIds,
        referencedImageIds: sources,
        get labelToSegmentIndex() {
          return layer.labelToSegmentIndex;
        },
      },
    };
    framesByLayer.set(layer, entry);
  }
  return entry.frames;
}

function getReferencedImageIdForImageIndex(
  layer: LabelmapLayer,
  imageIndex: number
): string | undefined {
  const imageIds = layer.imageIds ?? [];
  const referencedImageIds = layer.referencedImageIds;
  if (!referencedImageIds?.length) {
    const imageId = imageIds[imageIndex];
    return imageId && (cache.getImage(imageId)?.referencedImageId ?? imageId);
  }

  if (
    imageIds.length > referencedImageIds.length &&
    imageIds.length % referencedImageIds.length === 0
  ) {
    return referencedImageIds[imageIndex % referencedImageIds.length];
  }

  return referencedImageIds[imageIndex];
}

function forEachLabelmapImageReference(
  layer: LabelmapLayer,
  callback: (
    referencedImageId: string,
    labelmapImageId: string,
    imageIndex: number
  ) => void
): void {
  layer.imageIds?.forEach((labelmapImageId, imageIndex) => {
    const referencedImageId = getReferencedImageIdForImageIndex(
      layer,
      imageIndex
    );

    if (!referencedImageId || !labelmapImageId) {
      return;
    }

    callback(referencedImageId, labelmapImageId, imageIndex);
  });
}

function getLabelmapImageIdsForReferencedImageId(
  layer: LabelmapLayer,
  referencedImageId: string
): string[] {
  const imageIds: string[] = [];

  forEachLabelmapImageReference(layer, (candidateReference, imageId) => {
    if (candidateReference === referencedImageId) {
      imageIds.push(imageId);
    }
  });

  return imageIds;
}

/** A merged display of multiple masks in one layer has no unique write
 * target. A separate layer per segment remains independently editable. */
export function hasAmbiguousLabelmapFrame(
  layer: LabelmapLayer,
  viewport: Types.IViewport
) {
  if (!(layer.imageIds?.length > 1)) return false;
  const refs = layer.referencedImageIds;
  if (
    refs?.length &&
    layer.imageIds.length > refs.length &&
    layer.imageIds.length % refs.length === 0
  )
    return true;
  if (!hasMultipleLabelmapImagesPerReferencedImageId(layer)) return false;
  const id = (viewport as PlanarViewport).getCurrentImageId?.();
  return !id || getLabelmapImageIdsForReferencedImageId(layer, id).length !== 1;
}

function hasMultipleLabelmapImagesPerReferencedImageId(
  layer: LabelmapLayer
): boolean {
  const seen = new Set<string>();
  for (let i = 0; i < (layer.imageIds?.length ?? 0); i++) {
    const id = getReferencedImageIdForImageIndex(layer, i);
    if (!id) continue;
    if (seen.has(id)) return true;
    seen.add(id);
  }
  return false;
}

export {
  forEachLabelmapImageReference,
  getIrregularLabelmapFrames,
  getLabelmapImageIdsForReferencedImageId,
  getReferencedImageIdForImageIndex,
  hasMultipleLabelmapImagesPerReferencedImageId,
};
