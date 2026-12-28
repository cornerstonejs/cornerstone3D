import {
  cache,
  ImageVolume,
  metaData,
  utilities,
  type Types,
} from '@cornerstonejs/core';
import type { ViewedPlane } from '@cornerstonejs/core/utilities/imagesByPlace';
import { layIntoPlane } from '@cornerstonejs/core/utilities/layIntoPlane';
import vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import { drawThroughImages } from './mergedLabelmap';
import type { ShownLabelmap } from './shownLabelmap';

/** A mask image on the plane of a pane. */
type LaidFrame = {
  key: string;
  /** To cut it as any other labelmap. */
  volume: Types.IImageVolume;
  /** To find a pixel, with a normal of 1 mm. */
  imageData: vtkImageData;
};

/** Where a mask image was laid last. */
const laidFrames = new WeakMap<Types.IImage, LaidFrame>();

/**
 * Lays a mask image on the plane of a pane that draws another series or a
 * reconstruction. The image may be turned a little against the plane, and lies up
 * to half a slice beside it. Core draws the image of a layer in the same way.
 *
 * @param shown - The mask image that the pane shows
 */
export function layFrame(
  { drawnImageId: imageId, source, position: drawnAt }: ShownLabelmap,
  { focalPoint, viewPlaneNormal }: ViewedPlane
): LaidFrame | undefined {
  const image = cache.getImage(imageId);
  const position: Types.Point3 =
    drawnAt ?? metaData.get('imagePlaneModule', source)?.imagePositionPatient;

  if (!image || !position) return;
  const depth = [0, 1, 2].reduce(
    (sum, axis) =>
      sum + (focalPoint[axis] - position[axis]) * viewPlaneNormal[axis],
    0
  );
  const origin = [0, 1, 2].map(
    (axis) => position[axis] + depth * viewPlaneNormal[axis]
  ) as Types.Point3;
  // A pan moves the focal point in the plane, which rounds the depth.
  const key = [
    source,
    ...viewPlaneNormal,
    ...origin.map((v) => v.toFixed(6)),
  ].join('|');
  const last = laidFrames.get(image);

  if (last?.key === key) return last;

  const volumeId = `labelmapFrame:${imageId}`;
  const { dimensions, direction, spacing, metadata } =
    utilities.generateVolumePropsFromImageIds([source], volumeId);
  const { dataType } = utilities.generateVolumePropsFromImageIds(
    [imageId],
    volumeId
  );
  const laid = layIntoPlane(
    {
      xDirection: [direction[0], direction[1], direction[2]],
      yDirection: [direction[3], direction[4], direction[5]],
      spacing: [spacing[0], spacing[1]],
    },
    viewPlaneNormal
  );
  const turned = [
    ...laid.xDirection,
    ...laid.yDirection,
    ...laid.zDirection,
  ] as unknown as Types.Mat3;
  const imageData = vtkImageData.newInstance();

  imageData.setDimensions([dimensions[0], dimensions[1], 1]);
  imageData.setOrigin(origin);
  imageData.setDirection(turned);
  imageData.setSpacing([laid.spacing[0], laid.spacing[1], 1]);

  const volume = new ImageVolume({
    volumeId,
    dataType,
    metadata,
    dimensions,
    direction: turned,
    spacing: [laid.spacing[0], laid.spacing[1], spacing[2]],
    origin,
    imageIds: [imageId],
    referencedImageIds: [source],
  });
  const frame: LaidFrame = { key, imageData, volume };

  // A stroke in progress draws its marks over the mask image.
  drawThroughImages(volume, [
    { voxelManager: volume.voxelManager, imageIds: [imageId] },
  ]);
  laidFrames.set(image, frame);

  return frame;
}
