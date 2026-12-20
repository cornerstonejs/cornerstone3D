import { getTransferSyntaxForContentType } from '../imageLoader/wadors/loadImage';
import extractMultipart from '../imageLoader/wadors/extractMultipart';
import { decodeImageFrame } from '../decodeImageFrameWorker';

// The worker imports every decoder, and the WASM ones don't load under jest.
// RLE and little endian are plain JavaScript and stay real.
jest.mock('../shared/decoders/decodeJPEGBaseline8Bit', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEGLossless', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEGLS', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEG2000', () => jest.fn());
jest.mock('../shared/decoders/decodeHTJ2K', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEGXL', () => jest.fn());

const RLE_LOSSLESS = '1.2.840.10008.1.2.5';

// PS3.18 Table 8.7.3-5 names the RLE media type image/dicom-rle, with RLE
// Lossless as its default transfer syntax. image/x-dicom-rle is the older,
// experimental name that the standard replaced.
describe('getTransferSyntaxForContentType and image/dicom-rle', () => {
  it('maps the standard image/dicom-rle media type to RLE Lossless', () => {
    expect(getTransferSyntaxForContentType('image/dicom-rle')).toBe(
      RLE_LOSSLESS
    );
    expect(
      getTransferSyntaxForContentType(
        'multipart/related; type="image/dicom-rle"'
      )
    ).toBe(RLE_LOSSLESS);
    expect(
      getTransferSyntaxForContentType('multipart/related; type=image/dicom-rle')
    ).toBe(RLE_LOSSLESS);
  });

  it('keeps an explicit transfer-syntax parameter on image/dicom-rle', () => {
    expect(
      getTransferSyntaxForContentType(
        `image/dicom-rle; transfer-syntax=${RLE_LOSSLESS}`
      )
    ).toBe(RLE_LOSSLESS);
  });

  it('still maps the legacy image/x-dicom-rle media type to RLE Lossless', () => {
    expect(getTransferSyntaxForContentType('image/x-dicom-rle')).toBe(
      RLE_LOSSLESS
    );
    expect(
      getTransferSyntaxForContentType(
        'multipart/related; type="image/x-dicom-rle"'
      )
    ).toBe(RLE_LOSSLESS);
  });
});

/** One 8 bit RLE segment holding the given bytes as a single literal run. */
function rleFrame(pixels: number[]): Uint8Array {
  const header = new Uint8Array(64);
  const view = new DataView(header.buffer);
  view.setUint32(0, 1, true); // one segment
  view.setUint32(4, 64, true); // that starts right after the header
  const segment = [pixels.length - 1, ...pixels];
  if (segment.length % 2) {
    segment.push(0);
  }
  return new Uint8Array([...header, ...segment]);
}

function multipartResponse(partContentType: string, body: Uint8Array) {
  const boundary = '--boundary-rle';
  const head = `${boundary}\r\nContent-Type: ${partContentType}\r\n\r\n`;
  const tail = `\r\n${boundary}--`;
  const bytes = [
    ...Array.from(head, (c) => c.charCodeAt(0)),
    ...body,
    ...Array.from(tail, (c) => c.charCodeAt(0)),
  ];
  return new Uint8Array(bytes).buffer;
}

describe('a wadors RLE frame sent as image/dicom-rle without transfer-syntax', () => {
  const pixels = [10, 20, 30, 40, 50, 60];

  it('is decoded as RLE Lossless', async () => {
    const extracted = extractMultipart(
      'multipart/related; type="image/dicom-rle"; boundary=boundary-rle',
      multipartResponse('image/dicom-rle', rleFrame(pixels))
    );
    const transferSyntax = getTransferSyntaxForContentType(
      extracted.contentType
    );
    expect(transferSyntax).toBe(RLE_LOSSLESS);

    const imageFrame = await decodeImageFrame(
      {
        rows: 2,
        columns: 3,
        samplesPerPixel: 1,
        bitsAllocated: 8,
        bitsStored: 8,
        pixelRepresentation: 0,
        planarConfiguration: 0,
        photometricInterpretation: 'MONOCHROME2',
      },
      transferSyntax,
      new Uint8Array(extracted.pixelData),
      {},
      { preScale: { enabled: false } }
    );

    expect(Array.from(imageFrame.pixelData)).toEqual(pixels);
  });
});
