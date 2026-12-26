import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from '@jest/globals';
import { cache, Enums, init, volumeLoader } from '../src';
import {
  mountSeries,
  setUpSeries,
  tearDownSeries,
} from './utils/namedImageSeries';

const { AXIAL, SAGITTAL } = Enums.OrientationAxis;
const volumeId = 'cornerstoneStreamingDynamicImageVolume:phases';
const PHASES = [1, 2, 3];
const SLICES = 6;
const idsOf = (phase, slices = SLICES, first = 0) =>
  Array.from(
    { length: slices },
    (_, slice) => `wadors:order:phase${phase}:${first + slice}`
  );

/**
 * A 4D CT often has a series for each phase. An application gives each phase a
 * `TemporalPositionIdentifier`, registers all images as one display set and
 * names the 4D loader. The viewport then shows the phase that it is asked for,
 * whether or not the application made the volume first.
 */
describe('a 4D display set with a series for each phase', () => {
  beforeAll(() => {
    window.devicePixelRatio = 1;
    init({});
  });

  beforeEach(() => setUpSeries('wadors'));
  afterEach(tearDownSeries);

  const imageIds = PHASES.flatMap((phase) => idsOf(phase));

  it.each([
    ['only the display set, in the plane of the images', false, undefined],
    ['only the display set, as axial', false, AXIAL],
    ['only the display set, as sagittal', false, SAGITTAL],
    ['the volume made first', true, undefined],
  ])('shows each phase with %s', async (_name, volumeFirst, orientation) => {
    if (volumeFirst) {
      await volumeLoader.createAndCacheVolume(volumeId, { imageIds });
    }

    const viewport = await mountSeries(
      imageIds,
      { orientation, initialImageIdIndex: 2 },
      { volumeId }
    );

    expect(cache.getVolume(volumeId)?.numDimensionGroups).toBe(3);

    for (const phase of [3, 1, 2]) {
      viewport.setViewState({ dimensionGroupNumber: phase });

      expect(viewport.getImageIds()).toHaveLength(SLICES);
      expect(
        viewport
          .getImageIds()
          .every((imageId) => imageId.includes(`:phase${phase}:`))
      ).toBe(true);

      if (orientation !== SAGITTAL) {
        expect(viewport.getNumberOfSlices()).toBe(SLICES);
        expect(viewport.getCurrentImageId()).toContain(`:phase${phase}:`);
      }
    }

    expect(() => viewport.setViewState({ dimensionGroupNumber: 99 })).toThrow(
      RangeError
    );
    expect(viewport.getViewState().dimensionGroupNumber).toBe(2);
  });

  it.each([
    ['lies elsewhere', [...idsOf(1), ...idsOf(2), ...idsOf(3, SLICES, 4)]],
    ['has fewer slices', [...idsOf(1), ...idsOf(2), ...idsOf(3, SLICES - 1)]],
  ])(
    'makes no volume of the display set when a series %s',
    async (_name, unlike) => {
      const viewport = await mountSeries(unlike, {}, { volumeId });

      expect(cache.getVolume(volumeId)).toBeUndefined();
      expect(viewport.getImageIds()).toEqual(unlike);
    }
  );
});
