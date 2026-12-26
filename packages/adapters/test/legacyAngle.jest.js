import { describe, it, expect } from '@jest/globals';
import { DicomMetaDictionary } from '@dcmjs-org/core';
import { DicomDict, DicomMessage } from '@dcmjs-org/legacy';
import { CornerstoneSR } from '../src/adapters/Cornerstone';

const { MeasurementReport, Angle, CobbAngle } = CornerstoneSR;

const IMAGE_ID = 'wadouri:/image/1';

const metadataProvider = {
  get: (type) => {
    if (type === 'generalSeriesModule') {
      return { studyInstanceUID: '1.2.1', seriesInstanceUID: '1.2.2' };
    }
    if (type === 'sopCommonModule') {
      return {
        sopInstanceUID: '1.2.3',
        sopClassUID: '1.2.840.10008.5.1.4.1.1.2',
      };
    }
  },
};

function angleTool(overrides = {}) {
  return {
    handles: {
      start: { x: 10.5, y: 20 },
      middle: { x: 30, y: 40.25 },
      end: { x: 50, y: 15 },
    },
    rAngle: 72.5,
    finding: undefined,
    findingSites: [],
    ...overrides,
  };
}

/** Writes the report as Part 10 and reads it back, as an application does. */
function writeAndRead(dataset) {
  const { _meta, ...rest } = dataset;
  // The legacy report keeps `_meta` in the denaturalized { Value, vr } form
  const dicomDict = new DicomDict(_meta);
  dicomDict.dict = DicomMetaDictionary.denaturalizeDataset(rest);
  const part10 = dicomDict.write();
  const read = DicomMessage.readFile(part10);
  return DicomMetaDictionary.naturalizeDataset(read.dict);
}

describe('Cornerstone (cornerstoneTools 4) Angle SR adapter', () => {
  it('writes an Angle measurement to an SR', () => {
    expect(() =>
      MeasurementReport.generateReport(
        { [IMAGE_ID]: { Angle: { data: [angleTool()] } } },
        metadataProvider
      )
    ).not.toThrow();
  });

  it('restores the handles and the angle of an Angle from the SR', () => {
    const report = MeasurementReport.generateReport(
      { [IMAGE_ID]: { Angle: { data: [angleTool()] } } },
      metadataProvider
    );

    const toolState = MeasurementReport.generateToolState(
      writeAndRead(report.dataset)
    );

    expect(toolState.Angle).toHaveLength(1);
    const [angle] = toolState.Angle;
    expect(angle.sopInstanceUid).toBe('1.2.3');
    expect(Number(angle.rAngle)).toBeCloseTo(72.5);
    expect(angle.handles.start).toMatchObject({ x: 10.5, y: 20 });
    expect(angle.handles.middle).toMatchObject({ x: 30, y: 40.25 });
    expect(angle.handles.end).toMatchObject({ x: 50, y: 15 });
    expect(toolState.CobbAngle).toHaveLength(0);
  });

  it('keeps a zero angle and negative image coordinates', () => {
    const tool = angleTool({
      handles: {
        start: { x: -5, y: -2.5 },
        middle: { x: 0, y: 0 },
        end: { x: 5, y: 2.5 },
      },
      rAngle: 0,
    });
    const report = MeasurementReport.generateReport(
      { [IMAGE_ID]: { Angle: { data: [tool] } } },
      metadataProvider
    );

    const [angle] = MeasurementReport.generateToolState(
      writeAndRead(report.dataset)
    ).Angle;

    expect(Number(angle.rAngle)).toBe(0);
    expect(angle.handles.start).toMatchObject({ x: -5, y: -2.5 });
    expect(angle.handles.middle).toMatchObject({ x: 0, y: 0 });
    expect(angle.handles.end).toMatchObject({ x: 5, y: 2.5 });
  });

  it('still round trips a CobbAngle measurement (guard)', () => {
    const report = MeasurementReport.generateReport(
      {
        [IMAGE_ID]: {
          CobbAngle: {
            data: [
              {
                handles: {
                  start: { x: 1, y: 2 },
                  end: { x: 3, y: 4 },
                  start2: { x: 5, y: 6 },
                  end2: { x: 7, y: 8 },
                },
                rAngle: 12,
                findingSites: [],
              },
            ],
          },
        },
      },
      metadataProvider
    );

    const [cobb] = MeasurementReport.generateToolState(
      writeAndRead(report.dataset)
    ).CobbAngle;

    expect(Number(cobb.rAngle)).toBe(12);
    expect(cobb.handles.end2).toMatchObject({ x: 7, y: 8 });
    expect(CobbAngle.toolType).toBe('CobbAngle');
    expect(Angle.toolType).toBe('Angle');
  });
});
