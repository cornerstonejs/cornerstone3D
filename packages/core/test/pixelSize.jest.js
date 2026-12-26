import { Enums, imageLoader, metaData, utilities } from '../src';
import { ImageVolume } from '../src/cache';
import { buildPlanarImageData } from '../src/RenderingEngine/Viewports/Planar/planarImageData';
import { planeHasPixelSpacing } from '../src/utilities/pixelSize';

const { CalibrationTypes } = Enums;
const { calibratedPixelSpacingMetadataProvider, getCalibratedPixelSize } =
  utilities;

const GEOMETRY = {
  rows: 4,
  columns: 4,
  rowCosines: [1, 0, 0],
  columnCosines: [0, 1, 0],
  imageOrientationPatient: [1, 0, 0, 0, 1, 0],
  imagePositionPatient: [0, 0, 0],
};
// What a loader makes of a file with neither a pixel spacing nor a position.
const NO_SPACING = {
  ...GEOMETRY,
  rowPixelSpacing: 1,
  columnPixelSpacing: 1,
  hasPixelSpacing: false,
  usingDefaultValues: true,
};
const REAL_1_BY_1 = { ...NO_SPACING, hasPixelSpacing: true };
// The provider of an application that does not have the precise field.
const { hasPixelSpacing: _precise, ...LEGACY_1_BY_1 } = NO_SPACING;
const IMAGE = 'pixelSize:image';

let plane;
const provider = (type, imageId) =>
  imageId !== IMAGE
    ? undefined
    : {
        imagePlaneModule: plane,
        imagePixelModule: {
          bitsAllocated: 8,
          bitsStored: 8,
          highBit: 7,
          samplesPerPixel: 1,
          pixelRepresentation: 0,
          photometricInterpretation: 'MONOCHROME2',
        },
        generalSeriesModule: { modality: 'OT' },
      }[type];

const calibrate = (calibration) =>
  calibratedPixelSpacingMetadataProvider.add(IMAGE, calibration);

const imageDataOf = () =>
  buildPlanarImageData({
    imageId: IMAGE,
    rows: 4,
    columns: 4,
    // The loaders fill in 1 x 1 on the image object too.
    rowPixelSpacing: 1,
    columnPixelSpacing: 1,
    getPixelData: () => new Uint8Array(16),
  });

beforeAll(() => {
  metaData.addProvider(provider, 100000);
  metaData.addProvider(calibratedPixelSpacingMetadataProvider.get);
});
afterAll(() => {
  metaData.removeProvider(provider);
  metaData.removeProvider(calibratedPixelSpacingMetadataProvider.get);
});
afterEach(() => calibratedPixelSpacingMetadataProvider.clear());

describe('planeHasPixelSpacing', () => {
  it.each([
    ['no metadata', undefined, false],
    ['a filled in 1 x 1', NO_SPACING, false],
    ['a stated 1 x 1 without a position', REAL_1_BY_1, true],
    ['a legacy 1 x 1 with default values', LEGACY_1_BY_1, false],
    [
      'a legacy 0.5 x 0.5 without a position',
      { ...LEGACY_1_BY_1, rowPixelSpacing: 0.5, columnPixelSpacing: 0.5 },
      true,
    ],
    ['one spacing only', { ...GEOMETRY, columnPixelSpacing: 0.5 }, false],
    [
      'a spacing of 0',
      { ...GEOMETRY, rowPixelSpacing: 0, columnPixelSpacing: 0 },
      false,
    ],
    [
      'a spacing and no flags',
      { ...GEOMETRY, rowPixelSpacing: 1, columnPixelSpacing: 1 },
      true,
    ],
  ])('%s', (_name, module, expected) => {
    expect(planeHasPixelSpacing(module)).toBe(expected);
  });
});

describe('the size of a pixel in mm', () => {
  it.each([
    ['no spacing', NO_SPACING, undefined, undefined],
    ['a stated 1 x 1', REAL_1_BY_1, undefined, [1, 1]],
    [
      'no spacing and a scale of the user',
      NO_SPACING,
      { type: CalibrationTypes.USER, scale: 5 },
      [0.2, 0.2],
    ],
    [
      'no spacing and a spacing of the user',
      NO_SPACING,
      {
        type: CalibrationTypes.USER,
        rowPixelSpacing: 0.3,
        columnPixelSpacing: 0.4,
      },
      [0.4, 0.3],
    ],
    [
      'a spacing and a scale of the user',
      { ...GEOMETRY, rowPixelSpacing: 0.5, columnPixelSpacing: 0.8 },
      { type: CalibrationTypes.USER, scale: 2 },
      [0.4, 0.25],
    ],
    [
      'a calibration that says nothing about the size',
      NO_SPACING,
      { type: CalibrationTypes.UNKNOWN },
      undefined,
    ],
    [
      'a spacing that is marked as uncalibrated',
      REAL_1_BY_1,
      { type: CalibrationTypes.UNCALIBRATED, scale: 2 },
      undefined,
    ],
  ])('%s', (_name, module, calibration, expected) => {
    plane = module;
    if (calibration) {
      calibrate(calibration);
    }

    expect(getCalibratedPixelSize(IMAGE)).toEqual(expected);
    expect(imageDataOf().hasPixelSpacing).toBe(expected !== undefined);
  });

  it('is unknown for an image without any metadata of its plane', () => {
    expect(getCalibratedPixelSize('pixelSize:other')).toBeUndefined();
  });

  it('is the stated 1 x 1 of a provider that gives neither a position nor a flag', () => {
    plane = { rows: 4, columns: 4, rowPixelSpacing: 1, columnPixelSpacing: 1 };

    expect(imageDataOf().hasPixelSpacing).toBe(true);
  });

  it('is unknown when a provider gives no spacing and no flag', () => {
    plane = GEOMETRY;

    const { hasPixelSpacing, spacing } = imageDataOf();

    expect(hasPixelSpacing).toBe(false);
    expect(spacing.slice(0, 2)).toEqual([1, 1]);
  });
});

describe('volumes, videos and derived images', () => {
  const volumeOf = (imageIds, spacing = [1, 1, 3]) =>
    new ImageVolume({
      volumeId: 'pixelSize:volume',
      dimensions: [4, 4, 1],
      spacing,
      origin: [0, 0, 0],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      dataType: 'Uint8Array',
      metadata: {},
      imageIds,
      voxelManager: {},
    });

  it.each([
    ['no spacing', NO_SPACING, false],
    ['a stated 1 x 1', REAL_1_BY_1, true],
  ])('a volume of images with %s', (_name, module, expected) => {
    plane = module;
    expect(volumeOf([IMAGE]).hasPixelSpacing).toBe(expected);
  });

  it('a volume without images of its own has the spacing that it was given', () => {
    expect(volumeOf([]).hasPixelSpacing).toBe(true);
    expect(volumeOf(['pixelSize:other']).hasPixelSpacing).toBe(true);
    expect(volumeOf([], [0, 1, 1]).hasPixelSpacing).toBe(false);
    expect(volumeOf([], [NaN, 1, 1]).hasPixelSpacing).toBe(false);
  });

  it.each([
    ['no spacing', NO_SPACING, false],
    ['a stated 1 x 1', REAL_1_BY_1, true],
  ])('a video and a derived image of %s', (_name, module, expected) => {
    plane = module;
    expect(
      utilities.VideoUtilities.getVideoImageDataMetadata(IMAGE).hasPixelSpacing
    ).toBe(expected);

    const { imageId } = imageLoader.createAndCacheDerivedImage(IMAGE);

    expect(!!getCalibratedPixelSize(imageId)).toBe(expected);
  });
});

describe('scaleArray', () => {
  const scaled = (suvbw) =>
    Array.from(
      utilities.scaleArray(Float32Array.of(0, 1000, 4000), {
        modality: 'PT',
        rescaleSlope: 2,
        rescaleIntercept: 1,
        suvbw,
      })
    );

  it('multiplies by the SUV factor', () => {
    expect(scaled(0.5)).toEqual([0.5, 1000.5, 4000.5]);
  });

  it.each([0, Infinity, NaN, -1, undefined])(
    'keeps the units of the file for a factor of %s',
    (suvbw) => {
      expect(scaled(suvbw)).toEqual([1, 2001, 8001]);
    }
  );
});
