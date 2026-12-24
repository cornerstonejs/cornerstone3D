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
import fileManager from '../imageLoader/wadouri/fileManager';
import { loadImageFromNaturalizedMetadata } from '../imageLoader/wadouri/loadImage';

const { denaturalizeDataset } = DicomMetaDictionary;

/** The image of a local file of `dataset`, from the default loader. */
async function loadLocalFile(dataset) {
  const file = new DicomDict(
    denaturalizeDataset({
      MediaStorageSOPClassUID: dataset.SOPClassUID,
      MediaStorageSOPInstanceUID: dataset.SOPInstanceUID,
      TransferSyntaxUID: '1.2.840.10008.1.2.1',
    })
  );
  file.dict = denaturalizeDataset({
    SamplesPerPixel: 1,
    PhotometricInterpretation: 'MONOCHROME2',
    BitsAllocated: 16,
    BitsStored: 16,
    HighBit: 15,
    PixelRepresentation: 0,
    ...dataset,
    _vrMap: { PixelData: 'OW' },
  });

  const imageId = fileManager.add(new Blob([file.write()]));

  return loadImageFromNaturalizedMetadata(imageId).promise;
}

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

// 70 kg, and 400 MBq two hours before the scan: SUV 0.00037327816 per Bq/mL.
const PET_FILE = {
  SOPClassUID: '1.2.840.10008.5.1.4.1.1.128',
  SOPInstanceUID: '1.2.3.4',
  Modality: 'PT',
  SeriesDate: '20200101',
  SeriesTime: '120000',
  AcquisitionDate: '20200101',
  AcquisitionTime: '120000',
  PatientWeight: 70,
  PatientSize: 1.75,
  PatientSex: 'F',
  CorrectedImage: ['ATTN', 'DECY'],
  Units: 'BQML',
  DecayCorrection: 'START',
  RadiopharmaceuticalInformationSequence: [
    {
      RadiopharmaceuticalStartTime: '100000',
      RadionuclideTotalDose: 400000000,
      RadionuclideHalfLife: 6588,
    },
  ],
  Rows: 1,
  Columns: 2,
  RescaleSlope: 1,
  RescaleIntercept: 0,
  PixelData: new Uint16Array([16070, 2679]).buffer,
};

describe('the pixel values of a local file with the default providers', () => {
  it('are SUV for a PET in Bq/mL', async () => {
    const { voxelManager } = await loadLocalFile(PET_FILE);
    const [hot, body] = voxelManager.getScalarData();

    expect(hot).toBeCloseTo(6, 2);
    expect(body).toBeCloseTo(1, 2);
  });
});
