import {
  displaySetRegistry,
  metaData,
  utilities,
  type Types,
} from '@cornerstonejs/core';
import { vec3 } from 'gl-matrix';
import { loadImage } from './volumeSlices';

// Gaps within 20% of each other are one slice spacing, as for a regular volume.
const SPACING_TOLERANCE = 0.2;
// Closer than this, in mm, two images lie at one position: two phases or echoes.
const SAME_POSITION = 0.01;
const PARALLEL = 1 - 1e-5;

type Plane = Types.ImagePlaneModule & { spacingBetweenSlices?: number };

/** One acquired image and where it lies. The vectors have length 1. */
export type SourceSlice = {
  imageId: string;
  origin: Types.Point3;
  row: Types.Point3;
  column: Types.Point3;
  normal: Types.Point3;
  /** The size of a pixel in mm along `row` and along `column`, when the file
   * states it. */
  pixelSpacing?: Types.Point2;
};

/** Parallel slices, sorted along `normal`, with one image for each position. */
type Stack = {
  normal: Types.Point3;
  slices: { slice: SourceSlice; position: number }[];
};

function readPlane(imageId: string): Plane | undefined {
  return imageId ? metaData.get('imagePlaneModule', imageId) : undefined;
}

/**
 * Whether the file of an image states where the image lies. The loaders fill in
 * a position of 0, 0, 0 for a file without one, but `usingDefaultValues` can
 * also be about the pixel spacing alone. Then the instance tells. The frames of
 * a multiframe file get a position too when the file has none, so for them it
 * does not.
 */
function hasStatedPlace(imageId: string, plane: Plane): boolean {
  if (!plane.usingDefaultValues) return true;
  const instance = metaData.get('instance', imageId);
  return (
    !(Number(instance?.NumberOfFrames) > 1) &&
    instance?.ImagePositionPatient?.length === 3 &&
    instance?.ImageOrientationPatient?.length === 6
  );
}

function readSlice(imageId: string, plane: Plane): SourceSlice | undefined {
  if (!hasStatedPlace(imageId, plane)) return;
  const origin = plane.imagePositionPatient;
  const orientation = plane.imageOrientationPatient ?? [
    ...(plane.rowCosines ?? []),
    ...(plane.columnCosines ?? []),
  ];
  if (!origin || !(orientation.length >= 6)) return;
  const row = vec3.normalize(
    [0, 0, 0],
    [orientation[0], orientation[1], orientation[2]]
  ) as Types.Point3;
  const column = vec3.normalize(
    [0, 0, 0],
    [orientation[3], orientation[4], orientation[5]]
  ) as Types.Point3;
  const normal = vec3.normalize(
    [0, 0, 0],
    vec3.cross([0, 0, 0], row, column)
  ) as Types.Point3;
  if (![...origin, ...normal].every(Number.isFinite) || !vec3.length(normal))
    return;
  const isSpacingStated = plane.hasPixelSpacing ?? !plane.usingDefaultValues;
  return {
    imageId,
    origin,
    row,
    column,
    normal,
    ...(isSpacingStated && {
      pixelSpacing: [plane.columnPixelSpacing, plane.rowPixelSpacing],
    }),
  };
}

/** What the file of one image states, in mm. */
function statedBy(plane: Plane) {
  const [thickness, spacing] = [
    plane?.sliceThickness,
    plane?.spacingBetweenSlices,
  ]
    .map(Number)
    .map((n) => (n > 0 && Number.isFinite(n) ? n : undefined));
  return { thickness, spacing };
}

/** The depth that the file of one image states, in mm. */
function statedDepthOf(imageId: string): number | undefined {
  const { thickness, spacing } = statedBy(readPlane(imageId));
  return thickness ?? spacing;
}

const isSimilar = (a: number, b: number) =>
  Math.abs(a - b) <= SPACING_TOLERANCE * Math.min(a, b);
const isCloser = (a: number, b: number) => a < b && !isSimilar(a, b);
/** Whether a gap holds two or more whole steps, so that slices are missing. */
const isSteps = (gap: number, step: number) => {
  const steps = Math.round(gap / step);
  return steps > 1 && Math.abs(gap - steps * step) <= SPACING_TOLERANCE * step;
};

/**
 * The spacing of each slice of a series, from the sorted positions.
 *
 * 1. The mean of the two gaps next to the slice when they are similar, else the
 *    smaller one. So a slice next to a missing one never fills the hole. The
 *    first and the last slice compare their gap with the gap after it.
 * 2. When the slices next to it are missing on both sides, these gaps are two or
 *    more whole steps of the slices around it. Then the step counts.
 *
 * A series can also change its spacing on purpose, for example from 5 to 10 mm,
 * which rule 2 has to tell apart (`isMissing`).
 */
function getSpacings({ slices }: Stack): number[] {
  const last = slices.length - 1;
  const gaps = slices
    .slice(1)
    .map(({ position }, i) => position - slices[i].position);
  const nearGaps = slices.map((_, i) => {
    const [near, next] =
      i === 0
        ? [gaps[0], gaps[1]]
        : i === last
          ? [gaps[last - 1], gaps[last - 2]]
          : [gaps[i - 1], gaps[i]];
    // Two slices have a single gap.
    if (next === undefined) return near;
    if (!isSimilar(near, next)) return Math.min(near, next);
    return i === 0 || i === last ? near : (near + next) / 2;
  });
  const smallest = nearGaps.reduce((a, b) => Math.min(a, b));
  const stated = (i: number) => statedBy(readPlane(slices[i].slice.imageId));
  const spacings: number[] = [];

  function spacingOf(i: number): number {
    return (spacings[i] ??= stepAround(i) ?? nearGaps[i]);
  }

  function stepAround(index: number): number | undefined {
    const gap = nearGaps[index];
    if (!isCloser(smallest, gap)) return;
    /** The nearest slice on one side that has closer neighbours. */
    const findCloser = (direction: 1 | -1) => {
      for (let i = index + direction; slices[i]; i += direction)
        if (isCloser(nearGaps[i], gap) && isSteps(gap, nearGaps[i])) return i;
    };
    const closer = [findCloser(-1), findCloser(1)].filter(
      (i) => i !== undefined
    );
    if (!closer.length) return;
    const steps = closer.map(spacingOf);
    const isEnclosed = steps.length === 2 && isSimilar(steps[0], steps[1]);
    const step = isEnclosed ? (steps[0] + steps[1]) / 2 : Math.max(...steps);
    return isMissing({ index, gap, step, isEnclosed, closer })
      ? step
      : undefined;
  }

  /** Whether slices are missing around a slice, and not just farther apart. */
  function isMissing({ index, gap, step, isEnclosed, closer }): boolean {
    // The file can state the distance to the next slice.
    const { spacing, thickness } = stated(index);
    if (spacing && isSimilar(spacing, step)) return true;
    if (spacing && isSimilar(spacing, gap)) return false;
    // Thicker slices belong to a part of the series with a wider spacing.
    if (closer.some((i: number) => isCloser(stated(i).thickness, thickness)))
      return false;

    let first = index;
    let end = index;
    while (isSimilar(gaps[first - 1], gap)) first--;
    while (isSimilar(gaps[end], gap)) end++;
    const repeats = end - first;
    // A gap that repeats is a spacing of the series, unless the slices are as
    // thin as those on both sides of this part.
    if (repeats > 2)
      return isEnclosed && !!thickness && !isCloser(thickness, step);
    const usual = gaps.filter((other) => isSimilar(other, step)).length;
    return isEnclosed || usual > Math.max(repeats, 1);
  }

  return slices.map((_, i) => spacingOf(i));
}

/**
 * Measures slices from the positions of the acquired images. Nothing here needs
 * a regular grid: slices can be missing, unevenly spaced or not masked.
 *
 * @param imageIds - the images of interest, for example those under a mask
 * @param seriesImageIds - the images of their series, see `getSeriesOfImages`
 */
function measureSlices(imageIds: string[], seriesImageIds: string[]) {
  const stacks: Stack[] = [];
  const found = new Map<
    string,
    { stack: Stack; slice: SourceSlice; position: number }
  >();
  /** Images without metadata yet: a file that has not been loaded. */
  const unknown: string[] = [];
  const own = new Set(imageIds);
  /** Whether two images of interest lie at one position. */
  let isPositionShared = false;

  // The images of interest come first, so they win a shared position.
  for (const imageId of new Set([...imageIds, ...seriesImageIds])) {
    const plane = readPlane(imageId);
    if (!plane) {
      unknown.push(imageId);
      continue;
    }
    const slice = readSlice(imageId, plane);
    if (!slice) continue;
    let stack = stacks.find(
      ({ normal }) => Math.abs(vec3.dot(normal, slice.normal)) > PARALLEL
    );
    if (!stack) stacks.push((stack = { normal: slice.normal, slices: [] }));
    const position = vec3.dot(stack.normal, slice.origin);
    stack.slices.push({ slice, position });
    found.set(imageId, { stack, slice, position });
  }

  for (const stack of stacks) {
    // The sort is stable, but two positions can differ by a rounding error.
    const sorted = stack.slices.sort((a, b) => a.position - b.position);
    stack.slices = [];
    for (const item of sorted) {
      const previous = stack.slices[stack.slices.length - 1];
      if (!previous || item.position - previous.position > SAME_POSITION)
        stack.slices.push(item);
      else if (own.has(item.slice.imageId)) {
        if (own.has(previous.slice.imageId)) isPositionShared = true;
        else stack.slices[stack.slices.length - 1] = item;
      }
    }
  }

  const spacings = new Map<Stack, number[]>();

  /**
   * The depth in mm that one image stands for: the distance to the slices next
   * to it, else the thickness that its file states. Undefined when neither is
   * known (US, MG, DX). A depth is never made up.
   */
  function depthOf(imageId: string): number | undefined {
    const stated = statedDepthOf(imageId);
    const { stack, position } = found.get(imageId) ?? {};
    if (!(stack?.slices.length > 1)) return stated;
    const index = stack.slices.findIndex(
      (item) => Math.abs(item.position - position) <= SAME_POSITION
    );
    if (!spacings.has(stack)) spacings.set(stack, getSpacings(stack));
    const spacing = spacings.get(stack)[index];
    // A file that is not loaded may lie in the gap.
    return unknown.length ? stated && Math.min(stated, spacing) : spacing;
  }

  /**
   * The size of a pixel in mm. A calibration corrects the image that it was made
   * on. The slices of a series have one size, the one of their files, or the
   * volume of a segment would depend on which slices have a mask image.
   */
  function pixelSizeOf(imageId: string): [number, number] | undefined {
    const { stack, slice } = found.get(imageId) ?? {};
    const { pixelSpacing } = slice ?? {};
    return stack?.slices.length > 1 && pixelSpacing?.every((size) => size > 0)
      ? pixelSpacing
      : utilities.getCalibratedPixelSize(imageId);
  }

  return {
    imageIds,
    seriesImageIds,
    unknown,
    depthOf,
    /**
     * The files that are not loaded yet and that the depths need: those next to
     * an image of interest in the series, or all of them when an image states
     * no depth. Slices can overlap, so a stated thickness is not enough.
     */
    awaitedFiles(): string[] {
      if (!unknown.length || !imageIds.every((id) => statedDepthOf(id)))
        return unknown;
      const awaited = new Set<string>();
      seriesImageIds.forEach((imageId, i) => {
        if (!own.has(imageId)) return;
        awaited.add(seriesImageIds[i - 1]).add(seriesImageIds[i + 1]);
      });
      return unknown.filter((imageId) => awaited.has(imageId));
    },
    sliceOf: (imageId: string) => found.get(imageId)?.slice,
    /** The volume of one voxel in mm³, undefined without a size in mm. */
    voxelVolumeOf(imageId: string): number | undefined {
      const depth = depthOf(imageId);
      const size = depth && pixelSizeOf(imageId);
      return size ? size[0] * size[1] * depth : undefined;
    },
    /** Whether the images of interest are different slices of one series. */
    isOneSeries(): boolean {
      const series = imageIds.map(
        (id) => metaData.get('generalSeriesModule', id)?.seriesInstanceUID
      );
      const planes = imageIds.map((id) => found.get(id)?.stack);
      return (
        !isPositionShared &&
        new Set(series).size === 1 &&
        new Set(planes).size === 1
      );
    },
    /** Whether the series has slices next to the images of interest. */
    hasOtherSlices(): boolean {
      return (
        unknown.some((imageId) => !own.has(imageId)) ||
        imageIds.some((imageId) =>
          found
            .get(imageId)
            ?.stack.slices.some(({ slice }) => !own.has(slice.imageId))
        )
      );
    },
    /**
     * The slices parallel to an image, itself included, whose planes lie
     * within `distance` mm of it.
     */
    slicesNear(imageId: string, distance: number): SourceSlice[] {
      const { stack, position } = found.get(imageId) ?? {};
      if (!stack) return [];
      return stack.slices
        .filter((item) => Math.abs(item.position - position) <= distance)
        .map(({ slice }) => slice);
    },
  };
}

export type MeasuredSlices = ReturnType<typeof measureSlices> & {
  /** Measures once more, when files that were not loaded have arrived. Only then
   * the phases of a 4D series are known for certain. */
  measureAgain(): MeasuredSlices;
  /** Loads the files of the series that the depths need. */
  withFiles(): Promise<MeasuredSlices>;
};

/** Measures images among the slices of their series (`measureSlices`). */
export function measureInSeries(
  imageIds: string[],
  volume?: Types.IImageVolume,
  viewports?: Types.IViewport[]
): MeasuredSlices {
  const seriesImageIds = getSeriesOfImages(imageIds, volume, viewports);
  const slices = measureSlices(imageIds, seriesImageIds);
  const measureAgain = () => measureInSeries(imageIds, volume, viewports);
  return {
    ...slices,
    measureAgain,
    async withFiles() {
      const files = slices.awaitedFiles();
      if (!files.length) return this;
      await Promise.allSettled(files.map(loadImage));
      return measureAgain();
    },
  };
}

/** The images of the phase of a 4D volume that an image belongs to. */
function getPhaseOfImage(
  volume: Types.IImageVolume | undefined,
  imageId: string
): string[] | undefined {
  if (!volume?.isDynamicVolume?.()) return;
  const { numDimensionGroups } = volume;
  for (let group = 1; group <= numDimensionGroups; group++) {
    const ids = (volume as Types.IDynamicImageVolume).getDimensionGroupImageIds(
      group
    );
    if (ids.includes(imageId)) return ids.filter(Boolean);
  }
}

/**
 * The images of the series that some of its images belong to: of the volume,
 * the registered display set or the viewport that has them, the one with the
 * most images, in its order. Of a 4D series, only the images of the same phases.
 */
function getSeriesOfImages(
  imageIds: string[],
  volume?: Types.IImageVolume,
  viewports: Types.IViewport[] = []
): string[] {
  const series = new Set<string>();
  for (const imageId of imageIds) {
    if (series.has(imageId)) continue;
    const phaseImageIds = getPhaseOfImage(volume, imageId);
    if (phaseImageIds) {
      phaseImageIds.forEach((id) => series.add(id));
      continue;
    }
    const lists = [
      volume?.imageIds,
      ...(displaySetRegistry?.findIds?.(imageId) ?? []).map(
        (id) => displaySetRegistry.get(id)?.imageIds
      ),
      ...viewports.map((viewport) =>
        (viewport as { getImageIds?: () => string[] })?.getImageIds?.()
      ),
    ].filter((ids) => ids?.includes(imageId));
    if (!lists.length) {
      series.add(imageId);
      continue;
    }
    const all = lists.reduce((a, b) => (b.length > a.length ? b : a));
    const phase = utilities.getImageDimensionGroup(all, imageId);
    for (const id of all) {
      if (!phase || utilities.getImageDimensionGroup(all, id) === phase)
        series.add(id);
    }
  }
  return [...series];
}
