import {
  cache,
  ImageVolume,
  metaData,
  utilities,
  type Types,
} from '@cornerstonejs/core';
import { ImagesByPlace } from '@cornerstonejs/core/utilities/imagesByPlace';
import { vec3 } from 'gl-matrix';
import { getOrCreateLabelmapVolume } from '../../../stateManagement/segmentation/helpers/labelmapSegmentationState';
import { getLabelmapFrames } from '../../../stateManagement/segmentation/labelmapModel/labelmapImageIdMapping';
import { drawsSameGrid } from '../../../stateManagement/segmentation/labelmapModel/labelmapReconstruction';
import { oneImagePerSource } from '../../../stateManagement/segmentation/labelmapModel/mergedLabelmap';
import type { LabelmapLayer } from '../../../types/LabelmapTypes';
import type { SliceRenderingCamera } from './volumeLabelmapSliceData';

/** What to cut of a labelmap for a plane. */
export type LabelmapToCut = {
  volume: Types.IImageVolume;
  /** True where the labelmap has no frame, so its layer shows nothing. */
  isBeside?: boolean;
};

type UnevenFrames = {
  imageIds: string[];
  sources: string[];
  places: ImagesByPlace;
  /** The volume of one slice that was made last. */
  last?: { key: string; volume: Types.IImageVolume };
};

/** The frames of a list of mask images, or null when nothing says that their
 * sources are one series with missing or uneven slices. */
const framesByImageIds = new WeakMap<
  string[],
  { length: number; frames: UnevenFrames | null }
>();

/**
 * The volume that a labelmap is cut from at the plane of a view.
 *
 * The frames of a series with missing or uneven slices make no evenly spaced
 * volume: its slices would lie at other places than the images. The labelmap
 * then gives the frame of the image that lies on the plane as a volume of one
 * slice, by the rule by which core draws such a series as a layer
 * (`ImagesByPlace`), so the mask shows on the images that it was made on. A
 * viewport that draws the reconstruction of that series keeps its mask.
 */
export function getLabelmapToCut(
  layer: LabelmapLayer,
  viewport: Types.IViewport,
  camera: SliceRenderingCamera
): LabelmapToCut | undefined {
  const volume = getOrCreateLabelmapVolume(layer, viewport);
  // A volume that the library made of the frames holds them where they are, or
  // is the reconstruction that the viewport draws. One that the application
  // gave does not when its sources are known to be uneven.
  const uneven = volume
    ? layer.volumeId && getLabelmapFrames(layer)
    : oneImagePerSource(layer);
  const frames =
    uneven && (!volume || uneven.storageKind === 'stack')
      ? getUnevenFrames(uneven)
      : undefined;

  if (!frames || (volume && drawsSameGrid(volume, frames.sources, viewport))) {
    return volume && { volume };
  }

  const { places } = frames;
  const index = places.getImageIdIndex(camera, undefined, -1);

  if (index === -1) {
    return volume && { volume };
  }

  if (index === undefined) {
    // An empty cut needs the type of the voxels only.
    return { volume: getFrameVolume(frames, 0, 0, camera), isBeside: true };
  }

  const place = places.getPlaceOfImage(index, camera, undefined);

  return {
    volume: getFrameVolume(
      frames,
      index,
      place.state === 'shown' ? place.planeOffset : 0,
      camera
    ),
  };
}

function getUnevenFrames({
  imageIds,
  referencedImageIds,
}: LabelmapLayer): UnevenFrames | undefined {
  if (!(imageIds?.length > 1)) {
    return;
  }

  let known = framesByImageIds.get(imageIds);

  if (known?.length !== imageIds.length) {
    const sources = imageIds.map(
      (imageId, k) =>
        referencedImageIds?.[k] ??
        cache.getImage(imageId)?.referencedImageId ??
        imageId
    );
    const isPlaced = sources.every(
      (source) => metaData.get('imagePlaneModule', source)?.imagePositionPatient
    );

    known = {
      length: imageIds.length,
      frames:
        !isPlaced ||
        new Set(sources).size !== sources.length ||
        // Images that state no series can still lie on an even grid.
        !utilities.isValidVolume(sources) ||
        utilities.isRegularVolumeGrid(sources)
          ? null
          : { imageIds, sources, places: new ImagesByPlace(sources) },
    };

    if (isPlaced) {
      framesByImageIds.set(imageIds, known);
    }
  }

  return known.frames ?? undefined;
}

/** One frame as a volume of one slice, on the plane that the view shows. */
function getFrameVolume(
  frames: UnevenFrames,
  index: number,
  planeOffset: number,
  { viewPlaneNormal }: SliceRenderingCamera
): Types.IImageVolume {
  const imageId = frames.imageIds[index];
  const volumeId = `labelmapFrame:${imageId}`;
  const shift = vec3.scale(vec3.create(), viewPlaneNormal, planeOffset);
  const key = `${volumeId}|${shift.join(',')}`;

  if (frames.last?.key !== key) {
    const { dimensions, direction, metadata, origin, spacing } =
      utilities.generateVolumePropsFromImageIds(
        [frames.sources[index]],
        volumeId
      );
    const { dataType } = utilities.generateVolumePropsFromImageIds(
      [imageId],
      volumeId
    );

    frames.last = {
      key,
      volume: new ImageVolume({
        volumeId,
        dataType,
        metadata,
        dimensions,
        direction,
        spacing,
        origin: vec3.add(vec3.create(), origin, shift) as Types.Point3,
        imageIds: [imageId],
        referencedImageIds: [frames.sources[index]],
      }),
    };
  }

  return frames.last.volume;
}
