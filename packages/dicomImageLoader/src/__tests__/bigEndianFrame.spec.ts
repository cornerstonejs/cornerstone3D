import fs from 'fs';
import path from 'path';
import * as dicomParser from 'dicom-parser';

import getPixelData from '../imageLoader/wadouri/getPixelData';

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
