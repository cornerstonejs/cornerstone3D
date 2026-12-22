import {
  displaySetRegistry,
  metaData,
  utilities,
  type Types,
} from '@cornerstonejs/core';
import { vec3 } from 'gl-matrix';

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
  /** The size of a pixel in mm along `row` and along `column`. */
  pixelSpacing: Types.Point2;
};

/** Parallel slices, sorted along `normal`, with one image for each position. */
type Stack = {
  normal: Types.Point3;
  slices: { slice: SourceSlice; position: number }[];
};

function readPlane(imageId: string): Plane | undefined {
  return imageId ? metaData.get('imagePlaneModule', imageId) : undefined;
}

function readSlice(imageId: string, plane: Plane): SourceSlice | undefined {
  // The loaders fill in a position of 0, 0, 0 for a file without one.
  if (plane.usingDefaultValues) return;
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
  const pixelSpacing: Types.Point2 = [
    plane.columnPixelSpacing,
    plane.rowPixelSpacing,
  ];
  return { imageId, origin, row, column, normal, pixelSpacing };
}

/** The depth that the file of one image states, in mm. */
function depthOfFile(plane: Plane): number | undefined {
  return [plane?.sliceThickness, plane?.spacingBetweenSlices]
    .map(Number)
    .find((depth) => depth > 0 && Number.isFinite(depth));
}

/**
 * Whether the pixels of an image have a size in mm. The loaders fill in 1 x 1
 * for a file without Pixel Spacing and set `usingDefaultValues`, which they
 * also set for a missing position or orientation.
 */
function hasPixelSize(plane: Plane): boolean {
  const { rowPixelSpacing, columnPixelSpacing, usingDefaultValues } =
    plane ?? {};
  if (!(rowPixelSpacing > 0) || !(columnPixelSpacing > 0)) return false;
  return (
    !usingDefaultValues || rowPixelSpacing !== 1 || columnPixelSpacing !== 1
  );
}

/**
 * The spacing of a slice from the gaps next to it. Next to a missing slice the
 * smaller gap counts, so a slice never fills the hole. The first and the last
 * slice have one gap, which is compared with the gap after it.
 */
function spacingAt(slices: Stack['slices'], index: number): number {
  const gap = (i: number) => slices[i + 1]?.position - slices[i]?.position;
  const last = slices.length - 1;
  const isEnd = index === 0 || index === last;
  const [near, next] = !isEnd
    ? [gap(index - 1), gap(index)]
    : index === 0
      ? [gap(0), gap(1)]
      : [gap(last - 1), gap(last - 2)];
  // Two slices have a single gap.
  if (!Number.isFinite(next)) return near;
  const smaller = Math.min(near, next);
  if (Math.abs(near - next) > SPACING_TOLERANCE * smaller) return smaller;
  return isEnd ? near : (near + next) / 2;
}

/**
 * Measures slices from the positions of the acquired images. Nothing here needs
 * a regular grid: slices can be missing, unevenly spaced or not masked.
 *
 * @param imageIds - the images of interest, for example those under a mask
 * @param seriesImageIds - the images of their series, see `getSeriesOfImages`
 */
export function measureSlices(imageIds: string[], seriesImageIds: string[]) {
  const stacks: Stack[] = [];
  const found = new Map<
    string,
    { stack: Stack; slice: SourceSlice; position: number }
  >();
  /** Images without metadata yet: a file that has not been loaded. */
  const unknown: string[] = [];
  const own = new Set(imageIds);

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
      else if (own.has(item.slice.imageId) && !own.has(previous.slice.imageId))
        stack.slices[stack.slices.length - 1] = item;
    }
  }

  /**
   * The depth in mm that one image stands for: the distance to the slices next
   * to it, else the thickness that its file states. Undefined when neither is
   * known (US, MG, DX). A depth is never made up.
   */
  function depthOf(imageId: string): number | undefined {
    const stated = depthOfFile(readPlane(imageId));
    const { stack, position } = found.get(imageId) ?? {};
    if (!(stack?.slices.length > 1)) return stated;
    const index = stack.slices.findIndex(
      (item) => Math.abs(item.position - position) <= SAME_POSITION
    );
    const spacing = spacingAt(stack.slices, index);
    // A file that is not loaded may lie in the gap.
    return unknown.length && stated ? Math.min(stated, spacing) : spacing;
  }

  return {
    imageIds,
    seriesImageIds,
    unknown,
    depthOf,
    sliceOf: (imageId: string) => found.get(imageId)?.slice,
    /** The volume of one voxel in mm³, undefined without a size in mm. */
    voxelVolumeOf(imageId: string): number | undefined {
      const plane = readPlane(imageId);
      const depth = depthOf(imageId);
      if (!depth || !hasPixelSize(plane)) return;
      return plane.columnPixelSpacing * plane.rowPixelSpacing * depth;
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

export type MeasuredSlices = ReturnType<typeof measureSlices>;

/**
 * The images of the series that some of its images belong to: of the volume,
 * the registered display set or the viewport that has them, the one with the
 * most images. Of a 4D series, only the images of the same phases.
 */
export function getSeriesOfImages(
  imageIds: string[],
  volume?: Types.IImageVolume,
  viewports: Types.IViewport[] = []
): string[] {
  const series = new Set<string>();
  for (const imageId of imageIds) {
    if (series.has(imageId)) continue;
    series.add(imageId);
    const lists = [
      volume?.imageIds,
      ...(displaySetRegistry?.findIds?.(imageId) ?? []).map(
        (id) => displaySetRegistry.get(id)?.imageIds
      ),
      ...viewports.map((viewport) =>
        (viewport as { getImageIds?: () => string[] })?.getImageIds?.()
      ),
    ].filter((ids) => ids?.includes(imageId));
    if (!lists.length) continue;
    const all = lists.reduce((a, b) => (b.length > a.length ? b : a));
    const phase = utilities.getImageDimensionGroup(all, imageId);
    for (const id of all) {
      if (!phase || utilities.getImageDimensionGroup(all, id) === phase)
        series.add(id);
    }
  }
  return [...series];
}
