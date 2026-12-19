import {
  cache,
  displaySetRegistry,
  utilities,
  type PlanarViewport,
  type Types,
} from '@cornerstonejs/core';
import {
  type Types as ToolTypes,
  utilities as toolUtils,
} from '@cornerstonejs/tools';
import type { PolySegConversionOptions } from '../types';

type Reference = NonNullable<PolySegConversionOptions['reference']>;

/** Choose geometry once, before dispatch. Reorienting the view does not change the mask grid. */
export function referenceGrid(
  segmentation: ToolTypes.Segmentation,
  { reference, viewport }: PolySegConversionOptions
): Reference {
  if (reference) {
    if (!!reference.volumeId === !!reference.imageIds?.length) {
      throw new Error(
        'Provide one reference volume or a non-empty list of source images'
      );
    }
    return reference.volumeId
      ? { volumeId: reference.volumeId }
      : { imageIds: [...reference.imageIds] };
  }

  const source = segmentation.source;
  const view = viewport?.getViewReference?.();
  // The registry key is the identity. An application may keep the descriptor
  // itself free of Cornerstone IDs. Prefer an exact image over a stale ID.
  const image = source?.referencedImageId;
  const uri = image && utilities.imageIdToURI(image);
  const matchesImage = (id: string) => utilities.imageIdToURI(id) === uri;
  const candidates = image
    ? displaySetRegistry.findIds(image).filter((id) => {
        const set = displaySetRegistry.get(id);
        return (
          (set?.reference as { kind?: string })?.kind !== 'segmentation' &&
          (set?.imageIds?.some(matchesImage) ||
            (set?.imageId && matchesImage(set.imageId)))
        );
      })
    : [];
  const key = candidates.includes(source?.displaySetId)
    ? source.displaySetId
    : (candidates[0] ?? source?.displaySetId);
  const displaySet = key && displaySetRegistry.get(key);
  const primary = key
    ? key === view?.displaySetId
    : !image ||
      (view?.referencedImageId && matchesImage(view.referencedImageId)) ||
      (viewport && utilities.getViewportImageIds(viewport)?.some(matchesImage));
  const volumeId =
    source?.volumeId ??
    displaySet?.volumeId ??
    (primary
      ? (view?.volumeId ?? (viewport as PlanarViewport)?.getVolumeId?.())
      : undefined);
  if (volumeId) return { volumeId };

  let imageIds =
    displaySet?.imageIds ??
    (displaySet?.imageId ? [displaySet.imageId] : undefined) ??
    (primary && viewport ? utilities.getViewportImageIds(viewport) : undefined);
  if (!imageIds?.length) {
    throw new Error(
      'A labelmap needs a source grid. Provide a reference or a viewport with source data.'
    );
  }
  const group = source?.dimensionGroupNumber ?? view?.dimensionGroupNumber;
  if (group !== undefined && imageIds.length > 1) {
    const { imageIdGroups } = utilities.splitImageIdsBy4DTags(imageIds);
    if (imageIdGroups.length > 1) {
      imageIds = imageIdGroups[group - 1];
      if (!imageIds?.length)
        throw new RangeError('Unknown source dimension group');
    }
  }
  // A regular acquisition can contain contours drawn in another plane.
  // Irregular images keep their individual transforms and referenced IDs.
  if (imageIds.length > 1 && utilities.isRegularVolumeGrid(imageIds)) {
    const volume = toolUtils.segmentation.getOrCreateImageVolume(imageIds);
    if (volume) return { volumeId: volume.volumeId };
  }
  return { imageIds: [...imageIds] };
}

export type Grid = Pick<
  Types.IImageVolume,
  'dimensions' | 'direction' | 'origin' | 'spacing'
>;
export type FrameGrid = Grid & { scalarData?: Uint8Array | Uint16Array };
export type Destination = Grid | { segmentationsInfo: Map<string, FrameGrid> };

export function frameGrids(imageIds: string[]) {
  const frames = new Map<string, FrameGrid>();
  const originals: Types.IImage[] = [];
  for (const id of imageIds) {
    const image = cache.getImage(id);
    if (!image)
      throw new Error(
        'Load the reference image before converting a mask: ' + id
      );
    originals.push(image);
    const { dimensions, direction, origin, spacing } =
      utilities.getImageDataMetadata(image);
    frames.set(id, {
      dimensions,
      direction,
      origin,
      spacing: [spacing[0], spacing[1], 1],
    });
  }
  return {
    frames,
    current: () =>
      imageIds.every((id, i) => cache.getImage(id) === originals[i]),
  };
}
