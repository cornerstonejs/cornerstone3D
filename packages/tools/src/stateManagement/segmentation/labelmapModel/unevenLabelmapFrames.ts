import { cache, metaData, utilities, type Types } from '@cornerstonejs/core';
import {
  getPlaneOfImage,
  ImagesByPlace,
  type ViewedPlane,
} from '@cornerstonejs/core/utilities/imagesByPlace';
import { layIntoPlane } from '@cornerstonejs/core/utilities/layIntoPlane';
import type { LabelmapLayer } from '../../../types/LabelmapTypes';
import { getDrawnVolumeIds } from '../../../internal/viewportDrawing';
import { positionOf, seriesFor, splitLabelmapFrames } from './labelmapFrames';
import { getIrregularLabelmapFrames } from './labelmapImageIdMapping';
import { hasUnevenPhases } from './labelmapPhaseGrid';
import { oneImagePerSource } from './mergedLabelmap';

/** The mask images of one series with missing or uneven slices. */
export type UnevenLabelmapFrames = {
  imageIds: string[];
  /** The source image of each mask image. */
  sources: string[];
  /** Which of them lies on a plane, as core places the images of a layer. */
  places: ImagesByPlace;
  /** Whether several of them lie at one place, as those of a 4D series. */
  sharesPlaces: boolean;
  /** Whether a volume is made of their sources, by its list of images. */
  reconstructions: WeakMap<string[], boolean>;
};

/** The frames of a list of mask images, or null when nothing says that their
 * sources are one series with missing or uneven slices. */
const framesByImageIds = new WeakMap<
  string[],
  { length: number; frames: UnevenLabelmapFrames | null }
>();

/** Where the images of a series lie. */
const placesBySeries = new WeakMap<
  string[],
  { length: number; places: ImagesByPlace }
>();

/** The layer with one mask image for each source image. */
const oneFramePerSource = (layer: LabelmapLayer) =>
  layer.volumeId ? getIrregularLabelmapFrames(layer) : oneImagePerSource(layer);

/**
 * The frames of a labelmap that a viewport has to show one by one, each where
 * its source image was acquired: those of a series with missing or uneven
 * slices, of which no evenly spaced volume holds the images in their place.
 * Undefined for any other labelmap, and in a viewport that draws the
 * reconstruction of that series, which keeps its mask.
 *
 * The phases of a 4D series lie at the same places, so the images of all of them
 * are no even grid. Its mask is uneven when the slices of a phase are.
 */
export function getUnevenFramesForViewport(
  layer: LabelmapLayer,
  viewport: Types.IViewport
): UnevenLabelmapFrames | undefined {
  const single = oneFramePerSource(layer);
  const frames = getUnevenFrames(single);

  if (!frames || (splitLabelmapFrames(single) && !hasUnevenPhases(single))) {
    return;
  }

  const drawsReconstruction = getDrawnVolumeIds(viewport).some((volumeId) =>
    isReconstructionOf(frames, cache.getVolume(volumeId))
  );

  return drawsReconstruction ? undefined : frames;
}

/** Whether a volume is made of the source images of some frames, and of no
 * others. */
function isReconstructionOf(
  { reconstructions, sources }: UnevenLabelmapFrames,
  volume: Types.IImageVolume | undefined
): boolean {
  const imageIds = volume?.isDynamicVolume?.() ? undefined : volume?.imageIds;

  if (imageIds?.length !== sources.length) {
    return false;
  }

  let answer = reconstructions.get(imageIds);

  if (answer === undefined) {
    const held = new Set(imageIds);

    answer = sources.every((source) => held.has(source));
    reconstructions.set(imageIds, answer);
  }

  return answer;
}

/**
 * The index of the frame that a viewport shows on a plane, by the rule by which
 * core draws such a series as a layer (`ImagesByPlace`): undefined where it
 * shows none, and -1 when the places are not known.
 *
 * Of the frames of a 4D series it is the one of the image on display, so it
 * belongs to the phase that the viewport shows, and none when the mask has no
 * image there. A mask with one image for each place belongs to every phase.
 */
export function getFrameIndexAtPlane(
  layer: LabelmapLayer,
  { places, sharesPlaces, sources }: UnevenLabelmapFrames,
  viewport: Types.IViewport,
  plane: ViewedPlane
): number | undefined {
  const isPhased =
    sharesPlaces || !!splitLabelmapFrames(oneFramePerSource(layer));
  let shown = getImageInDrawnVolume(sources, viewport, plane);

  if (!shown && !isPhased) {
    return places.getImageIdIndex(plane, undefined, -1);
  }

  shown ??= getImageOfLayer(
    seriesFor(layer, sources[0]) ?? sources,
    viewport,
    plane
  );

  const index = sources.indexOf(shown);

  if (index !== -1 || isPhased) {
    return index === -1 ? undefined : index;
  }

  return places.getImageIdIndex(
    { ...plane, focalPoint: getPlaneOfImage(shown)?.focalPoint },
    undefined,
    -1
  );
}

/**
 * Where the pixels of a frame show on the plane of a view. The frame may be
 * turned a little against it, and lies up to half a slice beside it.
 */
export function layFrameOnPlane(
  source: string,
  { focalPoint, viewPlaneNormal }: ViewedPlane
): Pick<Types.IImageVolume, 'origin' | 'direction' | 'spacing'> {
  const position: Types.Point3 = metaData.get(
    'imagePlaneModule',
    source
  ).imagePositionPatient;
  const depth = [0, 1, 2].reduce(
    (sum, axis) =>
      sum + (focalPoint[axis] - position[axis]) * viewPlaneNormal[axis],
    0
  );
  const { direction, spacing } = utilities.generateVolumePropsFromImageIds(
    [source],
    source
  );
  const laid = layIntoPlane(
    {
      xDirection: [direction[0], direction[1], direction[2]],
      yDirection: [direction[3], direction[4], direction[5]],
      spacing: [spacing[0], spacing[1]],
    },
    viewPlaneNormal
  );

  return {
    origin: position.map(
      (value, axis) => value + depth * viewPlaneNormal[axis]
    ) as Types.Point3,
    direction: [
      ...laid.xDirection,
      ...laid.yDirection,
      ...laid.zDirection,
    ] as unknown as Types.Mat3,
    spacing: [laid.spacing[0], laid.spacing[1], spacing[2]],
  };
}

/**
 * The image that a viewport shows on a plane when it draws a volume of the
 * series. The slices of that volume are evenly spaced, so they can lie beside
 * the places of the images.
 */
function getImageInDrawnVolume(
  [first]: string[],
  viewport: Types.IViewport,
  { focalPoint, viewPlaneNormal }: ViewedPlane
): string | undefined {
  const uri = utilities.imageIdToURI(first);

  for (const volumeId of getDrawnVolumeIds(viewport)) {
    const volume = cache.getVolume(volumeId);

    if (
      volume?.getImageURIIndex?.(uri) == null ||
      utilities.getExactSliceAxis(volume, viewPlaneNormal) !== 2
    ) {
      continue;
    }

    const imageIds = volume.isDynamicVolume?.()
      ? getImagesOfPhase(volume as Types.IDynamicImageVolume, viewport)
      : volume.imageIds;

    if (imageIds?.length === volume.dimensions[2]) {
      return imageIds[
        Math.round(
          utilities.transformWorldToIndexContinuous(
            volume.imageData,
            focalPoint
          )[2]
        )
      ];
    }
  }
}

/** The image of each slice of a 4D volume at the phase that a viewport shows. */
function getImagesOfPhase(
  volume: Types.IDynamicImageVolume,
  viewport: Types.IViewport
): (string | undefined)[] {
  const phase = utilities.getViewportDimensionGroup(viewport, volume);

  return (
    volume.getDimensionGroupSliceImageIds?.(phase) ??
    volume.getDimensionGroupImageIds(phase)
  );
}

/** The image of a series that core shows on a plane when it draws the series
 * from its images as a layer, at the phase that the view state names. */
function getImageOfLayer(
  series: string[],
  viewport: Types.IViewport,
  plane: ViewedPlane
): string | undefined {
  let known = placesBySeries.get(series);

  if (known?.length !== series.length) {
    known = { length: series.length, places: new ImagesByPlace(series) };
    placesBySeries.set(series, known);
  }

  return series[
    known.places.getImageIdIndex(plane, viewport.getViewState?.(), -1)
  ];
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
    const positions = sources.map(positionOf);
    const isPlaced = positions.every(Boolean);

    known = {
      length: imageIds.length,
      frames:
        !isPlaced ||
        new Set(sources).size !== sources.length ||
        // Images that state no series can still lie on an even grid.
        !utilities.isValidVolume(sources) ||
        utilities.isRegularVolumeGrid(sources)
          ? null
          : {
              imageIds,
              sources,
              places: new ImagesByPlace(sources),
              sharesPlaces:
                new Set(positions.map(String)).size < positions.length,
              reconstructions: new WeakMap(),
            },
    };

    if (isPlaced) {
      framesByImageIds.set(imageIds, known);
    }
  }

  return known.frames ?? undefined;
}
