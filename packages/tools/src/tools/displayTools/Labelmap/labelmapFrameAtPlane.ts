import {
  ImageVolume,
  metaData,
  utilities,
  type Types,
} from '@cornerstonejs/core';
import { layIntoPlane } from '@cornerstonejs/core/utilities/layIntoPlane';
import { getOrCreateLabelmapVolume } from '../../../stateManagement/segmentation/helpers/labelmapSegmentationState';
import {
  getUnevenFramesForViewport,
  type UnevenLabelmapFrames,
} from '../../../stateManagement/segmentation/labelmapModel/unevenLabelmapFrames';
import type { LabelmapLayer } from '../../../types/LabelmapTypes';
import type { SliceRenderingCamera } from './volumeLabelmapSliceData';

/** What to cut of a labelmap for a plane. */
export type LabelmapToCut = {
  volume: Types.IImageVolume;
  /** True where the labelmap has no frame, so its layer shows nothing. */
  isBeside?: boolean;
};

/** The volume of one slice that was made last of some frames. */
const lastFrameVolumes = new WeakMap<
  UnevenLabelmapFrames,
  { key: string; volume: Types.IImageVolume }
>();

/**
 * The volume that a labelmap is cut from at the plane of a view.
 *
 * The frames of a series with missing or uneven slices make no evenly spaced
 * volume (`getUnevenFramesForViewport`). The labelmap then gives the frame of
 * the image that lies on the plane as a volume of one slice, by the rule by
 * which core draws such a series as a layer (`ImagesByPlace`), so the mask
 * shows on the images that it was made on.
 */
export function getLabelmapToCut(
  layer: LabelmapLayer,
  viewport: Types.IViewport,
  camera: SliceRenderingCamera
): LabelmapToCut | undefined {
  const frames = getUnevenFramesForViewport(layer, viewport);
  const index = frames?.places.getImageIdIndex(camera, undefined, -1);

  if (!frames || index === -1) {
    const volume = getOrCreateLabelmapVolume(layer, viewport);

    return volume && { volume };
  }

  // An empty cut needs the type of the voxels only.
  return index === undefined
    ? { volume: getFrameVolume(frames, 0, camera), isBeside: true }
    : { volume: getFrameVolume(frames, index, camera) };
}

/**
 * One frame as a volume of one slice on the plane of the view. The frame may
 * be turned a little against it, and lies up to half a slice beside it.
 */
function getFrameVolume(
  frames: UnevenLabelmapFrames,
  index: number,
  { focalPoint, viewPlaneNormal }: SliceRenderingCamera
): Types.IImageVolume {
  const imageId = frames.imageIds[index];
  const source = frames.sources[index];
  const volumeId = `labelmapFrame:${imageId}`;
  const position: Types.Point3 = metaData.get(
    'imagePlaneModule',
    source
  ).imagePositionPatient;
  const depth = [0, 1, 2].reduce(
    (sum, axis) =>
      sum + (focalPoint[axis] - position[axis]) * viewPlaneNormal[axis],
    0
  );
  const onPlane = position.map(
    (value, axis) => value + depth * viewPlaneNormal[axis]
  ) as Types.Point3;
  // A pan moves the focal point in the plane, which rounds the depth.
  const key = [
    volumeId,
    ...viewPlaneNormal,
    ...onPlane.map((v) => v.toFixed(6)),
  ].join('|');
  const last = lastFrameVolumes.get(frames);

  if (last?.key === key) {
    return last.volume;
  }

  const { dimensions, direction, metadata, spacing } =
    utilities.generateVolumePropsFromImageIds([source], volumeId);
  const laid = layIntoPlane(
    {
      xDirection: [direction[0], direction[1], direction[2]],
      yDirection: [direction[3], direction[4], direction[5]],
      spacing: [spacing[0], spacing[1]],
    },
    viewPlaneNormal
  );
  const { dataType } = utilities.generateVolumePropsFromImageIds(
    [imageId],
    volumeId
  );
  const volume = new ImageVolume({
    volumeId,
    dataType,
    metadata,
    dimensions,
    direction: [
      ...laid.xDirection,
      ...laid.yDirection,
      ...laid.zDirection,
    ] as unknown as Types.Mat3,
    spacing: [laid.spacing[0], laid.spacing[1], spacing[2]],
    origin: onPlane,
    imageIds: [imageId],
    referencedImageIds: [source],
  });

  lastFrameVolumes.set(frames, { key, volume });

  return volume;
}
