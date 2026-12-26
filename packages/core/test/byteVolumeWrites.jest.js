import { afterEach, describe, expect, it, jest } from '@jest/globals';
import cache from '../src/cache/cache';
import ImageVolume from '../src/cache/classes/ImageVolume';
import VoxelManager from '../src/utilities/VoxelManager';

// A finished mask is written into its volume at once. The images of the volume
// then have to know their own smallest and largest value.

afterEach(() => {
  jest.restoreAllMocks();
  cache.purgeCache();
});

/** A volume whose images hold arrays of `storage`, except the missing ones. */
function createVolume({
  size,
  depth,
  storage = Uint8Array,
  dataType = storage.name,
  imageIds = Array.from({ length: depth }, (_, k) => `mask:${k}`),
  missing = [],
}) {
  const [width, height] = size;

  for (const imageId of new Set(imageIds)) {
    if (missing.includes(imageId)) {
      continue;
    }
    const pixels = new storage(width * height).fill(1);
    cache.putImageSync(imageId, {
      imageId,
      width,
      height,
      sizeInBytes: pixels.byteLength,
      dataType: storage.name,
      minPixelValue: 1,
      maxPixelValue: 1,
      getPixelData: () => pixels,
      voxelManager: VoxelManager.createImageVoxelManager({
        width,
        height,
        scalarData: pixels,
        numberOfComponents: 1,
      }),
    });
  }

  const volume = new ImageVolume({
    volumeId: 'mask',
    imageIds,
    dimensions: [width, height, depth],
    spacing: [1, 1, 1],
    origin: [0, 0, 0],
    direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    dataType,
    numberOfComponents: 1,
    metadata: {},
  });
  cache.putVolumeSync('mask', volume);

  return volume.voxelManager;
}

const pixelsOf = (k) =>
  Array.from(cache.getImage(`mask:${k}`).voxelManager.getScalarData());
const rangeOf = (k) => {
  const { minPixelValue, maxPixelValue } = cache.getImage(`mask:${k}`);
  return [minPixelValue, maxPixelValue];
};
const typeOf = (k) =>
  cache.getImage(`mask:${k}`).voxelManager.getScalarData().constructor.name;
const joined = (frames, type = Uint8Array) => new type(frames.flat());

/** Frames of 4 x 4 voxels, and the range of each one. */
const FRAMES = [
  ['empty', Array(16).fill(0), [0, 0]],
  ['one voxel', Array(16).fill(0).with(5, 3), [0, 3]],
  ['all of one label', Array(16).fill(7), [7, 7]],
  ['no voxel empty', Array.from({ length: 16 }, (_, i) => i + 1), [1, 16]],
  ['255 as the last voxel', Array(16).fill(0).with(15, 255), [0, 255]],
  ['0 as the last voxel', Array(16).fill(255).with(15, 0), [0, 255]],
  ['both ends first', Array(16).fill(9).with(0, 255).with(1, 0), [0, 255]],
  ['0 as the first voxel', Array(16).fill(9).with(0, 0), [0, 9]],
  ['255 and no voxel empty', Array(16).fill(9).with(3, 255), [9, 255]],
  ['only 255', Array(16).fill(255), [255, 255]],
  [
    '255, labels, then empty',
    [255, ...Array(7).fill(9), ...Array(8).fill(0)],
    [0, 255],
  ],
];

describe('a mask of bytes written into its volume', () => {
  const pixels = FRAMES.map(([, frame]) => frame);
  const ranges = FRAMES.map(([, , range]) => range);
  const slices = FRAMES.map((_, k) => k);
  const create = () => createVolume({ size: [4, 4], depth: FRAMES.length });

  it('gives each image its voxels, its range and its mark', () => {
    const voxels = create();
    voxels.setCompleteScalarDataArray(joined(pixels));

    expect(slices.map(pixelsOf)).toEqual(pixels);
    expect(slices.map(rangeOf)).toEqual(ranges);
    expect(slices.map(typeOf)).toEqual(slices.map(() => 'Uint8Array'));
    expect([...voxels.modifiedSlices]).toEqual(slices);
    expect(voxels.boundsIJK).toEqual([
      [0, 3],
      [0, 3],
      [0, FRAMES.length - 1],
    ]);
    for (const k of slices) {
      expect([
        ...cache.getImage(`mask:${k}`).voxelManager.modifiedSlices,
      ]).toEqual([k]);
    }

    expect(voxels.getRange()).toEqual([0, 255]);
    expect(voxels.getAtIJK(1, 1, 1)).toBe(3);
    expect(Array.from(voxels.getCompleteScalarDataArray())).toEqual(
      pixels.flat()
    );
  });

  it('gives the same from bytes at any place in their buffer', () => {
    const buffer = new Uint8Array(pixels.flat().length + 1).fill(200);
    buffer.set(pixels.flat(), 1);
    create().setCompleteScalarDataArray(buffer.subarray(1));

    expect(slices.map(pixelsOf)).toEqual(pixels);
    expect(slices.map(rangeOf)).toEqual(ranges);
  });

  it('gives the same from a plain array, and zeros for voxels it does not have', () => {
    create().setCompleteScalarDataArray(pixels.slice(0, 3).flat());

    expect(slices.map(pixelsOf)).toEqual([
      ...pixels.slice(0, 3),
      ...Array(FRAMES.length - 3).fill(Array(16).fill(0)),
    ]);
    expect(slices.map(rangeOf)).toEqual([
      ...ranges.slice(0, 3),
      ...Array(FRAMES.length - 3).fill([0, 0]),
    ]);
  });

  it('gives slices of any size their range', () => {
    const frames = [
      [0, 0, 0, 0, 0, 0, 0, 0, 8],
      [4, 4, 4, 4, 4, 4, 4, 4, 2],
      [0, 0, 0, 0, 0, 0, 0, 0, 0],
    ];
    createVolume({ size: [3, 3], depth: 3 }).setCompleteScalarDataArray(
      joined(frames)
    );

    expect([0, 1, 2].map(pixelsOf)).toEqual(frames);
    expect([0, 1, 2].map(rangeOf)).toEqual([
      [0, 8],
      [2, 4],
      [0, 0],
    ]);
  });

  it('leaves out a slice without an image', () => {
    const voxels = createVolume({
      size: [4, 4],
      depth: 3,
      missing: ['mask:1'],
    });
    voxels.setCompleteScalarDataArray(joined(pixels.slice(1, 4)));

    expect([0, 2].map(pixelsOf)).toEqual([pixels[1], pixels[3]]);
    expect([0, 2].map(rangeOf)).toEqual([ranges[1], ranges[3]]);
    expect(cache.getImage('mask:1')).toBeUndefined();
  });

  it('takes the array of its own image', () => {
    const voxels = createVolume({ size: [4, 4], depth: 1 });
    const own = cache.getImage('mask:0').voxelManager.getScalarData();
    own.set(pixels[1]);
    voxels.setCompleteScalarDataArray(own);

    expect(cache.getImage('mask:0').voxelManager.getScalarData()).toBe(own);
    expect(pixelsOf(0)).toEqual(pixels[1]);
    expect(rangeOf(0)).toEqual(ranges[1]);
  });

  it('gives an image of two slices the voxels and the range of the last one', () => {
    createVolume({
      size: [4, 4],
      depth: 2,
      imageIds: ['mask:0', 'mask:0'],
    }).setCompleteScalarDataArray(joined([pixels[2], pixels[1]]));

    expect(pixelsOf(0)).toEqual(pixels[1]);
    expect(rangeOf(0)).toEqual(ranges[1]);
  });
});

describe('other values written into a volume', () => {
  const empty = Array(16).fill(0);

  it('widens an image of bytes for a label above 255', () => {
    createVolume({ size: [4, 4], depth: 2 }).setCompleteScalarDataArray(
      joined([empty.with(3, 300), empty.with(4, 2)], Uint16Array)
    );

    expect([0, 1].map(pixelsOf)).toEqual([
      empty.with(3, 300),
      empty.with(4, 2),
    ]);
    expect([0, 1].map(rangeOf)).toEqual([
      [0, 300],
      [0, 2],
    ]);
    expect(typeOf(0)).toBe('Uint16Array');
  });

  it('keeps bytes in images of 16 bits', () => {
    createVolume({
      size: [4, 4],
      depth: 1,
      storage: Uint16Array,
    }).setCompleteScalarDataArray(joined([empty.with(3, 200)]));

    expect(pixelsOf(0)).toEqual(empty.with(3, 200));
    expect(rangeOf(0)).toEqual([0, 200]);
    expect(typeOf(0)).toBe('Uint16Array');
  });

  it('widens an image of bytes in a volume of floats only for a fraction', () => {
    createVolume({
      size: [4, 4],
      depth: 2,
      dataType: 'Float32Array',
    }).setCompleteScalarDataArray(
      joined([empty.with(3, 0.5), empty.with(4, 2)], Float32Array)
    );

    expect([0, 1].map(pixelsOf)).toEqual([
      empty.with(3, 0.5),
      empty.with(4, 2),
    ]);
    expect([0, 1].map(rangeOf)).toEqual([
      [0, 0.5],
      [0, 2],
    ]);
    expect([0, 1].map(typeOf)).toEqual(['Float32Array', 'Uint8Array']);
  });
});

describe('the search for the range of a mask', () => {
  const VOXELS = 64 * 64;

  /** Bytes that count how often one of them is read, except to copy them. */
  function countReads(bytes, counter) {
    return new Proxy(bytes, {
      get(target, key) {
        if (key === 'subarray') {
          return (...range) => countReads(target.subarray(...range), counter);
        }
        if (typeof key === 'string' && /^\d+$/.test(key)) {
          counter.reads += counter.copies ? 0 : 1;
        }
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' && key !== 'constructor'
          ? value.bind(target)
          : value;
      },
    });
  }

  function readsFor(bytes) {
    const voxels = createVolume({ size: [64, 64], depth: 1 });
    const counter = { reads: 0, copies: false };
    const stored = cache.getImage('mask:0').voxelManager.getScalarData();
    stored.set = (source) => {
      counter.copies = true;
      Uint8Array.prototype.set.call(stored, source);
      counter.copies = false;
    };
    // A Proxy is no view for the language, though it stands for one here.
    const isView = jest.spyOn(ArrayBuffer, 'isView').mockReturnValue(true);
    voxels.setCompleteScalarDataArray(countReads(bytes, counter));
    isView.mockRestore();
    delete stored.set;

    expect(pixelsOf(0)).toEqual(Array.from(bytes));
    return counter.reads;
  }

  it('reads no empty voxel one by one', () => {
    expect(readsFor(new Uint8Array(VOXELS))).toBe(0);
  });

  it('reads little more than the labelled voxels', () => {
    const bytes = new Uint8Array(VOXELS);
    bytes[VOXELS - 1] = 4;

    expect(readsFor(bytes)).toBeLessThanOrEqual(16);
    expect(rangeOf(0)).toEqual([0, 4]);
  });

  // Each mask ends with voxels that nobody has to read any more.
  it.each([
    ['both come in one group', (bytes) => bytes.fill(9).set([0, 255])],
    ['255 comes after empty voxels', (bytes) => bytes.fill(255, 8, 12)],
    ['empty voxels come after 255', (bytes) => bytes.fill(255, 0, 4)],
  ])('ends when it has found 0 and 255, when %s', (_order, label) => {
    const bytes = new Uint8Array(VOXELS);
    label(bytes);
    bytes.fill(4, VOXELS - 4);

    expect(readsFor(bytes)).toBeLessThanOrEqual(16);
    expect(rangeOf(0)).toEqual([0, 255]);
  });
});

it('uses the actual samples if a subclass reports a different buffer', () => {
  class Mask extends Uint8Array {
    get buffer() {
      return new ArrayBuffer(this.byteLength);
    }
  }
  const pixels = new Mask([0, 2, 1, 127]);
  createVolume({ size: [2, 2], depth: 1 }).setCompleteScalarDataArray(pixels);
  expect(pixelsOf(0)).toEqual([0, 2, 1, 127]);
  expect(rangeOf(0)).toEqual([0, 127]);
});

it('finds extrema in all four byte positions of an offset view', () => {
  const slices = [];
  for (let low = 0; low < 4; low++) {
    for (let high = 0; high < 4; high++) {
      const slice = new Uint8Array(8).fill(80);
      slice[low] = 7;
      slice[4 + high] = 235;
      slices.push(...slice);
    }
  }
  const bytes = new Uint8Array(slices.length + 8).fill(255);
  bytes.set(slices, 4);
  createVolume({ size: [4, 2], depth: 16 }).setCompleteScalarDataArray(
    bytes.subarray(4, -4)
  );
  for (let i = 0; i < 16; i++) {
    expect(rangeOf(i)).toEqual([7, 235]);
  }
});
