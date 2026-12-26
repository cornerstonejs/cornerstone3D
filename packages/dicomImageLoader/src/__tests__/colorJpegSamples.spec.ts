import { metaData } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';

import createImage from '../imageLoader/createImage';
import decodeJPEGBaseline8BitColor from '../imageLoader/decodeJPEGBaseline8BitColor';
import getImageFrame from '../imageLoader/getImageFrame';
import getMinMax from '../shared/getMinMax';
import type { DICOMLoaderIImage } from '../types';

jest.mock('../imageLoader/getImageFrame');

/**
 * The samples of a color JPEG that the browser decodes. The image gets all of
 * them with their true extremes, and it is the only owner of their buffer.
 */

const JPEG_BASELINE = '1.2.840.10008.1.2.4.50';
const ROWS = 70;
const COLUMNS = 90;
const NUM_PIXELS = ROWS * COLUMNS;

type Picture = {
  color: (pixel: number) => [number, number, number];
  min: number;
  max: number;
};

const PICTURES: Record<string, Picture> = {
  // The alpha of the canvas, 255, is the highest byte of such a frame.
  dark: { color: (p) => [p % 37, 0, 1], min: 0, max: 36 },
  'low contrast': { color: (p) => [60 + (p % 81), 99, 61], min: 60, max: 140 },
  bright: { color: (p) => [100 + (p % 156), 254, 101], min: 100, max: 255 },
  'full range': { color: (p) => [p % 256, 255, 0], min: 0, max: 255 },
  'darkest and brightest at the end': {
    color: (p) => (p === NUM_PIXELS - 1 ? [254, 7, 8] : [200, 90, 90]),
    min: 7,
    max: 254,
  },
};
const names = Object.keys(PICTURES);

/** The colors of a picture, as RGBA for a canvas or as RGB. */
const samplesOf = (name: string, isRGBA: boolean) =>
  Array.from({ length: NUM_PIXELS }, (_, pixel) => {
    const color = PICTURES[name].color(pixel);

    return isRGBA ? [...color, 255] : color;
  }).flat();

/**
 * Stands in for the JPEG decoder of the browser, which jsdom lacks: a canvas
 * with the picture that the first byte of the "JPEG" names.
 */
function mockImageElement() {
  const create = document.createElement.bind(document);

  jest.spyOn(window, 'Image').mockImplementation(() => {
    const image = create('canvas');
    image.width = COLUMNS;
    image.height = ROWS;
    Object.defineProperty(image, 'src', {
      set(url: string) {
        const name = names[atob(url.split(',')[1]).charCodeAt(0)];
        const context = image.getContext('2d');
        const picture = context.createImageData(COLUMNS, ROWS);
        picture.data.set(samplesOf(name, true));
        context.putImageData(picture, 0, 0);
        setTimeout(() => image.onload.call(image, undefined));
      },
    });

    return image as unknown as HTMLImageElement;
  });
}

const newFrame = (imageId: string) =>
  ({
    imageId,
    rows: ROWS,
    columns: COLUMNS,
    samplesPerPixel: 3,
    photometricInterpretation: 'YBR_FULL_422',
    planarConfiguration: 0,
    bitsAllocated: 8,
    bitsStored: 8,
    highBit: 7,
    pixelRepresentation: 0,
  }) as unknown as Types.IImageFrame;

const compress = (name: string) => Uint8Array.of(names.indexOf(name), 0, 0, 0);

const load = (name: string, useRGBA = false) =>
  createImage(`test:${name}`, compress(name), JPEG_BASELINE, {
    useRGBA,
  }) as Promise<DICOMLoaderIImage>;

/** The colors that a canvas shows, without alpha. */
function colorsOf(canvas: HTMLCanvasElement) {
  const { data } = canvas
    .getContext('2d')
    .getImageData(0, 0, canvas.width, canvas.height);

  return Array.from(data).filter((_, index) => index % 4 !== 3);
}

const metadataProvider = (type: string) =>
  type === 'imagePlaneModule' ? {} : undefined;

describe('the samples of a color JPEG', () => {
  beforeEach(() => {
    (getImageFrame as jest.Mock).mockImplementation(newFrame);
    mockImageElement();
    metaData.addProvider(metadataProvider, 10000);
  });

  afterEach(() => {
    metaData.removeProvider(metadataProvider);
    jest.restoreAllMocks();
  });

  describe.each(names)('of a picture that is: %s', (name) => {
    const { min, max } = PICTURES[name];

    it('are all in the RGB image, with their extremes', async () => {
      const image = await load(name);

      expect(image.dataType).toBe('Uint8Array');
      expect(Array.from(image.getPixelData())).toEqual(samplesOf(name, false));
      expect([image.minPixelValue, image.maxPixelValue]).toEqual([min, max]);
      expect(colorsOf(image.getCanvas())).toEqual(samplesOf(name, false));
    });

    it('are all in the RGBA image, where alpha counts as a sample', async () => {
      const image = await load(name, true);

      expect(image.dataType).toBe('Uint8Array');
      expect(Array.from(image.getPixelData())).toEqual(samplesOf(name, true));
      expect([image.minPixelValue, image.maxPixelValue]).toEqual([min, 255]);
      expect(colorsOf(image.getCanvas())).toEqual(samplesOf(name, false));
    });
  });

  it('are not copied once more for an RGBA image', async () => {
    const context = Object.getPrototypeOf(
      document.createElement('canvas').getContext('2d')
    );
    const read = jest.spyOn(context, 'getImageData');

    const image = await load('low contrast', true);

    const [{ value }] = read.mock.results;
    expect(image.getPixelData().buffer).toBe((value as ImageData).data.buffer);
  });

  it('belong to one image, whatever happens to another image of the frame', async () => {
    const [changed, given, kept] = [
      await load('bright', true),
      await load('bright', true),
      await load('bright', true),
    ];
    const canvas = changed.getCanvas();

    changed.getPixelData().fill(3);
    const { buffer } = given.getPixelData();
    structuredClone(buffer, { transfer: [buffer as ArrayBuffer] });

    expect(given.getPixelData()).toHaveLength(0);
    // Nothing else of the image refers to the buffer.
    expect(changed.imageFrame).not.toHaveProperty('imageData');
    expect(colorsOf(canvas)).toEqual(samplesOf('bright', false));
    expect(Array.from(kept.getPixelData())).toEqual(samplesOf('bright', true));
  });

  it('stay on the canvas and in the image data of a direct call of the decoder', async () => {
    const canvas = document.createElement('canvas');

    const frame = await decodeJPEGBaseline8BitColor(
      newFrame('test:direct'),
      compress('dark'),
      canvas
    );

    expect(Array.from(frame.pixelData as Uint8Array)).toEqual(
      samplesOf('dark', true)
    );
    expect([frame.smallestPixelValue, frame.largestPixelValue]).toEqual([
      0, 255,
    ]);
    expect(frame.imageData.data.buffer).toBe(frame.pixelData.buffer);
    expect(colorsOf(canvas)).toEqual(samplesOf('dark', false));
  });
});

describe('the search for the extremes of the samples', () => {
  /** An array of one value, with others at some places. */
  function values<T extends Types.PixelDataTypedArray>(
    array: T,
    value: number,
    others: Record<number, number>
  ) {
    array.fill(value);
    Object.entries(others).forEach(([at, other]) => {
      array[at] = other;
    });

    return array;
  }

  /** Counts the values that a function reads from an array. */
  function countReads(array: Uint8Array) {
    const counter = { reads: 0, array: undefined as Uint8Array };

    counter.array = new Proxy(array, {
      get(target, key) {
        counter.reads += /^\d+$/.test(String(key)) ? 1 : 0;

        return Reflect.get(target, key);
      },
    });

    return counter;
  }

  it('ends soon after bytes had both 0 and 255', () => {
    const last = 20000;
    const bytes = values(new Uint8Array(1_000_000), 80, { 5: 255, [last]: 0 });
    const counter = countReads(bytes);

    expect(getMinMax(counter.array)).toEqual({ min: 0, max: 255 });
    expect(counter.reads).toBeLessThan(last + 5000);
  });

  it.each([Uint8Array, Uint8ClampedArray])(
    'finds the extremes of a %p wherever they are',
    (Bytes) => {
      const places = [0, 1, 2, 4095, 4096, 4097, 4098, 8192, 8193, 9998, 9999];

      for (const low of places) {
        for (const high of places.filter((place) => place !== low)) {
          for (const [min, max] of [
            [0, 255],
            [0, 254],
            [1, 255],
          ]) {
            const bytes = values(new Bytes(10000), 80, {
              [low]: min,
              [high]: max,
            });

            expect(getMinMax(bytes)).toEqual({ min, max });
          }
        }
      }
    }
  );

  it('goes on past 0 and 255 in all other types', () => {
    const others = { 0: 0, 1: 255, 19999: 100 };

    expect(
      getMinMax(values(new Int8Array(20000), 0, { 1: -1, 19999: 90 }))
    ).toEqual({ min: -1, max: 90 });
    expect(
      getMinMax(
        values(new Int16Array(20000), 7, { ...others, 9000: -40, 9001: 4000 })
      )
    ).toEqual({ min: -40, max: 4000 });
    expect(
      getMinMax(values(new Uint16Array(20000), 7, { ...others, 9001: 65535 }))
    ).toEqual({ min: 0, max: 65535 });
    expect(
      getMinMax(
        values(new Float32Array(20000), 7, {
          ...others,
          9000: -0.5,
          9001: 255.5,
        })
      )
    ).toEqual({ min: -0.5, max: 255.5 });
    expect(
      getMinMax(values(new Float32Array(20000), 7, { ...others, 9000: NaN }))
    ).toEqual({ min: NaN, max: NaN });
  });

  it('gives no extremes for an empty array', () => {
    const none = { min: undefined, max: undefined };

    expect(getMinMax(new Uint8Array(0))).toEqual(none);
    expect(getMinMax(new Float32Array(0))).toEqual(none);
  });
});
