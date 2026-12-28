import { getWebWorkerManager, metaData } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';

import createImage from '../imageLoader/createImage';
import getImageFrame from '../imageLoader/getImageFrame';
import type { DICOMLoaderIImage } from '../types';

jest.mock('../imageLoader/getImageFrame');

const JPEG_BASELINE = '1.2.840.10008.1.2.4.50';
const ROWS = 3;
const COLUMNS = 4;
const NUM_PIXELS = ROWS * COLUMNS;

// The colors of each compressed frame, by its first byte.
const COLORS: Record<number, [number, number, number]> = {
  1: [210, 60, 30],
  2: [20, 160, 90],
};

function metadataProvider(type: string) {
  return type === 'imagePlaneModule' ? {} : undefined;
}

function repeat(color: number[]): number[] {
  return Array.from({ length: NUM_PIXELS }, () => color).flat();
}

/** The colors that a canvas shows, without alpha. */
function colorsOf(canvas: HTMLCanvasElement): number[] {
  const { width, height } = canvas;
  const { data } = canvas.getContext('2d').getImageData(0, 0, width, height);

  return Array.from(data).filter((_, index) => index % 4 !== 3);
}

/**
 * The browser decodes a color JPEG with an Image element. jsdom decodes none,
 * so this one is a canvas in the color of the frame.
 */
function mockImageElement() {
  const create = document.createElement.bind(document);

  return jest.spyOn(window, 'Image').mockImplementation(() => {
    const image = create('canvas');
    image.width = COLUMNS;
    image.height = ROWS;
    Object.defineProperty(image, 'src', {
      set(url: string) {
        const [red, green, blue] =
          COLORS[atob(url.split(',')[1]).charCodeAt(0)];
        const context = image.getContext('2d');
        context.fillStyle = `rgb(${red}, ${green}, ${blue})`;
        context.fillRect(0, 0, COLUMNS, ROWS);
        setTimeout(() => image.onload.call(image, undefined));
      },
    });

    return image as unknown as HTMLImageElement;
  });
}

describe('the memory of color JPEG images', () => {
  let canvases: HTMLCanvasElement[];

  beforeEach(() => {
    (getImageFrame as jest.Mock).mockImplementation((imageId: string) => ({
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
    }));
    mockImageElement();

    const create = document.createElement.bind(document);
    canvases = [];
    jest.spyOn(document, 'createElement').mockImplementation(((
      name: string
    ) => {
      const element = create(name);
      if (name === 'canvas') {
        canvases.push(element as HTMLCanvasElement);
      }
      return element;
    }) as typeof document.createElement);
    metaData.addProvider(metadataProvider, 10000);
  });

  afterEach(() => {
    metaData.removeProvider(metadataProvider);
    jest.restoreAllMocks();
  });

  function load(frame: number, options = { useRGBA: false }) {
    return createImage(
      `test:${frame}`,
      Uint8Array.of(frame, 0, 0, 0),
      JPEG_BASELINE,
      options
    ) as Promise<DICOMLoaderIImage>;
  }

  /** The canvases that still hold a picture of the image size. */
  const heldCanvases = () =>
    canvases.filter(({ width, height }) => width === COLUMNS && height === ROWS)
      .length;

  it('keeps the RGB pixels only, without the RGBA copy and the decode canvas', async () => {
    const image = await load(1);

    expect(Array.from(image.getPixelData())).toEqual(repeat(COLORS[1]));
    expect(image.sizeInBytes).toBe(NUM_PIXELS * 3);
    expect((image.imageFrame as Types.IImageFrame).imageData).toBeUndefined();
    expect(heldCanvases()).toBe(0);
  });

  it('leaves the RGB pixels alone when the CPU path asks for a canvas', async () => {
    const image = await load(1);

    expect(colorsOf(image.getCanvas())).toEqual(repeat(COLORS[1]));

    expect(Array.from(image.getPixelData())).toEqual(repeat(COLORS[1]));
    expect((image.imageFrame as Types.IImageFrame).imageData).toBeUndefined();
  });

  it('draws the right picture for two images in turn', async () => {
    const first = await load(1);
    const second = await load(2);

    for (let turn = 0; turn < 2; turn++) {
      expect(colorsOf(first.getCanvas())).toEqual(repeat(COLORS[1]));
      // The CPU path asks twice for each draw.
      expect(first.getCanvas()).toBe(first.getCanvas());
      expect(colorsOf(second.getCanvas())).toEqual(repeat(COLORS[2]));
    }
  });

  it('draws a converted image again after it left the cache and was loaded again', async () => {
    const loadRGB = () =>
      createImage(
        'test:reloaded',
        Uint8Array.of(1),
        '1.2.840.10008.1.2.1'
      ) as Promise<DICOMLoaderIImage>;
    jest
      .spyOn(getWebWorkerManager(), 'executeTask')
      .mockImplementation(async () => ({
        ...getImageFrame('test:reloaded'),
        photometricInterpretation: 'RGB',
        pixelDataLength: NUM_PIXELS * 3,
        pixelData: Uint8Array.from(repeat(COLORS[2])),
      }));

    const before = await loadRGB();
    expect(colorsOf(before.getCanvas())).toEqual(repeat(COLORS[2]));

    const canvas = (await loadRGB()).getCanvas();

    expect([canvas.width, canvas.height]).toEqual([COLUMNS, ROWS]);
    expect(colorsOf(canvas)).toEqual(repeat(COLORS[2]));
  });

  it('gives an application that asks for RGBA its four components', async () => {
    const image = await load(1, { useRGBA: true });

    expect(image.getPixelData()).toHaveLength(NUM_PIXELS * 4);
    expect(colorsOf(image.getCanvas())).toEqual(repeat(COLORS[1]));
  });
});
