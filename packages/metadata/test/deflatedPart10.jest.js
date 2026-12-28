import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import * as fs from 'fs';
import * as path from 'path';
import * as metaData from '../src/metaData';
import { MetadataModules } from '../src/enums';
import { registerDefaultProviders } from '../src/registerDefaultProviders';
import { clearCacheData } from '../src/utilities/metadataProvider/cacheData';
import { addDicomPart10Instance } from '../src/utilities/metadataProvider/addDicomPart10Instance';
import { naturalizePart10Buffer } from '../src/utilities/metadataProvider/naturalizedHandlers';

const testImages = path.resolve(__dirname, '../../dicomImageLoader/testImages');
const DEFLATED = '1.2.840.10008.1.2.1.99';

/**
 * A test image, as the image loader receives it: an `ArrayBuffer` of the
 * test environment, which a Node `Buffer` is not.
 */
function readImage(name) {
  const bytes = new Uint8Array(fs.readFileSync(path.join(testImages, name)));

  return bytes.buffer;
}

/** Every byte of the pixel data, whatever frames and fragments hold it. */
function pixelBytes(natural) {
  const parts = [natural.PixelData].flat(Infinity);
  const bytes = parts.map((part) =>
    part instanceof ArrayBuffer
      ? new Uint8Array(part)
      : new Uint8Array(part.buffer, part.byteOffset, part.byteLength)
  );
  const all = new Uint8Array(bytes.reduce((sum, b) => sum + b.length, 0));
  let offset = 0;

  bytes.forEach((b) => {
    all.set(b, offset);
    offset += b.length;
  });

  return all;
}

/** The meta of the deflated CT ends here, and its deflated data set starts. */
function dataSetStart(buffer) {
  const view = new DataView(buffer);
  const metaLength = view.getUint32(132 + 8, true);

  return 132 + 12 + metaLength;
}

describe('a Part 10 file with a deflated data set', () => {
  const original = readImage('CTImage.dcm');
  const deflated = readImage(
    `CTImage.dcm_DeflatedExplicitVRLittleEndianTransferSyntax_${DEFLATED}.dcm`
  );

  beforeEach(() => {
    metaData.removeAllProviders();
    clearCacheData();
    registerDefaultProviders();
  });

  afterEach(() => {
    metaData.removeAllProviders();
    clearCacheData();
  });

  it('reads as the original: its own transfer syntax, the same tags and every pixel byte', async () => {
    const expected = await naturalizePart10Buffer(original);
    const imageId = 'wadouri:https://example.com/deflated.dcm';

    await addDicomPart10Instance(imageId, deflated);

    const natural = metaData.get(MetadataModules.NATURALIZED, imageId);

    expect(natural.TransferSyntaxUID).toBe(DEFLATED);
    expect(natural.SOPInstanceUID).toBe(expected.SOPInstanceUID);
    expect([
      natural.Rows,
      natural.Columns,
      natural.PixelRepresentation,
      natural.Modality,
    ]).toEqual([512, 512, 1, 'CT']);
    expect(pixelBytes(natural)).toEqual(pixelBytes(expected));
  });

  it.each([
    [
      'truncated',
      (buffer) => buffer.slice(0, Math.round(buffer.byteLength * 0.6)),
    ],
    [
      'corrupt',
      (buffer) => {
        const copy = buffer.slice(0);
        // The first block header of the deflated data set: no valid block.
        new Uint8Array(copy)[dataSetStart(copy)] = 0xff;

        return copy;
      },
    ],
  ])(
    'rejects a %s data set with a clear error, and caches nothing',
    async (_, damage) => {
      const imageId = 'wadouri:https://example.com/damaged.dcm';

      await expect(
        addDicomPart10Instance(imageId, damage(deflated))
      ).rejects.toThrow(
        'The deflated data set of this Part 10 file does not inflate, so the file is truncated or corrupt'
      );
      expect(
        metaData.get(MetadataModules.NATURALIZED, imageId)
      ).toBeUndefined();
    }
  );
});
