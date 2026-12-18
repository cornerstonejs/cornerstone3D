import type { IDynamicImageVolume, IImageVolume, IViewport } from '../types';
import {
  getShownDimensionGroupNumber,
  getDimensionGroupVolume,
} from '../RenderingEngine/Viewports/volumeDimensionGroup';
import splitImageIdsBy4DTags from './splitImageIdsBy4DTags';
import imageIdToURI from './imageIdToURI';
import { readContentMode } from '../internal/viewportContentMode';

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

/** The registry, the mount snapshot and the loaded frames can own different
 * copies of the same list. Share the phase index only across matching lists.
 * Registrations can be replaced while the provider is loading. */
export function indexStackDimensionGroups(
  mounted: string[],
  snapshot: string[],
  registered?: string[]
) {
  if (!mounted?.length) return;
  const matches = (ids?: string[]) =>
    ids === mounted ||
    (ids?.length === mounted.length && ids.every((id, i) => id === mounted[i]));
  const source = matches(registered) ? registered : mounted;
  getImageDimensionGroup(source, source[0]);
  const index = indices.get(source);
  indices.set(mounted, index);
  if (matches(snapshot)) indices.set(snapshot, index);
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
  if (!volume.isDynamicVolume?.()) return;
  const state = viewport?.getViewState?.() as { dimensionGroupNumber?: number };
  if (readContentMode(viewport) === 'stack') {
    const reference = viewport.getViewReference();
    if (
      reference?.dimensionGroupNumber &&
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
