import { segmentation } from '../src';
import thresholdVolumeByRange from '../src/utilities/segmentation/thresholdVolumeByRange';
import getOrCreateSegmentationVolume from '../src/utilities/segmentation/getOrCreateSegmentationVolume';
import { volumeEdit } from '../src/utilities/segmentation/labelmapWrite';
import { volumeLoader } from '@cornerstonejs/core';
import {
  changed,
  closeScene,
  history,
  imagePixels,
  openScene,
  segment,
  segmentationId,
} from './labelmapScene';

// The library reads the bytes of a plain array four at a time, or searches them.
// An application can give an array that reads in another way, or run code while a
// slice is copied. Then each voxel counts as it is read.

const SIZE = 16;
afterEach(closeScene);

/** Segments 1 and 3 are on layer A, and segment 2 on layer B. */
const open = () =>
  openScene({
    slices: 2,
    layers: { A: undefined, B: undefined },
    segments: { 1: ['A', 1], 2: ['B', 1], 3: ['A', 2] },
  });
const bytes = (layer, z = 0) => imagePixels(layer, z).getScalarData();
function store(layer, values) {
  const pixels = imagePixels(layer, 0);
  pixels.getWritableScalarData = () => values;
  return values;
}

/** A threshold that finds nothing and replaces the mask. */
function replaceWithNothing() {
  const volume = volumeLoader.createLocalVolume('scan', {
    dimensions: [4, 4, 2],
    spacing: [1, 1, 1],
    origin: [0, 0, 0],
    direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    metadata: { Modality: 'CT', FrameOfReferenceUID: 'frame' },
    scalarData: new Int16Array(2 * SIZE),
  });
  return thresholdVolumeByRange(
    getOrCreateSegmentationVolume(segmentationId, 1),
    [{ volume, lower: 100, upper: 100 }],
    { segmentationId, segmentIndex: 1, overwrite: true }
  );
}

describe('a copy finds the segment in an array', () => {
  it.each([
    [
      'whose search throws',
      () => {
        throw Error('includes');
      },
    ],
    ['whose search finds nothing', () => false],
  ])('%s', (_name, includes) => {
    open();
    class Voxels extends Uint8Array {
      includes() {
        return includes();
      }
    }
    store('A', new Voxels(SIZE))[3] = 1;
    const [from, to] = [1, 2].map((segmentIndex) => ({
      segmentationId,
      segmentIndex,
    }));
    expect(segmentation.copySegment({ from, to })).toBeTruthy();
    expect(bytes('B')[3]).toBe(1);
  });
});

describe.each([
  ['add', 2, 1],
  ['remove', 1, 0],
])(
  '%s takes each value of a result as it reads',
  (operation, before, after) => {
    it.each([
      [
        'a proxy',
        () => {
          const wrap = (values) =>
            new Proxy(values, {
              get(_, key) {
                if (key === '0' && !values.byteOffset) return 1;
                if (key === 'subarray')
                  return (...range) => wrap(values.subarray(...range));
                const value = values[key];
                return typeof value === 'function' ? value.bind(values) : value;
              },
            });
          return wrap(new Uint8Array(2 * SIZE));
        },
      ],
      [
        'a class with another buffer',
        () => {
          class Result extends Uint8Array {
            get buffer() {
              return new ArrayBuffer(2 * SIZE);
            }
          }
          const result = new Result(2 * SIZE);
          result[0] = 1;
          return result;
        },
      ],
    ])('from %s', async (_name, makeResult) => {
      open();
      bytes('A')[0] = before;
      expect(
        await segmentation.modifySegment(segment(1), operation, makeResult)
      ).toBe(true);
      expect(bytes('A')[0]).toBe(after);
      expect(history.undo()).toBe(true);
      expect(bytes('A')[0]).toBe(before);
    });
  }
);

describe('a mask that is replaced loses a mark', () => {
  it('that arrives on another layer while a slice is copied', () => {
    open();
    const values = bytes('A');
    values[0] = 1;
    const { slice } = values;
    values.slice = (...range) => {
      bytes('B')[13] = 1;
      return slice.apply(values, range);
    };
    expect(replaceWithNothing()).toBeTruthy();
    expect(bytes('A')[0]).toBe(0);
    expect(bytes('B')[13]).toBe(0);
  });

  it('that arrives while a lock tells of a voxel', () => {
    open();
    bytes('A')[0] = bytes('B')[0] = 1;
    segment(2).lock();
    volumeEdit({ segmentationId, segmentIndex: 1 }).commit([
      {
        marks: { slices: new Set([0]), visit: (_, { clear }) => clear() },
        scope: 'everySegment',
        policy: 'all',
        onBlocked: () => (bytes('A')[13] = 1),
      },
    ]);
    expect(bytes('A')[13]).toBe(0);
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('without a look at a buffer that an application hides', () => {
    open();
    Object.defineProperty(bytes('A'), 'buffer', {
      get() {
        throw Error('raw buffer');
      },
    });
    expect(replaceWithNothing()).toBe(false);
    expect(changed).not.toHaveBeenCalled();
  });
});
