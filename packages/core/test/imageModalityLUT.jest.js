import cache from '../src/cache/cache';
import * as imageLoader from '../src/loaders/imageLoader';
import renderToImageDataCPU from '../src/utilities/renderToImageDataCPU';

const SCHEME = 'modalityLUT';

/** An image as a loader gives it that leaves the pixels as they are stored. */
function createStoredImage(imageId, pixels, fields) {
  return {
    imageId,
    rows: 1,
    columns: pixels.length,
    width: pixels.length,
    height: 1,
    numberOfComponents: 1,
    color: false,
    invert: false,
    slope: 1,
    intercept: 0,
    windowCenter: 128,
    windowWidth: 256,
    minPixelValue: Math.min(...pixels),
    maxPixelValue: Math.max(...pixels),
    sizeInBytes: pixels.byteLength,
    imageFrame: {},
    getPixelData: () => pixels,
    ...fields,
  };
}

describe('the modality LUT of an image of a custom loader', () => {
  let images;
  let count = 0;

  beforeAll(() =>
    imageLoader.registerImageLoader(SCHEME, (imageId) => ({
      promise: Promise.resolve(images.get(imageId)()),
    }))
  );
  beforeEach(() => {
    images = new Map();
  });
  afterEach(() => cache.purgeCache());

  function addImage(pixels, fields) {
    const imageId = `${SCHEME}:${++count}`;

    images.set(imageId, () => createStoredImage(imageId, pixels, fields));
    return imageId;
  }

  it.each([
    [0, [70, 60, 50], Uint16Array.of(0, 1, 2, 3), [70, 60, 50, 50]],
    [
      100,
      [60, 120, 240],
      Uint16Array.of(99, 100, 101, 103),
      [60, 60, 120, 240],
    ],
    [-2, [10, 20, 30], Int16Array.of(-3, -2, -1, 0), [10, 10, 20, 30]],
  ])(
    'is in the pixels that every reader of the loaded image gets, for the first value %s',
    async (firstValueMapped, lut, stored, expected) => {
      const imageId = addImage(stored, {
        modalityLUT: { firstValueMapped, lut },
      });
      const image = await imageLoader.loadAndCacheImage(imageId);

      expect(Array.from(image.voxelManager.getScalarData())).toEqual(expected);
      expect(Array.from(image.getPixelData())).toEqual(expected);
      expect([image.minPixelValue, image.maxPixelValue]).toEqual([
        Math.min(...expected),
        Math.max(...expected),
      ]);
      // The table is not applied a second time by the CPU rendering.
      expect(image.modalityLUT).toBeUndefined();
      const { data } = renderToImageDataCPU(image);
      expect(Array.from(data.filter((_, i) => i % 4 === 0))).toEqual(expected);
    }
  );

  it('maps the pixels once when the loader gives the same array again', async () => {
    const stored = Uint16Array.of(0, 1);
    const imageId = addImage(stored, {
      modalityLUT: { firstValueMapped: 0, lut: [1, 0] },
    });
    const first = await imageLoader.loadImage(imageId);
    const second = await imageLoader.loadImage(imageId);

    expect(Array.from(first.getPixelData())).toEqual([1, 0]);
    expect(Array.from(second.getPixelData())).toEqual([1, 0]);
    expect(Array.from(stored)).toEqual([0, 1]);
  });

  it('leaves rescaled pixels, stored values that were asked for and images without a table as they are', async () => {
    const stored = Uint16Array.of(0, 1);
    const plain = await imageLoader.loadImage(addImage(stored));
    const rescaled = await imageLoader.loadImage(
      addImage(stored, {
        preScale: { enabled: true, scaled: true },
        modalityLUT: { firstValueMapped: 0, lut: [7, 8] },
      })
    );

    const unscaled = await imageLoader.loadImage(
      addImage(stored, {
        preScale: { enabled: false },
        modalityLUT: { firstValueMapped: 0, lut: [7, 8] },
      })
    );

    expect(plain.getPixelData()).toBe(stored);
    expect(Array.from(unscaled.getPixelData())).toEqual([0, 1]);
    expect(Array.from(rescaled.getPixelData())).toEqual([0, 1]);
  });
});
