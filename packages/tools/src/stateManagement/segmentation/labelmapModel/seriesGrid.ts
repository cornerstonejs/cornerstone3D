import { metaData, utilities, type Types } from '@cornerstonejs/core';
import { getOrientationAxes } from '@cornerstonejs/core/utilities/imageFrame';
import {
  getPlaneOfImage,
  holdsImagesNearTheirPlace,
  type ViewedPlane,
} from '@cornerstonejs/core/utilities/imagesByPlace';
import { vec3 } from 'gl-matrix';

/** Evenly spaced slices, and the image of each. */
export type SliceGrid = Pick<
  Types.IImageVolume,
  'origin' | 'direction' | 'spacing' | 'dimensions'
> & {
  /** The slice of an image, by its URI. */
  sliceOf: (uri: string) => number | undefined;
  imageData?: Types.IImageVolume['imageData'];
  /** The image of a slice at a time point. A time point can miss one. */
  imageAt: (slice: number, timePoint?: number) => string | undefined;
};

/** Two images lie on the same slice within this distance, in mm. */
export const SAME_SLICE = 0.05;

/** The slice of a plane that crosses several slices. */
export const ACROSS = 'across';

type Lattice = Pick<Types.IImageVolume, 'origin' | 'direction' | 'spacing'> & {
  imageData?: Types.IImageVolume['imageData'];
};

/**
 * The slice of voxels that a plane along an axis of a volume shows, and that
 * axis. Undefined for any other plane, which shows the voxel at each point.
 *
 * It is one slice for the whole plane, by the point and the rounding with which
 * core cuts a labelmap volume (`getVolumeSliceGeometry`). A plane can lie in the
 * middle between two slices. A turn that is only the rounding of a file, or the
 * rounding of a point, would else give a part of the pane to each of them.
 */
export function getSliceAlongPlane(
  grid: Lattice,
  { focalPoint, viewPlaneNormal }: ViewedPlane
): { axis: number; slice: number } | undefined {
  const { origin, direction, spacing, imageData } = grid;
  const axis = utilities.getExactSliceAxis(
    grid as Types.IImageVolume,
    viewPlaneNormal
  );

  if (axis === undefined) return;
  if (imageData) {
    const index = utilities.transformWorldToIndexContinuous(
      imageData,
      focalPoint
    );

    return { axis, slice: Math.round(index[axis]) };
  }

  const [first, second, along] = [axis + 1, axis + 2, axis].map(
    (n) => direction.slice(3 * (n % 3), 3 * (n % 3) + 3) as Types.Point3
  );
  const normal = vec3.cross([0, 0, 0], first, second);
  const depth = vec3.dot(vec3.sub([0, 0, 0], focalPoint, origin), normal);

  return {
    axis,
    slice: Math.round(depth / (spacing[axis] * vec3.dot(along, normal))),
  };
}

/**
 * The slice of a grid that a plane shows: undefined beside the grid, and
 * `ACROSS` when the plane crosses several slices within the images. A small turn
 * that stays in one slice shows that slice.
 */
export function getSliceAtPlane(
  grid: Lattice & Pick<SliceGrid, 'dimensions'>,
  plane: ViewedPlane
): number | typeof ACROSS | undefined {
  const { origin, direction, spacing, dimensions } = grid;
  const { focalPoint, viewPlaneNormal } = plane;
  const along = getSliceAlongPlane(grid, plane);

  if (along) {
    if (along.axis !== 2) return ACROSS;

    return along.slice >= 0 && along.slice < dimensions[2]
      ? along.slice
      : undefined;
  }

  const stepAlongNormal = (axis: number) =>
    spacing[axis] *
    (direction[3 * axis] * viewPlaneNormal[0] +
      direction[3 * axis + 1] * viewPlaneNormal[1] +
      direction[3 * axis + 2] * viewPlaneNormal[2]);
  const [column, row, slice] = [0, 1, 2].map(stepAlongNormal);
  const depth =
    (focalPoint[0] - origin[0]) * viewPlaneNormal[0] +
    (focalPoint[1] - origin[1]) * viewPlaneNormal[1] +
    (focalPoint[2] - origin[2]) * viewPlaneNormal[2];
  const [width, height, count] = dimensions;
  // How many slices the plane goes through from one side of the images to the
  // other. It is a rounding for a plane along the images.
  const turn =
    (Math.abs(column) * (width - 1) + Math.abs(row) * (height - 1)) /
    Math.abs(slice);

  if (!(turn < 1)) return ACROSS;

  const middle =
    (depth - (column * (width - 1)) / 2 - (row * (height - 1)) / 2) / slice;
  const [from, to] = [middle - turn / 2, middle + turn / 2].map(Math.round);

  if (to < 0 || from > count - 1) return;

  return from === to ? from : ACROSS;
}

/** The grid of a volume that a pane draws. */
const gridsByVolume = new WeakMap<Types.IImageVolume, SliceGrid>();

export function gridOfVolume(volume: Types.IImageVolume): SliceGrid {
  let grid = gridsByVolume.get(volume);

  if (!grid) {
    grid = makeGridOfVolume(volume);
    gridsByVolume.set(volume, grid);
  }

  return grid;
}

function makeGridOfVolume(volume: Types.IImageVolume): SliceGrid {
  const dynamic = volume.isDynamicVolume?.()
    ? (volume as Types.IDynamicImageVolume)
    : undefined;
  const imagesAt = (timePoint: number) =>
    dynamic.getDimensionGroupSliceImageIds?.(timePoint) ??
    dynamic.getDimensionGroupImageIds(timePoint);
  let slices: Map<string, number>;
  let imageIds: string[];

  return {
    get origin() {
      return volume.origin;
    },
    get direction() {
      return volume.direction;
    },
    get spacing() {
      return volume.spacing;
    },
    get dimensions() {
      return volume.dimensions;
    },
    get imageData() {
      return volume.imageData;
    },
    sliceOf(uri) {
      if (!dynamic) return volume.getImageURIIndex?.(uri);
      if (imageIds !== volume.imageIds) {
        imageIds = volume.imageIds;
        slices = new Map();
        for (let t = 1; t <= dynamic.numDimensionGroups; t++) {
          imagesAt(t)?.forEach(
            (id, slice) => id && slices.set(utilities.imageIdToURI(id), slice)
          );
        }
      }

      return slices.get(uri);
    },
    imageAt: (slice, timePoint) =>
      dynamic ? imagesAt(timePoint)?.[slice] : volume.imageIds?.[slice],
  };
}

type KnownSeries = {
  length: number;
  normal: Types.Point3;
  /** Null for images that lie too far from an even grid. */
  grid: SliceGrid | null;
};

const gridsBySeries = new WeakMap<string[], KnownSeries>();

/**
 * The even grid on which core draws a series as a layer, when each of its images
 * lies near its place there. The slices are those of all time points together.
 * Null for a series with missing or uneven slices, whose images are placed one
 * by one. Undefined while a header is missing.
 *
 * @param imageId - An image of the series. Images of another orientation, such
 * as a localizer, are left out.
 */
export function gridOfSeries(
  series: string[],
  imageId: string
): SliceGrid | null | undefined {
  const normal = getPlaneOfImage(imageId)?.viewPlaneNormal;

  if (!normal) return;

  const known = gridsBySeries.get(series);

  if (known?.length === series.length && isParallel(known.normal, normal))
    return known.grid;

  const grid = makeGridOfSeries(series, normal);

  if (grid !== undefined && utilities.areDimensionGroupsKnown(series))
    gridsBySeries.set(series, { length: series.length, normal, grid });

  return grid;
}

const isParallel = (a: Types.Point3, b: Types.Point3) =>
  vec3.dot(a, b) > 1 - 1e-3;

function makeGridOfSeries(
  series: string[],
  normal: Types.Point3
): SliceGrid | null | undefined {
  const placed: { id: string; place: Types.Point3; depth: number }[] = [];

  for (const id of series) {
    const plane = getPlaneOfImage(id);

    if (!plane) return;
    if (!isParallel(plane.viewPlaneNormal, normal)) continue;

    const place = metaData.get('imagePlaneModule', id).imagePositionPatient;

    placed.push({ id, place, depth: vec3.dot(place, normal) });
  }
  placed.sort((a, b) => a.depth - b.depth);

  /** The images of each slice, one for each time point. */
  const slices: (typeof placed)[] = [];

  for (const image of placed) {
    const last = slices.at(-1);

    if (last && image.depth - last[0].depth <= SAME_SLICE) last.push(image);
    else slices.push([image]);
  }

  const ids = slices.map(([{ id }]) => id);

  if (!ids.length || !holdsImagesNearTheirPlace(ids)) return null;

  const { imageOrientationPatient, pixelSpacing, columns, rows } = metaData.get(
    'imagePlaneModule',
    ids[0]
  );
  const { rowCosines, columnCosines } = getOrientationAxes(
    imageOrientationPatient
  );
  const [first, last] = [slices[0][0].place, slices.at(-1)[0].place];
  const step = vec3.sub(vec3.create(), last, first);
  const length = vec3.length(step) / Math.max(1, ids.length - 1);
  const across = length ? vec3.normalize(step, step) : normal;
  const slicesByUri = new Map<string, number>();

  slices.forEach((images, slice) =>
    images.forEach(({ id }) =>
      slicesByUri.set(utilities.imageIdToURI(id), slice)
    )
  );

  return {
    origin: [...first] as Types.Point3,
    direction: [...rowCosines, ...columnCosines, ...across] as Types.Mat3,
    spacing: [
      pixelSpacing[1],
      pixelSpacing[0],
      length || utilities.calculateSpacingBetweenImageIds(ids),
    ],
    dimensions: [columns, rows, ids.length],
    sliceOf: (uri) => slicesByUri.get(uri),
    imageAt: (slice, timePoint) => {
      const images = slices[slice];

      return images?.length > 1 || timePoint
        ? images?.find(
            ({ id }) =>
              (utilities.getImageDimensionGroup(series, id) ?? timePoint) ===
              timePoint
          )?.id
        : images?.[0].id;
    },
  };
}

/** How far a slice of a mask may lie beside the slice of the series: along the
 * slices as a part of the distance between two of them, and in their plane as a
 * part of a pixel. */
const MAX_OFFSET = 0.1;

/**
 * Whether the slices of a volume are slices of a grid, one after the other. A
 * mask that leaves out slices of its series makes a volume with larger steps,
 * whose voxels reach into the slices without a mask.
 */
export function isRunOfSlices(
  volume: Types.IImageVolume,
  grid: SliceGrid
): boolean {
  const last = volume.dimensions[2] - 1;
  const normal = normalOf(grid);
  const step = vec3.dot(stepOf(grid), normal);
  /** The slice of the grid that a slice of the volume lies on. */
  const sliceOf = (slice: number) => {
    const origin = vec3.scaleAndAdd(
      [0, 0, 0],
      volume.origin,
      stepOf(volume),
      slice
    );
    const offset = vec3.sub([0, 0, 0], origin, grid.origin);
    const place = vec3.dot(offset, normal) / step;
    const nearest = Math.round(place);
    // What is left lies in the plane of the slices.
    const beside = vec3.scaleAndAdd(offset, offset, stepOf(grid), -place);

    return Math.abs(place - nearest) <= MAX_OFFSET &&
      nearest >= 0 &&
      nearest < grid.dimensions[2] &&
      vec3.length(beside) <=
        MAX_OFFSET * Math.min(grid.spacing[0], grid.spacing[1])
      ? nearest
      : undefined;
  };
  const [from, to] = [sliceOf(0), sliceOf(last)];

  if (from === undefined || to === undefined) return false;

  return last === 0
    ? volume.spacing[2] <= (1 + MAX_OFFSET) * Math.abs(step)
    : Math.abs(to - from) === last;
}

/** From one slice to the next, in mm. */
const stepOf = ({
  direction,
  spacing,
}: Pick<SliceGrid, 'direction' | 'spacing'>): Types.Point3 => [
  direction[6] * spacing[2],
  direction[7] * spacing[2],
  direction[8] * spacing[2],
];

/** The normal of the slices, which is not the step of a tilted acquisition. */
export const normalOf = ({ direction }: Pick<SliceGrid, 'direction'>) =>
  vec3.cross(
    [0, 0, 0],
    [direction[0], direction[1], direction[2]],
    [direction[3], direction[4], direction[5]]
  ) as Types.Point3;
