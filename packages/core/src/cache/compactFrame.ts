import type { IImage, PixelDataTypedArray, IVoxelManager } from '../types';
import cache from './cache';
import { getVolumeTextureDataType } from './volumeDataType';
import { refreshTextureCosts } from './volumeTextureStore';
import getMinMax from '../utilities/getMinMax';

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
  return true;
}

export function widenFrame(
  imageId: string,
  manager: IVoxelManager<number>,
  pixels: PixelDataTypedArray
) {
  const image = cache.getImage(imageId);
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
  const extraBytes = data.byteLength - pixels.byteLength;
  image.sizeInBytes += extraBytes;
  const entry = cache.getCachedImageBasedOnImageURI(imageId);
  if (entry?.image === image && entry.loaded) {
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
    volume.imageData.set({ dataType: 'Float32Array' }, true);
    refreshTextureCosts(
      volume.volumeId,
      volume.dataType,
      volume.voxelManager.numberOfComponents
    );
    volume.invalidate();
  }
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
