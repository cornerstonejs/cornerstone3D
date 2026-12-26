import type { IDynamicImageVolume, IImageVolume, IViewport } from '../types';
import {
  getShownDimensionGroupNumber,
  getDimensionGroupVolume,
} from '../RenderingEngine/Viewports/volumeDimensionGroup';
import * as metaData from '../metaData';
import { MetadataModules } from '../enums';
import splitImageIdsBy4DTags from './splitImageIdsBy4DTags';
import imageIdToURI from './imageIdToURI';
import { readContentMode } from '../internal/viewportContentMode';

/**
 * The dimension groups of the images of one list. A loader that reads the
 * headers from the files, such as wadouri, knows them only as the files arrive.
 * Until then the list has no answer, and none is remembered.
 */
type DimensionGroupIndex = {
  /** The group (1-based) by image URI. Empty when the list has no groups. */
  groups: Map<string, number>;
  /** Whether every header was there when the list was split. */
  isKnown: boolean;
  /** How many images at the start of the list are described (`isDescribed`). */
  described: number;
  /** The first of the described images at each position. */
  firstAt: Map<string, string>;
};

const indices = new WeakMap<string[], DimensionGroupIndex>();

const hasInstance = (imageId: string) =>
  metaData.get(MetadataModules.INSTANCE, imageId) != null;

/**
 * Whether what is known of an image is all that the split needs: its position,
 * or, for one without such as an ultrasound, its instance. Two images at one
 * position can be two phases, which their instances tell. The split reads a phase
 * that is not there yet as 0, so one instance of the two is not enough. A provider
 * without instances has to tell the two apart itself.
 */
function isDescribed(imageId: string, firstAt: Map<string, string>): boolean {
  const position = metaData.get(
    MetadataModules.IMAGE_PLANE,
    imageId
  )?.imagePositionPatient;

  if (!position) {
    return hasInstance(imageId);
  }

  const place = String(position);
  const first = firstAt.get(place);

  if (!first) {
    firstAt.set(place, imageId);
    return true;
  }

  const known = [first, imageId].filter(hasInstance).length;

  return known
    ? known === 2
    : splitImageIdsBy4DTags([first, imageId]).splittingTag !== null;
}

function getIndex(imageIds: string[]): DimensionGroupIndex {
  let index = indices.get(imageIds);

  if (!index) {
    index = {
      groups: new Map(),
      isKnown: false,
      described: 0,
      firstAt: new Map(),
    };
    indices.set(imageIds, index);
  }
  if (index.isKnown) {
    return index;
  }

  // Each render asks, so go on from the first header that was missing. The split
  // compares all images, and so waits for the last one.
  while (
    index.described < imageIds.length &&
    isDescribed(imageIds[index.described], index.firstAt)
  ) {
    index.described++;
  }

  if (index.described === imageIds.length) {
    const { imageIdGroups } = splitImageIdsBy4DTags(imageIds);

    index.isKnown = true;
    index.firstAt.clear();

    if (imageIdGroups.length > 1) {
      imageIdGroups.forEach((group, i) => {
        for (const id of group) index.groups.set(imageIdToURI(id), i + 1);
      });
    }
  }

  return index;
}

/**
 * The dimension group (1-based) of an image of a list. A stack has a group only
 * when its images actually split into groups. Undefined as well while the
 * headers that tell are still on their way (`areDimensionGroupsKnown`): ask
 * again, and do not keep that answer.
 */
export function getImageDimensionGroup(
  imageIds: string[],
  imageId: string
): number | undefined {
  if (!imageId || !imageIds?.length) return;

  return getIndex(imageIds).groups.get(imageIdToURI(imageId));
}

/**
 * Whether it is known if, and how, the images of a list split into dimension
 * groups. False while the header of an image is missing, as before its file has
 * loaded: what was derived without groups is then not final.
 */
export function areDimensionGroupsKnown(imageIds: string[]): boolean {
  return !imageIds?.length || getIndex(imageIds).isKnown;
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
  const index = getIndex(source);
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
