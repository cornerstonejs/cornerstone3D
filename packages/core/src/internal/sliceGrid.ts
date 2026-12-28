import { vec3 } from 'gl-matrix';
import * as metaData from '../metaData';
import { MetadataModules } from '../enums';
import { getOrientationAxes } from '../utilities/imageFrame';
import { acquisitionNormal } from '../utilities/isAcquisitionPlaneNormal';
import type { IImageVolume, Point3 } from '../types';

/**
 * How far the gap between two neighbouring slices may be from the slice
 * spacing of the volume, as a fraction of that spacing, for the images to
 * count as a regular grid. It is the tolerance by which
 * `isReconstructableInstances` of `@cornerstonejs/metadata` and OHIF take a
 * series as reconstructable.
 */
export const SLICE_SPACING_TOLERANCE = 0.2;

/** How far an image may lie from its place on the even grid of a volume, in mm,
 * for a layer to be drawn from that volume: half a slice, or 1 mm where that is
 * more. A layer of thin slices would otherwise lose its other planes for an
 * error that nobody can see. */
const getMaxLayerDrift = (sliceSpacing: number) =>
  Math.max(sliceSpacing / 2, 1);

/** @internal Allow position rounding in the image plane. Bound the error
 * in both millimetres and pixels, independently of the number of slices. */
export function inPlaneTolerance(pixelSpacing: ArrayLike<number>): number {
  return 0.05 * Math.min(1, pixelSpacing?.[0] || 1, pixelSpacing?.[1] || 1);
}

interface SlicePosition {
  /** Along the scan axis. */
  depth: number;
  /** Along the rows and along the columns. */
  x: number;
  y: number;
}

/** The positions of the images in the order of their depth, or undefined when
 * one of them is unknown. */
function readSlicePositions(imageIds: string[]): SlicePosition[] | undefined {
  const { imageOrientationPatient } =
    metaData.get(MetadataModules.IMAGE_PLANE, imageIds[0]) ?? {};

  // Local images can carry the full 3x3 direction. The first two columns
  // specify the acquired plane in both forms.
  if (
    imageOrientationPatient?.length !== 6 &&
    imageOrientationPatient?.length !== 9
  ) {
    return;
  }

  const { rowCosines: row, columnCosines: column } = getOrientationAxes(
    imageOrientationPatient
  );
  const scanAxis = vec3.cross(vec3.create(), row, column);
  const positions: SlicePosition[] = [];

  for (const imageId of imageIds) {
    const position = metaData.get(
      MetadataModules.IMAGE_PLANE,
      imageId
    )?.imagePositionPatient;

    if (
      !position ||
      position.length !== 3 ||
      !position.every(Number.isFinite)
    ) {
      return;
    }

    positions.push({
      depth: vec3.dot(scanAxis, position),
      x: vec3.dot(row, position),
      y: vec3.dot(column, position),
    });
  }

  return positions.sort((a, b) => a.depth - b.depth);
}

/** @internal The number of positions of a series that shows most of them more
 * than once, as several scans of one region in a series do. Sorted by position
 * its images make a grid that mixes the scans. Undefined for any other series:
 * a few images that are there twice are no second scan, and images at one
 * position only are no slices. */
export function countPositionsOfRepeatedScans(
  imageIds: string[]
): number | undefined {
  const positions = readSlicePositions(imageIds);

  if (!positions) {
    return;
  }

  const tolerance = inPlaneTolerance(
    metaData.get(MetadataModules.IMAGE_PLANE, imageIds[0]).pixelSpacing
  );
  const imagesAtPosition: number[] = [];
  let last: SlicePosition;

  for (const position of positions) {
    if (
      last &&
      position.depth - last.depth <= tolerance &&
      Math.hypot(position.x - last.x, position.y - last.y) <= tolerance
    ) {
      imagesAtPosition[imagesAtPosition.length - 1]++;
    } else {
      imagesAtPosition.push(1);
      last = position;
    }
  }

  const { length: count } = imagesAtPosition;
  const repeated = imagesAtPosition.filter((images) => images > 1).length;

  return count > 1 && repeated > count / 2 ? count : undefined;
}

/** @internal Whether each group of images has as many slices as the others,
 * from the same first position to the same last one. */
export function haveSameSliceRange(imageIdGroups: string[][]): boolean {
  const { pixelSpacing } =
    metaData.get(MetadataModules.IMAGE_PLANE, imageIdGroups[0][0]) ?? {};
  const tolerance = inPlaneTolerance(pixelSpacing);
  const [first, ...others] = imageIdGroups.map(readSlicePositions);
  const isSamePlace = (a: SlicePosition, b: SlicePosition) =>
    Math.hypot(a.depth - b.depth, a.x - b.x, a.y - b.y) <= tolerance;

  return (
    !!first &&
    others.every(
      (positions) =>
        positions?.length === first.length &&
        isSamePlace(positions[0], first[0]) &&
        isSamePlace(positions[positions.length - 1], first[first.length - 1])
    )
  );
}

type SliceGrid = {
  status: 'regular' | 'uneven' | 'displaced' | 'unknown';
  /** How far an image lies from its place on the even grid, in mm. */
  drift: number;
  /** The distance between two slices of the even grid, in mm. */
  spacing: number;
};

/** @internal Explicit planar mounts have historically allowed uneven
 * slice gaps. Distinguish those from a displacement within the plane. */
export function sliceGridStatus(imageIds: string[]): SliceGrid['status'] {
  return measureSliceGrid(imageIds).status;
}

/** @internal Compares the positions of images with the even grid that the
 * volume loader makes of them. */
export function measureSliceGrid(imageIds: string[]): SliceGrid {
  if (imageIds.length === 1) return { status: 'regular', drift: 0, spacing: 0 };
  const positions = readSlicePositions(imageIds);

  if (!positions) return { status: 'unknown', drift: 0, spacing: 0 };

  const { pixelSpacing } = metaData.get(
    MetadataModules.IMAGE_PLANE,
    imageIds[0]
  );
  const steps = positions.length - 1;
  const first = positions[0];
  const last = positions[steps];
  const spacing = (last.depth - first.depth) / steps;

  if (!(spacing > 0)) return { status: 'uneven', drift: Infinity, spacing };

  // Test each origin against the same affine the loader builds from the
  // endpoints. A sideways jump and return is invisible to a gap check.
  // TODO: Support per-slice geometry correction like 3D Slicer's acquisition
  // transform. Until then, decline reconstruction when one affine cannot
  // represent the recorded slice positions within the in-plane tolerance.
  const dx = (last.x - first.x) / steps;
  const dy = (last.y - first.y) / steps;
  const tolerance = inPlaneTolerance(pixelSpacing);
  let even = true;
  let furthest = 0;
  for (let index = 1; index <= steps; index++) {
    const { depth, x, y } = positions[index];
    const gap = depth - positions[index - 1].depth;

    // Gaps that are each almost right can still add up.
    const offset = depth - first.depth - index * spacing;

    if (offset > furthest) furthest = offset;
    else if (-offset > furthest) furthest = -offset;

    if (Math.abs(gap - spacing) > spacing * SLICE_SPACING_TOLERANCE) {
      even = false;
    }
    if (
      Math.hypot(x - first.x - index * dx, y - first.y - index * dy) > tolerance
    ) {
      // A missing slice also changes the lateral distance traveled along
      // a tilted acquisition. Test the actual depth before classifying it
      // as a sideways jump. The index-based affine is still unsuitable.
      const step = (depth - first.depth) / spacing;
      if (
        Math.hypot(x - first.x - step * dx, y - first.y - step * dy) > tolerance
      ) {
        return { status: 'displaced', drift: furthest, spacing };
      }
      even = false;
    }
  }

  return { status: even ? 'regular' : 'uneven', drift: furthest, spacing };
}

/** @internal Whether the even volume of some images shows each of them near the
 * place where it was acquired (`getMaxLayerDrift`), as a layer has to. The images
 * form a regular grid, whose gaps are each almost the same, and the differences
 * of the gaps do not add up. */
export function holdsImagesNearTheirPlace(imageIds: string[]): boolean {
  const { status, drift, spacing } = measureSliceGrid(imageIds);

  return status === 'regular' && drift <= getMaxLayerDrift(spacing);
}

/** @internal Whether images lie where the grid of a volume puts them, with the
 * tolerances of `holdsImagesNearTheirPlace`: `slices` has the image of each slice, and
 * nothing for a slice without an image, as in a dimension group with a gap. */
export function areSlicesOnGrid(
  slices: (string | undefined)[],
  {
    origin,
    spacing,
    direction,
  }: Pick<IImageVolume, 'origin' | 'spacing' | 'direction'>
): boolean {
  const step = [6, 7, 8].map((i) => direction[i] * spacing[2]) as Point3;
  const normal = acquisitionNormal(direction);
  const separation = vec3.dot(normal, step);
  // Before the first image, the grid itself is the neighbour.
  let last = { slice: 0, depth: 0 };

  for (const [slice, imageId] of slices.entries()) {
    if (!imageId) continue;
    const { imagePositionPatient, pixelSpacing } =
      metaData.get(MetadataModules.IMAGE_PLANE, imageId) ?? {};

    if (imagePositionPatient?.length !== 3) return false;

    const place = vec3.sub(vec3.create(), imagePositionPatient, origin);
    const depth = vec3.dot(place, normal);
    const gap = (slice - last.slice) * separation;

    if (
      !(
        Math.abs(depth - last.depth - gap) <=
          separation * SLICE_SPACING_TOLERANCE &&
        Math.abs(depth - slice * separation) <= getMaxLayerDrift(separation)
      )
    ) {
      return false;
    }

    vec3.scaleAndAdd(place, place, step, -depth / separation);
    if (vec3.length(place) > inPlaneTolerance(pixelSpacing)) return false;
    last = { slice, depth };
  }

  return true;
}
