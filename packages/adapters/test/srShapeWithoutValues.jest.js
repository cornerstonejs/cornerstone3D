import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
} from '@jest/globals';
import { metaData, utilities } from '@cornerstonejs/core';
import { DicomMetaDictionary } from '@dcmjs-org/core';
import { Cornerstone3DSR } from '../src/adapters/Cornerstone3D';
import MeasurementReport from '../src/adapters/Cornerstone3D/MeasurementReport';
import { setWorldToImageCoords, toArray } from '../src/adapters/helpers';

const { worldToImageCoords: globalWorldToImageCoords } = utilities;
const { CircleROI, EllipticalROI, PlanarFreehandROI, RectangleROI } =
  Cornerstone3DSR;

/**
 * https://github.com/cornerstonejs/cornerstone3D/issues/3255: an ROI without
 * measurement values must still write its shape, and load back from the SR.
 */
const referencedImageId = 'image:1';
const imageKey = `imageId:${referencedImageId}`;
const sopInstanceUID = '1.2.3.4';

// One image at z = 0 with 1 mm pixels. Image coordinates count from the
// corner of the first pixel, and its centre is at the origin + 0.5, so image
// (x, y) is world (x, y, 0), the inverse of the world-to-image stub below.
const imagePlaneModule = {
  imageOrientationPatient: [1, 0, 0, 0, 1, 0],
  imagePositionPatient: [0.5, 0.5, 0],
  rowCosines: [1, 0, 0],
  columnCosines: [0, 1, 0],
  rowPixelSpacing: 1,
  columnPixelSpacing: 1,
  frameOfReferenceUID: '1.2.3',
  rows: 64,
  columns: 64,
};
const provider = (type, imageId) =>
  type === 'imagePlaneModule' && imageId === referencedImageId
    ? imagePlaneModule
    : undefined;
const metadata = { get: provider };

const rectangle = [
  [10, 10, 0],
  [20, 10, 0],
  [10, 20, 0],
  [20, 20, 0],
];
const square = [
  [10, 10, 0],
  [20, 10, 0],
  [20, 20, 0],
  [10, 20, 0],
];

// A label and a moved text box add a second SCOORD, the text position, to the
// measurement group, which the loader must not take for the shape
const tool = (data, cachedStats = {}) => ({
  metadata: { referencedImageId, FrameOfReferenceUID: '1.2.3' },
  data: {
    ...data,
    label: 'lesion',
    handles: {
      ...data.handles,
      textBox: { hasMoved: true, worldPosition: [40, 40, 0] },
    },
    cachedStats: { [imageKey]: cachedStats },
  },
});

// The calculateStats: false shape of each tool, and what the tool leaves in
// cachedStats when it has no values
const CASES = [
  ['RectangleROI', RectangleROI, tool({ handles: { points: rectangle } })],
  [
    'PlanarFreehandROI',
    PlanarFreehandROI,
    tool({
      contour: { polyline: square, closed: true },
      handles: { points: [] },
    }),
  ],
  [
    'a spline with control points',
    PlanarFreehandROI,
    tool({
      contour: { polyline: square, closed: true },
      handles: { points: square },
      spline: { type: 'CATMULLROM' },
    }),
  ],
  [
    'EllipticalROI with a null area',
    EllipticalROI,
    tool(
      {
        handles: {
          points: [
            [15, 10, 0],
            [15, 20, 0],
            [10, 15, 0],
            [20, 15, 0],
          ],
        },
      },
      { area: null }
    ),
  ],
  [
    'CircleROI with a NaN perimeter',
    CircleROI,
    tool(
      {
        handles: {
          points: [
            [15, 15, 0],
            [20, 15, 0],
          ],
        },
      },
      { radius: undefined, area: NaN }
    ),
  ],
];

/**
 * Writes the group as generateReport does, then encodes it to DICOM and back,
 * as a stored SR is read.
 */
function writeGroup(Adapter, annotation, is3DMeasurement) {
  const writer = MeasurementReport.getTID300ContentItem(
    annotation,
    {
      ReferencedSOPClassUID: '1.2.840.10008.5.1.4.1.1.2',
      ReferencedSOPInstanceUID: sopInstanceUID,
    },
    Adapter,
    is3DMeasurement
  );
  const { ContentSequence } = DicomMetaDictionary.naturalizeDataset(
    DicomMetaDictionary.denaturalizeDataset({
      ContentSequence: writer.contentItem(),
    })
  );
  return toArray(ContentSequence);
}

/** The shape, and not the control points or the text position. */
const isScoord = (item) =>
  (item.ValueType === 'SCOORD' || item.ValueType === 'SCOORD3D') &&
  !['POINT', 'MULTIPOINT'].includes(item.GraphicType);

describe.each([
  ['image', false],
  ['3D', true],
])('an SR ROI without measurement values, %s coordinates', (_coords, is3D) => {
  beforeAll(() => metaData.addProvider(provider, 10000));
  afterAll(() => metaData.removeProvider(provider));
  beforeEach(() => setWorldToImageCoords((_imageId, [x, y]) => [x, y]));
  afterEach(() => setWorldToImageCoords(globalWorldToImageCoords));

  it.each(CASES)('%s writes its shape', (_name, Adapter, annotation) => {
    const items = writeGroup(Adapter, annotation, is3D);
    const nums = items.filter((item) => item.ValueType === 'NUM');
    const shapes = [
      ...items.filter(isScoord),
      ...nums.flatMap((num) => toArray(num.ContentSequence).filter(isScoord)),
    ];

    expect(shapes).toHaveLength(1);
    // No NaN or empty value is needed to carry the shape
    for (const num of nums) {
      const value = toArray(num.MeasuredValueSequence)[0]?.NumericValue;
      expect(Number.isFinite(Number(toArray(value)[0]))).toBe(true);
    }
  });

  it.each(CASES)('%s loads back', (_name, Adapter, annotation) => {
    const items = writeGroup(Adapter, annotation, is3D);

    const state = Adapter.getMeasurementData(
      { ContentSequence: items },
      { [`${sopInstanceUID}:1`]: referencedImageId },
      metadata
    );

    expect(state.annotation.metadata.referencedImageId).toBe(
      is3D ? undefined : referencedImageId
    );
    // The shape, and not the text position or the control points
    // The test's DICOM encoding leaves 3D coordinates (FL) as strings
    const numeric = (points) => points.map((point) => point.map(Number));
    const { data } = state.annotation;
    if (annotation.data.contour) {
      expect(numeric(data.contour.polyline)).toEqual(
        annotation.data.contour.polyline
      );
      expect(data.spline).toEqual(annotation.data.spline);
    } else {
      expect(numeric(data.handles.points)).toEqual(
        expect.arrayContaining(annotation.data.handles.points)
      );
    }
  });
});
