import {
  cache,
  imageLoader,
  ImageVolume,
  utilities,
  type Types,
} from '@cornerstonejs/core';
import { computeSeedVolume, type GrowCutOptions } from './runGrowCut';

/**
 * Removes a volume that an algorithm made for itself, and the images that it
 * made with it. Removing the volume alone leaves its images in the cache, where
 * they take the room of other images until the cache is full.
 */
export function removeHelperVolume(
  volume: Types.IImageVolume | undefined,
  imageIds: string[] = volume?.imageIds ?? []
): void {
  // The application can have purged the cache meanwhile.
  if (volume && cache.getVolume(volume.volumeId) === volume) {
    cache.removeVolumeLoadObject(volume.volumeId);
  }
  for (const imageId of imageIds) {
    if (!cache.getImageLoadObject(imageId)) continue;
    try {
      cache.removeImageLoadObject(imageId);
    } catch {
      // Another volume contains the image and keeps it.
    }
  }
}

/**
 * Seeds a labelmap volume that a runner made, and grows the seeds. An error
 * removes the volume, because the caller of the runner never sees it.
 */
export async function growSeedVolume(
  reference: Types.IImageVolume,
  labelmap: Types.IImageVolume,
  seed: () => void,
  options?: GrowCutOptions
): Promise<Types.IImageVolume> {
  try {
    seed();
    await computeSeedVolume(reference, labelmap, options);
    return labelmap;
  } catch (error) {
    removeHelperVolume(labelmap);
    throw error;
  }
}

// The types that a derived image can have.
const paddingTypes: Types.PixelDataTypedArrayString[] = [
  'Uint8Array',
  'Int16Array',
  'Uint16Array',
  'Float32Array',
];

type SliceVolume = { volume: ImageVolume; paddingId: string; uses: number };

const sliceVolumes = new Map<string, SliceVolume>();

/** The id of the volume that `holdSliceVolumes` makes over an image. */
export const sliceVolumeId = (imageId: string): string =>
  `derived:growCut-${encodeURIComponent(imageId)}`;

/** A volume of an image and an empty slice behind it. */
function createSliceVolume(imageId: string): SliceVolume {
  const volumeId = sliceVolumeId(imageId);
  // One id for each image, because the metadata of a derived image stays.
  const paddingId = `${volumeId}-padding`;
  if (!cache.getImage(paddingId)) {
    // With the type of the image, the volume needs no wider one.
    const dataType = cache.getImage(imageId)?.dataType;
    imageLoader.createAndCacheDerivedImage(imageId, {
      imageId: paddingId,
      targetBuffer: paddingTypes.includes(dataType)
        ? { type: dataType }
        : undefined,
    });
  }
  try {
    const {
      dataType,
      metadata,
      dimensions,
      spacing,
      origin,
      direction,
      imageIds,
    } = utilities.generateVolumePropsFromImageIds(
      [imageId, paddingId],
      volumeId
    );
    // Todo: implement rle based voxel manager here for ultrasound later
    const volume = new ImageVolume({
      volumeId,
      dataType,
      metadata: utilities.deepClone(metadata) as Types.Metadata,
      dimensions,
      spacing: [spacing[0], spacing[1], spacing[2] || 1],
      origin,
      direction,
      imageIds,
    });
    cache.putVolumeSync(volumeId, volume);
    return { volume, paddingId, uses: 0 };
  } catch (error) {
    removeHelperVolume(undefined, [paddingId]);
    throw error;
  }
}

function holdSliceVolume(imageId: string): () => void {
  let slice = sliceVolumes.get(imageId);
  if (!slice || cache.getVolume(slice.volume.volumeId) !== slice.volume) {
    slice = createSliceVolume(imageId);
    sliceVolumes.set(imageId, slice);
  }
  slice.uses++;
  return () => {
    if (--slice.uses) return;
    if (sliceVolumes.get(imageId) === slice) sliceVolumes.delete(imageId);
    removeHelperVolume(slice.volume, [slice.paddingId]);
    // A step in history can still refer to the volume. It needs no voxels.
    slice.volume.destroy();
  };
}

/**
 * Keeps a volume over each of the images in the cache until the returned
 * function runs, for a stack that makes no regular volume. Holders of the same
 * image share the volume, and the last one removes it.
 */
export function holdSliceVolumes(imageIds: readonly string[]): () => void {
  const releases: (() => void)[] = [];
  const release = () => {
    for (const end of releases.splice(0)) end();
  };
  try {
    for (const imageId of imageIds) releases.push(holdSliceVolume(imageId));
  } catch (error) {
    release();
    throw error;
  }
  return release;
}
