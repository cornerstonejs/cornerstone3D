import { sliceGridStatus } from '../internal/sliceGrid';
import * as metaData from '../metaData';
import { MetadataModules } from '../enums';
import isEqual from './isEqual';
import { hasUnusableFrame } from './imageFrame';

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

  if (usingDefaultValues || hasUnusableFrame(imagePlane)) {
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
 * wrong. The origins must also advance linearly in the image plane. A
 * consistent gantry tilt is a regular grid. One image is a grid of one slice.
 *
 * A planar viewport asks this before it moves a display set from its images
 * to the volume by itself (a turn, a slab, a tool that needs the volume).
 *
 * @param imageIds - The image ids of the series.
 * @returns Whether the images are the slices of one regular grid.
 */
function isRegularVolumeGrid(imageIds: string[]): boolean {
  if (!isValidVolume(imageIds)) {
    return false;
  }

  return sliceGridStatus(imageIds) === 'regular';
}

export { isValidVolume, isRegularVolumeGrid };
