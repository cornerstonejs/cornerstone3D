import {
  cache,
  displaySetRegistry,
  utilities,
  type Types,
} from '@cornerstonejs/core';

/** Where a contour was drawn: the metadata of its annotation. */
export type ContourPlace = Pick<
  Types.ViewReference,
  'referencedImageId' | 'volumeId' | 'dimensionGroupNumber'
> & { displaySetId?: string };

/** The registered display sets with the images that a contour was drawn on. */
function seriesOf({ displaySetId, referencedImageId }: ContourPlace) {
  const ids = displaySetId ? [displaySetId] : [];
  if (referencedImageId)
    ids.push(...(displaySetRegistry?.findIds?.(referencedImageId) ?? []));
  return ids;
}

/**
 * The phase (dimension group, from 1) of the 4D series that a contour was
 * drawn on. Undefined for a contour of a 3D series, which belongs to every
 * phase that it is shown with.
 */
export function contourPhase(place?: ContourPlace): number | undefined {
  if (!place) return;
  if (place.dimensionGroupNumber) return place.dimensionGroupNumber;
  if (!place.referencedImageId) return;
  for (const id of seriesOf(place)) {
    const phase = utilities.getImageDimensionGroup(
      displaySetRegistry.get(id)?.imageIds,
      place.referencedImageId
    );
    if (phase) return phase;
  }
}

/** False when the images of every series that these contours were drawn on are
 * known, and none has this phase. */
export function mayHavePhase(places: ContourPlace[], phase: number): boolean {
  const series = new Set(places.flatMap(seriesOf));
  for (const id of series) {
    const imageIds = displaySetRegistry.get(id)?.imageIds ?? [];
    const phases = new Set(
      imageIds.map((image) => utilities.getImageDimensionGroup(imageIds, image))
    );
    if (phases.has(phase) || phases.has(undefined) || !phases.size) return true;
  }
  return !series.size;
}

/** `contourPhase` for a pass over many contours, which share few images. */
export function contourPhaseReader() {
  const phases = new Map<string, number | undefined>();
  return (place?: ContourPlace) => {
    if (!place || place.dimensionGroupNumber) return contourPhase(place);
    const key = `${place.displaySetId ?? ''}|${place.referencedImageId ?? ''}`;
    if (!phases.has(key)) phases.set(key, contourPhase(place));
    return phases.get(key);
  };
}

/**
 * The phase that a viewport shows of the 4D series that a contour was drawn on.
 * The series can be any layer of a fusion. A viewport that shows only other
 * series has the phase of the shared playback, as for a 4D labelmap.
 */
export function shownPhase(
  viewport: Types.IViewport,
  place: ContourPlace
): number | undefined {
  const ids = new Set(seriesOf(place));
  const mounted = viewport
    .getDisplaySets?.({ includeSegmentations: false })
    ?.find(({ displaySetId }) => ids.has(displaySetId));
  const volumeIds = [
    (mounted?.options as { volumeId?: string })?.volumeId,
    place.volumeId,
    ...[...ids].map((id) => displaySetRegistry.get(id)?.volumeId),
  ];
  for (const volumeId of volumeIds) {
    const volume = volumeId && cache.getVolume(volumeId);
    if (volume?.isDynamicVolume?.())
      return utilities.getViewportDimensionGroup(viewport, volume);
  }
  return utilities.getViewportDimensionGroup(viewport);
}
