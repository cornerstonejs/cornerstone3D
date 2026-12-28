// The decode runs in a web worker; run its function in place instead. The WASM
// decoders do not load under jest, and native pixels do not need them.
jest.mock('../shared/decoders/decodeJPEGBaseline8Bit', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEGLossless', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEGLS', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEG2000', () => jest.fn());
jest.mock('../shared/decoders/decodeHTJ2K', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEGXL', () => jest.fn());
jest.mock('../imageLoader/decodeImageFrame', () => ({
  __esModule: true,
  default: (frame, transferSyntax, pixels, _canvas, options, config) =>
    jest
      .requireActual('../decodeImageFrameWorker')
      .decodeImageFrame(frame, transferSyntax, pixels, config, options),
}));

import { DicomDict, DicomMetaDictionary } from '@dcmjs-org/legacy';
import {
  metaData,
  registerDefaultProviders,
  utilities,
} from '@cornerstonejs/metadata';
import { decodeImageFrame } from '../decodeImageFrameWorker';
import fileManager from '../imageLoader/wadouri/fileManager';
import { loadImageFromNaturalizedMetadata } from '../imageLoader/wadouri/loadImage';

const { denaturalizeDataset } = DicomMetaDictionary;
const LITTLE_ENDIAN = '1.2.840.10008.1.2.1';

/** Packs pixels of 0 and 1, the first one in the lowest bit (PS3.5 8.1.1). */
function pack(pixels: number[]): Uint8Array {
  const bytes = new Uint8Array(2 * Math.ceil(pixels.length / 16));
  pixels.forEach((pixel, index) => {
    bytes[index >> 3] |= pixel << (index & 7);
  });

  return bytes;
}

const pattern = (length: number) =>
  Array.from({ length }, (_, index) => ((index * index) % 7 < 3 ? 1 : 0));

/** The images of a local one bit file, from the default loader. */
async function loadLocalFile(rows, columns, frames, pixels) {
  const file = new DicomDict(
    denaturalizeDataset({
      MediaStorageSOPClassUID: '1.2.840.10008.5.1.4.1.1.7.1',
      MediaStorageSOPInstanceUID: '1.2.3.4',
      TransferSyntaxUID: LITTLE_ENDIAN,
    })
  );
  file.dict = denaturalizeDataset({
    SOPClassUID: '1.2.840.10008.5.1.4.1.1.7.1',
    SOPInstanceUID: '1.2.3.4',
    Modality: 'OT',
    Rows: rows,
    Columns: columns,
    NumberOfFrames: frames,
    SamplesPerPixel: 1,
    PhotometricInterpretation: 'MONOCHROME2',
    BitsAllocated: 1,
    BitsStored: 1,
    HighBit: 0,
    PixelRepresentation: 0,
    PixelData: [pack(pixels).buffer],
    _vrMap: { PixelData: 'OB' },
  });
  const imageId = fileManager.add(new Blob([file.write()]));
  const images = [];

  for (let frame = 1; frame <= frames; frame++) {
    images.push(
      await loadImageFromNaturalizedMetadata(
        frames > 1 ? `${imageId}?frame=${frame}` : imageId
      ).promise
    );
  }

  return images;
}

describe('uncompressed images of one bit per pixel, with the default loader', () => {
  beforeEach(() => {
    metaData.removeAllProviders();
    utilities.clearCacheData();
    registerDefaultProviders();
  });

  afterEach(() => {
    fileManager.purge();
    metaData.removeAllProviders();
    utilities.clearCacheData();
  });

  it('have one value for each pixel, and a window that shows them', async () => {
    const pixels = pattern(4 * 6);
    const [image] = await loadLocalFile(4, 6, 1, pixels);

    expect(Array.from(image.getPixelData())).toEqual(pixels);
    expect([image.minPixelValue, image.maxPixelValue]).toEqual([0, 1]);
  });

  it('keep the pixels of each frame when frames start on a byte', async () => {
    const pixels = pattern(3 * 16);
    const images = await loadLocalFile(4, 4, 3, pixels);

    expect(images.map((image) => Array.from(image.getPixelData()))).toEqual(
      [0, 16, 32].map((start) => pixels.slice(start, start + 16))
    );
  });
});

describe('decodeImageFrame of one bit per pixel', () => {
  const pixels = pattern(3 * 5);
  const decode = (bytes: Uint8Array, transferSyntax = LITTLE_ENDIAN) =>
    decodeImageFrame(
      {
        rows: 3,
        columns: 5,
        samplesPerPixel: 1,
        bitsAllocated: 1,
        bitsStored: 1,
        highBit: 0,
        pixelRepresentation: 0,
        photometricInterpretation: 'MONOCHROME2',
      },
      transferSyntax,
      bytes,
      {},
      { preScale: { enabled: false } }
    );

  it.each([LITTLE_ENDIAN, '1.2.840.10008.1.2', '1.2.840.10008.1.2.1.98'])(
    'unpacks a frame of a DICOMweb server: %s',
    async (transferSyntax) => {
      const decoded = await decode(pack(pixels), transferSyntax);

      expect(Array.from(decoded.pixelData)).toEqual(pixels);
      expect(decoded.pixelDataLength).toBe(15);
    }
  );

  it('leaves a frame that the legacy loader unpacked', async () => {
    const decoded = await decode(Uint8Array.from(pixels));

    expect(Array.from(decoded.pixelData)).toEqual(pixels);
  });
});
