import { vec3 } from 'gl-matrix';
import * as metaData from '../metaData';
import { MetadataModules } from '../enums';
import isEqual from './isEqual';

/**
 * How far the gap between two neighbouring slices may be from the slice
 * spacing of the volume, as a fraction of that spacing, for the images to
 * count as a regular grid. It is the tolerance by which
 * `isReconstructableInstances` of `@cornerstonejs/metadata` and OHIF take a
 * series as reconstructable.
 */
const SLICE_SPACING_TOLERANCE = 0.2;

/**
 * Checks if the given imageIds form a valid volume. A volume is considered valid if all imageIds
 * have the same series instance UID, modality, columns, rows, image orientation patient, and pixel
 * spacing.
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

  return validVolume;
}

/**
 * Whether the images are the slices of one regular grid, so that the volume
 * that the volume loader makes of them shows them where they are: they form
 * a valid volume (`isValidVolume`), each has an image position, and along the
 * scan axis every gap between two neighbouring positions is within 20% of
 * the slice spacing of the volume, which the loader takes as the mean gap
 * (`calculateSpacingBetweenImageIds`). So a series with uneven slice spacing,
 * with a missing slice or with two images at one position is refused: the
 * loader would stack its images at even steps and a reformat of it would be
 * wrong. One image is a grid of one slice.
 *
 * A planar viewport asks this before it moves a display set from its images
 * to the volume by itself (`PlanarViewport.ensureVolume`, a turn, a slab).
 *
 * @param imageIds - The image ids of the series.
 * @returns Whether the images are the slices of one regular grid.
 */
function isRegularVolumeGrid(imageIds: string[]): boolean {
  if (!isValidVolume(imageIds)) {
    return false;
  }

  if (imageIds.length === 1) {
    return true;
  }

  const { imageOrientationPatient } = metaData.get(
    MetadataModules.IMAGE_PLANE,
    imageIds[0]
  );

  if (!imageOrientationPatient || imageOrientationPatient.length !== 6) {
    return false;
  }

  const scanAxis = vec3.cross(
    vec3.create(),
    vec3.fromValues(
      imageOrientationPatient[0],
      imageOrientationPatient[1],
      imageOrientationPatient[2]
    ),
    vec3.fromValues(
      imageOrientationPatient[3],
      imageOrientationPatient[4],
      imageOrientationPatient[5]
    )
  );
  const positions: number[] = [];

  for (const imageId of imageIds) {
    const position = metaData.get(
      MetadataModules.IMAGE_PLANE,
      imageId
    )?.imagePositionPatient;

    if (!position || position.length !== 3) {
      return false;
    }

    positions.push(
      vec3.dot(scanAxis, vec3.fromValues(position[0], position[1], position[2]))
    );
  }

  positions.sort((a, b) => a - b);

  const spacing =
    (positions[positions.length - 1] - positions[0]) / (positions.length - 1);

  if (!(spacing > 0)) {
    return false;
  }

  for (let index = 1; index < positions.length; index++) {
    const gap = positions[index] - positions[index - 1];

    if (Math.abs(gap - spacing) > spacing * SLICE_SPACING_TOLERANCE) {
      return false;
    }
  }

  return true;
}

export { isValidVolume, isRegularVolumeGrid };
