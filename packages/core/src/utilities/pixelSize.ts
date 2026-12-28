import * as metaData from '../metaData';
import { CalibrationTypes, MetadataModules } from '../enums';
import type { IImageCalibration, ImagePlaneModule } from '../types';

/**
 * Whether the file of an image states the size of its pixels.
 *
 * A provider fills in 1 x 1 for a file without a pixel spacing, and says so
 * with `hasPixelSpacing: false`. A provider of an application may not have
 * that field. Then a spacing of 1 x 1 counts as filled in when
 * `usingDefaultValues` is set, which can also be about a missing position or
 * orientation, so a real 1 x 1 mm is only told apart by the field.
 *
 * @param plane - The image plane module of the image.
 * @param spacing - The spacing along a row and along a column, for a volume,
 * which has its own. The one of the plane by default.
 */
export function planeHasPixelSpacing(
  plane: ImagePlaneModule | undefined,
  [columnPixelSpacing, rowPixelSpacing]: ArrayLike<number> &
    Iterable<number> = [plane?.columnPixelSpacing, plane?.rowPixelSpacing]
): boolean {
  if (![columnPixelSpacing, rowPixelSpacing].every(isLength)) {
    return false;
  }

  return (
    plane?.hasPixelSpacing ??
    (!plane?.usingDefaultValues ||
      columnPixelSpacing !== 1 ||
      rowPixelSpacing !== 1)
  );
}

const isLength = (value: number) => Number.isFinite(value) && value > 0;

/**
 * The size in mm of a pixel of an image along a row and along a column, as the
 * measurement tools use it: the pixel spacing of the file, or the calibration
 * of the image (`calibratedPixelSpacingMetadataProvider`), whose `scale` counts
 * on top of the spacing. Undefined when the file states no pixel spacing and
 * nobody calibrated the image, and for an image that is marked as
 * uncalibrated: its lengths are numbers of pixels.
 *
 * @param imageId - The image id.
 * @param plane - The image plane module of the image, when it is at hand.
 * @returns The size along a row and along a column, or undefined.
 */
export default function getCalibratedPixelSize(
  imageId: string,
  plane: ImagePlaneModule | undefined = metaData.get(
    MetadataModules.IMAGE_PLANE,
    imageId
  )
): [number, number] | undefined {
  const calibration = metaData.get('calibratedPixelSpacing', imageId) as
    | IImageCalibration
    | undefined;

  if (calibration?.type === CalibrationTypes.UNCALIBRATED) {
    return;
  }

  const { scale, columnPixelSpacing, rowPixelSpacing } = calibration ?? {};
  const isCalibrated =
    isLength(scale) || [columnPixelSpacing, rowPixelSpacing].every(isLength);

  if (!isCalibrated && !planeHasPixelSpacing(plane)) {
    return;
  }

  return [
    (columnPixelSpacing || plane?.columnPixelSpacing || 1) / (scale || 1),
    (rowPixelSpacing || plane?.rowPixelSpacing || 1) / (scale || 1),
  ];
}
