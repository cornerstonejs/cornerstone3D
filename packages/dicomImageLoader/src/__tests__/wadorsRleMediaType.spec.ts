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

function multipartResponse(
  partContentType: string,
  body: Uint8Array,
  headerName = 'Content-Type'
) {
  const boundary = '--boundary-rle';
  const head = `${boundary}\r\n${headerName}: ${partContentType}\r\n\r\n`;
  const tail = `\r\n${boundary}--`;
  const bytes = [
    ...Array.from(head, (c) => c.charCodeAt(0)),
    ...body,
    ...Array.from(tail, (c) => c.charCodeAt(0)),
  ];
  return new Uint8Array(bytes).buffer;
}

async function decodeResponse(partContentType: string, headerName?: string) {
  const extracted = extractMultipart(
    'multipart/related; type="image/dicom-rle"; boundary=boundary-rle',
    multipartResponse(partContentType, rleFrame(pixels), headerName)
  );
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
    getTransferSyntaxForContentType(extracted.contentType),
    new Uint8Array(extracted.pixelData),
    {},
    { preScale: { enabled: false } }
  );

  return Array.from(imageFrame.pixelData);
}

const pixels = [10, 20, 30, 40, 50, 60];

describe('the pixels of a wadors RLE frame', () => {
  it('are decoded from image/dicom-rle without a transfer-syntax', async () => {
    expect(await decodeResponse('image/dicom-rle')).toEqual(pixels);
  });

  // A server can combine the spellings, and each one alone lost the syntax.
  it.each([
    ['content-type', 'image/dicom-rle'],
    ['CONTENT-TYPE', 'image/x-dicom-rle'],
    ['content-type', `image/dicom-rle; Transfer-Syntax=${RLE_LOSSLESS}`],
    [
      'Content-Type',
      `application/octet-stream; TRANSFER-SYNTAX="${RLE_LOSSLESS}"`,
    ],
  ])('are decoded from "%s: %s"', async (headerName, partContentType) => {
    expect(await decodeResponse(partContentType, headerName)).toEqual(pixels);
  });
});
