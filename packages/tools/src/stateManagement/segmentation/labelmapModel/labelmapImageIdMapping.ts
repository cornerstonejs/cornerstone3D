import { cache, type Types, type PlanarViewport } from '@cornerstonejs/core';
import type { LabelmapLayer } from '../../../types/LabelmapTypes';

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
  getLabelmapImageIdsForReferencedImageId,
  getReferencedImageIdForImageIndex,
  hasMultipleLabelmapImagesPerReferencedImageId,
};
