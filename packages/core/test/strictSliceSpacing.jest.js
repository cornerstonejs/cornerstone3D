import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  afterEach,
  jest,
} from '@jest/globals';
import {
  init,
  getConfiguration,
  setConfiguration,
  resetInitialization,
} from '../src/init';
import { addProvider, removeProvider } from '../src/metaData';
import calculateSpacingBetweenImageIds from '../src/utilities/calculateSpacingBetweenImageIds';
import { coreLog } from '../src/utilities/logger';

/**
 * Two images at one position, as the frames of a multiframe file without a
 * position for each frame: their positions give a spacing of 0, and the
 * thickness is the fallback.
 */
const IMAGE_IDS = ['strictSliceSpacing:1', 'strictSliceSpacing:2'];
const SLICE_THICKNESS = 2.5;

function imagePlaneProvider(type, imageId) {
  if (type === 'imagePlaneModule' && IMAGE_IDS.includes(imageId)) {
    return {
      imagePositionPatient: [0, 0, 0],
      imageOrientationPatient: [1, 0, 0, 0, 1, 0],
      sliceThickness: SLICE_THICKNESS,
    };
  }
}

/** Starts the library again with a configuration, as an application does. */
function initWith(configuration) {
  resetInitialization();
  init(configuration);
}

/** The spacing of the test images under the configuration now. */
function spacing() {
  return calculateSpacingBetweenImageIds(IMAGE_IDS);
}

/**
 * `rendering.strictSliceSpacing` is the 6.0 name of the 5.x key
 * `rendering.strictZSpacingForVolumeViewport`. `init` and `setConfiguration`
 * still take the 5.x key; when both are given, the new key wins.
 */
describe('rendering.strictSliceSpacing and its 5.x name', () => {
  const original = getConfiguration();

  beforeAll(() => addProvider(imagePlaneProvider, 10000));
  afterAll(() => removeProvider(imagePlaneProvider));

  afterEach(() => {
    resetInitialization();
    setConfiguration(original);
  });

  it('is strict by default: positions that give no spacing keep it', () => {
    initWith({});

    expect(getConfiguration().rendering.strictSliceSpacing).toBe(true);
    expect(spacing()).toBe(0);
  });

  it('falls back to the thickness with the new key false', () => {
    initWith({ rendering: { strictSliceSpacing: false } });

    expect(getConfiguration().rendering.strictSliceSpacing).toBe(false);
    expect(spacing()).toBe(SLICE_THICKNESS);
  });

  it('takes the 5.x key alone under the new name, for false and for true', () => {
    initWith({ rendering: { strictZSpacingForVolumeViewport: false } });

    expect(getConfiguration().rendering.strictSliceSpacing).toBe(false);
    expect(
      'strictZSpacingForVolumeViewport' in getConfiguration().rendering
    ).toBe(false);
    expect(spacing()).toBe(SLICE_THICKNESS);

    initWith({ rendering: { strictZSpacingForVolumeViewport: true } });

    expect(getConfiguration().rendering.strictSliceSpacing).toBe(true);
    expect(spacing()).toBe(0);
  });

  it('keeps the new key when both are given, also when it is false', () => {
    initWith({
      rendering: {
        strictSliceSpacing: false,
        strictZSpacingForVolumeViewport: true,
      },
    });

    expect(getConfiguration().rendering.strictSliceSpacing).toBe(false);
    expect(spacing()).toBe(SLICE_THICKNESS);

    initWith({
      rendering: {
        strictSliceSpacing: true,
        strictZSpacingForVolumeViewport: false,
      },
    });

    expect(getConfiguration().rendering.strictSliceSpacing).toBe(true);
    expect(spacing()).toBe(0);
  });

  it('takes the 5.x key when the new key is undefined', () => {
    initWith({
      rendering: {
        strictSliceSpacing: undefined,
        strictZSpacingForVolumeViewport: false,
      },
    });

    expect(getConfiguration().rendering.strictSliceSpacing).toBe(false);
  });

  it('keeps the other rendering keys and the defaults, and leaves the configuration of the caller as it is', () => {
    const configuration = {
      rendering: {
        strictZSpacingForVolumeViewport: false,
        sliceStepMeasure: 'l2',
      },
    };

    initWith(configuration);

    expect(configuration).toEqual({
      rendering: {
        strictZSpacingForVolumeViewport: false,
        sliceStepMeasure: 'l2',
      },
    });
    expect(getConfiguration().rendering.sliceStepMeasure).toBe('l2');
    expect(getConfiguration().rendering.useLegacyCameraFOV).toBe(false);
    expect(getConfiguration().rendering.strictSliceSpacing).toBe(false);
  });

  it('reads the 5.x key the same way in setConfiguration', () => {
    const rendering = { ...original.rendering };

    delete rendering.strictSliceSpacing;
    setConfiguration({
      ...original,
      rendering: { ...rendering, strictZSpacingForVolumeViewport: false },
    });

    expect(getConfiguration().rendering.strictSliceSpacing).toBe(false);
    expect(
      'strictZSpacingForVolumeViewport' in getConfiguration().rendering
    ).toBe(false);
    expect(spacing()).toBe(SLICE_THICKNESS);

    setConfiguration({
      ...original,
      rendering: {
        ...rendering,
        strictSliceSpacing: true,
        strictZSpacingForVolumeViewport: false,
      },
    });

    expect(getConfiguration().rendering.strictSliceSpacing).toBe(true);
    expect(spacing()).toBe(0);
  });

  it('ignores the 5.x key next to a spread of the configuration, which holds the new key', () => {
    initWith({});
    setConfiguration({
      ...getConfiguration(),
      rendering: {
        ...getConfiguration().rendering,
        strictZSpacingForVolumeViewport: false,
      },
    });

    expect(getConfiguration().rendering.strictSliceSpacing).toBe(true);
    expect(spacing()).toBe(0);
  });
  it('warns once that the 5.x key is renamed, and never for the new key', () => {
    const warn = jest
      .spyOn(coreLog.getLogger('init'), 'warn')
      .mockImplementation(() => {});
    const renamed = () =>
      warn.mock.calls.filter(([message]) =>
        /strictZSpacingForVolumeViewport is now/.test(String(message))
      ).length;

    try {
      initWith({ rendering: { strictSliceSpacing: false } });
      expect(renamed()).toBe(0);

      initWith({ rendering: { strictZSpacingForVolumeViewport: false } });
      const config = getConfiguration();
      setConfiguration({
        ...config,
        rendering: {
          ...config.rendering,
          strictZSpacingForVolumeViewport: true,
        },
      });
      expect(renamed()).toBe(1);

      // A new initialization reports it again.
      initWith({ rendering: { strictZSpacingForVolumeViewport: true } });
      expect(renamed()).toBe(2);
    } finally {
      warn.mockRestore();
    }
  });
});

/**
 * NM can state a negative Spacing Between Slices (0018,0088) for slices in
 * reverse order, and older files of other modalities do too. It is no distance.
 */
describe('a negative Spacing Between Slices', () => {
  const original = getConfiguration();
  let imagePlane;

  function negativeSpacingProvider(type, imageId) {
    if (type === 'imagePlaneModule' && IMAGE_IDS.includes(imageId)) {
      return {
        imagePositionPatient: [0, 0, 0],
        imageOrientationPatient: [1, 0, 0, 0, 1, 0],
        columnPixelSpacing: 0.6,
        ...imagePlane,
      };
    }
  }

  beforeAll(() => addProvider(negativeSpacingProvider, 10000));
  afterAll(() => removeProvider(negativeSpacingProvider));

  afterEach(() => {
    resetInitialization();
    setConfiguration(original);
  });

  it('is not the depth of a single image: the pixel spacing is', () => {
    imagePlane = { spacingBetweenSlices: -3.3 };

    expect(calculateSpacingBetweenImageIds([IMAGE_IDS[0]])).toBe(0.6);
  });

  it('is not the depth of frames at one position: the thickness is', () => {
    initWith({ rendering: { strictSliceSpacing: false } });
    imagePlane = { spacingBetweenSlices: -3.3, sliceThickness: 5 };

    expect(spacing()).toBe(5);
  });

  it('leaves a positive value as the depth in both cases', () => {
    initWith({ rendering: { strictSliceSpacing: false } });
    imagePlane = { spacingBetweenSlices: 3.3 };

    expect(calculateSpacingBetweenImageIds([IMAGE_IDS[0]])).toBe(3.3);
    expect(spacing()).toBe(3.3);
  });
});
