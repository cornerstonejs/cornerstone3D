import fs from 'fs';
import path from 'path';
import * as dicomParser from 'dicom-parser';

import getPixelData from '../imageLoader/wadouri/getPixelData';
import { decodeImageFrame } from '../decodeImageFrameWorker';

// The worker imports every decoder, and the WASM ones don't load under jest.
jest.mock('../shared/decoders/decodeJPEGBaseline8Bit', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEGLossless', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEGLS', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEG2000', () => jest.fn());
jest.mock('../shared/decoders/decodeHTJ2K', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEGXL', () => jest.fn());

const testImages = path.resolve(__dirname, '../../testImages');

function readDataSet(name: string) {
  return dicomParser.parseDicom(
    new Uint8Array(fs.readFileSync(path.join(testImages, name)))
  );
}

// The API must do this: a frame leaves dicom-parser as little endian words,
// the byte order that dcmjs 1.x gives, so the decoders never swap.
describe('getPixelData of the legacy dicom-parser path', () => {
  it('gives an Explicit VR Big Endian frame as little endian words, and keeps the cached bytes', () => {
    const bigEndian = readDataSet(
      'CTImage.dcm_BigEndianExplicitTransferSyntax_1.2.840.10008.1.2.2.dcm'
    );
    const littleEndian = readDataSet(
      'CTImage.dcm_LittleEndianExplicitTransferSyntax_1.2.840.10008.1.2.1.dcm'
    );

    const expected = getPixelData(littleEndian, 0);
    expect(getPixelData(bigEndian, 0)).toEqual(expected);
    // A second read of the cached data set gives the same words.
    expect(getPixelData(bigEndian, 0)).toEqual(expected);
  });
});

/** Decodes frame bytes with the image frame fields of the data set. */
async function decode(dataSet, transferSyntax: string, pixelData) {
  const imageFrame = {
    rows: dataSet.uint16('x00280010'),
    columns: dataSet.uint16('x00280011'),
    samplesPerPixel: dataSet.uint16('x00280002'),
    bitsAllocated: dataSet.uint16('x00280100'),
    bitsStored: dataSet.uint16('x00280101'),
    pixelRepresentation: dataSet.uint16('x00280103'),
    photometricInterpretation: dataSet.string('x00280004'),
  };
  const decoded = await decodeImageFrame(
    imageFrame,
    transferSyntax,
    pixelData,
    {},
    { preScale: { enabled: false } }
  );
  return Array.from(decoded.pixelData);
}

// The API must do this: the public decodeImageFrame decodes raw big endian bytes.
describe('decodeImageFrame of Explicit VR Big Endian', () => {
  it('decodes raw big endian frame bytes to the little endian pixels', async () => {
    const bigEndian = readDataSet(
      'CTImage.dcm_BigEndianExplicitTransferSyntax_1.2.840.10008.1.2.2.dcm'
    );
    const littleEndian = readDataSet(
      'CTImage.dcm_LittleEndianExplicitTransferSyntax_1.2.840.10008.1.2.1.dcm'
    );
    const { dataOffset, length } = bigEndian.elements.x7fe00010;
    const raw = bigEndian.byteArray.slice(dataOffset, dataOffset + length);

    const expected = await decode(
      littleEndian,
      '1.2.840.10008.1.2.1',
      getPixelData(littleEndian, 0)
    );
    expect(await decode(bigEndian, '1.2.840.10008.1.2.2', raw)).toEqual(
      expected
    );
  });
});
