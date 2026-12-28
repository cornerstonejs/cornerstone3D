import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import cache from '../../src/cache/cache';
import Events from '../../src/enums/Events';
import MetadataModules from '../../src/enums/MetadataModules';
import VoxelManagerEnum from '../../src/enums/VoxelManagerEnum';
import eventTarget from '../../src/eventTarget';
import {
  createAndCacheDerivedImage,
  createAndCacheDerivedImages,
  createAndCacheDerivedLabelmapImages,
  createAndCacheLocalImage,
} from '../../src/loaders/imageLoader';
import * as metaData from '../../src/metaData';
import { getBufferConfiguration } from '../../src/utilities/getBufferConfiguration';

// The images of a new mask: what they hold, what making them costs, and what
// leaves a full cache for them.

const { IMAGE_PIXEL, IMAGE_PLANE } = MetadataModules;
const [COLUMNS, ROWS] = [4, 3];
const maxCacheSize = cache.getMaxCacheSize();

jest.mock('../../src/utilities/getBufferConfiguration', () => {
  const actual = jest.requireActual(
    '../../src/utilities/getBufferConfiguration'
  );
  return {
    ...actual,
    getBufferConfiguration: jest.fn(actual.getBufferConfiguration),
  };
});

/** The sources are test:1, test:2 and so on. test:n x m has that size. */
function planes(type, imageId) {
  if (type !== IMAGE_PLANE || !/^test:\d/.test(imageId)) {
    return undefined;
  }
  const [, columns = COLUMNS, rows = ROWS] =
    /^test:(\d+)x(\d+)$/.exec(imageId)?.map(Number) ?? [];

  return {
    rows,
    columns,
    rowPixelSpacing: 1,
    columnPixelSpacing: 1,
    imageOrientationPatient: [1, 0, 0, 0, 1, 0],
    imagePositionPatient: [0, 0, 0],
    frameOfReferenceUID: 'frame',
  };
}

beforeEach(() => {
  metaData.addProvider(planes, 10000);
});

afterEach(() => {
  metaData.removeProvider(planes);
  cache.setMaxCacheSize(maxCacheSize);
  cache.purgeCache();
});

describe('a blank image', () => {
  it.each([
    ['Uint8Array', 8, 0, 12],
    ['Uint16Array', 16, 0, 24],
    ['Int16Array', 16, 1, 24],
    ['Float32Array', 32, 0, 48],
  ])('of type %s holds zeros', (type, bits, pixelRepresentation, bytes) => {
    const derived = createAndCacheDerivedImage('test:1', {
      targetBuffer: { type },
    });
    const local = createAndCacheLocalImage('local', {
      dimensions: [COLUMNS, ROWS],
      spacing: [1, 1],
      targetBuffer: { type },
    });

    for (const image of [derived, local]) {
      expect(image.getPixelData().constructor.name).toBe(type);
      expect(Array.from(image.getPixelData())).toEqual(Array(12).fill(0));
      expect(image).toMatchObject({
        minPixelValue: 0,
        maxPixelValue: 0,
        numberOfComponents: 1,
        color: false,
        sizeInBytes: bytes,
      });
      expect(metaData.get(IMAGE_PIXEL, image.imageId)).toMatchObject({
        bitsAllocated: bits,
        bitsStored: bits,
        highBit: bits - 1,
        pixelRepresentation,
        samplesPerPixel: 1,
        photometricInterpretation: 'MONOCHROME2',
      });
    }
    expect(cache.getCacheSize()).toBe(2 * bytes);
  });

  it('keeps its first edit to itself', () => {
    const [first, second] = createAndCacheDerivedLabelmapImages([
      'test:1',
      'test:2',
    ]);

    first.voxelManager.setAtIndex(5, 3);

    const edited = [0, 0, 0, 0, 0, 3, 0, 0, 0, 0, 0, 0];
    expect(Array.from(first.getPixelData())).toEqual(edited);
    expect(Array.from(second.getPixelData())).toEqual(Array(12).fill(0));
    expect(cache.getCacheSize()).toBe(24);
  });

  it('that is run length encoded reads as zeros and takes its first edit', () => {
    const [image] = createAndCacheDerivedLabelmapImages(['test:1'], {
      voxelRepresentation: VoxelManagerEnum.RLE,
    });

    expect(Array.from(image.getPixelData())).toEqual(Array(12).fill(0));
    expect([image.minPixelValue, image.maxPixelValue]).toEqual([0, 0]);
    expect(metaData.get(IMAGE_PIXEL, image.imageId).bitsAllocated).toBe(8);
    // An RLE image is charged a nominal size, as its runs grow with the edits.
    expect(cache.getCacheSize()).toBe(5 * 1024);

    image.voxelManager.setAtIndex(5, 3);
    expect(Array.from(image.getPixelData())).toEqual([
      0, 0, 0, 0, 0, 3, 0, 0, 0, 0, 0, 0,
    ]);
  });

  it('that skips its buffer has a stand-in of one zero', () => {
    const [image] = createAndCacheDerivedImages(['test:1'], {
      targetBuffer: { type: 'Uint16Array' },
      skipCreateBuffer: true,
    });

    expect(Array.from(image.getPixelData())).toEqual([0]);
    expect([image.minPixelValue, image.maxPixelValue]).toEqual([0, 0]);
    expect(metaData.get(IMAGE_PIXEL, image.imageId).bitsAllocated).toBe(16);
    expect(cache.getCacheSize()).toBe(2);
  });

  // The stand-in of one pixel is compared with a whole image. No image has such
  // a count, but both forms always gave it, and it is part of their metadata.
  it.each([
    ['is run length encoded', { voxelRepresentation: VoxelManagerEnum.RLE }],
    ['skips its buffer', { skipCreateBuffer: true }],
  ])('that %s keeps the component count of its stand-in', (_form, options) => {
    const [image] = createAndCacheDerivedLabelmapImages(['test:1'], options);
    const { samplesPerPixel, photometricInterpretation } = metaData.get(
      IMAGE_PIXEL,
      image.imageId
    );

    expect(image.numberOfComponents).toBe(1 / (COLUMNS * ROWS));
    expect(samplesPerPixel).toBe(1 / (COLUMNS * ROWS));
    expect([image.color, photometricInterpretation]).toEqual([
      false,
      'MONOCHROME2',
    ]);
  });

  it('can have one pixel', () => {
    const image = createAndCacheDerivedImage('test:1x1', {
      targetBuffer: { type: 'Uint8Array' },
    });

    expect(Array.from(image.getPixelData())).toEqual([0]);
    expect(image).toMatchObject({
      minPixelValue: 0,
      maxPixelValue: 0,
      numberOfComponents: 1,
      sizeInBytes: 1,
    });
  });
});

describe('an image of supplied pixels', () => {
  const create = (scalarData, dimensions) =>
    createAndCacheLocalImage('local', {
      scalarData,
      dimensions,
      spacing: [1, 1],
    });

  it.each([
    [
      'signed',
      new Int16Array([7, -103, 1, 0, 5, 412]),
      [3, 2],
      { min: -103, max: 412, components: 1, bits: 16, signed: 1, bytes: 12 },
    ],
    [
      'fractional',
      new Float32Array([0.5, 2.5, -1.5, 0]),
      [2, 2],
      { min: -1.5, max: 2.5, components: 1, bits: 32, signed: 0, bytes: 16 },
    ],
    [
      'colour',
      new Uint8Array([9, 8, 7, 6, 5, 200]),
      [2, 1],
      { min: 5, max: 200, components: 3, bits: 8, signed: 0, bytes: 6 },
    ],
    [
      'blank',
      new Uint8Array(4),
      [2, 2],
      { min: 0, max: 0, components: 1, bits: 8, signed: 0, bytes: 4 },
    ],
    [
      'single',
      new Uint16Array([600]),
      [1, 1],
      { min: 600, max: 600, components: 1, bits: 16, signed: 0, bytes: 2 },
    ],
  ])(
    'that are %s has their extremes, depth and size',
    (_name, pixels, dimensions, expected) => {
      const image = create(pixels, dimensions);

      expect(image.getPixelData()).toBe(pixels);
      expect(image).toMatchObject({
        minPixelValue: expected.min,
        maxPixelValue: expected.max,
        numberOfComponents: expected.components,
        color: expected.components === 3,
        sizeInBytes: expected.bytes,
      });
      expect(metaData.get(IMAGE_PIXEL, image.imageId)).toMatchObject({
        bitsAllocated: expected.bits,
        bitsStored: expected.bits,
        highBit: expected.bits - 1,
        pixelRepresentation: expected.signed,
        samplesPerPixel: expected.components,
      });
      expect(cache.getCacheSize()).toBe(expected.bytes);
    }
  );

  it.each([
    [
      'another slice at each read',
      [
        [1, 4, 8, 2],
        [9, 1, 1, 1],
      ],
      [1, 4, 8, 2],
    ],
    ['no pixels at the first read', [undefined, [1, 4, 8, 2]], [0, 0, 0, 0]],
  ])('that a getter gives, with %s, is read once', (_name, slices, stored) => {
    let reads = 0;
    const image = createAndCacheLocalImage('local', {
      get scalarData() {
        const slice = slices[reads++];
        return slice && new Uint8Array(slice);
      },
      dimensions: [2, 2],
      spacing: [1, 1],
    });

    expect(reads).toBe(1);
    expect(Array.from(image.getPixelData())).toEqual(stored);
    expect([image.minPixelValue, image.maxPixelValue]).toEqual([
      Math.min(...stored),
      Math.max(...stored),
    ]);
  });

  it('has their extremes when it is stored run length encoded', () => {
    const image = createAndCacheLocalImage('local', {
      scalarData: new Uint8Array([0, 0, 6, 2]),
      dimensions: [2, 2],
      spacing: [1, 1],
      voxelRepresentation: VoxelManagerEnum.RLE,
    });

    expect(Array.from(image.getPixelData())).toEqual([0, 0, 6, 2]);
    expect([image.minPixelValue, image.maxPixelValue]).toEqual([0, 6]);
    expect(metaData.get(IMAGE_PIXEL, image.imageId)).toMatchObject({
      bitsAllocated: 8,
      samplesPerPixel: 1,
    });
    expect(cache.getCacheSize()).toBe(5 * 1024);
  });
});

describe('the search for the extremes', () => {
  /** An array that counts how often one of its pixels is read. */
  function countReads(pixels, counter) {
    return new Proxy(pixels, {
      get(target, key) {
        if (typeof key === 'string' && /^\d+$/.test(key)) {
          counter.reads++;
        }
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' && key !== 'constructor'
          ? value.bind(target)
          : value;
      },
    });
  }

  function countReadsOfNewBuffers() {
    const counter = { reads: 0 };
    const { getBufferConfiguration: actual } = jest.requireActual(
      '../../src/utilities/getBufferConfiguration'
    );
    getBufferConfiguration.mockImplementation((...args) => {
      const configuration = actual(...args);
      return {
        ...configuration,
        TypedArrayConstructor: function (length) {
          const pixels = new configuration.TypedArrayConstructor(length);
          return countReads(pixels, counter);
        },
      };
    });
    return counter;
  }

  afterEach(() => {
    getBufferConfiguration.mockImplementation(
      jest.requireActual('../../src/utilities/getBufferConfiguration')
        .getBufferConfiguration
    );
  });

  it('does not depend on the size of a new mask', () => {
    const counter = countReadsOfNewBuffers();
    createAndCacheDerivedLabelmapImages(['test:4x4']);
    const readsOfSmall = counter.reads;
    createAndCacheDerivedLabelmapImages(['test:64x64']);

    expect(readsOfSmall).toBeLessThan(5);
    expect(counter.reads).toBe(2 * readsOfSmall);
  });

  it('does not depend on the size of a local image without pixels', () => {
    const counter = countReadsOfNewBuffers();
    createAndCacheLocalImage('local', {
      dimensions: [64, 64],
      spacing: [1, 1],
    });

    expect(counter.reads).toBeLessThan(5);
  });

  it('still reads every pixel that the caller supplies', () => {
    const counter = { reads: 0 };
    const pixels = new Uint8Array(64 * 64);
    pixels[64 * 64 - 1] = 17;
    const image = createAndCacheLocalImage('local', {
      scalarData: countReads(pixels, counter),
      dimensions: [64, 64],
      spacing: [1, 1],
    });

    expect([image.minPixelValue, image.maxPixelValue]).toEqual([0, 17]);
    expect(counter.reads).toBeGreaterThanOrEqual(64 * 64);
  });
});

describe('new masks in a full cache', () => {
  const BYTES = COLUMNS * ROWS; // of one mask image, and of one loaded image
  const loaded = ['loaded:1', 'loaded:2', 'loaded:3', 'loaded:4'];
  const sources = ['test:1', 'test:2', 'test:3'];
  const events = [];
  const note = ({ type, detail }) =>
    events.push(
      type === Events.IMAGE_CACHE_IMAGE_REMOVED
        ? `- ${detail.imageId}`
        : `+ ${detail.image.imageId}`
    );
  const left = () => loaded.filter((imageId) => cache.getImage(imageId));

  beforeEach(() => {
    // Each image is a millisecond younger than the one before it.
    let now = 1000;
    jest.spyOn(Date, 'now').mockImplementation(() => now++);
    loaded.forEach((imageId) =>
      cache.putImageSync(imageId, { imageId, sizeInBytes: BYTES })
    );
    cache.setMaxCacheSize(cache.getCacheSize());
    events.length = 0;
    eventTarget.addEventListener(Events.IMAGE_CACHE_IMAGE_ADDED, note);
    eventTarget.addEventListener(Events.IMAGE_CACHE_IMAGE_REMOVED, note);
  });

  afterEach(() => {
    eventTarget.removeEventListener(Events.IMAGE_CACHE_IMAGE_ADDED, note);
    eventTarget.removeEventListener(Events.IMAGE_CACHE_IMAGE_REMOVED, note);
    jest.restoreAllMocks();
  });

  const createMasks = (getDerivedImageId = (id) => `mask of ${id}`) =>
    createAndCacheDerivedLabelmapImages(sources, { getDerivedImageId });

  it('take the place of the oldest image, one by one', () => {
    createMasks();

    expect(events).toEqual([
      '- loaded:1',
      '+ mask of test:1',
      '- loaded:2',
      '+ mask of test:2',
      '- loaded:3',
      '+ mask of test:3',
    ]);
    expect(left()).toEqual(['loaded:4']);
  });

  it('leave an image that its owner keeps', () => {
    const release = cache.addImageRetainer(() => ['loaded:1']);
    createMasks();
    release();

    expect(events.filter((event) => event.startsWith('-'))).toEqual([
      '- loaded:2',
      '- loaded:3',
      '- loaded:4',
    ]);
    expect(left()).toEqual(['loaded:1']);
  });

  it('take nothing when the application refuses the first image', () => {
    expect(() =>
      createMasks(() => {
        throw new Error('refused');
      })
    ).toThrow('refused');

    expect(events).toEqual([]);
    expect(left()).toEqual(loaded);
  });

  it('take only what the images before a failure needed', () => {
    expect(() =>
      createMasks((id) => {
        if (id === 'test:2') {
          throw new Error('refused');
        }
        return `mask of ${id}`;
      })
    ).toThrow('refused');

    expect(events).toEqual([
      '- loaded:1',
      '+ mask of test:1',
      '- mask of test:1',
    ]);
    expect(left()).toEqual(loaded.slice(1));
  });

  it('take only what the images before a source without geometry needed', () => {
    expect(() =>
      createAndCacheDerivedLabelmapImages(['test:1', 'unknown', 'test:3'], {
        getDerivedImageId: (id) => `mask of ${id}`,
      })
    ).toThrow(TypeError);

    expect(events).toEqual([
      '- loaded:1',
      '+ mask of test:1',
      '- mask of test:1',
    ]);
    expect(left()).toEqual(loaded.slice(1));
  });

  it('fail when the images that stay leave no room, and take back the first ones', () => {
    const release = cache.addImageRetainer(() => loaded.slice(1));
    const exceeded = jest.fn();
    eventTarget.addEventListener(Events.CACHE_SIZE_EXCEEDED, exceeded);

    expect(() => createMasks()).toThrow(Events.CACHE_SIZE_EXCEEDED);
    release();
    eventTarget.removeEventListener(Events.CACHE_SIZE_EXCEEDED, exceeded);

    expect(exceeded).toHaveBeenCalledTimes(1);
    expect(exceeded.mock.calls[0][0].detail).toEqual({
      imageId: 'mask of test:2',
      sizeInBytes: BYTES,
    });
    expect(events).toEqual([
      '- loaded:1',
      '+ mask of test:1',
      '- mask of test:1',
    ]);
    expect(left()).toEqual(loaded.slice(1));
  });
});
