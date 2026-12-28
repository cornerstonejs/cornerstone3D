import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import cache from '../src/cache/cache';
import ImageVolume from '../src/cache/classes/ImageVolume';
import StreamingDynamicImageVolume from '../src/cache/classes/StreamingDynamicImageVolume';
import StreamingImageVolume from '../src/cache/classes/StreamingImageVolume';
import { promoteVolume, setVolumeTextureType } from '../src/cache/compactFrame';
import {
  getVolumeDataType,
  getVolumeTextureDataType,
} from '../src/cache/volumeDataType';
import * as volumeLoader from '../src/loaders/volumeLoader';
import * as metaData from '../src/metaData';
import VoxelManager from '../src/utilities/VoxelManager';
import { coreLog } from '../src/utilities/logger';

// Which array a volume reads and writes its voxels in, for series whose header
// and pixels do not agree, and for frames in a narrower array than the volume.

const UNSIGNED_12 = {
  BitsAllocated: 16,
  BitsStored: 12,
  PixelRepresentation: 0,
};
const SIGNED_16 = { BitsAllocated: 16, BitsStored: 16, PixelRepresentation: 1 };
const UNSIGNED_8 = { BitsAllocated: 8, BitsStored: 8, PixelRepresentation: 0 };
const ids = ['frame:0', 'frame:1', 'frame:2', 'frame:3'];
const provider = (type, id) =>
  id?.startsWith('frame:') && type === 'generalSeriesModule'
    ? { modality: 'MR' }
    : undefined;

let warn;
beforeEach(() => {
  metaData.addProvider(provider, 20000);
  warn = jest
    .spyOn(coreLog.getLogger('cache', 'volumeDataType'), 'warn')
    .mockImplementation(() => {});
});

afterEach(() => {
  cache.purgeCache();
  metaData.removeProvider(provider);
  jest.restoreAllMocks();
});

/** Caches a 2 x 2 image, as a loader decodes it. */
function cacheFrame(imageId, pixels) {
  const image = {
    imageId,
    width: 2,
    height: 2,
    sizeInBytes: pixels.byteLength,
    dataType: pixels.constructor.name,
    minPixelValue: Math.min(...pixels),
    maxPixelValue: Math.max(...pixels),
    imageFrame: { pixelData: pixels },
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
}

const grid = {
  dimensions: [2, 2, 2],
  origin: [0, 0, 0],
  spacing: [1, 1, 1],
  direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
  numberOfComponents: 1,
};

function putVolume(volume) {
  cache.putVolumeSync(volume.volumeId, volume);
  return volume;
}

/** A streaming volume of two frames, or of two dimension groups of two. */
function streamingVolume(
  header,
  { dynamic = false, modality = 'MR', cached = true } = {}
) {
  const imageIds = dynamic ? ids : ids.slice(0, 2);
  const imageIdGroups = [ids.slice(0, 2), ids.slice(2)];
  const metadata = { ...header, Modality: modality };
  const dataType = getVolumeDataType(imageIds, metadata);
  const Volume = dynamic ? StreamingDynamicImageVolume : StreamingImageVolume;
  const volume = new Volume(
    {
      ...grid,
      volumeId: 'streaming',
      imageIds,
      metadata,
      dataType,
      ...(dynamic && {
        imageIdGroups,
        splittingTag: 'TemporalPositionIdentifier',
        voxelManager: VoxelManager.createScalarDynamicVolumeVoxelManager({
          dimensions: grid.dimensions,
          imageIdGroups,
          dataType,
        }),
      }),
    },
    {
      loadStatus: {
        loaded: false,
        loading: false,
        cancelled: false,
        callbacks: [],
      },
    }
  );
  volume.totalNumFrames = imageIds.length;
  return cached ? putVolume(volume) : volume;
}

function volumeOver(imageIds, dataType, volumeId = 'volume') {
  return putVolume(
    new ImageVolume({ ...grid, volumeId, imageIds, dataType, metadata: {} })
  );
}

describe('a series whose pixels do not fit the type of its header', () => {
  it.each(['MR', 'NM', 'PT', undefined])(
    'keeps the fractions of a late frame (modality %s)',
    (modality) => {
      const volume = streamingVolume(UNSIGNED_12, { modality });
      const reader = volume.voxelManager;
      expect(volume.dataType).toBe('Uint16Array');

      // Both extrema are whole numbers.
      const pixels = Float32Array.of(0, 0.5, 0.25, 1);
      volume.successCallback(ids[0], cacheFrame(ids[0], pixels));

      expect(volume.dataType).toBe('Float32Array');
      expect(getVolumeTextureDataType(volume)).toBe('Float32Array');
      expect(volume.voxelManager).toBe(reader);
      expect(Array.from(reader.getCompleteScalarDataArray())).toEqual([
        ...pixels,
        ...[0, 0, 0, 0],
      ]);
      expect(warn).toHaveBeenCalledTimes(1);
    }
  );

  it.each([
    ['8 bit unsigned with 300', UNSIGNED_8, [0, 300], 'Uint16Array'],
    ['8 bit unsigned with -5', UNSIGNED_8, [-5, 200], 'Int16Array'],
    ['12 bit unsigned with -5', UNSIGNED_12, [-5, 4095], 'Float32Array'],
    ['16 bit signed with 40000', SIGNED_16, [0, 40000], 'Float32Array'],
  ])(
    'takes the narrowest type that holds it: %s',
    (_name, header, [low, high], expected) => {
      const type = low < 0 ? Int16Array : Uint16Array;
      const frame = type.of(low, high, 1, 2);
      const late = streamingVolume(header);
      late.successCallback(ids[1], cacheFrame(ids[1], frame));

      expect(late.dataType).toBe(expected);
      expect(getVolumeTextureDataType(late)).toBe(expected);
      expect(
        Array.from(late.voxelManager.getCompleteScalarDataArray()).slice(4)
      ).toEqual(Array.from(frame));

      // The same frame is in the cache before the volume is made.
      expect(getVolumeDataType(ids.slice(0, 2), header)).toBe(expected);
    }
  );

  it('widens every dimension group, for a frame of another group', () => {
    const volume = streamingVolume(SIGNED_16, { dynamic: true });
    const { voxelManager } = volume;
    ids.forEach((id, i) =>
      volume.successCallback(
        id,
        cacheFrame(
          id,
          i < 3 ? Int16Array.of(i, 1, 2, 3) : Uint16Array.of(40000, 1, 2, 3)
        )
      )
    );

    expect(volume.dimensionGroupNumber).toBe(1);
    expect(volume.dataType).toBe('Float32Array');
    expect(voxelManager.getConstructor()).toBe(Float32Array);
    expect(voxelManager.getDimensionGroupScalarData(2)[4]).toBe(40000);
  });

  it('holds the digits of a Float64Array frame', () => {
    const volume = streamingVolume({ ...SIGNED_16, BitsAllocated: 32 });
    expect(volume.dataType).toBe('Float32Array');

    volume.successCallback(
      ids[0],
      cacheFrame(ids[0], Float64Array.of(614454276, 614454277, 0.1, 0))
    );

    expect(volume.dataType).toBe('Float64Array');
    expect(
      Array.from(volume.voxelManager.getCompleteScalarDataArray()).slice(0, 3)
    ).toEqual([614454276, 614454277, 0.1]);
  });

  it('leaves a series alone whose pixels fit', () => {
    const volume = streamingVolume(UNSIGNED_12);
    ids
      .slice(0, 2)
      .forEach((id) =>
        volume.successCallback(id, cacheFrame(id, Uint8Array.of(0, 1, 2, 255)))
      );

    expect(volume.dataType).toBe('Uint16Array');
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('a voxel written through a volume', () => {
  // A stack gives each image the smallest array for its own values.
  const narrow = () => [
    cacheFrame(ids[0], Uint8Array.of(1, 2, 3, 200)),
    cacheFrame(ids[1], Uint16Array.of(900, 2, 3, 4)),
  ];

  it('widens a slice to the type of the volume', () => {
    const [image] = narrow();
    const volume = volumeOver(ids.slice(0, 2), 'Uint16Array');
    const { voxelManager } = volume;
    const frame = image.voxelManager;
    const size = cache.getCacheSize();

    expect(voxelManager.setAtIJK(0, 0, 0, 300)).toBe(true);

    expect(voxelManager.getAtIJK(0, 0, 0)).toBe(300);
    expect(Array.from(voxelManager.getCompleteScalarDataArray())).toEqual([
      300, 2, 3, 200, 900, 2, 3, 4,
    ]);
    expect(voxelManager.getRange()).toEqual([2, 900]);
    // The image, its cache entry and its voxel manager stay in step.
    expect(image.voxelManager).toBe(frame);
    expect(image.getPixelData()).toEqual(Uint16Array.of(300, 2, 3, 200));
    expect(image.imageFrame.pixelData).toBe(image.getPixelData());
    expect(image.dataType).toBe('Uint16Array');
    expect(image.sizeInBytes).toBe(8);
    expect(cache.getCacheSize()).toBe(size + 4);
    expect(volume.dataType).toBe('Uint16Array');
  });

  it('reads -1024 back from an unsigned slice of a CT', () => {
    cacheFrame(ids[0], Uint16Array.of(0, 1, 2, 3));
    cacheFrame(ids[1], Int16Array.of(-1000, 1, 2, 3));
    const volume = volumeOver(ids.slice(0, 2), 'Int16Array');

    volume.voxelManager.setAtIndex(1, -1024);

    expect(volume.voxelManager.getAtIndex(1)).toBe(-1024);
    expect(volume.dataType).toBe('Int16Array');
  });

  it.each([
    ['Uint8Array', 300, 'Uint16Array'],
    ['Uint8Array', -5, 'Int16Array'],
    ['Uint16Array', -5, 'Float32Array'],
    ['Uint16Array', 70000, 'Float32Array'],
    ['Uint16Array', 0.5, 'Float32Array'],
    ['Int16Array', 40000, 'Float32Array'],
  ])('widens a %s volume for %s', (dataType, value, expected) => {
    const Type = { Uint8Array, Uint16Array, Int16Array }[dataType];
    cacheFrame(ids[0], Type.of(1, 2, 3, 4));
    cacheFrame(ids[1], Type.of(5, 6, 7, 8));
    const volume = volumeOver(ids.slice(0, 2), dataType);
    const other = volumeOver([ids[1], ids[0]], dataType, 'other');
    const texture = volume.getFullResolutionTexture();

    volume.voxelManager.setAtIndex(2, value);

    expect(volume.voxelManager.getAtIndex(2)).toBe(value);
    expect(
      Array.from(volume.voxelManager.getCompleteScalarDataArray())
    ).toEqual([1, 2, value, 4, 5, 6, 7, 8]);
    expect(volume.dataType).toBe(expected);
    expect(getVolumeTextureDataType(volume)).toBe(expected);
    expect(volume.getFullResolutionTexture()).toBe(texture);
    // The other volume over the same image reads the value as well.
    expect(other.dataType).toBe(expected);
    expect(other.voxelManager.getCompleteScalarDataArray()[6]).toBe(value);
  });

  it('widens every dimension group of a 4D volume', () => {
    ids.forEach((id, i) => cacheFrame(id, Uint8Array.of(i, 1, 2, 3)));
    const volume = streamingVolume(UNSIGNED_8, { dynamic: true });
    volume.dimensionGroupNumber = 2;

    volume.voxelManager.setAtIndex(4, 0.5);

    expect(volume.dataType).toBe('Float32Array');
    expect(volume.voxelManager.getCompleteScalarDataArray()[4]).toBe(0.5);
    volume.dimensionGroupNumber = 1;
    expect(volume.voxelManager.getConstructor()).toBe(Float32Array);
    expect(volume.voxelManager.getAtIndex(4)).toBe(1);
  });

  it('keeps the digits of a Float64Array volume', () => {
    cacheFrame(ids[0], Float32Array.of(1, 2, 3, 4));
    cacheFrame(ids[1], Float64Array.of(0.1, 2, 3, 4));
    const { voxelManager } = volumeOver(ids.slice(0, 2), 'Float64Array');

    voxelManager.setAtIndex(0, 0.1);
    // A small change is a change.
    voxelManager.setAtIndex(4, 0.1 + 1e-9);

    expect(voxelManager.getAtIndex(0)).toBe(0.1);
    expect(voxelManager.getAtIndex(4)).toBe(0.1 + 1e-9);
  });

  it('keeps the array of a slice for values that fit', () => {
    const [image] = narrow();
    const pixels = image.getPixelData();
    const { voxelManager } = volumeOver(ids.slice(0, 2), 'Uint16Array');

    voxelManager.setAtIndex(0, 255);
    expect(voxelManager.setAtIndex(0, 255)).toBe(false);
    // Not a value that any array of the volume could hold.
    voxelManager.setAtIndex(1, NaN);

    expect(image.getPixelData()).toBe(pixels);
    expect(Array.from(pixels)).toEqual([255, 0, 3, 200]);
  });

  it('gives no narrower array to a writer of whole slices', () => {
    const [, wide] = narrow();
    const { voxelManager } = volumeOver(ids.slice(0, 2), 'Uint16Array');

    expect(voxelManager._getWritableSlice(0)).toBeUndefined();
    expect(voxelManager._getWritableSlice(1)).toBe(wide.getPixelData());

    voxelManager.setAtIndex(0, 300);
    expect(voxelManager._getWritableSlice(0)[0]).toBe(300);
  });
});

describe('a volume that the cache does not hold', () => {
  const types = (volume) => [
    volume.dataType,
    getVolumeTextureDataType(volume),
    volume.voxelManager.getCompleteScalarDataArray().constructor.name,
  ];

  it.each([
    ['Uint8Array', 300, 'Uint16Array'],
    ['Uint8Array', -5, 'Int16Array'],
    ['Uint16Array', 0.5, 'Float32Array'],
  ])('says that a %s became wider for %s', (dataType, value, expected) => {
    const Type = { Uint8Array, Uint16Array }[dataType];
    cacheFrame(ids[0], Type.of(1, 2, 3, 4));
    cacheFrame(ids[1], Type.of(5, 6, 7, 8));
    const own = new ImageVolume({
      ...grid,
      volumeId: 'own',
      imageIds: ids.slice(0, 2),
      dataType,
      metadata: {},
    });
    const cached = volumeOver([ids[1], ids[0]], dataType);
    const modified = jest.spyOn(own, 'invalidate');

    own.voxelManager.setAtIndex(2, value);

    expect(types(own)).toEqual([expected, expected, expected]);
    // The texture takes every slice again in its new type.
    expect(modified).toHaveBeenCalledTimes(1);
    expect(own.voxelManager.getAtIndex(2)).toBe(value);
    expect(types(cached)).toEqual([expected, expected, expected]);
    expect(cache.getVolume('own')).toBeUndefined();

    own.voxelManager.setAtIndex(3, value);
    expect(modified).toHaveBeenCalledTimes(1);
  });

  it('follows a write of the whole array', () => {
    ids.slice(0, 2).forEach((id) => cacheFrame(id, Uint8Array.of(1, 2, 3, 4)));
    const own = new ImageVolume({
      ...grid,
      volumeId: 'own',
      imageIds: ids.slice(0, 2),
      dataType: 'Uint8Array',
      metadata: {},
    });

    own.voxelManager.setCompleteScalarDataArray(
      Float32Array.of(0, 1, 2, 3, 4, 5, 6, 7.5)
    );

    expect(types(own)).toEqual(Array(3).fill('Float32Array'));
  });

  it('follows a write to any dimension group, with every group', () => {
    ids.forEach((id, i) => cacheFrame(id, Uint8Array.of(i, 1, 2, 3)));
    const volume = streamingVolume(UNSIGNED_8, {
      dynamic: true,
      cached: false,
    });
    // A pane that shows a group of its own writes through that group.
    const second = volume.voxelManager.getDimensionGroupVoxelManager(2);

    second.setAtIndex(4, 1000);

    expect(types(volume)).toEqual(Array(3).fill('Uint16Array'));
    expect(second.getAtIndex(4)).toBe(1000);
    expect(second.getConstructor()).toBe(Uint16Array);
  });

  it('gives a CT with a 16 bit texture a float one for a fraction', () => {
    ids.slice(0, 2).forEach((id) => cacheFrame(id, Int16Array.of(1, 2, 3, 4)));
    const volume = streamingVolume(SIGNED_16, {
      modality: 'CT',
      cached: false,
    });
    // The state after a load of a CT whose header asked for floats.
    promoteVolume(volume, 'Float32Array');
    setVolumeTextureType(volume, 'Int16Array');

    volume.voxelManager.setAtIndex(1, 7);
    expect(getVolumeTextureDataType(volume)).toBe('Int16Array');
    volume.voxelManager.setAtIndex(1, 0.5);

    expect(types(volume)).toEqual(Array(3).fill('Float32Array'));
    expect(volume.voxelManager.getAtIndex(1)).toBe(0.5);
  });

  it('keeps one voxel manager for a local volume, in the cache or not', () => {
    [true, false].forEach((preventCache) => {
      const volume = volumeLoader.createLocalVolume(`local-${preventCache}`, {
        ...grid,
        metadata: {},
        scalarData: Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8),
        preventCache,
      });
      expect(volume.imageData.get('voxelManager').voxelManager).toBe(
        volume.voxelManager
      );

      volume.voxelManager.setAtIndex(6, 900);

      expect(types(volume)).toEqual(Array(3).fill('Uint16Array'));
      expect(
        Array.from(volume.voxelManager.getCompleteScalarDataArray())
      ).toEqual([1, 2, 3, 4, 5, 6, 900, 8]);
    });
  });
});

describe('all voxels written through a volume', () => {
  const cacheBytes = () => [
    cacheFrame(ids[0], Uint8Array.of(1, 2, 3, 4)),
    cacheFrame(ids[1], Uint8Array.of(5, 6, 7, 8)),
  ];

  it('widens only the slices that need it', () => {
    const images = cacheBytes();
    const volume = volumeOver(ids.slice(0, 2), 'Uint16Array');
    const values = Uint16Array.of(4, 3, 2, 1, 0, 300, 4000, 65535);

    volume.voxelManager.setCompleteScalarDataArray(values);

    expect(volume.voxelManager.getCompleteScalarDataArray()).toEqual(values);
    expect(images.map(({ dataType }) => dataType)).toEqual([
      'Uint8Array',
      'Uint16Array',
    ]);
    expect(volume.voxelManager.getRange()).toEqual([0, 65535]);
    expect(volume.dataType).toBe('Uint16Array');
  });

  it.each([
    ['fractions', [0, 0.5, 1, 1, 2, 3, 4, 5], 'Float32Array'],
    ['negative values', [0, -1, 1, 1, 2, 3, 4, 5], 'Int16Array'],
    ['large values', [0, 1, 1, 1, 2, 3, 4, 300], 'Uint16Array'],
    ['values that fit', [0, 1, 1, 1, 2, 3, 4, 255], 'Uint8Array'],
  ])('widens a volume of bytes for %s', (_name, values, expected) => {
    cacheBytes();
    const volume = volumeOver(ids.slice(0, 2), 'Uint8Array');

    volume.voxelManager.setCompleteScalarDataArray(Float32Array.from(values));

    const all = volume.voxelManager.getCompleteScalarDataArray();
    expect(Array.from(all)).toEqual(values);
    expect(all.constructor.name).toBe(expected);
    expect(volume.dataType).toBe(expected);
  });

  it('fills the voxels after a short array with 0', () => {
    cacheBytes();
    const { voxelManager } = volumeOver(ids.slice(0, 2), 'Uint8Array');

    voxelManager.setCompleteScalarDataArray([9, 9, 9, 9, 300]);

    expect(Array.from(voxelManager.getCompleteScalarDataArray())).toEqual([
      9, 9, 9, 9, 300, 0, 0, 0,
    ]);
  });
});

describe('the size of a volume in bytes', () => {
  it.each([
    [UNSIGNED_8, 8],
    [UNSIGNED_12, 16],
    [{ ...UNSIGNED_12, BitsAllocated: 32 }, 32],
  ])('is the size of one dimension group for a 4D volume', (header, bytes) => {
    const volume = streamingVolume(header, { dynamic: true });

    // Before the first image, with one group in the cache, and with all.
    expect(volume.sizeInBytes).toBe(bytes);
    ids.slice(2).forEach((id) => cacheFrame(id, Uint8Array.of(1, 2, 3, 4)));
    expect(volume.sizeInBytes).toBe(bytes);
    ids.slice(0, 2).forEach((id) => cacheFrame(id, Uint8Array.of(1, 2, 3, 4)));
    expect(volume.sizeInBytes).toBe(bytes);
    expect(volume.voxelManager.getCompleteScalarDataArray().byteLength).toBe(
      bytes
    );
  });

  it('counts the components of a colour voxel', () => {
    const voxelManager = VoxelManager.createScalarDynamicVolumeVoxelManager({
      dimensions: [2, 2, 2],
      imageIdGroups: [ids.slice(0, 2), ids.slice(2)],
      numberOfComponents: 3,
      dataType: 'Uint8Array',
    });

    expect(voxelManager.sizeInBytes).toBe(24);
  });

  it('is a number for a volume without a type or an image', () => {
    const imageIdGroups = [ids.slice(0, 2), ids.slice(2)];
    const { dimensions } = grid;

    expect(
      VoxelManager.createImageVolumeVoxelManager({
        dimensions,
        imageIds: ids.slice(0, 2),
      }).sizeInBytes
    ).toBe(0);
    expect(
      VoxelManager.createScalarDynamicVolumeVoxelManager({
        dimensions,
        imageIdGroups,
      }).sizeInBytes
    ).toBe(32);
  });
});
