import { metaData } from '@cornerstonejs/core';
import createImage from '../imageLoader/createImage';
import decodeImageFrame from '../imageLoader/decodeImageFrame';

// The frame goes to a web worker, which cannot take a promise.
jest.mock('../imageLoader/decodeImageFrame', () => ({
  __esModule: true,
  default: jest.fn(async (imageFrame) => {
    structuredClone(imageFrame);
    throw new Error('sent to the worker');
  }),
}));

const NativePromise = globalThis.Promise;
const imageId = 'wadors:palette-promise';
const lut = () => NativePromise.resolve(new Uint8Array(4));

function provider(type: string, id: string) {
  if (id !== imageId || type !== 'imagePixelModule') {
    return;
  }

  return {
    samplesPerPixel: 1,
    photometricInterpretation: 'PALETTE COLOR',
    rows: 2,
    columns: 2,
    bitsAllocated: 8,
    bitsStored: 8,
    pixelRepresentation: 0,
    redPaletteColorLookupTableData: lut(),
    greenPaletteColorLookupTableData: lut(),
    bluePaletteColorLookupTableData: lut(),
  };
}

describe('a palette that is still loading', () => {
  beforeAll(() => metaData.addProvider(provider, 10000));
  afterAll(() => metaData.removeProvider(provider));
  afterEach(() => {
    globalThis.Promise = NativePromise;
  });

  // zone.js, which Angular uses, replaces the global Promise, and a native
  // async function still returns a native promise.
  it.each([
    ['the global Promise', NativePromise],
    [
      'another Promise',
      class ZoneAwarePromise extends NativePromise<unknown> {},
    ],
  ])('stays on the page with %s', async (_, promiseClass) => {
    globalThis.Promise = promiseClass as PromiseConstructor;

    await expect(
      createImage(imageId, new Uint8Array(4), '1.2.840.10008.1.2.1')
    ).rejects.toThrow('sent to the worker');
    expect(decodeImageFrame).toHaveBeenCalled();
  });
});
