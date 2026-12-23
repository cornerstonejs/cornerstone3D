import { vec3 } from 'gl-matrix';
import makeVolumeMetadata from './makeVolumeMetadata';
import sortImageIdsAndGetSpacing from './sortImageIdsAndGetSpacing';
import splitImageIdsBy4DTags from './splitImageIdsBy4DTags';
import { inPlaneTolerance } from '../internal/sliceGrid';
import type { ImageVolumeProps, Mat3, Metadata, Point3 } from '../types';
import cache from '../cache/cache';
import { getVolumeDataType } from '../cache/volumeDataType';
import { getNumCompsFromPhotometricInterpretation } from './getImageDataMetadata';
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
  // A tilted acquisition advances along the table, not necessarily along
  // the plane normal. Preserve that in-plane displacement in the k step of
  // the affine, so the same pixel in an image and its labelmap maps to the
  // same world point in a reconstruction. Ignore position rounding noise.
  const sliceAxis = vec3.clone(scanAxisNormal);
  if (numFrames > 1 && zSpacing > 0) {
    const last = metaData.get(
      MetadataModules.IMAGE_PLANE,
      sortedImageIds[numFrames - 1]
    )?.imagePositionPatient;
    if (last && origin) {
      const delta = vec3.sub(vec3.create(), last, origin);
      const height = vec3.dot(delta, scanAxisNormal);
      const lateral = Math.hypot(
        vec3.dot(delta, rowCosineVec),
        vec3.dot(delta, colCosineVec)
      );
      if (height > 0 && lateral > inPlaneTolerance(pixelSpacing)) {
        vec3.normalize(sliceAxis, delta);
        spacing[2] = vec3.length(delta) / (numFrames - 1);
      }
    }
  }
  const direction = [...rowCosineVec, ...colCosineVec, ...sliceAxis] as Mat3;

  return { dimensions, spacing, origin, direction, sortedImageIds };
}

/**
 * How many values a voxel of a volume has: 3 for images in colour, else 1. The
 * loader decodes YBR and palette images to RGB, and a volume leaves out the alpha
 * value of an RGBA image. A decoded image tells more than the header, because a
 * loader can also keep the indices of a palette.
 */
function getVolumeNumberOfComponents(
  imageIds: string[],
  { PhotometricInterpretation }: Metadata
): number {
  if (PhotometricInterpretation === 'RGB') {
    return 3;
  }

  for (const imageId of imageIds) {
    const { numberOfComponents } = cache.getImage(imageId)?.voxelManager ?? {};

    if (numberOfComponents) {
      return numberOfComponents > 1 ? 3 : 1;
    }
  }

  return getNumCompsFromPhotometricInterpretation(PhotometricInterpretation);
}

/**
 * Refuses images that their headers divide into several dimension groups, such as
 * all the time points of a 4D series. A 3D volume has one image for each slice.
 * The images of more groups lie on the same slices, and one after the other they
 * make a grid that looks like a real one, with too many slices too close together.
 *
 * Images whose headers have not arrived, or do not tell them apart, pass.
 */
function assertOneDimensionGroup(imageIds: string[], volumeId: string): void {
  // One image of a multiframe file stands for all its frames in the split.
  if (imageIds.length < 2) {
    return;
  }

  const { imageIdGroups, splittingTag } = splitImageIdsBy4DTags(imageIds);
  // The split of a multiframe file names all its frames, also for the images of
  // one time slot.
  const given = new Set(imageIds);
  const groupCount = imageIdGroups.filter((group) =>
    group.some((imageId) => given.has(imageId))
  ).length;

  if (groupCount > 1) {
    throw new Error(
      `Volume ${volumeId} cannot be 3D: its ${imageIds.length} images are ${groupCount} dimension groups of a 4D series (${splittingTag}). Give the volume an id with the scheme cornerstoneStreamingDynamicImageVolume: to open all of them, or pass the images of one group (utilities.splitImageIdsBy4DTags).`
    );
  }
}

/**
 * Generates volume properties from a list of image IDs.
 *
 * @param imageIds - An array of image IDs.
 * @param volumeId - The ID of the volume.
 * @returns The generated ImageVolumeProps object.
 * @throws when the images are several dimension groups of a 4D series
 */
function generateVolumePropsFromImageIds(
  imageIds: string[],
  volumeId: string
): ImageVolumeProps {
  assertOneDimensionGroup(imageIds, volumeId);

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
    numberOfComponents: getVolumeNumberOfComponents(
      sortedImageIds,
      volumeMetadata
    ),
  };
}

export {
  assertOneDimensionGroup,
  generateVolumePropsFromImageIds,
  getVolumeGeometryFromImageIds,
};
