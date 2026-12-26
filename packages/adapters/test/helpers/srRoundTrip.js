import { DicomMetaDictionary } from '@dcmjs-org/core';
import { DicomDict, DicomMessage } from '@dcmjs-org/legacy';
import { cache } from '@cornerstonejs/core';
import MeasurementReport from '../../src/adapters/Cornerstone3D/MeasurementReport';
import { NO_IMAGE_ID } from '../../src/adapters/Cornerstone3D/constants';

/** One synthetic CT image, away from the origin and with unequal spacing. */
export const IMAGE_ID = 'srRoundTrip:image';
export const SOP_INSTANCE_UID = '1.2.826.0.1.3680043.8.498.3';
export const SOP_CLASS_UID = '1.2.840.10008.5.1.4.1.1.2';
export const FRAME_OF_REFERENCE_UID = '1.2.826.0.1.3680043.8.498.4';
export const STATS_KEY = `imageId:${IMAGE_ID}`;

const ORIGIN = [-125.3, -98.7, 42.5];
const COLUMN_SPACING = 0.9;
const ROW_SPACING = 0.7;

const modules = {
  imagePlaneModule: {
    frameOfReferenceUID: FRAME_OF_REFERENCE_UID,
    rows: 256,
    columns: 256,
    imageOrientationPatient: [1, 0, 0, 0, 1, 0],
    imagePositionPatient: ORIGIN,
    rowCosines: [1, 0, 0],
    columnCosines: [0, 1, 0],
    rowPixelSpacing: ROW_SPACING,
    columnPixelSpacing: COLUMN_SPACING,
  },
  sopCommonModule: {
    sopInstanceUID: SOP_INSTANCE_UID,
    sopClassUID: SOP_CLASS_UID,
  },
  instance: {
    StudyInstanceUID: '1.2.826.0.1.3680043.8.498.1',
    SeriesInstanceUID: '1.2.826.0.1.3680043.8.498.2',
    SOPInstanceUID: SOP_INSTANCE_UID,
    SOPClassUID: SOP_CLASS_UID,
  },
};

export const provider = (type, imageId) =>
  imageId === IMAGE_ID ? modules[type] : undefined;

/** The world point at a column and a row of the image. */
export const world = (column, row) => [
  ORIGIN[0] + column * COLUMN_SPACING,
  ORIGIN[1] + row * ROW_SPACING,
  ORIGIN[2],
];

/** An annotation drawn on the image, with its stats for that image. */
export function annotationOf(toolName, data, stats) {
  return {
    annotationUID: `${toolName}-annotation`,
    metadata: {
      toolName,
      referencedImageId: IMAGE_ID,
      FrameOfReferenceUID: FRAME_OF_REFERENCE_UID,
      volumeId: 'srRoundTrip:volume',
    },
    data: { ...data, cachedStats: stats ? { [STATS_KEY]: stats } : {} },
  };
}

/** Encodes the dataset as a Part 10 file, and reads that file. */
export function throughFile(dataset) {
  const meta = {
    MediaStorageSOPClassUID: dataset.SOPClassUID,
    MediaStorageSOPInstanceUID: dataset.SOPInstanceUID,
    TransferSyntaxUID: '1.2.840.10008.1.2.1',
    ImplementationClassUID: '1.2.3.4',
  };
  const { _meta, _vrMap, ...content } = dataset;
  const dict = new DicomDict(DicomMetaDictionary.denaturalizeDataset(meta));
  dict.dict = DicomMetaDictionary.denaturalizeDataset(content);
  return DicomMetaDictionary.naturalizeDataset(
    DicomMessage.readFile(dict.write()).dict
  );
}

function* contentsOf(item) {
  yield item;
  for (const child of [item.ContentSequence ?? []].flat()) {
    yield* contentsOf(child);
  }
}

export const first = (value) => [value].flat()[0];

/**
 * Exports the annotations with generateReport, writes and reads the file, and
 * imports it with generateToolState. `provider` must be registered.
 *
 * @returns the restored annotations, and the NUM and all content items of the
 *   file
 */
export function roundTrip(toolName, annotations, is3D = false) {
  const getVolume = cache.getVolume;
  cache.getVolume = () => ({ imageIds: [IMAGE_ID] });
  let file;
  try {
    const { dataset } = MeasurementReport.generateReport(
      {
        [is3D ? NO_IMAGE_ID : IMAGE_ID]: { [toolName]: { data: annotations } },
      },
      { get: provider },
      {}
    );
    file = throughFile(dataset);
  } finally {
    cache.getVolume = getVolume;
  }
  const items = Array.from(contentsOf(file));
  const state = MeasurementReport.generateToolState(
    file,
    { [`${SOP_INSTANCE_UID}:1`]: IMAGE_ID },
    { get: provider }
  );
  return {
    file,
    items,
    nums: items.filter((item) => item.ValueType === 'NUM'),
    annotations: (state[toolName] ?? []).map((it) => it.annotation),
  };
}
