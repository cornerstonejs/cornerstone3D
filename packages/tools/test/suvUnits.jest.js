import { cache, metaData } from '@cornerstonejs/core';
import AnnotationTool from '../src/tools/base/AnnotationTool';
import { showsSuvImage } from '../src/utilities/suvFactor';
import { getPixelValueUnits } from '../src/utilities/getPixelValueUnits';
import { isViewportPreScaled } from '../src/utilities/viewport/isViewportPreScaled';
import { getImageReferenceInfo } from '../src/utilities/segmentation/utilsForWorker';

// A stack shows a PET image that the loader rescaled to Bq/mL. The metadata
// give a factor to SUV, which the loader applies only when it is finite and
// above 0.
const PET = 'suv:pet';
const CT = 'suv:ct';
let suvbw;

const provider = (type, imageId) =>
  ({
    [PET]: {
      generalSeriesModule: { modality: 'PT' },
      petSeriesModule: { units: 'BQML' },
      scalingModule: { suvbw },
    },
    [CT]: { generalSeriesModule: { modality: 'CT' } },
  })[imageId]?.[type];

let preScale;

beforeAll(() => metaData.addProvider(provider, 100000));
afterAll(() => metaData.removeProvider(provider));
beforeEach(() => {
  preScale = { enabled: true, scaled: true };
  jest
    .spyOn(cache, 'getImage')
    .mockImplementation((imageId) =>
      imageId === PET ? { imageId, preScale } : undefined
    );
});
afterEach(() => jest.restoreAllMocks());

/** The unit of an ROI on the PET image, for an annotation drawn on `imageId`. */
const roiUnit = (imageId = PET) => {
  const viewport = {};
  const targetId = `imageId:${PET}`;

  return getPixelValueUnits('PT', PET, {
    isPreScaled: isViewportPreScaled(viewport, targetId),
    isSuvScaled: AnnotationTool.isSuvScaled(viewport, targetId, imageId),
  });
};

const segmentUnit = () => {
  const { refImageId, modalityUnitOptions } = getImageReferenceInfo(
    undefined,
    undefined,
    [PET]
  );

  return getPixelValueUnits('PT', refImageId, modalityUnitOptions);
};

it.each([
  [0.0003, 'SUV'],
  [0, 'BQML'],
  [Infinity, 'BQML'],
  [-1, 'BQML'],
  [NaN, 'BQML'],
  ['0.0003', 'BQML'],
  [undefined, 'BQML'],
])('names the values of a stack with a factor of %s %s', (factor, unit) => {
  suvbw = factor;

  expect(roiUnit()).toBe(unit);
  expect(segmentUnit()).toBe(unit);
});

it('asks the image that is measured, not the one the ROI was drawn on', () => {
  suvbw = 0.0003;

  expect(roiUnit(CT)).toBe('SUV');
  expect(roiUnit(undefined)).toBe('SUV');
});

it.each([
  ['came after the pixels', 0.0003, undefined, 'BQML'],
  ['left the metadata', undefined, 0.0003, 'SUV'],
])(
  'follows the factor that the loader used when one %s',
  (_name, stated, used, unit) => {
    suvbw = stated;
    preScale.scalingParameters = { rescaleSlope: 1, suvbw: used };

    expect(roiUnit()).toBe(unit);
    expect(segmentUnit()).toBe(unit);
  }
);

it('asks the viewport for the factor when the cache dropped the image', () => {
  suvbw = 0.0003;
  cache.getImage.mockReturnValue(undefined);

  const shown = (used) => ({
    getImageData: () => ({
      preScale: { scaled: true, scalingParameters: { suvbw: used } },
    }),
  });
  const isSuv = (viewport) =>
    AnnotationTool.isSuvScaled(viewport, `imageId:${PET}`, PET);

  expect(isSuv(shown(undefined))).toBe(false);
  expect(isSuv(shown(0.0003))).toBe(true);
  expect(isSuv({})).toBe(true);
});

it('names no unit when the loader did not scale the image', () => {
  suvbw = 0.0003;
  preScale = undefined;

  expect(roiUnit()).toBe('raw');
  expect(segmentUnit()).toBe('raw');
});

it('reads the image of the viewport when the cache dropped it', () => {
  cache.getImage.mockReturnValue(undefined);

  const shown = (scaled) => ({
    getImageData: () => ({ preScale: { scaled } }),
  });

  expect(isViewportPreScaled(shown(true), `imageId:${PET}`)).toBe(true);
  expect(isViewportPreScaled(shown(false), `imageId:${PET}`)).toBe(false);
  expect(isViewportPreScaled({}, `imageId:${PET}`)).toBe(false);
});

it.each([
  [{ PT: { suvbw: 0.0003 } }, true],
  [{ PT: { suvbwToSuvlbm: 0.8 } }, true],
  [{ PT: { suvbw: 0 } }, false],
  [{ PT: { suvbw: Infinity } }, false],
  [{}, false],
  [undefined, false],
])('a volume with the scaling %j is in SUV: %s', (scaling, expected) => {
  jest.spyOn(cache, 'getVolume').mockReturnValue({ scaling });

  expect(AnnotationTool.isSuvScaled({}, 'volumeId:pet', PET)).toBe(expected);
});

describe('showsSuvImage', () => {
  const paneOf = (Modality, preScale) => ({
    getImageData: () => ({ metadata: { Modality }, preScale }),
  });
  const scaled = (suvbw) => ({ scaled: true, scalingParameters: { suvbw } });

  it.each([
    ['PT', scaled(0.05), true],
    ['PT', scaled(undefined), false],
    ['PT', scaled(0), false],
    ['PT', scaled(Infinity), false],
    ['PT', { ...scaled(0.05), scaled: false }, false],
    ['PT', { scaled: true }, false],
    ['PT', undefined, false],
    ['CT', scaled(0.05), false],
  ])('for %s with %j is %s', (modality, preScale, expected) => {
    expect(showsSuvImage(paneOf(modality, preScale))).toBe(expected);
  });

  it('asks the metadata when the loader does not say its factor', () => {
    const shown = {
      ...paneOf('PT', { scaled: true }),
      getCurrentImageId: () => PET,
    };

    suvbw = 0.0003;
    expect(showsSuvImage(shown)).toBe(true);
    suvbw = 0;
    expect(showsSuvImage(shown)).toBe(false);
  });

  it('is false for a pane without image data', () => {
    expect(showsSuvImage({})).toBe(false);
    expect(showsSuvImage({ getImageData: () => undefined })).toBe(false);
  });
});
