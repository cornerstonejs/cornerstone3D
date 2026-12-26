import {
  cache,
  displaySetRegistry,
  Enums,
  utilities,
  type Types,
} from '@cornerstonejs/core';
import type { LabelmapLayer } from '../../../types/LabelmapTypes';
import {
  drawsFromVolume,
  drawsVolume,
  getViewportDrawing,
} from '../../../internal/viewportDrawing';
import {
  labelmapReferenceGroups,
  numbersOf,
  seriesFor,
} from './labelmapFrames';

export type Pane = Types.IViewport & {
  getCurrentImageId?(): string | undefined;
  getImageIds?(): string[];
  getVolumeIds?(): string[];
  getSourceDisplaySetId?(): string | undefined;
};

/** How a pane draws a series that is not its source from images. */
export type ShownSeries = {
  /** The volume that the pane draws it from. */
  volume?: Types.IImageVolume;
  /** The images that the pane draws it from, as a layer over another series. */
  imageIds?: string[];
};

const { imageIdToURI } = utilities;

/** The images of a list, by their URI. */
const urisOf = new WeakMap<string[], { length: number; uris: Set<string> }>();

/** Whether a list, such as that of a display set, has one of some images. */
export function listsImage(
  list: string[] | undefined,
  imageIds: readonly string[]
): boolean {
  if (!list?.length) return false;

  let known = urisOf.get(list);

  if (known?.length !== list.length) {
    known = { length: list.length, uris: new Set(list.map(imageIdToURI)) };
    urisOf.set(list, known);
  }

  return imageIds.some((id) => known.uris.has(imageIdToURI(id)));
}

const holdsImage = (
  volume: Types.IImageVolume | undefined,
  imageIds: readonly string[]
) =>
  imageIds.some((id) => volume?.getImageURIIndex?.(imageIdToURI(id)) != null);

/** The image on display of a pane that draws the images of a series. */
export function getShownImageOf(
  viewport: Types.IViewport | undefined,
  imageIds: readonly string[]
): string | undefined {
  const pane = viewport as Pane | undefined;
  const current = drawsFromVolume(pane)
    ? undefined
    : pane?.getCurrentImageId?.();

  return current && listsImage(pane.getImageIds?.() ?? [current], imageIds)
    ? current
    : undefined;
}

/**
 * How a pane draws the series of some images: from a volume, or from its images
 * as a layer. Undefined when the pane does not show that series, or draws it
 * from its images as the source (`getShownImageOf`).
 *
 * @param imageIds - Images of the series, at least one of each time point that
 * the pane can show
 */
export function getShownSeries(
  viewport: Types.IViewport | undefined,
  imageIds: readonly string[]
): ShownSeries | undefined {
  const pane = viewport as Pane | undefined;

  for (const volumeId of pane?.getVolumeIds?.() ?? []) {
    const volume = cache.getVolume(volumeId);

    if (holdsImage(volume, imageIds) && drawsVolume(pane, volumeId))
      return { volume };
  }

  const source = pane?.getSourceDisplaySetId?.();

  if (!source) return;

  for (const { displaySetId } of pane.getDisplaySets({
    includeSegmentations: false,
  })) {
    const list = displaySetRegistry?.get?.(displaySetId)?.imageIds;

    if (
      displaySetId !== source &&
      listsImage(list, imageIds) &&
      getViewportDrawing(pane, displaySetId) === 'stack'
    )
      return { imageIds: list };
  }
}

type TimePoint = {
  /** From 1. Undefined when the images do not tell it. */
  number?: number;
  /** The images of the time point in the volume that shows it. They say it also
   * while the numbers of the series are not known. */
  imageIds?: readonly string[];
};

/**
 * The time point that a pane shows of a 4D series. This is the one rule for the
 * mask that a pane draws, for what a tool finds and changes in it, and for the
 * findings that a pane may show:
 *
 * 1. in a pane of the images, the time point of the image on display;
 * 2. the one that the pane draws a volume of the series at;
 * 3. of a layer that core draws from its images, the one that the view state
 *    names, and else the first;
 * 4. in a pane without the series, the one that the view state names, and else
 *    the one that a cached volume of the series was moved to.
 *
 * Without a pane it is that of the cached volume. Undefined for a series
 * without time points, and when nothing says which one.
 *
 * @param imageIds - Images of the series, one of each time point that matters
 * @param series - The images of the whole series, when they are known
 */
export function getShownTimePoint(
  viewport: Types.IViewport | undefined,
  imageIds: readonly string[],
  series?: string[]
): TimePoint | undefined {
  if (viewport?.type === Enums.ViewportType.VIDEO) return;

  const pane = viewport as Pane | undefined;
  const groupOf = (id: string | undefined, list = series) =>
    list && utilities.getImageDimensionGroup(list, id);
  const at = (number: number | undefined) => (number ? { number } : undefined);
  const atVolume = (volume: Types.IImageVolume): TimePoint => {
    if (!volume.isDynamicVolume?.())
      return {
        number: groupOf(volume.imageIds?.[0]),
        imageIds: volume.imageIds,
      };

    const number = utilities.getViewportDimensionGroup(viewport, volume);

    return {
      number,
      imageIds: (volume as Types.IDynamicImageVolume).getDimensionGroupImageIds(
        number
      ),
    };
  };
  const current = getShownImageOf(viewport, imageIds);

  if (current)
    return at(groupOf(current) ?? groupOf(current, pane.getImageIds?.()));

  const shown = getShownSeries(viewport, imageIds);

  if (shown?.volume) return atVolume(shown.volume);

  const named = (
    pane?.getViewState?.() as { dimensionGroupNumber?: number } | undefined
  )?.dimensionGroupNumber;

  if (shown) {
    const list = shown.imageIds;

    if (!groupOf(list[0], list)) return;

    return at(
      named && list.some((id) => groupOf(id, list) === named) ? named : 1
    );
  }

  const source = cache
    .getVolumes()
    .find(
      (volume) => volume?.isDynamicVolume?.() && holdsImage(volume, imageIds)
    );

  return source
    ? atVolume(source)
    : at(named ?? pane?.getViewReference?.()?.dimensionGroupNumber);
}

/** One image of each time point, with no hole. */
const firsts = new WeakMap<string[][], string[]>();

export function oneOfEach(groups: string[][]): string[] {
  let list = firsts.get(groups);

  if (!list) {
    list = groups.flatMap((group) => group.find(Boolean) ?? []);
    firsts.set(groups, list);
  }

  return list;
}

/** The number of the first image that has one. A mask can miss some slices. */
export function findNumber(
  imageIds: readonly string[] | undefined,
  numbers: ReadonlyMap<string, number>
): number | undefined {
  for (const id of imageIds ?? []) {
    const number = numbers.get(id);

    if (number !== undefined) return number;
  }
}

/**
 * The time point of a mask that belongs to what a pane shows, as a number of the
 * series. The mask can have no images there. Undefined for a mask that is not
 * 4D: it belongs to every time point.
 */
export function getShownGroup(
  layer: LabelmapLayer,
  viewport: Types.IViewport | undefined
): number | undefined {
  const groups = labelmapReferenceGroups(layer);

  if (!groups) return;

  const images = oneOfEach(groups);
  const numbers = numbersOf(groups);
  const current = getShownImageOf(viewport, images);
  const shown = getShownTimePoint(
    viewport,
    images,
    seriesFor(layer, images[0])
  );
  const volume = cache.getVolume(
    layer.volumeId ?? layer.geometryVolumeId ?? ''
  );

  return (
    numbers.get(current) ??
    findNumber(shown?.imageIds, numbers) ??
    shown?.number ??
    (volume as Types.IDynamicImageVolume)?.dimensionGroupNumber ??
    groups.findIndex(Boolean) + 1
  );
}
