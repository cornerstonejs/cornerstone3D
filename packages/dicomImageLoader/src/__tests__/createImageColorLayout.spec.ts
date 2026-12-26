import { metaData } from '@cornerstonejs/core';

import createImage from '../imageLoader/createImage';
import getImageFrame from '../imageLoader/getImageFrame';
import decodeImageFrame from '../imageLoader/decodeImageFrame';
import type { DICOMLoaderIImage } from '../types';

jest.mock('../imageLoader/getImageFrame');
jest.mock('../imageLoader/decodeImageFrame');

const ROWS = 2;
const COLUMNS = 3;
const NUM_PIXELS = ROWS * COLUMNS;

const metadataProvider = (type: string) =>
  type === 'imagePlaneModule' ? {} : undefined;

function frameOf(
  photometricInterpretation: string,
  valuesPerPixel: number,
  overrides = {}
) {
  return {
    rows: ROWS,
    columns: COLUMNS,
    samplesPerPixel: photometricInterpretation === 'PALETTE COLOR' ? 1 : 3,
    photometricInterpretation,
    planarConfiguration: 0,
    bitsAllocated: 8,
    bitsStored: 8,
    highBit: 7,
    pixelRepresentation: 0,
    pixelDataLength: NUM_PIXELS * valuesPerPixel,
    pixelData: Uint8Array.from(
      { length: NUM_PIXELS * valuesPerPixel },
      (_, index) => index
    ),
    ...overrides,
  };
}

const lut = Array.from({ length: 256 }, (_, index) => index);
const palette = {
  redPaletteColorLookupTableDescriptor: [256, 0, 8],
  greenPaletteColorLookupTableDescriptor: [256, 0, 8],
  bluePaletteColorLookupTableDescriptor: [256, 0, 8],
  redPaletteColorLookupTableData: lut,
  greenPaletteColorLookupTableData: lut,
  bluePaletteColorLookupTableData: lut,
};

const FRAMES = {
  'uncompressed RGB': () => frameOf('RGB', 3),
  YBR_FULL: () => frameOf('YBR_FULL', 3),
  'a decoder that gives RGBA': () => frameOf('YBR_FULL_422', 4),
  'PALETTE COLOR': () => frameOf('PALETTE COLOR', 1, palette),
};

// A viewport reads the pixels with the components that the image declares, so
// a wrong number shows noise (#3055).
describe('createImage - the declared layout of color pixels', () => {
  beforeEach(() => {
    metaData.addProvider(metadataProvider, 10000);
    (decodeImageFrame as jest.Mock).mockImplementation(async (frame) => frame);
  });

  afterEach(() => {
    metaData.removeProvider(metadataProvider);
    jest.resetAllMocks();
  });

  Object.entries(FRAMES).forEach(([name, makeFrame]) => {
    [false, true].forEach((useRGBA) => {
      it(`is the layout of the pixels: ${name}, useRGBA ${useRGBA}`, async () => {
        (getImageFrame as jest.Mock).mockImplementation(makeFrame);

        const image = (await createImage(
          'test:color',
          Uint8Array.of(1),
          '1.2.840.10008.1.2.1',
          { useRGBA }
        )) as DICOMLoaderIImage;
        const components = image.getPixelData().length / NUM_PIXELS;

        expect(image.numberOfComponents).toBe(components);
        expect(image.voxelManager.numberOfComponents).toBe(components);
        expect(image.rgba).toBe(components === 4);

        if (!useRGBA) {
          expect(components).toBe(3);
        }
      });
    });
  });
});
