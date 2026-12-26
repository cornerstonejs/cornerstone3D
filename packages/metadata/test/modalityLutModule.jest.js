/**
 * The modalityLutModule of a Part 10 instance with the default providers:
 * the Modality LUT Sequence (0028,3000) replaces the rescale slope and
 * intercept (PS3.3 C.11.1), so the module has to give it.
 */

import { describe, it, expect, beforeEach } from '@jest/globals';
import { DicomDict, DicomMetaDictionary } from '@dcmjs-org/legacy';
import { getMetaData, removeAllProviders } from '../src/metaData';
import { registerDefaultProviders } from '../src/registerDefaultProviders';
import { addDicomPart10Instance } from '../src/utilities/metadataProvider/addDicomPart10Instance';
import { clearCacheData } from '../src/utilities/metadataProvider/cacheData';
import { MetadataModules } from '../src/enums';

const BASE_IMAGE_ID = 'dicomfile:modality-lut-test';
const IMAGE_ID = `${BASE_IMAGE_ID}?frame=1`;

function createPart10(dataset) {
  const meta = {
    MediaStorageSOPClassUID: dataset.SOPClassUID,
    MediaStorageSOPInstanceUID: dataset.SOPInstanceUID,
    TransferSyntaxUID: '1.2.840.10008.1.2.1',
    ImplementationClassUID: '1.2.3.4',
  };
  const dicomDict = new DicomDict(
    DicomMetaDictionary.denaturalizeDataset(meta)
  );
  dicomDict.dict = DicomMetaDictionary.denaturalizeDataset(dataset);
  return new Uint8Array(dicomDict.write());
}

function createDataset(extra = {}) {
  return {
    SOPClassUID: '1.2.840.10008.5.1.4.1.1.1.1', // DX For Presentation
    SOPInstanceUID: '1.2.3.4.5',
    Modality: 'DX',
    SamplesPerPixel: 1,
    PhotometricInterpretation: 'MONOCHROME2',
    Rows: 2,
    Columns: 2,
    BitsAllocated: 16,
    BitsStored: 12,
    HighBit: 11,
    PixelRepresentation: 0,
    ...extra,
  };
}

async function getModalityLutModule(dataset) {
  await addDicomPart10Instance(BASE_IMAGE_ID, createPart10(dataset));
  return getMetaData(MetadataModules.MODALITY_LUT, IMAGE_ID);
}

describe('modalityLutModule of a Part 10 instance', () => {
  beforeEach(() => {
    removeAllProviders();
    clearCacheData();
    registerDefaultProviders();
  });

  it('gives the Modality LUT Sequence', async () => {
    const modalityLutModule = await getModalityLutModule(
      createDataset({
        ModalityLUTSequence: [
          {
            LUTDescriptor: [4, 10, 16],
            ModalityLUTType: 'OD',
            LUTData: [100, 200, 300, 400],
            // LUT Data is US or OW; dcmjs needs to be told which.
            _vrMap: { LUTData: 'US' },
          },
        ],
      })
    );

    expect(modalityLutModule.modalityLUTSequence).toHaveLength(1);
    const [item] = modalityLutModule.modalityLUTSequence;
    expect(Array.from(item.LUTDescriptor)).toEqual([4, 10, 16]);
    expect(item.ModalityLUTType).toBe('OD');
    expect(Array.from(item.LUTData)).toEqual([100, 200, 300, 400]);
  });

  // Guard: an instance with a rescale has no sequence, as before.
  it('gives the rescale and no sequence for an instance without one', async () => {
    const modalityLutModule = await getModalityLutModule(
      createDataset({
        RescaleIntercept: -1024,
        RescaleSlope: 1,
        RescaleType: 'HU',
      })
    );

    expect(modalityLutModule).toEqual({
      rescaleIntercept: -1024,
      rescaleSlope: 1,
      rescaleType: 'HU',
    });
  });
});
