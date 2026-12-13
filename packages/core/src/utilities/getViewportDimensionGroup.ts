import type { IDynamicImageVolume, IImageVolume, IViewport } from '../types';
import {
  getShownDimensionGroupNumber,
  getDimensionGroupVolume,
} from '../RenderingEngine/Viewports/volumeDimensionGroup';
import splitImageIdsBy4DTags from './splitImageIdsBy4DTags';
import imageIdToURI from './imageIdToURI';

const indices = new WeakMap<string[], Map<string, number>>();

/** A stack has a group only when its images actually split into groups. */
export function getImageDimensionGroup(
  imageIds: string[],
  imageId: string
): number | undefined {
  if (!imageId || !imageIds?.length) return;
  let index = indices.get(imageIds);
  if (!index) {
    index = new Map();
    const { imageIdGroups } = splitImageIdsBy4DTags(imageIds);
    if (imageIdGroups.length > 1) {
      imageIdGroups.forEach((group, i) => {
        for (const id of group) index.set(imageIdToURI(id), i + 1);
      });
    }
    indices.set(imageIds, index);
  }
  return index.size ? index.get(imageIdToURI(imageId)) : undefined;
}

/** The registry and the mounted stack keep distinct copies of one list of images. */
export function indexStackDimensionGroups(
  mounted: string[],
  registered: string[]
) {
  if (!mounted?.length) return;
  const ids = registered?.length === mounted.length ? registered : mounted;
  getImageDimensionGroup(ids, ids[0]);
  indices.set(mounted, indices.get(ids));
}

/**
 * The 1-based group shown by this pane. Pass a volume to ask about a
 * particular series of a fusion. A static series has no dimension group.
 * A video frame number is a position and does not select a group.
 */
export function getViewportDimensionGroup(
  viewport: IViewport,
  volume?: IImageVolume
): number | undefined {
  if (viewport?.type === 'video') return;
  if (!volume) return viewport?.getViewReference?.()?.dimensionGroupNumber;
  const state = viewport?.getViewState?.() as { dimensionGroupNumber?: number };
  if (viewport?.getCurrentMode?.() === 'stack') {
    const reference = viewport.getViewReference();
    if (
      reference?.dimensionGroupNumber &&
      volume.isDynamicVolume?.() &&
      (volume as IDynamicImageVolume).numDimensionGroups >=
        reference.dimensionGroupNumber
    ) {
      return reference.dimensionGroupNumber;
    }
  }
  return getShownDimensionGroupNumber(state, volume);
}

/** Read a stable group of the volume without changing the shared volume. */
export function getViewportVolume(
  viewport: IViewport,
  volume: IImageVolume
): IImageVolume {
  return getDimensionGroupVolume(volume, {
    dimensionGroupNumber: getViewportDimensionGroup(viewport, volume),
  });
}
