import { describe, it, expect, afterEach, jest } from '@jest/globals';
import VoxelManager from '../src/utilities/VoxelManager';
import {
  createSliceReader,
  hasSlice,
} from '../src/utilities/volumeSliceReader';
import cache from '../src/cache/cache';

// A slice of a volume can be stored in many ways. The reader gives the voxels
// that the slice has in the array of the whole volume, whatever the way.

const [WIDTH, HEIGHT] = [6, 4];
const SIZE = WIDTH * HEIGHT;
const ids = [];

afterEach(() => {
  ids
    .splice(0)
    .forEach(
      (imageId) =>
        cache.getImage(imageId) && cache.removeImageLoadObject(imageId)
    );
  jest.restoreAllMocks();
});

/** Labels as a mask has them: rows of 0, and some of other values. */
const labelAt = (n) => (n % 5 > 2 ? 1 + (n % 7) : 0);
const labels = Array.from({ length: SIZE }, (_, n) => labelAt(n));

const manager = (scalarData, size = {}, numberOfComponents = 1) =>
  VoxelManager.createImageVoxelManager({
    width: WIDTH,
    height: HEIGHT,
    ...size,
    scalarData,
    numberOfComponents,
  });
const runLengths = (options) => {
  const voxelManager = VoxelManager.createRLEImageVoxelManager({
    dimensions: [WIDTH, HEIGHT],
    ...options,
  });
  labels.forEach((label, n) => label && voxelManager.setAtIndex(n, label));
  return voxelManager;
};

/** Each way to store a slice, with the values that a volume reads of it. */
const STORES = {
  'an array': () => [
    manager(Int16Array.from(labels, (v) => 3 - v)),
    labels.map((v) => 3 - v),
  ],
  'a part of a larger array': () => {
    const all = Uint8Array.from([
      ...labels,
      ...labels.map((v) => v * 2),
      ...labels,
    ]);
    return [manager(all.subarray(SIZE, 2 * SIZE)), labels.map((v) => v * 2)];
  },
  'run lengths': () => [
    runLengths({ pixelDataConstructor: Uint8Array, defaultValue: 0 }),
    labels,
  ],
  'run lengths without a default': () => [runLengths(), labels],
  // An image of half the size, as a loader gives it first. The volume maps the
  // two extents end to end.
  'an image of another size': () => {
    const [width, height] = [WIDTH / 2, HEIGHT / 2];
    const small = Float32Array.from(
      { length: width * height },
      (_, n) => n / 4
    );
    const to = (x, from, end) => Math.floor((x * (end - 1)) / (from - 1));
    return [
      manager(small, { width, height }),
      labels.map(
        (_, n) =>
          small[
            to(Math.floor(n / WIDTH), HEIGHT, height) * width +
              to(n % WIDTH, WIDTH, width)
          ]
      ),
      { width, height },
    ];
  },
  // The volume below says that a voxel has one value. It is the first one.
  'an image in colour': () => [
    manager(
      Uint8Array.from({ length: 3 * SIZE }, (_, n) => n),
      {},
      3
    ),
    labels.map((_, n) => 3 * n),
  ],
};

/** Puts images into the cache, and gives their ids and what a volume reads. */
function store(name, stores) {
  const values = [];
  const imageIds = stores.map((kind, k) => {
    if (!kind) return;
    const imageId = `slice-reader:${name}:${k}`;
    const [voxelManager, expected, size] = STORES[kind]();
    cache.putImageSync(imageId, {
      imageId,
      width: WIDTH,
      height: HEIGHT,
      ...size,
      voxelManager,
      sizeInBytes: 100,
    });
    ids.push(imageId);
    values[k] = expected;
    return imageId;
  });
  return { imageIds, values };
}

const volumeOf = (imageIds) =>
  VoxelManager.createImageVolumeVoxelManager({
    dimensions: [WIDTH, HEIGHT, imageIds.length],
    imageIds,
    numberOfComponents: 1,
    dataType: 'Float32Array',
  });
const sliceOf = (all, k) => Array.from(all.slice(k * SIZE, (k + 1) * SIZE));

describe('The slice reader of a volume', () => {
  it.each(Object.keys(STORES))('reads a slice that is %s', (kind) => {
    const { imageIds, values } = store('one', ['an array', kind, 'an array']);
    const volume = volumeOf(imageIds);
    const readSlice = createSliceReader(volume);

    imageIds.forEach((_, k) => {
      expect(Array.from(readSlice(k))).toEqual(values[k]);
      expect(sliceOf(volume.getCompleteScalarDataArray(), k)).toEqual(
        values[k]
      );
      expect(hasSlice(volume, k)).toBe(true);
    });
  });

  it('gives nothing for a slice without an image, and composes none', () => {
    const { imageIds } = store('gone', ['an array', 'an array', 'an array']);
    const volume = volumeOf([imageIds[0], undefined, imageIds[2]]);
    cache.removeImageLoadObject(imageIds[2]);
    const readVoxel = jest.spyOn(volume, 'getAtIndex');
    const readSlice = createSliceReader(volume);

    expect([0, 1, 2].map((k) => !!readSlice(k))).toEqual([true, false, false]);
    expect(readVoxel).not.toHaveBeenCalled();
    expect([0, 1, 2].map((k) => hasSlice(volume, k))).toEqual([
      true,
      false,
      false,
    ]);
  });

  it('gives a stored array itself, and never makes that of the volume', () => {
    const { imageIds } = store('views', ['an array', 'run lengths', undefined]);
    const volume = volumeOf(imageIds);
    const copyAll = jest.spyOn(volume, 'getCompleteScalarDataArray');
    const readSlice = createSliceReader(volume);

    expect(readSlice(0)).toBe(
      cache.getImage(imageIds[0]).voxelManager.scalarData
    );
    expect(readSlice(1)).toHaveLength(SIZE);
    expect(readSlice(2)).toBeUndefined();
    expect(copyAll).not.toHaveBeenCalled();
  });

  it('reads the phase on display of a 4D volume, with the slices that it has', () => {
    const first = store('phase1', ['an array', 'a part of a larger array']);
    const second = store('phase2', ['a part of a larger array', undefined]);
    const volume = VoxelManager.createScalarDynamicVolumeVoxelManager({
      imageIdGroups: [first.imageIds, second.imageIds],
      dimensions: [WIDTH, HEIGHT, 2],
      numberOfComponents: 1,
    });
    const read = () => {
      const readSlice = createSliceReader(volume);
      return [0, 1].map((k) => readSlice(k) && Array.from(readSlice(k)));
    };

    expect(read()).toEqual(first.values);
    volume.setDimensionGroupNumber(2);
    expect(read()).toEqual([second.values[0], undefined]);
  });

  // An empty voxel reads undefined without a default. It does not mean that the
  // slice has no image.
  it.each(['run lengths', 'run lengths without a default'])(
    'reads a slice of %s in a phase of a 4D volume, and copies no other',
    (kind) => {
      const first = store('phase1', [kind, 'an array', kind]);
      const second = store('phase2', ['an array', undefined, kind]);
      const volume = VoxelManager.createScalarDynamicVolumeVoxelManager({
        imageIdGroups: [first.imageIds, second.imageIds],
        dimensions: [WIDTH, HEIGHT, 3],
        numberOfComponents: 1,
      });
      const copies = [
        volume,
        volume.getDimensionGroupVoxelManager(1),
        volume.getDimensionGroupVoxelManager(2),
      ].map((voxels) => jest.spyOn(voxels, 'getCompleteScalarDataArray'));

      [first, second].forEach(({ values }, phase) => {
        volume.setDimensionGroupNumber(phase + 1);
        const readSlice = createSliceReader(volume);
        const slices = [0, 1, 2].map((k) => readSlice(k));

        expect(slices.map((slice) => slice && Array.from(slice))).toEqual([
          values[0],
          values[1],
          values[2],
        ]);
        expect([0, 1, 2].map((k) => hasSlice(volume, k))).toEqual(
          slices.map(Boolean)
        );
      });
      copies.forEach((copy) => expect(copy).not.toHaveBeenCalled());
    }
  );

  describe('of an application that gives only all of its voxels', () => {
    const readerOf = (getCompleteScalarDataArray, getAtIndex) =>
      createSliceReader({
        dimensions: [WIDTH, HEIGHT, 3],
        getAtIndex,
        getCompleteScalarDataArray,
      });

    it('cuts the slices, whatever a single voxel says', () => {
      const all = Uint16Array.from({ length: 3 * SIZE }, (_, n) => n);
      const copyAll = jest.fn(() => all);
      const readSlice = readerOf(copyAll, () => undefined);

      for (const k of [2, 0, 1])
        expect(Array.from(readSlice(k))).toEqual(sliceOf(all, k));
      expect(copyAll).toHaveBeenCalledTimes(1);
    });

    it('gives nothing while it has none', () => {
      const readSlice = readerOf(
        () => new Uint8Array(0),
        () => undefined
      );

      expect([0, 1, 2].map((k) => readSlice(k))).toEqual([
        undefined,
        undefined,
        undefined,
      ]);
    });
  });
});
