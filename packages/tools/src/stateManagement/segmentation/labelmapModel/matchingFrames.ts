import { cache } from '@cornerstonejs/core';
import type { Types, PlanarViewport } from '@cornerstonejs/core';
import type { LabelmapLayer } from '../../../types/LabelmapTypes';
import {
  getIrregularLabelmapFrames,
  getLabelmapImageIdsForReferencedImageId,
  getReferencedImageIdForImageIndex,
} from './labelmapImageIdMapping';

function getViewportImageIds(viewport?: Types.IViewport): string[] {
  const stackViewport = viewport as PlanarViewport;

  return typeof stackViewport?.getImageIds === 'function'
    ? stackViewport.getImageIds()
    : [];
}

function getCurrentViewportImageId(viewport?: Types.IViewport): string {
  const stackViewport = viewport as PlanarViewport;

  return typeof stackViewport?.getCurrentImageId === 'function'
    ? stackViewport.getCurrentImageId()
    : undefined;
}

type FrameOptions = {
  viewport?: Types.IViewport;
  imageId?: string;
  /** The layer that `imageId` belongs to, when it is a mask image. */
  sourceLayer?: LabelmapLayer;
};

/** The images of a layer that show the same source image. A sparse layer can
 * have none, and several can share one. */
function matchingFrames(
  maskLayer: LabelmapLayer,
  options: FrameOptions
): string[] {
  const layer = getIrregularLabelmapFrames(maskLayer) ?? maskLayer;
  const current =
    options.imageId ?? getCurrentViewportImageId(options.viewport);
  const images = layer.imageIds;
  if (!current || !images?.length) return [];
  if (images.includes(current)) return [current];

  const source =
    options.sourceLayer &&
    (getIrregularLabelmapFrames(options.sourceLayer) ?? options.sourceLayer);
  const index = source?.imageIds?.indexOf(current) ?? -1;
  const reference =
    index < 0 ? current : getReferencedImageIdForImageIndex(source, index);
  if (!reference) return [];
  const matches = getLabelmapImageIdsForReferencedImageId(layer, reference);
  if (matches.length || layer.referencedImageIds?.length) return matches;

  // Unreferenced, one-to-one frame lists predate explicit references.
  // Never apply this positional convention to a sparse or referenced mask.
  const paired =
    index >= 0 ? source.imageIds : getViewportImageIds(options.viewport);
  if (paired.length !== images.length) return [];
  const peer = images[paired.indexOf(current)];
  return peer && !cache.getImage(peer)?.referencedImageId ? [peer] : [];
}

function getLabelmapLayerImageId(
  layer: LabelmapLayer,
  options: FrameOptions = {}
): string | undefined {
  const matches = matchingFrames(layer, options);
  return matches.length === 1 ? matches[0] : undefined;
}

export { getLabelmapLayerImageId, matchingFrames };
