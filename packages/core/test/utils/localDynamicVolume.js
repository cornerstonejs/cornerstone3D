/**
 * A loaded 4D volume for jest tests: the images of each dimension group are
 * local images whose pixels hold `100 * group + slice`, at z = 0, 1, 2 and so
 * on.
 */
import * as cornerstone3D from '../../src/index';
import StreamingDynamicImageVolume from '../../src/cache/classes/StreamingDynamicImageVolume';
import { createAndCacheLocalImage } from '../../src/loaders/imageLoader';
import VoxelManager from '../../src/utilities/VoxelManager';

const { cache, displaySetRegistry, metaData } = cornerstone3D;

const FRAME = 'cpuPlanarFrame';
const DIRECTION = [1, 0, 0, 0, 1, 0, 0, 0, 1];

/** The value of each pixel of the image of a dimension group at a slice. */
export const pixelValueOf = (group, slice) => 100 * group + slice;

/**
 * Caches the volume and registers a display set of the same id.
 *
 * @returns the volume
 */
export function createLocalDynamicVolume(
  id,
  { groups = 4, size = 8, slices = 4 } = {}
) {
  const volumeId = `cornerstoneStreamingDynamicImageVolume:${id}`;
  const imageIdGroups = Array.from({ length: groups }, (_, group) =>
    Array.from(
      { length: slices },
      (_, slice) => `localDynamic:${id}:${group + 1}:${slice}`
    )
  );
  const imageIds = imageIdGroups.flat();
  const dimensions = [size, size, slices];

  metaData.addProvider((type, imageId) => {
    if (!imageIds.includes(imageId)) {
      return;
    }

    if (type === 'voiLutModule') {
      return { windowCenter: [250], windowWidth: [500] };
    }

    if (type !== 'imagePlaneModule') {
      return;
    }

    return {
      frameOfReferenceUID: FRAME,
      rows: size,
      columns: size,
      imageOrientationPatient: DIRECTION.slice(0, 6),
      rowCosines: [1, 0, 0],
      columnCosines: [0, 1, 0],
      imagePositionPatient: [0, 0, Number(imageId.split(':').pop())],
      rowPixelSpacing: 1,
      columnPixelSpacing: 1,
    };
  }, 20000);
  imageIdGroups.forEach((groupImageIds, group) =>
    groupImageIds.forEach((imageId, slice) =>
      createAndCacheLocalImage(imageId, {
        scalarData: new Float32Array(size * size).fill(
          pixelValueOf(group + 1, slice)
        ),
        dimensions: [size, size],
        spacing: [1, 1],
        origin: [0, 0, slice],
        direction: DIRECTION,
        frameOfReferenceUID: FRAME,
      })
    )
  );

  const volume = new StreamingDynamicImageVolume(
    {
      volumeId,
      metadata: { FrameOfReferenceUID: FRAME, Modality: 'PT' },
      dimensions,
      spacing: [1, 1, 1],
      origin: [0, 0, 0],
      direction: DIRECTION,
      imageIds,
      imageIdGroups,
      splittingTag: 'TemporalPositionIdentifier',
      voxelManager: VoxelManager.createScalarDynamicVolumeVoxelManager({
        dimensions,
        imageIdGroups,
        dimensionGroupNumber: 1,
        numberOfComponents: 1,
        dataType: 'Float32Array',
      }),
      numberOfComponents: 1,
      dataType: 'Float32Array',
    },
    {
      imageIds,
      loadStatus: {
        loaded: true,
        loading: false,
        cancelled: false,
        cachedFrames: [],
        callbacks: [],
      },
    }
  );

  cache.putVolumeSync(volumeId, volume);
  displaySetRegistry.add(id, { imageIds, volumeId });

  return volume;
}
