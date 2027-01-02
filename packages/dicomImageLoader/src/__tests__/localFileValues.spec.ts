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

/**
 * The image of a local file of `dataset`, from the default loader.
 * `privateElements` are DICOM JSON by tag.
 */
async function loadLocalFile(dataset, privateElements = {}) {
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
  Object.assign(file.dict, privateElements);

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

  it('are SUV for a Philips PET in counts without a dose', async () => {
    const { RadiopharmaceuticalInformationSequence: _dose, ...counts } =
      PET_FILE;
    const { voxelManager } = await loadLocalFile(
      {
        ...counts,
        Units: 'CNTS',
        PixelData: new Uint16Array([30000, 2500]).buffer,
      },
      {
        '70530010': { vr: 'LO', Value: ['Philips PET Private Group'] },
        '70531000': { vr: 'DS', Value: [0.00042] },
      }
    );
    const [hot, body] = voxelManager.getScalarData();

    expect(hot).toBeCloseTo(12.6, 4);
    expect(body).toBeCloseTo(1.05, 4);
  });

  it('are HU at the right place for an enhanced CT with one frame', async () => {
    const image = await loadLocalFile({
      SOPClassUID: '1.2.840.10008.5.1.4.1.1.2.1',
      SOPInstanceUID: '1.2.3.5',
      Modality: 'CT',
      NumberOfFrames: 1,
      Rows: 1,
      Columns: 2,
      SharedFunctionalGroupsSequence: [
        {
          PixelMeasuresSequence: [{ PixelSpacing: [2, 1], SliceThickness: 3 }],
          PlaneOrientationSequence: [
            { ImageOrientationPatient: [1, 0, 0, 0, 1, 0] },
          ],
        },
      ],
      PerFrameFunctionalGroupsSequence: [
        {
          PlanePositionSequence: [{ ImagePositionPatient: [10, 20, 30] }],
          PixelValueTransformationSequence: [
            { RescaleSlope: 1, RescaleIntercept: -1024, RescaleType: 'HU' },
          ],
          FrameVOILUTSequence: [{ WindowCenter: 50, WindowWidth: 400 }],
        },
      ],
      PixelData: new Uint16Array([1064, 24]).buffer,
    });

    expect([...image.voxelManager.getScalarData()]).toEqual([40, -1000]);
    expect(image).toMatchObject({
      rowPixelSpacing: 2,
      columnPixelSpacing: 1,
      windowCenter: 50,
      windowWidth: 400,
    });
    expect(metaData.get('imagePlaneModule', image.imageId)).toMatchObject({
      imagePositionPatient: [10, 20, 30],
      pixelSpacing: [2, 1],
      sliceThickness: 3,
    });
  });
});

describe('the colors of a local PALETTE COLOR file', () => {
  const loadPaletteFile = (entries, bitsPerEntry, toTable, pixels) => {
    const descriptor = [entries, 0, bitsPerEntry];
    const indices = Array.from({ length: entries }, (_, index) => index);

    return loadLocalFile({
      SOPClassUID: '1.2.840.10008.5.1.4.1.1.6.1',
      SOPInstanceUID: '1.2.3.9',
      Modality: 'US',
      Rows: 1,
      Columns: pixels.length,
      BitsAllocated: 8,
      BitsStored: 8,
      HighBit: 7,
      PhotometricInterpretation: 'PALETTE COLOR',
      RedPaletteColorLookupTableDescriptor: descriptor,
      GreenPaletteColorLookupTableDescriptor: descriptor,
      BluePaletteColorLookupTableDescriptor: descriptor,
      RedPaletteColorLookupTableData: toTable(indices),
      GreenPaletteColorLookupTableData: toTable(indices.map((i) => 255 - i)),
      BluePaletteColorLookupTableData: toTable(indices.map(() => 9)),
      PixelData: Uint8Array.from(pixels).buffer,
    });
  };
  // A value has an even length, so an odd number of bytes ends with a zero.
  const toBytes = (values) => {
    const bytes = new Uint8Array(values.length + (values.length % 2));
    bytes.set(values);
    return bytes.buffer;
  };
  const toWords = (values) =>
    Uint16Array.from(values, (value) => value * 257).buffer;

  it.each([
    ['256 entries of 8 bits', 256, 8, toBytes],
    ['255 entries of 8 bits', 255, 8, toBytes],
    ['3 entries of 8 bits', 3, 8, toBytes],
    ['1 entry of 8 bits', 1, 8, toBytes],
    ['255 entries of 8 bits that are marked as 16', 255, 16, toBytes],
    ['255 entries of 16 bits', 255, 16, toWords],
  ])('are those of the table: %s', async (_name, entries, bits, toTable) => {
    // The last pixel is past the table, and takes its last entry.
    const pixels = [0, entries - 1, Math.floor(entries / 2), 255];
    const image = await loadPaletteFile(entries, bits, toTable, pixels);

    expect(Array.from(image.getPixelData())).toEqual(
      pixels.flatMap((pixel) => {
        const entry = Math.min(pixel, entries - 1);
        return [entry, 255 - entry, 9];
      })
    );
  });
});
