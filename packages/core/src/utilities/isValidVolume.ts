import { vec3 } from 'gl-matrix';
import * as metaData from '../metaData';
import { MetadataModules } from '../enums';
import isEqual from './isEqual';

/**
 * Checks if the given imageIds form a valid volume. A volume is considered valid if all imageIds
 * have the same series instance UID, modality, columns, rows, image orientation patient, and pixel
 * spacing, and if their positions lie on an evenly spaced grid along the scan axis.
 *
 * @param imageIds - The imageIds to check.
 * @returns true if the imageIds form a valid volume, false otherwise.
 */
function isValidVolume(imageIds: string[]): boolean {
  if (!imageIds.length) {
    return false;
  }

  const imageId0 = imageIds[0];

  const generalSeries = metaData.get(MetadataModules.GENERAL_SERIES, imageId0);
  if (!generalSeries) {
    return false;
  }
  const { modality, seriesInstanceUID } = generalSeries;

  const imagePlane = metaData.get(MetadataModules.IMAGE_PLANE, imageId0);
  if (!imagePlane) {
    return false;
  }
  const {
    imageOrientationPatient,
    pixelSpacing,
    frameOfReferenceUID,
    columns,
    rows,
    usingDefaultValues,
  } = imagePlane;

  if (usingDefaultValues) {
    return false;
  }

  const baseMetadata = {
    modality,
    imageOrientationPatient,
    pixelSpacing,
    frameOfReferenceUID,
    columns,
    rows,
    seriesInstanceUID,
  };

  let validVolume = true;

  for (let i = 0; i < imageIds.length; i++) {
    const imageId = imageIds[i];
    const general = metaData.get(MetadataModules.GENERAL_SERIES, imageId);
    const plane = metaData.get(MetadataModules.IMAGE_PLANE, imageId);
    if (!general || !plane) {
      validVolume = false;
      break;
    }
    const { modality, seriesInstanceUID } = general;
    const { imageOrientationPatient, pixelSpacing, columns, rows } = plane;

    if (seriesInstanceUID !== baseMetadata.seriesInstanceUID) {
      validVolume = false;
      break;
    }

    if (modality !== baseMetadata.modality) {
      validVolume = false;
      break;
    }

    if (columns !== baseMetadata.columns) {
      validVolume = false;
      break;
    }

    if (rows !== baseMetadata.rows) {
      validVolume = false;
      break;
    }

    if (
      !isEqual(imageOrientationPatient, baseMetadata.imageOrientationPatient)
    ) {
      validVolume = false;
      break;
    }

    if (!isEqual(pixelSpacing, baseMetadata.pixelSpacing)) {
      validVolume = false;
      break;
    }
  }

  return (
    validVolume &&
    framesAlignWithVolumeGrid(imageIds, baseMetadata.imageOrientationPatient)
  );
}

/**
 * Checks that every image lies within half a slice of the evenly spaced grid
 * the volume is built on.
 *
 * The volume is built on a single spacing, laid out as sortImageIdsAndGetSpacing
 * does. For most schemes the images are sorted along the scan axis and the
 * spacing is the distance between the first and last of them divided by the
 * number of gaps. For `wadouri`, only the first and middle images are known up
 * front, so the given order is kept (reversed when it runs against the scan
 * axis) and the spacing is the distance between those two images divided by the
 * slices between them (see calculateSpacingBetweenImageIds). On an unevenly
 * spaced stack, slice k of the volume is then not image k: an image more than
 * half a slice off its grid position is drawn, and edited, at a neighbouring
 * slice.
 *
 * A `wadouri` volume keeps its images in the reversed order when it reversed
 * them, and those imageIds can be checked again later. The middle image of that
 * order can differ from the middle image of the given one, so a reversed stack
 * must also fit the grid it would be laid on from the reversed order. A stack
 * that passes is then accepted again when its stored imageIds are checked.
 *
 * Images without a position are skipped. A stack whose images all share one
 * position along the scan axis is accepted: the spacing then falls back to the
 * slice metadata, so there is no grid to check against. A stack whose sampled
 * images share a position while others do not is rejected, as the fallback
 * spacing does not place those others.
 *
 * @param imageIds - The imageIds to check.
 * @param imageOrientationPatient - The orientation shared by all the images.
 * @returns false if an image is more than half a slice off the grid.
 */
function framesAlignWithVolumeGrid(
  imageIds: string[],
  imageOrientationPatient: number[]
): boolean {
  if (imageIds.length < 3 || !imageOrientationPatient) {
    return true;
  }

  const rowCosine = vec3.fromValues(
    imageOrientationPatient[0],
    imageOrientationPatient[1],
    imageOrientationPatient[2]
  );
  const columnCosine = vec3.fromValues(
    imageOrientationPatient[3],
    imageOrientationPatient[4],
    imageOrientationPatient[5]
  );
  const scanAxis = vec3.cross(vec3.create(), rowCosine, columnCosine);

  // Each image's distance along the scan axis, undefined without a position.
  const distances = imageIds.map((imageId) => {
    const position = metaData.get(
      MetadataModules.IMAGE_PLANE,
      imageId
    )?.imagePositionPatient;

    return position
      ? vec3.dot(
          vec3.fromValues(position[0], position[1], position[2]),
          scanAxis
        )
      : undefined;
  });

  const positioned = distances.filter((distance) => distance !== undefined);

  if (positioned.length < 2) {
    return true;
  }

  if (positioned.every((distance) => distance === positioned[0])) {
    return true;
  }

  if (imageIds[0].split(':')[0] === 'wadouri') {
    return wadouriSlicesAlign(distances);
  }

  const slices = [...positioned].sort((a, b) => a - b);

  if (slices.length < 3) {
    return true;
  }

  return slicesAlign(
    slices,
    (slices[slices.length - 1] - slices[0]) / (slices.length - 1)
  );
}

/**
 * Checks a `wadouri` stack, in the given order, against the grid the volume
 * builder lays it on: spaced by the first and middle images, and reversed when
 * the first image lies beyond the middle one. A reversed stack is also checked
 * in the reversed order it is stored in, as a later check reads that order.
 *
 * @param distances - Each image's distance along the scan axis, in order.
 * @returns false if an image is more than half a slice off the grid, or if the
 * first and middle images give no spacing while the images move.
 */
function wadouriSlicesAlign(distances: (number | undefined)[]): boolean {
  const grid = wadouriGrid(distances);

  if (!grid) {
    return true;
  }

  if (!slicesAlign(grid.slices, grid.spacing)) {
    return false;
  }

  if (grid.slices === distances) {
    return true;
  }

  const storedGrid = wadouriGrid(grid.slices);

  return !storedGrid || slicesAlign(storedGrid.slices, storedGrid.spacing);
}

/**
 * The grid the volume builder lays a `wadouri` stack on, in the given order.
 *
 * @param distances - Each image's distance along the scan axis, in order.
 * @returns The images in volume slice order and the spacing between slices, or
 * undefined when the first or middle image has no position.
 */
function wadouriGrid(
  distances: (number | undefined)[]
): { slices: (number | undefined)[]; spacing: number } | undefined {
  const middleIndex = Math.floor(distances.length / 2);
  const first = distances[0];
  const middle = distances[middleIndex];

  if (first === undefined || middle === undefined) {
    return undefined;
  }

  return {
    slices: first > middle ? [...distances].reverse() : distances,
    spacing: Math.abs(middle - first) / middleIndex,
  };
}

/**
 * Relative tolerance on the half-slice limit, for floating-point rounding in the
 * grid positions. Far below any real misplacement of a slice.
 */
const HALF_SLICE_RELATIVE_TOLERANCE = 1e-9;

/**
 * Checks that each slice lies within half a spacing of its grid position,
 * counted from the first slice. Slices without a position are skipped.
 *
 * @param slices - Distances along the scan axis, in volume slice order.
 * @param spacing - The spacing between volume slices.
 * @returns false if the spacing is not positive or a slice is off the grid.
 */
function slicesAlign(slices: (number | undefined)[], spacing: number): boolean {
  const origin = slices[0];

  if (origin === undefined) {
    return true;
  }

  if (!(spacing > 0)) {
    return false;
  }

  // A slice exactly half a spacing off its grid position is on the boundary
  // the check allows; the tolerance keeps rounding from rejecting it.
  const limit = (spacing / 2) * (1 + HALF_SLICE_RELATIVE_TOLERANCE);

  return slices.every(
    (distance, index) =>
      distance === undefined ||
      Math.abs(distance - (origin + index * spacing)) <= limit
  );
}

export { isValidVolume };
