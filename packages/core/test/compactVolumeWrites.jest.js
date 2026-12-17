import { afterEach, describe, expect, it, jest } from '@jest/globals';
import * as capabilities from '../src/utilities/renderingCapabilities';
import ImageVolume from '../src/cache/classes/ImageVolume';
import volumeTextureStore from '../src/cache/volumeTextureStore';
import VoxelManager from '../src/utilities/VoxelManager';
import cache from '../src/cache/cache';
import { getVolumeTextureDataType } from '../src/cache/volumeDataType';

afterEach(() => cache.purgeCache());

function createVolume(compact = true, storage = Int16Array) {
  const volumeId = 'compact:ct';
  const imageIds = ['ct:0', 'ct:1'];
  const images = imageIds.map((imageId, k) => {
    const pixels = new storage([1, 2, 3, 4].map((v) => v + k * 10));
    const image = {
      imageId,
      width: 2,
      height: 2,
      sizeInBytes: pixels.byteLength,
      dataType: storage.name,
      imageFrame: { pixelData: pixels },
      minPixelValue: pixels[0],
      maxPixelValue: pixels[3],
      getPixelData: () => pixels,
      voxelManager: VoxelManager.createImageVoxelManager({
        width: 2,
        height: 2,
        scalarData: pixels,
        numberOfComponents: 1,
      }),
    };
    cache.putImageSync(imageId, image);
    return image;
  });
  const volume = new ImageVolume({
    volumeId,
    imageIds,
    dimensions: [2, 2, 2],
    spacing: [1, 1, 1],
    origin: [0, 0, 0],
    direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    dataType: 'Float32Array',
    numberOfComponents: 1,
    metadata: { Modality: 'CT' },
  });
  if (compact) volume.imageData.set({ dataType: 'Int16Array' }, true);
  cache.putVolumeSync(volumeId, volume);
  return { volume, voxels: volume.voxelManager, images };
}

describe('Float32 volume with integer decoded frames', () => {
  it.each([0.25, 1.000001, 64000, -40000])(
    'round trips a single write of %s through a compact frame',
    (input) => {
      const {
        volume,
        voxels,
        images: [image, other],
      } = createVolume();
      const size = cache.getCacheSize();
      const frame = image.voxelManager;
      const value = Math.fround(input);
      const before = voxels.getAtIndex(0);
      const texture = volume.getFullResolutionTexture();
      const [set] = volume.textureSets;
      expect(set.bytes).toBe(
        volumeTextureStore.costOf(volume.voxelGrid, 'Int16Array')
      );
      expect(before).toBe(1);
      expect(voxels.setAtIndex(0, input)).toBe(true);
      expect(voxels.getAtIndex(0)).toBe(value);
      expect(voxels.getCompleteScalarDataArray()[0]).toBe(value);
      expect(voxels.getRange()).toEqual([
        Math.min(2, value),
        Math.max(14, value),
      ]);
      expect(image.voxelManager).toBe(frame);
      expect(frame.getAtIndex(0)).toBe(value);
      expect(frame.getConstructor()).toBe(Float32Array);
      expect(image.getPixelData()).toBe(frame.getScalarData());
      expect(image.imageFrame.pixelData).toBe(image.getPixelData());
      expect(image.getPixelData()).toEqual(new Float32Array([value, 2, 3, 4]));
      expect(image.sizeInBytes).toBe(16);
      expect(cache.getCacheSize()).toBe(size + 8);
      expect(other.dataType).toBe('Int16Array');
      expect(volume.dataType).toBe('Float32Array');
      expect(getVolumeTextureDataType(volume)).toBe('Float32Array');
      expect(volume.getFullResolutionTexture()).toBe(texture);
      expect(set.bytes).toBe(
        volumeTextureStore.costOf(volume.voxelGrid, 'Float32Array')
      );
      voxels.setAtIndex(0, 2.5);
      expect(voxels.getRange()).toEqual([2, 14]);
      expect(cache.getCacheSize()).toBe(size + 8);
      cache.purgeCache();
      expect(cache.getCacheSize()).toBe(0);
    }
  );
  it('keeps representable values compact and computes per-frame extrema after a bulk write', () => {
    const { volume, voxels, images } = createVolume();
    voxels.setAtIndex(1, 32767);
    voxels.setAtIndex(2, -32768);
    expect(voxels.getRange()).toEqual([-32768, 32767]);
    expect(images[0].dataType).toBe('Int16Array');
    expect(getVolumeTextureDataType(volume)).toBe('Int16Array');
    const data = new Float32Array([
      -1000, 64000, 1.125, -40000, 12, 15, 18, 10,
    ]);
    voxels.setCompleteScalarDataArray(data);
    expect(voxels.getCompleteScalarDataArray()).toEqual(data);
    expect(voxels.getAtIndex(2)).toBe(1.125);
    expect(voxels.getRange()).toEqual([-40000, 64000]);
    expect(images.map((i) => i.dataType)).toEqual([
      'Float32Array',
      'Int16Array',
    ]);
    expect(images[1].minPixelValue).toBe(10);
    expect(images[1].maxPixelValue).toBe(18);
    expect(getVolumeTextureDataType(volume)).toBe('Float32Array');
  });
  it.each([
    ['array', (values) => values],
    ['array-like object', (values) => ({ ...values, length: values.length })],
    ['different component type', (values) => Float64Array.from(values)],
  ])('accepts a bulk %s and widens only the affected frame', (_, input) => {
    const { voxels, images } = createVolume();
    const values = [7, 8, 6, 9, 0.1, 70000, 0.3, -70000];
    voxels.setCompleteScalarDataArray(input(values));
    expect(voxels.getCompleteScalarDataArray()).toEqual(
      Float32Array.from(values)
    );
    expect(images.map((image) => image.dataType)).toEqual([
      'Int16Array',
      'Float32Array',
    ]);
    expect(voxels.getRange()).toEqual([-70000, 70000]);
  });

  it.each([Uint16Array, Uint8Array])(
    'preserves negative values in a streaming volume backed by %p',
    (storage) => {
      const { voxels } = createVolume(false, storage);
      voxels.setAtIndex(4, -4);
      expect(voxels.getAtIndex(4)).toBe(-4);
    }
  );
  it('widens the texture when an unsigned frame can store a value above Int16', () => {
    const { volume, voxels } = createVolume(true, Uint16Array);
    voxels.setAtIndex(1, 62000);
    expect(voxels.getAtIndex(1)).toBe(62000);
    expect(getVolumeTextureDataType(volume)).toBe('Float32Array');
  });
  it.each([Int8Array, Uint8ClampedArray, Int32Array, Uint32Array])(
    'preserves fractional single and bulk writes to a Float32 volume backed by %p',
    (storage) => {
      const { voxels } = createVolume(false, storage);
      voxels.setAtIndex(0, -1.25);
      expect(voxels.getAtIndex(0)).toBe(-1.25);
      const data = Float32Array.of(4, 3, 2, 1, 11, 12.25, -0.5, 14);
      voxels.setCompleteScalarDataArray(data);
      expect(voxels.getCompleteScalarDataArray()).toEqual(data);
    }
  );

  it('makes room for a wider frame without evicting a claimed texture', () => {
    const { volume, voxels } = createVolume();
    const previousLimit = cache.getMaxCacheSize();
    const previousBudget = volumeTextureStore.budget;
    const idle = 'idle';
    const profile = jest
      .spyOn(capabilities, 'getRenderingCapabilities')
      .mockReturnValue({
        ...capabilities.getRenderingCapabilities(),
        norm16: true,
        norm16Linear: true,
      });
    try {
      const pixels = new Int16Array(4);
      cache.putImageSync(idle, {
        imageId: idle,
        sizeInBytes: pixels.byteLength,
        getPixelData: () => pixels,
      });
      cache.setMaxCacheSize(cache.getCacheSize());
      const texture = volume.getFullResolutionTexture();
      const [held] = volume.textureSets;
      volumeTextureStore.claim(volume.volumeId, held.name);
      volumeTextureStore.provision({
        volumeId: idle,
        name: idle,
        grids: [volume.voxelGrid],
        volumeGrid: volume.voxelGrid,
        dataType: 'Float32Array',
        createTexture: () => ({}),
      });
      const oldBytes = held.bytes;
      volumeTextureStore.setBudget(volumeTextureStore.bytesUsed);
      voxels.setAtIndex(0, 0.5);
      expect(cache.getImage(idle)).toBeUndefined();
      expect(cache.getCacheSize()).toBeLessThanOrEqual(cache.getMaxCacheSize());
      expect(volume.getFullResolutionTexture()).toBe(texture);
      expect(held.bytes).toBe(oldBytes * 2);
      expect(volumeTextureStore.getSet(idle, idle)).toBeUndefined();
      expect(volumeTextureStore.bytesUsed).toBeLessThanOrEqual(
        volumeTextureStore.budget
      );
    } finally {
      profile.mockRestore();
      cache.setMaxCacheSize(previousLimit);
      volumeTextureStore.setBudget(previousBudget);
      volumeTextureStore.evictVolume(idle);
    }
  });

  it('can dispose with an evicted frame and a partial image without a voxel manager', () => {
    const { volume, images } = createVolume();
    cache.removeImageLoadObject(images[1].imageId, { force: true });
    delete images[0].voxelManager;
    expect(() => volume.destroy()).not.toThrow();
  });
});
