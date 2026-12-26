// The decode runs in a web worker; return the frame directly instead.
jest.mock('../imageLoader/decodeImageFrame', () => ({
  __esModule: true,
  default: jest.fn(async (imageFrame) => ({
    ...imageFrame,
    pixelData: new Uint16Array([0, 1, 2, 3]),
    smallestPixelValue: 0,
    largestPixelValue: 3,
  })),
}));

import { metaData } from '@cornerstonejs/core';
import createImage from '../imageLoader/createImage';

const imageId = 'dicomfile:modality-lut-sequence-test';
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
        rows: 2,
        columns: 2,
        bitsAllocated: 16,
        bitsStored: 12,
        highBit: 11,
        pixelRepresentation: 0,
      };
    case 'modalityLutModule':
      return modalityLutModule;
    case 'sopCommonModule':
      // DX for presentation: its Modality LUT is for display
      return { sopClassUID: '1.2.840.10008.5.1.4.1.1.1.1' };
    case 'imagePlaneModule':
      return { rowPixelSpacing: 1, columnPixelSpacing: 1 };
    default:
      return;
  }
}

function load() {
  return createImage(imageId, new Uint8Array(8), '1.2.840.10008.1.2.1', {
    preScale: { enabled: false },
  });
}

describe('createImage Modality LUT Sequence', () => {
  beforeAll(() => metaData.addProvider(provider, 10000));
  afterAll(() => metaData.removeProvider(provider));

  // The @cornerstonejs/metadata providers give the naturalized item.
  it('reads a naturalized Modality LUT Sequence item', async () => {
    modalityLutModule = {
      modalityLUTSequence: [
        {
          LUTDescriptor: [4, 0, 16],
          ModalityLUTType: 'OD',
          LUTData: [100, 200, 300, 400],
        },
      ],
    };

    const image = await load();

    expect(image.modalityLUT).toEqual({
      lut: [100, 200, 300, 400],
      firstValueMapped: 0,
      numBitsPerEntry: 16,
    });
  });

  // Guard: the legacy wadouri provider gives the item already read.
  it('keeps a Modality LUT that was already read', async () => {
    modalityLutModule = {
      modalityLUTSequence: [
        {
          id: '1',
          firstValueMapped: 2,
          numBitsPerEntry: 16,
          lut: [10, 20],
        },
      ],
    };

    const image = await load();

    expect(image.modalityLUT).toMatchObject({
      lut: [10, 20],
      firstValueMapped: 2,
      numBitsPerEntry: 16,
    });
  });

  // Guard: no sequence, or an item without LUT Data, gives no Modality LUT.
  it('gives no Modality LUT without a usable item', async () => {
    for (const module of [
      {},
      { modalityLUTSequence: [] },
      { modalityLUTSequence: [{ LUTDescriptor: [4, 0, 16] }] },
    ]) {
      modalityLutModule = module;

      const image = await load();

      expect(image.modalityLUT).toBeUndefined();
    }
  });
});
