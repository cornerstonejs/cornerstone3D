import { metaData } from '@cornerstonejs/core';
import { CornerstoneSR } from '../src/adapters/Cornerstone';
import { Cornerstone3DSR } from '../src/adapters/Cornerstone3D';
import {
  IMAGE_ID,
  SOP_INSTANCE_UID,
  STATS_KEY,
  provider,
  throughFile,
  world,
} from './helpers/srRoundTrip';

const legacyProvider = {
  get: (type, imageId) =>
    type === 'generalSeriesModule'
      ? { studyInstanceUID: '1.2.3', seriesInstanceUID: '1.2.4' }
      : provider(type, imageId),
};

/** Writes the tool data as cornerstoneTools 4 does, and loads that file. */
function loadLegacy(toolType, toolData) {
  const { dataset } = CornerstoneSR.MeasurementReport.generateReport(
    { [IMAGE_ID]: { [toolType]: { data: [toolData] } } },
    legacyProvider,
    {}
  );
  return Cornerstone3DSR.MeasurementReport.generateToolState(
    throughFile(dataset),
    { [`${SOP_INSTANCE_UID}:1`]: IMAGE_ID },
    { get: provider }
  );
}

describe('RectangleRoi of a cornerstoneTools 4 SR', () => {
  beforeAll(() => metaData.addProvider(provider, 10000));
  afterAll(() => metaData.removeProvider(provider));

  // In cornerstoneTools 4 the centre of the first pixel is (0.5, 0.5).
  // 40 columns of 0.9 mm by 20 rows of 0.7 mm.
  const handles = { start: { x: 20.5, y: 30.5 }, end: { x: 60.5, y: 50.5 } };

  it.each([
    ['an area and a perimeter', { area: 504, perimeter: 100 }],
    // cornerstoneTools 4 itself computes no perimeter
    ['an area only', { area: 504 }],
  ])('loads as a RectangleROI with %s', (_name, cachedStats) => {
    const state = loadLegacy('RectangleRoi', { handles, cachedStats });

    expect(Object.keys(state)).toEqual(['RectangleROI']);
    expect(state.RectangleROI).toHaveLength(1);
    const { data } = state.RectangleROI[0].annotation;

    // Handles 0 and 3 are opposite corners, as in RectangleROITool
    const corners = [
      world(20, 30),
      world(20, 50),
      world(60, 30),
      world(60, 50),
    ];
    expect(data.handles.points).toHaveLength(4);
    corners.forEach((corner, i) =>
      corner.forEach((value, axis) =>
        expect(data.handles.points[i][axis]).toBeCloseTo(value, 4)
      )
    );

    const stats = data.cachedStats[STATS_KEY];
    expect(stats.area).toBe(504);
    expect(stats.areaUnit).toBe('mm²');
    expect(stats.perimeter).toBe(cachedStats.perimeter);
    expect(stats.unit).toBe(cachedStats.perimeter ? 'mm' : undefined);
  });
});
