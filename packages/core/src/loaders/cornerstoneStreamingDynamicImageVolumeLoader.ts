import type { vec3 } from 'gl-matrix';
import StreamingDynamicImageVolume from '../cache/classes/StreamingDynamicImageVolume';
import { getVolumeDataType } from '../cache/volumeDataType';
import { generateVolumePropsFromImageIds } from '../utilities/generateVolumePropsFromImageIds';
import sortImageIdsAndGetSpacing from '../utilities/sortImageIdsAndGetSpacing';
import splitImageIdsBy4DTags from '../utilities/splitImageIdsBy4DTags';
import VoxelManager from '../utilities/VoxelManager';

export const DYNAMIC_VOLUME_LOADER_SCHEME =
  'cornerstoneStreamingDynamicImageVolume';

interface IVolumeLoader {
  promise: Promise<StreamingDynamicImageVolume>;
  cancel: () => void;
  decache: () => void;
}

/**
 * It handles loading of a image by streaming in its imageIds. It will be the
 * volume loader for the `cornerstoneStreamingDynamicImageVolume:` scheme.
 * This function returns a promise that resolves to the StreamingDynamicImageVolume instance.
 *
 * In order to use the cornerstoneStreamingDynamicImageVolumeLoader you should use
 * createAndCacheVolume helper from the cornerstone-core volumeLoader module.
 *
 * @param volumeId - The ID of the volume
 * @param options - options for loading, imageIds
 * @returns a promise that resolves to a StreamingDynamicImageVolume
 */
function cornerstoneStreamingDynamicImageVolumeLoader(
  volumeId: string,
  options: {
    imageIds: string[];
  }
): IVolumeLoader {
  if (!options || !options.imageIds || !options.imageIds.length) {
    throw new Error(
      'ImageIds must be provided to create a 4D streaming image volume'
    );
  }

  const { imageIds } = options;
  const { splittingTag, imageIdGroups } = splitImageIdsBy4DTags(imageIds);
  const middleIndex = Math.floor(imageIdGroups.length / 2);
  const volumeProps = generateVolumePropsFromImageIds(
    imageIdGroups[middleIndex],
    volumeId
  );
  const {
    metadata: volumeMetadata,
    dimensions,
    spacing,
    direction,
    sizeInBytes,
    origin,
    numberOfComponents,
  } = volumeProps;

  const scanAxisNormal = direction.slice(6, 9) as vec3;

  const sortedImageIdGroups = imageIdGroups.map((imageIds) => {
    const sortedImageIds = sortImageIdsAndGetSpacing(
      imageIds,
      scanAxisNormal
    ).sortedImageIds;

    return sortedImageIds;
  });

  const sortedFlatImageIds = sortedImageIdGroups.flat();
  // The middle group supplies the spatial geometry. A different group can
  // still need wider or fractional values, even when the middle one is cached.
  const dataType = getVolumeDataType(sortedFlatImageIds, volumeMetadata);

  const voxelManager = VoxelManager.createScalarDynamicVolumeVoxelManager({
    dimensions,
    imageIdGroups: sortedImageIdGroups,
    dimensionGroupNumber: 1,
    numberOfComponents,
    dataType,
  });

  let streamingImageVolume = new StreamingDynamicImageVolume(
    // ImageVolume properties
    {
      volumeId,
      metadata: volumeMetadata,
      dimensions,
      spacing,
      origin,
      direction,
      sizeInBytes,
      imageIds: sortedFlatImageIds,
      imageIdGroups: sortedImageIdGroups,
      splittingTag,
      voxelManager,
      numberOfComponents,
      dataType,
    },
    // Streaming properties
    {
      imageIds: sortedFlatImageIds,
      loadStatus: {
        // todo: loading and loaded should be on ImageVolume
        loaded: false,
        loading: false,
        cancelled: false,
        cachedFrames: [],
        callbacks: [],
      },
    }
  );

  return {
    promise: Promise.resolve(streamingImageVolume),
    decache: () => {
      streamingImageVolume.destroy();
      streamingImageVolume = null;
    },
    cancel: () => {
      streamingImageVolume.cancelLoading();
    },
  };
}

export { cornerstoneStreamingDynamicImageVolumeLoader };
