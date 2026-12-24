import { ImageVolume, utilities, type Types } from '@cornerstonejs/core';
import { getOrCreateLabelmapVolume } from '../../../stateManagement/segmentation/helpers/labelmapSegmentationState';
import {
  getFrameIndexAtPlane,
  getUnevenFramesForViewport,
  layFrameOnPlane,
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
 * the image that lies on the plane as a volume of one slice
 * (`getFrameIndexAtPlane`), so the mask shows on the images that it was made on.
 */
export function getLabelmapToCut(
  layer: LabelmapLayer,
  viewport: Types.IViewport,
  camera: SliceRenderingCamera
): LabelmapToCut | undefined {
  const frames = getUnevenFramesForViewport(layer, viewport);
  const index = frames && getFrameIndexAtPlane(layer, frames, viewport, camera);

  if (!frames || index === -1) {
    const volume = getOrCreateLabelmapVolume(layer, viewport);

    return volume && { volume };
  }

  // An empty cut needs the type of the voxels only.
  return index === undefined
    ? { volume: getFrameVolume(frames, 0, camera), isBeside: true }
    : { volume: getFrameVolume(frames, index, camera) };
}

/** One frame as a volume of one slice on the plane of the view. */
function getFrameVolume(
  frames: UnevenLabelmapFrames,
  index: number,
  camera: SliceRenderingCamera
): Types.IImageVolume {
  const imageId = frames.imageIds[index];
  const source = frames.sources[index];
  const volumeId = `labelmapFrame:${imageId}`;
  const { origin, direction, spacing } = layFrameOnPlane(source, camera);
  // A pan moves the focal point in the plane, which rounds the depth.
  const key = [
    volumeId,
    ...camera.viewPlaneNormal,
    ...origin.map((v) => v.toFixed(6)),
  ].join('|');
  const last = lastFrameVolumes.get(frames);

  if (last?.key === key) {
    return last.volume;
  }

  const { dimensions, metadata } = utilities.generateVolumePropsFromImageIds(
    [source],
    volumeId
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
    direction,
    spacing,
    origin,
    imageIds: [imageId],
    referencedImageIds: [source],
  });

  lastFrameVolumes.set(frames, { key, volume });

  return volume;
}
