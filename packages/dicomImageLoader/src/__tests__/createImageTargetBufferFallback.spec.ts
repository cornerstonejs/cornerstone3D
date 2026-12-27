// The decode runs in a web worker; run the worker's decode in this thread.
jest.mock('../imageLoader/decodeImageFrame', () => ({
  __esModule: true,
  default: jest.fn(
    (imageFrame, transferSyntax, pixelData, _canvas, options, decodeConfig) =>
      jest
        .requireActual('../decodeImageFrameWorker')
        .decodeImageFrame(
          imageFrame,
          transferSyntax,
          pixelData,
          decodeConfig,
          options
        )
  ),
}));

// The worker imports every decoder, and the WASM ones don't load under jest.
jest.mock('../shared/decoders/decodeJPEGBaseline8Bit', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEGLossless', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEGLS', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEG2000', () => jest.fn());
jest.mock('../shared/decoders/decodeHTJ2K', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEGXL', () => jest.fn());

import { metaData } from '@cornerstonejs/core';
import createImage from '../imageLoader/createImage';

const EXPLICIT_LITTLE_ENDIAN = '1.2.840.10008.1.2.1';
const imageId = 'wadors:target-buffer-fallback';
const storedValues = [0, 100, 1000];
let modalityLutModule;

function provider(type: string, id: string) {
  if (id !== imageId) {
    return;
  }
  switch (type) {
    case 'imagePixelModule':
      return {
        samplesPerPixel: 1,
        photometricInterpretation: 'MONOCHROME2',
        rows: 1,
        columns: storedValues.length,
        bitsAllocated: 16,
        bitsStored: 16,
        highBit: 15,
        pixelRepresentation: 0,
      };
    case 'modalityLutModule':
      return modalityLutModule;
    case 'generalSeriesModule':
      return { modality: 'MR' };
    case 'imagePlaneModule':
      return { rowPixelSpacing: 1, columnPixelSpacing: 1 };
    default:
      return;
  }
}

function storedPixelData() {
  return new Uint8Array(new Uint16Array(storedValues).buffer);
}

describe('createImage with a target type the scaled values do not fit', () => {
  beforeAll(() => metaData.addProvider(provider, 10000));
  afterAll(() => metaData.removeProvider(provider));
  beforeEach(() => {
    modalityLutModule = { rescaleSlope: -1, rescaleIntercept: 0 };
  });

  it('keeps the values of the type the worker fell back to', async () => {
    const image = await createImage(
      imageId,
      storedPixelData(),
      EXPLICIT_LITTLE_ENDIAN,
      { targetBuffer: { type: 'Uint8Array' } }
    );
    const pixelData = image.getPixelData();

    expect(pixelData).toBeInstanceOf(Int16Array);
    expect(Array.from(pixelData)).toEqual([0, -100, -1000]);
    expect(image.minPixelValue).toBe(-1000);
    expect(image.maxPixelValue).toBe(0);
  });

  it('keeps the values and leaves a target array buffer that cannot hold them', async () => {
    const arrayBuffer = new ArrayBuffer(16);
    const image = await createImage(
      imageId,
      storedPixelData(),
      EXPLICIT_LITTLE_ENDIAN,
      {
        targetBuffer: {
          type: 'Uint8Array',
          arrayBuffer,
          offset: 4,
          length: storedValues.length,
        },
      }
    );
    const pixelData = image.getPixelData();

    expect(pixelData).toBeInstanceOf(Int16Array);
    expect(Array.from(pixelData)).toEqual([0, -100, -1000]);
    expect(image.minPixelValue).toBe(-1000);
    expect(image.maxPixelValue).toBe(0);
    // The buffer can't hold these values, so it is left as it was.
    expect(Array.from(new Uint8Array(arrayBuffer))).toEqual(
      new Array(16).fill(0)
    );
  });

  it('copies the values into a target array buffer of another type', async () => {
    modalityLutModule = { rescaleSlope: 1, rescaleIntercept: 100 };
    const arrayBuffer = new ArrayBuffer(16);
    const image = await createImage(
      imageId,
      storedPixelData(),
      EXPLICIT_LITTLE_ENDIAN,
      {
        targetBuffer: {
          type: 'Float32Array',
          arrayBuffer,
          offset: 0,
          length: storedValues.length,
        },
      }
    );
    const pixelData = image.getPixelData();

    expect(pixelData).toBeInstanceOf(Float32Array);
    expect(pixelData.buffer).toBe(arrayBuffer);
    expect(Array.from(pixelData)).toEqual([100, 200, 1100]);
  });

  it('writes values that fit into the target array buffer (guard)', async () => {
    modalityLutModule = { rescaleSlope: 1, rescaleIntercept: 100 };
    const arrayBuffer = new ArrayBuffer(16);
    const image = await createImage(
      imageId,
      storedPixelData(),
      EXPLICIT_LITTLE_ENDIAN,
      {
        targetBuffer: {
          type: 'Uint16Array',
          arrayBuffer,
          offset: 4,
          length: storedValues.length,
        },
      }
    );
    const pixelData = image.getPixelData();

    expect(pixelData).toBeInstanceOf(Uint16Array);
    expect(pixelData.buffer).toBe(arrayBuffer);
    expect(Array.from(pixelData)).toEqual([100, 200, 1100]);
  });

  it('keeps the requested type and values without an array buffer (guard)', async () => {
    modalityLutModule = { rescaleSlope: 1, rescaleIntercept: 100 };
    const image = await createImage(
      imageId,
      storedPixelData(),
      EXPLICIT_LITTLE_ENDIAN,
      { targetBuffer: { type: 'Uint16Array' } }
    );
    const pixelData = image.getPixelData();

    expect(pixelData).toBeInstanceOf(Uint16Array);
    expect(Array.from(pixelData)).toEqual([100, 200, 1100]);
  });
  it('keeps the non-integer values of a fractional slope', async () => {
    modalityLutModule = { rescaleSlope: 0.5, rescaleIntercept: 0 };
    const image = await createImage(
      imageId,
      new Uint8Array(new Uint16Array([1, 100, 1001]).buffer),
      EXPLICIT_LITTLE_ENDIAN,
      { targetBuffer: { type: 'Uint16Array' } }
    );
    const pixelData = image.getPixelData();

    expect(pixelData).toBeInstanceOf(Float32Array);
    expect(Array.from(pixelData)).toEqual([0.5, 50, 500.5]);
  });

  it('converts values that fit to a larger requested type (guard)', async () => {
    modalityLutModule = { rescaleSlope: 1, rescaleIntercept: 100 };
    const image = await createImage(
      imageId,
      storedPixelData(),
      EXPLICIT_LITTLE_ENDIAN,
      { targetBuffer: { type: 'Float32Array' } }
    );
    const pixelData = image.getPixelData();

    expect(pixelData).toBeInstanceOf(Float32Array);
    expect(Array.from(pixelData)).toEqual([100, 200, 1100]);
  });
});
