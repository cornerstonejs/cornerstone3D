import {
  cache,
  Enums,
  metaData,
  utilities,
  type Types,
} from '@cornerstonejs/core';
import {
  getPlaneOfImage,
  ImagesByPlace,
  type ViewedPlane,
} from '@cornerstonejs/core/utilities/imagesByPlace';
import { vec3 } from 'gl-matrix';
import type { LabelmapLayer } from '../../../types/LabelmapTypes';
import type { Segmentation } from '../../../types/SegmentationStateTypes';
import { drawsFromVolume } from '../../../internal/viewportDrawing';
import { sourceSlabThickness } from '../helpers/sourceSlabThickness';
import { getDynamicLabelmapDimensionGroup } from './dynamicLabelmapVolume';
import {
  labelmapReferenceGroups,
  seriesFor,
  splitLabelmapFrames,
} from './labelmapFrames';
import { getIrregularLabelmapFrames } from './labelmapImageIdMapping';
import {
  getLabelmaps,
  getOrCreateDynamicLabelmapVolume,
  getOrCreateLabelmapVolume,
} from './labelmapLayerStore';
import { groupsOf } from './labelmapPhaseGrid';
import { mergedSources, oneImagePerSource } from './mergedLabelmap';
import {
  ACROSS,
  getSliceAtPlane,
  gridOfSeries,
  gridOfVolume,
  isRunOfSlices,
  normalOf,
  SAME_SLICE,
  type SliceGrid,
} from './seriesGrid';
import {
  getShownGroup,
  getShownImageOf,
  getShownSeries,
  getShownTimePoint,
  oneOfEach,
  type Pane,
} from './shownTimePoint';
import {
  getLabelmapPairs,
  cutsLabelmapOfOtherImages,
} from './stackLabelmapImageReferences';

/**
 * What a pane shows of one layer of a mask on its plane.
 */
export type ShownLabelmap = {
  /** The mask images of the one source image that the plane shows: several when
   * the layer has several for it. Missing for a plane across the images. */
  imageIds?: readonly string[];
  /** The image that draws them: the mask image itself, or a merged one. */
  drawnImageId?: string;
  /** The source image that they are made on. */
  source?: string;
  /** Where a volume of the series draws the first pixel of that image, when the
   * pane shows such a volume. It can be another place than that of the image. */
  position?: Types.Point3;
  /** The volume of the mask, when each of its slices is a slice of the series.
   * Its cut at the plane is the same as `imageIds`, and a tool can change the
   * slices beside the plane in it. Missing for a mask whose images are placed
   * one by one: of a series with missing or uneven slices, or of a part of the
   * slices with others in between. */
  volume?: Types.IImageVolume;
};

/** The mask images of a layer, one for each source image. */
type Frames = {
  layer: LabelmapLayer;
  sources: string[];
  /** The place in the lists, by the URI of the source image. */
  indexByUri: Map<string, number>;
  /** The place in the lists for an image of another time point, once asked. */
  indexByPlace: Map<string, number | undefined>;
  /** One source image of each time point (`getRepresentatives`). */
  representatives?: string[];
  /** How far a mask image may show when nothing names its series (`getReach`). */
  reach?: number;
};

const { imageIdToURI } = utilities;

const planeOf = (imageId: string) =>
  metaData.get(Enums.MetadataModules.IMAGE_PLANE, imageId);

/** What the frames of a layer were made of, to tell when they change. */
type Known = {
  imageIds: string[];
  /** An application can put another image into the list in place. */
  copy: string[];
  references?: string[];
  /** The headers that tell the time points can still arrive. */
  groups?: string[][];
  /** Undefined for a volume on a grid of its own. */
  frames: Frames | undefined;
  /** The images of the cache when a source had no place yet. */
  generation?: number;
};

const framesByLayer = new WeakMap<LabelmapLayer, Known>();

/**
 * The mask images of a layer with the source image of each. Undefined for a
 * volume that names no source, or that has a grid of its own: its slices are all
 * that is known of the mask.
 */
function getFrames(layer: LabelmapLayer): Frames | undefined {
  const volume = layer.volumeId && cache.getVolume(layer.volumeId);

  if (layer.volumeId && (!volume || volume.isDynamicVolume?.())) return;

  const single: LabelmapLayer | undefined = volume
    ? {
        ...layer,
        imageIds: volume.imageIds,
        referencedImageIds: volume.referencedImageIds,
      }
    : oneImagePerSource(layer);
  const { imageIds, referencedImageIds: references } = single ?? {};

  if (!imageIds?.length) return;

  const groups = volume ? undefined : labelmapReferenceGroups(layer);
  const known = framesByLayer.get(layer);

  if (
    known?.imageIds === imageIds &&
    known.references === references &&
    known.groups === groups &&
    (known.generation === undefined ||
      known.generation === cache.getImageGeneration()) &&
    known.copy.length === imageIds.length &&
    known.copy.every((id, index) => id === imageIds[index])
  )
    return known.frames;

  const sources = imageIds.map((id, index) => {
    const image = cache.getImage(id);
    // The layer can name an image that is not there. A mask image that names no
    // source lies on a plane of its own.
    const named = [
      references?.[index],
      image?.referencedImageId,
      image && !volume ? id : undefined,
    ].filter(Boolean);

    return named.find(placeOf) ?? named[0];
  });

  const list = { imageIds, copy: [...imageIds], references, groups };

  if (volume && !(sources.every(Boolean) && isMadeOn(volume, sources))) {
    const isKnown = sources.every((id) => id && placeOf(id));

    framesByLayer.set(layer, {
      ...list,
      frames: undefined,
      generation: isKnown ? undefined : cache.getImageGeneration(),
    });
    return;
  }
  if (!sources.every(Boolean)) return;

  const frames: Frames = {
    layer: single,
    sources,
    indexByUri: new Map(sources.map((id, index) => [imageIdToURI(id), index])),
    indexByPlace: new Map(),
    representatives: groups && oneOfEach(groups),
  };

  framesByLayer.set(layer, { ...list, frames });

  return frames;
}

const placeOf = (imageId: string): Types.Point3 | undefined =>
  planeOf(imageId)?.imagePositionPatient;

/** The images that stand for the series of a mask, one of each time point. A mask
 * can name an image that is not there, so it is one whose place is known. */
function getRepresentatives(frames: Frames): string[] {
  if (!frames.representatives) {
    const placed = frames.sources.find(placeOf);

    if (!placed) return [frames.sources[0]];

    frames.representatives = [placed];
  }

  return frames.representatives;
}

const placedFrames = new WeakSet<Frames>();

function areAllPlaced(frames: Frames): boolean {
  if (!placedFrames.has(frames) && frames.sources.every(placeOf))
    placedFrames.add(frames);

  return placedFrames.has(frames);
}

/** Whether the first and the last slice of a volume lie on their source images.
 * An application can give a mask any other grid. */
function isMadeOn(volume: Types.IImageVolume, sources: string[]): boolean {
  const last = volume.dimensions[2] - 1;

  return (
    sources.length === last + 1 &&
    sources.every(placeOf) &&
    [0, last].every((slice) => {
      const place = placeOf(sources[slice]);

      return (
        place &&
        vec3.distance(
          place,
          utilities.transformIndexToWorld(volume.imageData, [0, 0, slice])
        ) <
          volume.spacing[2] / 2
      );
    })
  );
}

/** The images of the whole series that a mask is made on, or undefined when
 * nothing names it: no display set, and no volume of the cache. */
function findSeries(
  layer: LabelmapLayer,
  frames: Frames
): string[] | undefined {
  const { sources } = frames;
  const [first] = getRepresentatives(frames);

  // A mask that names no other images is a series of its own.
  if (sources[0] === frames.layer.imageIds[0]) return sources;

  let series = seriesFor(layer, first);

  if (series?.length > sources.length) return series;

  const uri = imageIdToURI(first);

  for (const volume of cache.getVolumes())
    if (
      volume?.imageIds?.length >= sources.length &&
      volume.imageIds.length > (series?.length ?? 0) &&
      volume.getImageURIIndex?.(uri) != null
    )
      series = volume.imageIds;

  return series;
}

const placedPart = new WeakMap<
  string[],
  { length: number; generation?: number; imageIds: string[] }
>();

/**
 * The images of a series whose place is known. A loader that reads the headers
 * from the files tells them only as the files arrive. A mask is made on images
 * that are there, so it can show before the last one is.
 */
function getPlacedImages(series: string[]): string[] {
  const generation = cache.getImageGeneration();
  let known = placedPart.get(series);

  if (
    known?.length !== series.length ||
    (known.generation !== undefined && known.generation !== generation)
  ) {
    const imageIds = series.filter(placeOf);
    const isComplete = imageIds.length === series.length;

    known = {
      length: series.length,
      generation: isComplete ? undefined : generation,
      imageIds: isComplete ? series : imageIds,
    };
    placedPart.set(series, known);
  }

  return known.imageIds;
}

const placesBySeries = new WeakMap<
  string[],
  { length: number; places: ImagesByPlace }
>();

/** Where the images of a series lie, as core places those of a layer. */
function getPlaces(series: string[]): ImagesByPlace {
  let known = placesBySeries.get(series);

  if (known?.length !== series.length) {
    known = { length: series.length, places: new ImagesByPlace(series) };
    placesBySeries.set(series, known);
  }

  return known.places;
}

/** The volume of a mask by its grid: null when it has none for that grid. */
const runs = new WeakMap<
  SliceGrid,
  WeakMap<Frames | LabelmapLayer, Types.IImageVolume | null>
>();

/**
 * The volume of a mask, when its slices are slices of the grid of the series, one
 * after the other. Any other volume of mask images reaches with them into slices
 * that have none, or puts them beside their place.
 */
function getVolumeOnGrid(
  segmentation: Segmentation,
  layer: LabelmapLayer,
  viewport: Types.IViewport,
  frames: Frames | undefined,
  grid: SliceGrid | null | undefined
): Types.IImageVolume | undefined {
  // The volume would show an image whose source is not there, at a place that
  // nothing tells.
  if (!grid || (frames && !areAllPlaced(frames))) return;

  let known = runs.get(grid);

  if (!known) runs.set(grid, (known = new WeakMap()));

  const answer = frames && known.get(frames);

  if (
    answer === null ||
    (!answer && !canMakeVolume(frames?.layer ?? layer, viewport, grid))
  ) {
    if (frames) known.set(frames, null);
    return;
  }

  const volume = layer.volumeId
    ? getOrCreateLabelmapVolume(layer)
    : (getOrCreateDynamicLabelmapVolume(segmentation, layer) ??
      getOrCreateLabelmapVolume(layer, viewport));

  if (volume && volume === answer) return volume;

  const isRun =
    !!volume &&
    isRunOfSlices(volume, grid) &&
    (!frames || startsOnItsSlice(volume, grid, frames));

  if (frames) known.set(frames, isRun ? volume : null);
  if (isRun) return volume;
}

/** Whether the images of a layer make a volume, alone or on the grid of the
 * volume that the pane draws. */
function canMakeVolume(
  layer: LabelmapLayer,
  viewport: Types.IViewport,
  grid: SliceGrid
): boolean {
  if (layer.volumeId) return true;

  const split = splitLabelmapFrames(layer);

  if (split) return !!groupsOf(split);

  return (
    layer.imageIds?.length === 1 ||
    utilities.isRegularVolumeGrid(layer.imageIds ?? []) ||
    (layer.imageIds?.length === grid.dimensions[2] && drawsFromVolume(viewport))
  );
}

/** Steps that differ a little can add up to a whole slice. */
function startsOnItsSlice(
  volume: Types.IImageVolume,
  grid: SliceGrid,
  { layer, sources }: Frames
): boolean {
  const slices = imagesOfVolume(volume, 'any');
  const slice = slices.findIndex(Boolean);
  const source = sources[layer.imageIds.indexOf(slices[slice])];
  const own = source && grid.sliceOf(imageIdToURI(source));

  if (own === undefined) return true;

  const place = getSliceAtPlane(grid, {
    focalPoint: utilities.transformIndexToWorld(volume.imageData, [
      0,
      0,
      slice,
    ]),
    viewPlaneNormal: normalOf(grid),
  });

  return place === own;
}

/** The mask image of each slice at the time point on display, or at any. */
function imagesOfVolume(
  volume: Types.IImageVolume,
  pane: Types.IViewport | 'any'
): readonly (string | undefined)[] {
  const { getDimensionGroupSliceImageIds, numDimensionGroups } =
    volume as Types.IDynamicImageVolume;

  if (!volume.isDynamicVolume?.() || !getDimensionGroupSliceImageIds)
    return volume.imageIds ?? [];
  if (pane !== 'any')
    return getDynamicLabelmapDimensionGroup(volume, pane)?.imageIds ?? [];
  for (let group = 1; group <= numDimensionGroups; group++) {
    const imageIds = getDimensionGroupSliceImageIds.call(volume, group);

    if (imageIds.some(Boolean)) return imageIds;
  }

  return [];
}

/** Whether a plane goes through a volume. */
function crosses(
  { imageData, dimensions }: Types.IImageVolume,
  { focalPoint, viewPlaneNormal }: ViewedPlane
): boolean {
  const sides = [0, 1, 2, 3, 4, 5, 6, 7].map((corner) => {
    const point = utilities.transformIndexToWorld(
      imageData,
      dimensions.map((size, axis) =>
        corner & (1 << axis) ? size - 0.5 : -0.5
      ) as Types.Point3
    );

    return vec3.dot(vec3.sub([0, 0, 0], point, focalPoint), viewPlaneNormal);
  });

  return Math.min(...sides) <= 0 && Math.max(...sides) >= 0;
}

/**
 * The mask image that belongs to a source image. A mask with one image for each
 * place belongs to every time point, so an image of another one has the mask of
 * its place.
 */
function getImageOf(
  layer: LabelmapLayer,
  frames: Frames,
  series: string[],
  source: string
): number | undefined {
  const uri = imageIdToURI(source);
  const own = frames.indexByUri.get(uri);

  if (own !== undefined || splitLabelmapFrames(layer)) return own;

  if (!frames.indexByPlace.has(uri))
    frames.indexByPlace.set(uri, findByPlace(frames, series, source));

  return frames.indexByPlace.get(uri);
}

/** How far the middle of an image lies from a plane, in mm. */
function distanceTo(
  imageId: string,
  { focalPoint, viewPlaneNormal }: ViewedPlane
): number {
  const place = getPlaneOfImage(imageId)?.focalPoint;

  return place
    ? Math.abs(
        vec3.dot(vec3.sub([0, 0, 0], place, focalPoint), viewPlaneNormal)
      )
    : Infinity;
}

function findByPlace(
  { sources }: Frames,
  series: string[],
  source: string
): number | undefined {
  const plane = getPlaneOfImage(source);

  if (!plane) return;

  const distances = sources.map((id) => distanceTo(id, plane));
  const nearest = Math.min(...distances);
  const index = distances.indexOf(nearest);

  if (nearest <= SAME_SLICE) return index;

  // The time points can lie a little beside each other. It is the same slice
  // when it is clear which one of them it is.
  const group = utilities.getImageDimensionGroup(series, source);
  const step = Math.min(
    ...series
      .filter(
        (id) =>
          id !== source &&
          utilities.getImageDimensionGroup(series, id) === group
      )
      .map((id) => distanceTo(id, plane))
      .filter((distance) => distance > SAME_SLICE)
  );

  return Number.isFinite(step) && nearest < step / 4 ? index : undefined;
}

/** Whether a pane shows the mask images of a segmentation beside the images that
 * they are made on, and not cut at a plane. */
function pairsImages(
  viewport: Types.IViewport,
  segmentation: Segmentation,
  layer: LabelmapLayer
): boolean {
  if (viewport.type === Enums.ViewportType.VIDEO) return true;

  const hasImages =
    !!layer.imageIds?.length || !!getIrregularLabelmapFrames(layer);

  return (
    hasImages &&
    !drawsFromVolume(viewport) &&
    !cutsLabelmapOfOtherImages(viewport, segmentation)
  );
}

/** The plane that a pane shows, once it has a view. */
export function getPlaneOfPane(
  viewport: Types.IViewport
): ViewedPlane | undefined {
  // A 3D pane looks at everything, and not at a plane.
  const camera =
    viewport.type === Enums.ViewportType.VOLUME_3D
      ? undefined
      : (viewport.getResolvedView?.()?.toICamera?.() as
          | Partial<Types.ICamera>
          | undefined);

  return camera?.focalPoint && camera.viewPlaneNormal
    ? { focalPoint: camera.focalPoint, viewPlaneNormal: camera.viewPlaneNormal }
    : undefined;
}

/**
 * The one answer to which mask image a pane shows. The picture, the pointer, the
 * tools and the cursor ask it, so what is drawn, what is found and what an edit
 * changes are the same mask image. Undefined where the pane shows none: then
 * nothing is drawn or found there, and an edit is refused.
 *
 * It finds the image of the series that the pane shows on its plane, at the time
 * point on display (`getShownTimePoint`), by the rule by which core draws that
 * series:
 *
 * - a pane of the images: the image on display;
 * - a volume of the series, alone or as a layer: the slice of that volume;
 * - a layer that core draws from its images: the image that lies there
 *   (`ImagesByPlace`);
 * - a pane without the series: as the layer of that series would show.
 *
 * The mask is the one that is made on that image, and never that of a slice next
 * to it. A mask with one image for each place belongs to every time point.
 *
 * A plane across the images goes through the volume of the mask, when it has one
 * with the slices of the series. Without a pane the answer is that volume.
 *
 * @param plane - The plane of the pane. Read from the pane when missing.
 */
export function getShownLabelmap(
  segmentation: Segmentation,
  layer: LabelmapLayer | undefined,
  viewport: Types.IViewport | undefined,
  plane?: ViewedPlane
): ShownLabelmap | undefined {
  if (!layer) return;
  if (!viewport) {
    const volume = getIrregularLabelmapFrames(layer)
      ? undefined
      : (getOrCreateDynamicLabelmapVolume(segmentation, layer) ??
        getOrCreateLabelmapVolume(layer));

    return volume && { volume };
  }

  const frame = viewport.getFrameOfReferenceUID?.();
  const isElsewhere = (uid: string | undefined) =>
    !!frame && !!uid && uid !== frame;

  if (isElsewhere(segmentation.source?.FrameOfReferenceUID)) return;

  if (pairsImages(viewport, segmentation, layer))
    return getPairedLabelmap(segmentation, layer, viewport);

  const shown = getCutLabelmap(
    segmentation,
    layer,
    viewport,
    plane ?? getPlaneOfPane(viewport)
  );
  const { volume, source } = shown ?? {};

  if (
    isElsewhere(volume?.metadata?.FrameOfReferenceUID) ||
    isElsewhere(source && planeOf(source)?.frameOfReferenceUID) ||
    // A slab is projected from a volume, so a pane draws no mask without one.
    (!volume &&
      drawsFromVolume(viewport) &&
      sourceSlabThickness(viewport, segmentation) > 0)
  )
    return;

  return shown;
}

const getPairedImages = (
  segmentation: Segmentation,
  layer: LabelmapLayer,
  viewport: Types.IViewport
) =>
  getLabelmapPairs(viewport, segmentation).getImagesOfLayer(
    layer,
    (viewport as Pane).getCurrentImageId?.(),
    viewport
  );

/** The mask images of the image on display. */
function getPairedLabelmap(
  segmentation: Segmentation,
  layer: LabelmapLayer,
  viewport: Types.IViewport
): ShownLabelmap | undefined {
  const pane = viewport as Pane;
  const current = pane.getCurrentImageId?.();
  const imageIds = getPairedImages(segmentation, layer, viewport);

  if (!imageIds.length) return;

  const frames = getFrames(layer);
  const merged =
    imageIds.length > 1
      ? frames?.layer.imageIds[frames.indexByUri.get(imageIdToURI(current))]
      : undefined;
  const shown: ShownLabelmap = {
    imageIds,
    drawnImageId: merged ?? imageIds[0],
    source: current,
  };
  const plane = getPlaneOfImage(current);

  if (viewport.type === Enums.ViewportType.VIDEO || !plane) return shown;

  const list = pane.getImageIds?.();
  const volume = getVolumeOnGrid(
    segmentation,
    layer,
    viewport,
    frames,
    gridOfSeries(
      getPlacedImages(
        list?.length
          ? list
          : frames
            ? (findSeries(layer, frames) ?? frames.sources)
            : []
      ),
      current
    )
  );

  return withVolume(shown, volume, layer, viewport, plane);
}

/** Adds the volume of a mask to its images on a plane, when it has the same ones
 * there. One image has no slices beside it, so it needs no volume. */
function withVolume(
  shown: ShownLabelmap,
  volume: Types.IImageVolume | undefined,
  layer: LabelmapLayer,
  viewport: Types.IViewport,
  plane: ViewedPlane
): ShownLabelmap {
  if (!volume || (volume.dimensions[2] === 1 && !layer.volumeId)) return shown;

  const slice = getSliceAtPlane(volume, plane);
  const imageId =
    typeof slice === 'number' && imagesOfVolume(volume, viewport)[slice];

  return imageId && behind(imageId).includes(shown.imageIds[0])
    ? { ...shown, volume }
    : shown;
}

/** The mask images behind one of a volume: the image itself, or those that a
 * merged image draws together. */
const behind = (imageId: string): readonly string[] =>
  mergedSources(imageId) ?? [imageId];

/** Whether the slices of a volume are its images. An application can give one
 * that it computed the images of another. */
function hasImageForEachSlice(volume: Types.IImageVolume): boolean {
  return (
    volume.isDynamicVolume?.() ||
    volume.imageIds?.length === volume.dimensions[2]
  );
}

/** How a pane shows the series that a mask is made on. */
function getPaneSeries(
  layer: LabelmapLayer,
  frames: Frames,
  viewport: Types.IViewport
) {
  const { sources } = frames;
  const representatives = getRepresentatives(frames);
  const current = getShownImageOf(viewport, representatives);
  const shownSeries = current
    ? undefined
    : getShownSeries(viewport, representatives);

  if (shownSeries?.volume && hasImageForEachSlice(shownSeries.volume))
    return {
      shownSeries,
      series: findSeries(layer, frames) ?? sources,
      grid: gridOfVolume(shownSeries.volume),
    };

  const known = current
    ? ((viewport as Pane).getImageIds?.() ?? findSeries(layer, frames))
    : (shownSeries?.imageIds ?? findSeries(layer, frames));
  const reach = known ? undefined : getReach(frames);
  const series = getPlacedImages(known ?? sources);

  return {
    current,
    shownSeries,
    series,
    reach,
    grid: reach === undefined ? gridOfSeries(series, representatives[0]) : null,
  };
}

/**
 * How far from its plane a mask image may show, in mm, when nothing names its
 * series. The slices between two mask images are then not known: they can be a
 * gap of the series, or images without a mask. Undefined when the slices are too
 * thick for others in between.
 */
function getReach(frames: Frames): number | undefined {
  if (frames.reach === undefined) {
    const { sources } = frames;
    const [first] = getRepresentatives(frames);
    const thickness = planeOf(first)?.sliceThickness;
    const normal = getPlaneOfImage(first)?.viewPlaneNormal;
    const depths =
      normal && thickness > 0
        ? sources
            .filter(placeOf)
            .map((id) => vec3.dot(placeOf(id), normal))
            .sort((a, b) => a - b)
        : [];
    const steps = depths
      .slice(1)
      .map((depth, index) => depth - depths[index])
      .filter((step) => step > SAME_SLICE);

    frames.reach =
      Math.min(...steps) > MAX_UNKNOWN_STEP * thickness &&
      Number.isFinite(Math.min(...steps))
        ? thickness / 2
        : Infinity;
  }

  return Number.isFinite(frames.reach) ? frames.reach : undefined;
}

/** From this many slice thicknesses on, a slice fits between two others. */
const MAX_UNKNOWN_STEP = 1.5;

/** The volume of a mask that names no source. Its slices stand for the series. */
function getOwnVolume(
  layer: LabelmapLayer,
  viewport: Types.IViewport
): Types.IImageVolume | undefined {
  return getIrregularLabelmapFrames(layer)
    ? undefined
    : getOrCreateLabelmapVolume(layer, viewport);
}

/**
 * The volume that a pane can draw a layer of a mask from in any plane: it has the
 * slices of the series, and shows on each plane what `getShownLabelmap` says.
 */
export function getLabelmapVolumeOfPane(
  segmentation: Segmentation,
  layer: LabelmapLayer,
  viewport: Types.IViewport
): Types.IImageVolume | undefined {
  const frames = getFrames(layer);

  return frames
    ? getVolumeOnGrid(
        segmentation,
        layer,
        viewport,
        frames,
        getPaneSeries(layer, frames, viewport).grid
      )
    : getOwnVolume(layer, viewport);
}

const warned = new WeakMap<Types.IViewport, WeakSet<LabelmapLayer>>();

/** Tells once why a pane does not show a mask. Each draw and each move of the
 * pointer ask. */
function warnOfPlane(viewport: Types.IViewport, layer: LabelmapLayer) {
  let layers = warned.get(viewport);

  if (!layers) warned.set(viewport, (layers = new WeakSet()));
  if (layers.has(layer)) return;

  layers.add(layer);
  utilities.logger.toolsLog
    .getLogger('shownLabelmap')
    .warn(
      'The images of this mask are not the slices of one volume, so it does not show in a plane across them. Use the plane of its images to view or edit it.'
    );
}

/** The mask at a plane, of images that are not the ones on display. */
function getCutLabelmap(
  segmentation: Segmentation,
  layer: LabelmapLayer,
  viewport: Types.IViewport,
  plane: ViewedPlane | undefined
): ShownLabelmap | undefined {
  const frames = getFrames(layer);

  if (!frames) {
    const volume = getOwnVolume(layer, viewport);

    return volume && (!plane || crosses(volume, plane))
      ? { volume }
      : undefined;
  }

  const { sources } = frames;
  const { current, shownSeries, series, reach, grid } = getPaneSeries(
    layer,
    frames,
    viewport
  );
  const volume = getVolumeOnGrid(segmentation, layer, viewport, frames, grid);
  const at = current ? (getPlaneOfImage(current) ?? plane) : plane;

  // A 3D pane, or one that has no camera yet.
  if (!at) return volume && { volume };

  const timePoint =
    getShownGroup(layer, viewport) ??
    getShownTimePoint(viewport, getRepresentatives(frames), series)?.number ??
    1;
  let source = current;
  let position: Types.Point3 | undefined;

  if (!source) {
    const isPlacedOneByOne = !grid || !!shownSeries?.imageIds;
    const slice = grid && getSliceAtPlane(grid, at);

    if (typeof slice === 'number' && shownSeries?.volume)
      position = utilities.transformIndexToWorld(shownSeries.volume.imageData, [
        0,
        0,
        slice,
      ]);

    if (slice === ACROSS && !isPlacedOneByOne) {
      if (!volume) warnOfPlane(viewport, layer);

      return volume && crosses(volume, at) ? { volume } : undefined;
    }

    source = isPlacedOneByOne
      ? series[
          getPlaces(series).getImageIdIndex(
            at,
            { dimensionGroupNumber: timePoint },
            -1
          )
        ]
      : typeof slice === 'number'
        ? grid.imageAt(slice, timePoint)
        : undefined;

    if (!source && slice === ACROSS && volume && crosses(volume, at))
      return { volume };
  }

  const index = source && getImageOf(layer, frames, series, source);

  if (index === undefined) return;

  if (reach !== undefined && distanceTo(sources[index], at) > reach) return;

  const drawnImageId = frames.layer.imageIds[index];
  const imageIds = behind(drawnImageId);
  const shown: ShownLabelmap = {
    imageIds,
    drawnImageId,
    source: sources[index],
    position,
  };

  return withVolume(shown, volume, layer, viewport, at);
}

/** The mask images of a segmentation that a pane shows (`getShownLabelmap`),
 * those of all layers and each once. */
export function getShownLabelmapImageIds(
  segmentation: Segmentation,
  viewport: Types.IViewport
): string[] {
  return Array.from(
    new Set(
      getLabelmaps(segmentation).flatMap((layer) =>
        // Each scroll asks, and the images on display need no volume.
        pairsImages(viewport, segmentation, layer)
          ? getPairedImages(segmentation, layer, viewport)
          : (getShownLabelmap(segmentation, layer, viewport)?.imageIds ?? [])
      )
    )
  );
}
