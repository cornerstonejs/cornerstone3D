import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import { Enums, init, volumeLoader } from '../src';
import { coreLog } from '../src/utilities/logger';
import {
  mountSeries,
  setUpSeries,
  sliceOf,
  tearDownSeries,
  waitFor,
} from './utils/namedImageSeries';

const { ACQUISITION, AXIAL, SAGITTAL } = Enums.OrientationAxis;
const SLICES = 8;

/**
 * The order of the images that an application gives does not change what the
 * viewport shows: a turn to another plane makes the volume of the images, whose
 * slices are sorted by position, and the way back ends on the image that the
 * pane left. An index counts the slices of the view, which can run against
 * the list, and the id that a jump to it gives is that of the image on display.
 */
describe.each(['wadouri', 'wadors'])('A series of %s images', (scheme) => {
  beforeAll(() => {
    window.devicePixelRatio = 1;
    init({});
  });

  beforeEach(() => setUpSeries(scheme));
  afterEach(tearDownSeries);

  const ascending = Array.from(
    { length: SLICES },
    (_, slice) => `${scheme}:order:${slice}`
  );

  describe.each([
    ['along the scan axis', ascending],
    ['against the scan axis', [...ascending].reverse()],
  ])('listed %s', (_name, order) => {
    it('comes back to the image that it left, turn after turn, and keeps the list', async () => {
      const imageIds = [...order];
      const left = `${scheme}:order:6`;
      const viewport = await mountSeries(imageIds, {
        orientation: ACQUISITION,
        initialImageIdIndex: imageIds.indexOf(left),
      });

      expect(viewport.getCurrentImageId()).toBe(left);

      for (let turn = 0; turn < 2; turn++) {
        viewport.setOrientation(SAGITTAL);
        await waitFor(() => viewport.getCurrentImageId() !== left);
        viewport.setOrientation(ACQUISITION);
        await waitFor(() => viewport.getCurrentImageId());

        expect(viewport.getCurrentImageId()).toBe(left);
      }

      expect(imageIds).toEqual(order);
    });

    /** Asks for every index, and checks the id that the promise names. */
    async function expectEveryIndexNamesTheImageOnDisplay(viewport) {
      const named = [];

      expect(viewport.getNumberOfSlices()).toBe(SLICES);

      for (let index = 0; index < SLICES; index++) {
        const imageId = await viewport.setImageIdIndex(index);

        expect(imageId).toBe(viewport.getCurrentImageId());
        expect(viewport.getCurrentImageIdIndex()).toBe(index);
        // The slice on display, from the geometry of the view.
        expect(3 * sliceOf(imageId)).toBeCloseTo(
          viewport.getResolvedView().toICamera().focalPoint[2],
          3
        );
        named.push(imageId);
      }

      expect([...named].sort()).toEqual(ascending);
    }

    it('names the image on display for each index of the images', async () => {
      const viewport = await mountSeries([...order], {
        orientation: ACQUISITION,
      });

      await expectEveryIndexNamesTheImageOnDisplay(viewport);
    });

    it('names the image on display for each index of an axial view', async () => {
      const viewport = await mountSeries([...order], { orientation: AXIAL });

      await expectEveryIndexNamesTheImageOnDisplay(viewport);
    });

    it('stays on its image when a slab is set, and then names the image on display for each index', async () => {
      const imageIds = [...order];
      const viewport = await mountSeries(imageIds, {
        orientation: ACQUISITION,
        initialImageIdIndex: 2,
      });

      viewport.setDisplaySetAppearance({ slabThickness: 6 });
      await viewport.ensureVolume();
      expect(viewport.getCurrentImageId()).toBe(order[2]);
      expect(imageIds).toEqual(order);

      await expectEveryIndexNamesTheImageOnDisplay(viewport);
    });

    it('names the image on display for each index after a turn and back', async () => {
      const viewport = await mountSeries([...order], {
        orientation: ACQUISITION,
      });

      viewport.setOrientation(SAGITTAL);
      await viewport.ensureVolume();
      viewport.setOrientation(ACQUISITION);

      await expectEveryIndexNamesTheImageOnDisplay(viewport);
    });

    it('names no image for a slice that cuts through all of them', async () => {
      const viewport = await mountSeries([...order], { orientation: SAGITTAL });

      await expect(viewport.setImageIdIndex(3)).resolves.toBeUndefined();
      expect(viewport.getCurrentImageId()).toBeUndefined();
      expect(viewport.getCurrentImageIdIndex()).toBe(3);
    });
  });

  describe('of three scans of the same four slices, with no tag that tells the scans apart', () => {
    const imageIds = [1, 2, 3].flatMap((scan) =>
      [0, 1, 2, 3].map((slice) => `${scheme}:order:scan${scan}:${slice}`)
    );

    it('shows every image in the order of the list in an axial view, and does not turn', async () => {
      const viewport = await mountSeries(imageIds, { orientation: AXIAL });
      const shown = [];

      expect(viewport.getNumberOfSlices()).toBe(imageIds.length);
      for (let index = 0; index < imageIds.length; index++) {
        shown.push(await viewport.setImageIdIndex(index));
        expect(viewport.getCurrentImageId()).toBe(shown[index]);
      }
      expect(shown).toEqual(imageIds);

      expect(viewport.canRenderOrientation(SAGITTAL)).toBe(false);
      viewport.setOrientation(SAGITTAL);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(viewport.getCurrentImageId()).toBe(imageIds.at(-1));
      expect(viewport.getNumberOfSlices()).toBe(imageIds.length);
    });

    it('rejects a mount in another plane, which would mix the scans', async () => {
      await expect(
        mountSeries(imageIds, { orientation: SAGITTAL })
      ).rejects.toThrow('its 12 images lie at 4 positions');
    });

    it('warns about a volume that the application makes of all of them', async () => {
      const warn = jest
        .spyOn(
          coreLog.getLogger('loaders', 'cornerstoneStreamingImageVolumeLoader'),
          'warn'
        )
        .mockImplementation(() => {});

      try {
        await volumeLoader.createAndCacheVolume('mixed', { imageIds });
        expect(warn).toHaveBeenCalledWith(
          expect.stringContaining('12 images lie at 4 positions')
        );

        warn.mockClear();
        await volumeLoader.createAndCacheVolume('oneScan', {
          imageIds: imageIds.slice(4, 8),
        });
        expect(warn).not.toHaveBeenCalled();
      } finally {
        warn.mockRestore();
      }
    });
  });
});
