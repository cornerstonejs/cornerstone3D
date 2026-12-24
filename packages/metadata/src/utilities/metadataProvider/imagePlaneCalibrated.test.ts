import { CalibrationTypes } from '../../enums';
import calibratedPixelSpacingMetadataProvider from '../calibratedPixelSpacingMetadataProvider';
import { getImagePlaneCalibrated } from './imagePlaneCalibrated';

const CR = '1.2.840.10008.5.1.4.1.1.1';
const SECONDARY_CAPTURE = '1.2.840.10008.5.1.4.1.1.7';

const planeOf = (instance: Record<string, unknown>) =>
  getImagePlaneCalibrated(
    undefined,
    'image',
    { Rows: 4, Columns: 5, ...instance },
    {}
  );

const calibrationOf = () =>
  calibratedPixelSpacingMetadataProvider.get('calibratedPixelSpacing', 'image');

describe('the pixel spacing of the image plane module', () => {
  afterEach(() => calibratedPixelSpacingMetadataProvider.clear());

  it.each([
    ['no value', undefined],
    ['an empty element', null],
    ['an empty list', []],
    ['zeros', [0, 0]],
    ['empty text', ['', '']],
  ])('says that a file with %s states none', (_name, PixelSpacing) => {
    const plane = planeOf({ SOPClassUID: SECONDARY_CAPTURE, PixelSpacing });

    expect(plane).toMatchObject({
      rowPixelSpacing: 1,
      columnPixelSpacing: 1,
      hasPixelSpacing: false,
    });
    expect(plane.usingDefaultValues).toBe(true);
    expect(calibrationOf()).toBeUndefined();
  });

  it('keeps a stated 1 x 1 mm of a file without a position', () => {
    const plane = planeOf({
      SOPClassUID: SECONDARY_CAPTURE,
      PixelSpacing: ['1', '1'],
    });

    expect(plane).toMatchObject({ rowPixelSpacing: 1, hasPixelSpacing: true });
    expect(plane.usingDefaultValues).toBe(true);
  });

  it('takes the detector spacing of a radiograph as stated', () => {
    const plane = planeOf({
      SOPClassUID: CR,
      ImagerPixelSpacing: [0.2, 0.4],
    });

    expect(plane).toMatchObject({
      rowPixelSpacing: 0.2,
      columnPixelSpacing: 0.4,
      hasPixelSpacing: true,
    });
    expect(calibrationOf()).toEqual({
      rowPixelSpacing: 0.2,
      columnPixelSpacing: 0.4,
      type: CalibrationTypes.PROJECTION,
    });
  });
});

it.each([
  [4.5, 4.5],
  [-3.3, undefined],
  [0, undefined],
  [null, undefined],
])(
  'gives a Spacing Between Slices of %s mm as a distance of %s',
  (SpacingBetweenSlices, expected) => {
    const plane = planeOf({ SpacingBetweenSlices, SliceThickness: 3 });

    expect(plane.spacingBetweenSlices).toBe(expected);
    expect(plane.sliceThickness).toBe(3);
  }
);
