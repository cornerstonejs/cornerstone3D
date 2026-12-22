import type {
  IImage,
  PixelDataTypedArray,
  IVoxelManager,
  IImageVolume,
} from '../types';
import cache from './cache';
import { getVolumeTextureDataType } from './volumeDataType';
import { refreshTextureCosts } from './volumeTextureStore';
import getMinMax from '../utilities/getMinMax';

// A late CT frame can invalidate the integer type chosen before decoding.
// Update readers in place so tools retaining a manager or a dimension
// group keep working. This hook stays internal to image-backed volumes.
const promotions = new WeakMap<object, () => void>();

export function onVolumePromotion(manager: object, promote: () => void) {
  promotions.set(manager, promote);
}

export function promoteVolumeToFloat(manager: object) {
  promotions.get(manager)?.();
}

// A full-resolution CT can be much smaller than its declared Float32 volume.
// Keep integer frames until a write would change the value on readback. A
// completed stream can also have a signed 16-bit texture, even for unsigned
// frames, so a value above 32767 must end that optimisation too.
export function fitsCompactFrame(
  data: PixelDataTypedArray,
  value: number
): boolean {
  if (data instanceof Int16Array) {
    return Number.isInteger(value) && value >= -32768 && value <= 32767;
  }
  if (data instanceof Uint16Array || data instanceof Uint8Array) {
    return (
      Number.isInteger(value) &&
      value >= 0 &&
      value <= (data instanceof Uint8Array ? 255 : 32767)
    );
  }
  // The write has already been rounded to the volume's Float32 precision.
  // Unknown integer storage must never truncate or wrap it.
  return data instanceof Float32Array || data instanceof Float64Array;
}

export function widenFrame(
  imageId: string,
  manager: IVoxelManager<number>,
  pixels: PixelDataTypedArray
) {
  const image = cache.getImage(imageId);
  const extraBytes =
    pixels.length * Float32Array.BYTES_PER_ELEMENT - pixels.byteLength;
  const entry = cache.getCachedImageBasedOnImageURI(imageId);
  if (extraBytes > 0 && entry?.loaded && entry.image === image) {
    // The frame being written can itself be an eviction candidate if the
    // reader outlived its volume. Reserve space without counting it as free.
    if (
      cache.getBytesAvailable() < extraBytes &&
      cache.isCacheable(
        extraBytes + (cache.isImageEvictable(imageId) ? entry.sizeInBytes : 0)
      )
    ) {
      cache.decacheIfNecessaryUntilBytesAvailable(extraBytes, [imageId]);
    }
  }
  const data = new Float32Array(pixels);
  manager.setScalarData(data);
  if (image?.voxelManager !== manager) {
    return;
  }

  // Keep the manager object. Existing volume readers may have captured it.
  image.getPixelData = () => data;
  if (image.imageFrame) {
    image.imageFrame.pixelData = data;
  }
  image.dataType = 'Float32Array';
  image.sizeInBytes += extraBytes;
  if (
    entry?.image === image &&
    entry.loaded &&
    cache.getImage(imageId) === image
  ) {
    entry.sizeInBytes += extraBytes;
    cache.incrementImageCacheSize(extraBytes);
  }

  // A frame can be shared by more than one streamed volume. Both mappers
  // recreate storage on a type change, keeping the bound texture object.
  for (const volume of cache.getVolumes()) {
    if (
      volume.dataType !== 'Float32Array' ||
      getVolumeTextureDataType(volume) !== 'Int16Array' ||
      volume.getImageIdIndex(imageId) == null
    ) {
      continue;
    }
    setCTTextureType(volume, 'Float32Array');
  }
}

/** Both VTK mappers reallocate storage on a type change. Mark every
 * slice for re-upload and keep the budget for live and idle sets accurate. */
export function setCTTextureType(
  volume: IImageVolume,
  dataType: 'Float32Array' | 'Int16Array'
) {
  if (!volume.imageData || getVolumeTextureDataType(volume) === dataType)
    return;
  volume.imageData.set({ dataType }, true);
  refreshTextureCosts(
    volume.volumeId,
    dataType,
    volume.voxelManager.numberOfComponents
  );
  volume.invalidate();
}

// Computing the extrema after every voxel write would scan a slice for
// every pixel of a stroke. Only scan changed frames on the next range read.
const changedFrames = new WeakSet<object>();

export function markFrameRangeDirty(frame: object) {
  changedFrames.add(frame);
}

export function refreshFrameRange(image: IImage) {
  const frame = image.voxelManager;
  if (frame && changedFrames.delete(frame)) {
    const { min, max } = getMinMax(frame.getScalarData());
    image.minPixelValue = min;
    image.maxPixelValue = max;
  }
}
