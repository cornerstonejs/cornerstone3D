import { vec3 } from 'gl-matrix';
import makeVolumeMetadata from './makeVolumeMetadata';
import sortImageIdsAndGetSpacing from './sortImageIdsAndGetSpacing';
import type { ImageVolumeProps, Mat3, Point3 } from '../types';
import { getVolumeDataType } from '../cache/volumeDataType';
import * as metaData from '../metaData';
import { MetadataModules } from '../enums';

/**
 * The geometry of the volume that a series of images makes, from their
 * metadata only: no pixel is loaded. It reads the `imagePlaneModule` of the
 * images: `imageOrientationPatient`, `pixelSpacing`, `rows` and `columns` of
 * the first image, and `imagePositionPatient` of each image, by which the
 * images are sorted along the scan axis and their spacing is measured.
 *
 * @param imageIds - The image ids of the series.
 * @returns The dimensions, the spacing, the origin and the direction of the
 * volume, and its image ids in the order of its slices.
 */
function getVolumeGeometryFromImageIds(imageIds: string[]): {
  dimensions: Point3;
  spacing: Point3;
  origin: Point3;
  direction: Mat3;
  sortedImageIds: string[];
} {
  const { imageOrientationPatient, pixelSpacing, columns, rows } = metaData.get(
    MetadataModules.IMAGE_PLANE,
    imageIds[0]
  );

  const rowCosineVec = vec3.fromValues(
    imageOrientationPatient[0],
    imageOrientationPatient[1],
    imageOrientationPatient[2]
  );
  const colCosineVec = vec3.fromValues(
    imageOrientationPatient[3],
    imageOrientationPatient[4],
    imageOrientationPatient[5]
  );

  const scanAxisNormal = vec3.create();
  vec3.cross(scanAxisNormal, rowCosineVec, colCosineVec);

  const { zSpacing, origin, sortedImageIds } = sortImageIdsAndGetSpacing(
    imageIds,
    scanAxisNormal
  );

  const numFrames = imageIds.length;

  // Spacing goes [1] then [0], as [1] is column spacing (x) and [0] is row spacing (y)
  const spacing = [pixelSpacing[1], pixelSpacing[0], zSpacing] as Point3;
  const dimensions = [columns, rows, numFrames].map((it) =>
    Math.floor(it)
  ) as Point3;
  const direction = [
    ...rowCosineVec,
    ...colCosineVec,
    ...scanAxisNormal,
  ] as Mat3;

  return { dimensions, spacing, origin, direction, sortedImageIds };
}

/**
 * Generates volume properties from a list of image IDs.
 *
 * @param imageIds - An array of image IDs.
 * @param volumeId - The ID of the volume.
 * @returns The generated ImageVolumeProps object.
 */
function generateVolumePropsFromImageIds(
  imageIds: string[],
  volumeId: string
): ImageVolumeProps {
  const volumeMetadata = makeVolumeMetadata(imageIds);
  const { dimensions, spacing, origin, direction, sortedImageIds } =
    getVolumeGeometryFromImageIds(imageIds);

  return {
    dimensions,
    spacing,
    origin,
    dataType: getVolumeDataType(sortedImageIds, volumeMetadata),
    direction,
    metadata: volumeMetadata,
    imageIds: sortedImageIds,
    volumeId,
    voxelManager: null,
    numberOfComponents:
      volumeMetadata.PhotometricInterpretation === 'RGB' ? 3 : 1,
  };
}

export { generateVolumePropsFromImageIds, getVolumeGeometryFromImageIds };
