import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { DicomMetaDictionary } from '@dcmjs-org/core';
import { DicomDict, DicomMessage } from '@dcmjs-org/legacy';
import { metaData } from '@cornerstonejs/core';
import { Cornerstone3DSR } from '../src/adapters/Cornerstone3D';

const {
  CircleROI,
  EllipticalROI,
  MeasurementReport,
  PlanarFreehandROI,
  RectangleROI,
} = Cornerstone3DSR;

const IMAGE_ID = 'wadors:/studies/1/series/2/instances/3/frames/1';
const SOP_INSTANCE_UID = '1.2.826.0.1.3680043.8.498.3';
const FRAME_OF_REFERENCE_UID = '1.2.826.0.1.3680043.8.498.4';
const STATS_KEY = `imageId:${IMAGE_ID}`;

// A real patient position and a non-unit spacing, so the image <-> world
// conversion of the points is exercised.
const imagePlaneModule = {
  frameOfReferenceUID: FRAME_OF_REFERENCE_UID,
  rows: 256,
  columns: 256,
  imagePositionPatient: [-125.3, -98.7, 42.5],
  rowCosines: [1, 0, 0],
  columnCosines: [0, 1, 0],
  rowPixelSpacing: 0.7,
  columnPixelSpacing: 0.7,
};

const provider = (type, imageId) => {
  if (imageId !== IMAGE_ID) {
    return;
  }
  if (type === 'imagePlaneModule') {
    return imagePlaneModule;
  }
  if (type === 'sopCommonModule') {
    return {
      sopInstanceUID: SOP_INSTANCE_UID,
      sopClassUID: '1.2.840.10008.5.1.4.1.1.2',
    };
  }
  if (type === 'instance') {
    return {
      StudyInstanceUID: '1.2.826.0.1.3680043.8.498.1',
      SeriesInstanceUID: '1.2.826.0.1.3680043.8.498.2',
      SOPInstanceUID: SOP_INSTANCE_UID,
    };
  }
};

const metadata = { get: provider };

/** World point of image coordinates [x, y] */
const world = (x, y) => [-125.3 + x * 0.7, -98.7 + y * 0.7, 42.5];

function annotation(toolName, data) {
  return {
    annotationUID: `${toolName}-annotation`,
    metadata: {
      toolName,
      referencedImageId: IMAGE_ID,
      FrameOfReferenceUID: FRAME_OF_REFERENCE_UID,
    },
    data,
  };
}

/**
 * Writes the annotation to an SR, through Part 10 bytes, reads it back and
 * returns the restored annotation data and the SR content of its group.
 */
function roundTrip(Adapter, toolAnnotation) {
  const toolState = {
    [IMAGE_ID]: { [Adapter.toolType]: { data: [toolAnnotation] } },
  };
  const { dataset } = MeasurementReport.generateReport(toolState, metadata, {});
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
  const read = DicomMessage.readFile(dicomDict.write());
  const naturalized = DicomMetaDictionary.naturalizeDataset(read.dict);

  const toolStateRead = MeasurementReport.generateToolState(
    naturalized,
    { [`${SOP_INSTANCE_UID}:1`]: IMAGE_ID },
    metadata
  );
  const [measurement] = toolStateRead[Adapter.toolType];

  const imagingMeasurements = []
    .concat(naturalized.ContentSequence)
    .find(
      (item) =>
        item.ConceptNameCodeSequence[0].CodeMeaning === 'Imaging Measurements'
    );
  const [group] = [].concat(imagingMeasurements.ContentSequence);
  const numMeanings = []
    .concat(group.ContentSequence)
    .filter((item) => item.ValueType === 'NUM')
    .map((item) => item.ConceptNameCodeSequence[0].CodeMeaning);

  return { data: measurement.annotation.data, numMeanings };
}

// CT statistics; the minimum is negative, as for air or fat
const intensityStats = {
  mean: 40,
  stdDev: 2,
  max: 50,
  min: -30,
  modalityUnit: 'HU',
};

const square = [world(10, 10), world(20, 10), world(20, 20), world(10, 20)];

describe('SR round trip of the minimum of an ROI', () => {
  beforeAll(() => {
    metaData.addProvider(provider, 10000);
  });

  afterAll(() => {
    metaData.removeProvider(provider);
  });

  it('writes and restores the minimum of a RectangleROI', () => {
    const { data, numMeanings } = roundTrip(
      RectangleROI,
      annotation(RectangleROI.toolType, {
        handles: {
          points: [world(10, 10), world(20, 10), world(10, 20), world(20, 20)],
        },
        cachedStats: {
          [STATS_KEY]: {
            area: 49,
            areaUnit: 'mm²',
            perimeter: 28,
            unit: 'mm',
            ...intensityStats,
          },
        },
      })
    );

    expect(numMeanings).toContain('Minimum');
    expect(Number(data.cachedStats[STATS_KEY].min)).toBe(-30);
  });

  it('writes and restores the minimum of a closed PlanarFreehandROI', () => {
    const { data, numMeanings } = roundTrip(
      PlanarFreehandROI,
      annotation(PlanarFreehandROI.toolType, {
        contour: { polyline: square, closed: true },
        handles: { points: [] },
        cachedStats: {
          [STATS_KEY]: {
            area: 49,
            areaUnit: 'mm²',
            perimeter: 28,
            unit: 'mm',
            ...intensityStats,
          },
        },
      })
    );

    expect(numMeanings).toContain('Minimum');
    expect(Number(data.cachedStats[STATS_KEY].min)).toBe(-30);
  });

  it('keeps a minimum of 0', () => {
    const { data, numMeanings } = roundTrip(
      PlanarFreehandROI,
      annotation(PlanarFreehandROI.toolType, {
        contour: { polyline: square, closed: true },
        handles: { points: [] },
        cachedStats: {
          [STATS_KEY]: {
            area: 49,
            areaUnit: 'mm²',
            perimeter: 28,
            unit: 'mm',
            ...intensityStats,
            min: 0,
          },
        },
      })
    );

    expect(numMeanings).toContain('Minimum');
    expect(Number(data.cachedStats[STATS_KEY].min)).toBe(0);
  });

  // Guards: these pass with and without the fix

  it('writes no minimum for an ROI without one', () => {
    const { data, numMeanings } = roundTrip(
      RectangleROI,
      annotation(RectangleROI.toolType, {
        handles: {
          points: [world(10, 10), world(20, 10), world(10, 20), world(20, 20)],
        },
        cachedStats: {
          [STATS_KEY]: { area: 49, areaUnit: 'mm²', perimeter: 28, unit: 'mm' },
        },
      })
    );

    expect(numMeanings).not.toContain('Minimum');
    expect(data.cachedStats[STATS_KEY].min).toBeUndefined();
  });

  it('writes no minimum for an open PlanarFreehandROI', () => {
    const { data, numMeanings } = roundTrip(
      PlanarFreehandROI,
      annotation(PlanarFreehandROI.toolType, {
        contour: { polyline: square.slice(0, 3), closed: false },
        handles: { points: [] },
        cachedStats: { [STATS_KEY]: { length: 14, unit: 'mm' } },
      })
    );

    expect(numMeanings).not.toContain('Minimum');
    expect(data.cachedStats[STATS_KEY].min).toBeUndefined();
  });

  it('writes and restores the minimum of a CircleROI', () => {
    const { data, numMeanings } = roundTrip(
      CircleROI,
      annotation(CircleROI.toolType, {
        handles: { points: [world(15, 15), world(20, 15)] },
        cachedStats: {
          [STATS_KEY]: {
            area: 38.48,
            areaUnit: 'mm²',
            radius: 3.5,
            radiusUnit: 'mm',
            ...intensityStats,
          },
        },
      })
    );

    expect(numMeanings).toContain('Minimum');
    expect(Number(data.cachedStats[STATS_KEY].min)).toBe(-30);
  });

  it('writes and restores the minimum of an EllipticalROI', () => {
    const { data, numMeanings } = roundTrip(
      EllipticalROI,
      annotation(EllipticalROI.toolType, {
        handles: {
          points: [world(15, 10), world(15, 20), world(10, 15), world(20, 15)],
        },
        cachedStats: {
          [STATS_KEY]: { area: 38.48, areaUnit: 'mm²', ...intensityStats },
        },
      })
    );

    expect(numMeanings).toContain('Minimum');
    expect(Number(data.cachedStats[STATS_KEY].min)).toBe(-30);
  });
});
