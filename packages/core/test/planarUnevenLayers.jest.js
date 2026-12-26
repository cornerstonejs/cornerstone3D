import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import * as cornerstone3D from '../src/index';
import { PlanarCpuSliceCanvas } from '../src/RenderingEngine/Viewports/Planar/planarCpuSliceCanvas';
import { coreLog } from '../src/utilities/logger';
import {
  createHeldSeries,
  createPlanarViewport,
  setUpHeldSeries,
  settle,
  SIZE,
  tearDownHeldSeries,
} from './utils/heldSeries';

const { cache, displaySetRegistry, Enums, volumeLoader } = cornerstone3D;
const { AXIAL, SAGITTAL } = Enums.OrientationAxis;

/**
 * A layer of another series whose slices are missing or uneven shows at each
 * place the image that was acquired there, or nothing (PLANAR-U-20), and is
 * never turned into an evenly spaced volume (PLANAR-U-10). The pixels of a
 * layer hold 1000 plus the place of their image in mm, so the value that is
 * drawn says where the shown data was acquired.
 */

const LAYER_VALUE = 1000;
const CT_SLICES = 30;

let viewport;
let drawn;
let warn;

/** The images of a series with a slice each 3 mm, without some of them. */
const without = (...missing) =>
  Array.from({ length: CT_SLICES }, (_, slice) => slice)
    .filter((slice) => !missing.includes(slice))
    .map((slice) => 3 * slice);

function createLayer(name, places, options = {}) {
  return createHeldSeries(name, {
    slices: places.length,
    position: (slice) => places[slice],
    value: (slice) => LAYER_VALUE + places[slice],
    ...options,
  });
}

/** Draws the viewport and gives the place in mm of the data of the layer. */
function drawnLayerPlace() {
  drawn.length = 0;
  viewport.render();

  const values = drawn.filter((value) => value >= LAYER_VALUE - 100);

  return values.length ? values[values.length - 1] - LAYER_VALUE : undefined;
}

/** The place that the layer shows on each image of the source, by its place. */
async function scrollThrough(places) {
  const shown = {};

  for (const [index, place] of places.entries()) {
    await viewport.setImageIdIndex(index);
    await settle(3);
    shown[place] = drawnLayerPlace();
  }

  return shown;
}

/** What a layer has to show on each place: its image there, or nothing. */
const expectedOn = (places, layerPlaces) =>
  Object.fromEntries(
    places.map((place) => [
      place,
      layerPlaces.includes(place) ? place : undefined,
    ])
  );

const ctPlaces = without();

beforeEach(() => {
  setUpHeldSeries();
  createHeldSeries('ct', { slices: CT_SLICES });
  viewport = createPlanarViewport();
  drawn = [];
  warn = jest
    .spyOn(coreLog.getLogger('RenderingEngine', 'PlanarViewport'), 'warn')
    .mockImplementation(() => {});

  const sliceOf = new WeakMap();
  const { setSlice, draw } = PlanarCpuSliceCanvas.prototype;

  jest
    .spyOn(PlanarCpuSliceCanvas.prototype, 'setSlice')
    .mockImplementation(function (slice) {
      sliceOf.set(this, slice);
      return setSlice.call(this, slice);
    });
  jest
    .spyOn(PlanarCpuSliceCanvas.prototype, 'draw')
    .mockImplementation(function (args) {
      const { pixelData } = sliceOf.get(this);

      drawn.push(pixelData[Math.floor(pixelData.length / 2)]);
      return draw.call(this, args);
    });
});

afterEach(() => {
  jest.restoreAllMocks();
  tearDownHeldSeries();
});

const mount = (...ids) =>
  viewport.setDisplaySets(...ids.map((displaySetId) => ({ displaySetId })));

describe('Over acquired images, a layer shows at each place the image acquired there', () => {
  const cases = [
    ['10 of 30 slices missing', without(1, 4, 6, 7, 11, 15, 16, 20, 25, 28)],
    ['2 of 30 slices missing', without(9, 20)],
    ['one missing slice', without(12)],
    ['every slice, evenly', without()],
  ];

  it.each(cases)('with %s', async (_name, places) => {
    createLayer('pt', places);
    await mount('ct', 'pt');
    await settle();
    expect(await scrollThrough(ctPlaces)).toEqual(expectedOn(ctPlaces, places));
  });

  it('also when its images are listed out of order', async () => {
    const places = without(5, 6, 13).reverse();

    createLayer('pt', places);
    await mount('ct', 'pt');
    await settle();
    expect(await scrollThrough(ctPlaces)).toEqual(expectedOn(ctPlaces, places));
  });

  it('within half a slice, when the slices lie at other places than those of the source', async () => {
    // 5 mm thick slices with steps of 5 and 8 mm.
    const places = [1, 6, 14, 19, 27];

    createLayer('pt', places, { thickness: 5 });
    await mount('ct', 'pt');
    await settle();
    expect(await scrollThrough(ctPlaces)).toMatchObject({
      0: 1,
      3: 1,
      6: 6,
      9: undefined,
      12: 14,
      15: 14,
      18: 19,
      21: 19,
      24: undefined,
      27: 27,
      30: undefined,
      33: undefined,
    });
  });

  it('with images that step sideways, which make no volume at all', async () => {
    const places = without();

    createLayer('pt', places, {
      origin: (slice) => [slice === 4 ? 5 : 0, 0, places[slice]],
    });
    await mount('ct', 'pt');
    await settle();
    expect(await scrollThrough(ctPlaces)).toEqual(expectedOn(ctPlaces, places));
  });
});

describe('Each way to mount an uneven layer', () => {
  const places = without(1, 4, 6, 7, 11, 15, 16, 20, 25, 28);
  const expected = expectedOn(ctPlaces, places);
  let pt;

  beforeEach(() => {
    pt = createLayer('pt', places);
  });

  it('shows it in place after addDisplaySet', async () => {
    await mount('ct');
    await viewport.addDisplaySet('pt');
    await settle();
    expect(await scrollThrough(ctPlaces)).toEqual(expected);
  });

  it.each([
    ['of the default id', undefined],
    ['that the display set names', 'made-by-the-application'],
  ])(
    'shows it in place when the cache has an even volume of its images, %s',
    async (_name, volumeId) => {
      displaySetRegistry.add('pt', { imageIds: pt.imageIds, volumeId });
      await volumeLoader.createAndCacheVolume(
        volumeId ?? cornerstone3D.utilities.getDefaultVolumeId(pt.imageIds),
        { imageIds: pt.imageIds }
      );
      await mount('ct', 'pt');
      await settle();
      expect(await scrollThrough(ctPlaces)).toEqual(expected);
    }
  );

  it('shows it in place when the display set names only such a volume', async () => {
    const volume = await volumeLoader.createAndCacheVolume('only-a-volume', {
      imageIds: pt.imageIds,
    });

    await volume.load();
    await settle();
    displaySetRegistry.add('pt', { volumeId: 'only-a-volume' });
    await mount('ct', 'pt');
    await settle();
    expect(await scrollThrough(ctPlaces)).toEqual(expected);
  });

  it('keeps a volume with a grid of its own, which an application resampled', async () => {
    const depth = 30;
    const scalarData = new Float32Array(SIZE * SIZE * depth);

    for (let slice = 0; slice < depth; slice++) {
      scalarData.fill(
        LAYER_VALUE + 3 * slice,
        SIZE * SIZE * slice,
        SIZE * SIZE * (slice + 1)
      );
    }

    volumeLoader.createLocalVolume('resampled', {
      dimensions: [SIZE, SIZE, depth],
      spacing: [1, 1, 3],
      origin: [0, 0, 0],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      metadata: { Modality: 'PT', FrameOfReferenceUID: 'held-series-frame' },
      scalarData,
    });
    displaySetRegistry.add('pt', {
      imageIds: pt.imageIds,
      volumeId: 'resampled',
    });
    await mount('ct', 'pt');
    await settle();
    expect(viewport.getCurrentMode('pt')).toBe('volume');
    expect(await scrollThrough(ctPlaces)).toEqual(
      expectedOn(ctPlaces, ctPlaces)
    );
  });

  it('shows it in place over a reconstruction in the plane of its images', async () => {
    await viewport.setDisplaySets(
      { displaySetId: 'ct', options: { orientation: AXIAL } },
      { displaySetId: 'pt', options: { orientation: AXIAL } }
    );
    await settle();

    for (const place of [27, 45, 48, 60, 63]) {
      viewport.setViewState({
        slice: { kind: 'volumePoint', sliceWorldPoint: [16, 16, place] },
      });
      await settle(3);
      expect([place, drawnLayerPlace()]).toEqual([place, expected[place]]);
    }
  });

  it('shows an even layer in place over an uneven source', async () => {
    const even = without();

    createLayer('mr', even);
    await mount('pt', 'mr');
    await settle();

    const shown = {};

    for (const [index, place] of places.entries()) {
      await viewport.setImageIdIndex(index);
      await settle(3);
      shown[place] = drawnLayerPlace();
    }
    expect(shown).toEqual(expectedOn(places, even));
  });
});

describe('A 4D layer', () => {
  const SCHEME = 'cornerstoneStreamingDynamicImageVolume';
  const TIME_POINT = 200;

  /** Time points of one list of places each, in one series. */
  async function mountTimePoints(...timePoints) {
    const slices = timePoints.flatMap((places, index) =>
      places.map((place) => ({ place, time: index + 1 }))
    );
    const { imageIds } = createHeldSeries('pt', {
      slices: slices.length,
      position: (slice) => slices[slice].place,
      value: (slice) =>
        LAYER_VALUE +
        slices[slice].place +
        TIME_POINT * (slices[slice].time - 1),
      instance: (slice) => ({
        TemporalPositionIdentifier: slices[slice].time,
      }),
    });

    displaySetRegistry.add('pt', { imageIds, volumeId: `${SCHEME}:pt` });
    await mount('ct', 'pt');
    await settle(12);
  }

  async function shownAtTimePoints(slice) {
    const shown = [];

    await viewport.setImageIdIndex(slice);
    for (const dimensionGroupNumber of [1, 2]) {
      viewport.setViewState({ dimensionGroupNumber });
      await settle();
      shown.push(drawnLayerPlace());
    }

    return shown;
  }

  it('with even slices stays a volume, and shows the time point', async () => {
    await mountTimePoints(without(), without());
    expect(viewport.getCurrentMode('pt')).toBe('volume');
    expect(await shownAtTimePoints(9)).toEqual([27, 27 + TIME_POINT]);
  });

  it('with the same slices missing at each time point shows the image of the time point that was acquired there', async () => {
    await mountTimePoints(without(5, 6), without(5, 6));
    expect(viewport.getCurrentMode('pt')).toBe('stack');
    expect(await shownAtTimePoints(9)).toEqual([27, 27 + TIME_POINT]);
    expect(await shownAtTimePoints(6)).toEqual([undefined, undefined]);
  });

  it('with time points of other lengths, which are no 4D series, shows an image of the place', async () => {
    await mountTimePoints(without(), without(6));
    expect(viewport.getCurrentMode('pt')).toBe('stack');
    expect(await shownAtTimePoints(9)).toEqual([27, 27]);
    expect(await shownAtTimePoints(6)).toEqual([18, 18]);
  });
});

describe('A layer whose gaps are all almost the same', () => {
  // The pixels are whole numbers and the places are not, so an image holds its
  // index here.
  const createIndexed = (places) =>
    createLayer('pt', places, { value: (slice) => LAYER_VALUE + slice });
  const referencedIndex = () => {
    const imageId = viewport.getCurrentImageId({
      volumeId: cornerstone3D.utilities.getDefaultVolumeId(
        displaySetRegistry.get('pt').imageIds
      ),
    });

    return imageId && Number(imageId.split('pt:')[1]);
  };

  it('is drawn from its images when the differences add up, and shows the nearest one on each plane', async () => {
    // 16 slices each 2.5 mm, then 14 each 3.4 mm: no gap differs by 20% from the
    // mean, and the even volume had the slice of 38 mm at 45 mm.
    const places = [
      ...Array.from({ length: 16 }, (_, k) => 2.5 * k),
      ...Array.from({ length: 14 }, (_, k) => 37.5 + 3.4 * (k + 1)),
    ];
    const pt = createIndexed(places);

    expect(cornerstone3D.utilities.isRegularVolumeGrid(pt.imageIds)).toBe(true);
    await mount('ct', 'pt');
    await settle();
    expect(viewport.getCurrentMode('pt')).toBe('stack');

    for (const [index, place] of ctPlaces.entries()) {
      await viewport.setImageIdIndex(index);
      await settle(3);

      const distances = places.map((p) => Math.abs(p - place));
      const nearest = Math.min(...distances);
      const shown = drawnLayerPlace();

      if (place > places.at(-1) + 1.7) {
        expect(shown).toBeUndefined();
      } else {
        // No plane between two images is without one.
        expect(distances[shown]).toBe(nearest);
        expect(nearest).toBeCloseTo(Math.min(nearest, 1.7), 6);
      }
      expect(referencedIndex()).toBe(shown);
    }

    // It has no other plane, and says so before the source turns.
    expect(viewport.canRenderOrientation(SAGITTAL, 'pt')).toBe(false);
    expect(viewport.canRenderOrientation(AXIAL, 'pt')).toBe(true);
    viewport.setOrientation(SAGITTAL);
    await settle(12);
    expect(drawnLayerPlace()).toBeUndefined();
    expect(viewport.getFidelityState().issues.map(({ code }) => code)).toEqual([
      'planeNotInLayer',
    ]);

    // Which series may turn alone is another question, and stays as it was.
    const alone = createPlanarViewport('alone');

    await alone.setDisplaySets({ displaySetId: 'pt' });
    expect(alone.canRenderOrientation(SAGITTAL)).toBe(true);
  });

  it.each([
    [0.5, 0.4, 'volume'],
    [0.5, 0.95, 'volume'],
    [0.5, 1.05, 'stack'],
    [1, 0.95, 'volume'],
    [1, 1.05, 'stack'],
    [3, 1.45, 'volume'],
    [3, 1.55, 'stack'],
  ])(
    'with slices of %d mm that are up to %d mm off their even places it is drawn from a %s',
    async (step, off, mode) => {
      const count = 60 / step;

      // It leaves the even places slowly, and is back at the last slice.
      createIndexed(
        Array.from(
          { length: count + 1 },
          (_, k) => step * k + off * Math.sin((Math.PI * k) / count)
        )
      );
      await mount('ct', 'pt');
      await settle();
      expect(viewport.getCurrentMode('pt')).toBe(mode);

      // Its references name the image that shows, also where a thin slice is
      // more than one slice off.
      for (const index of [3, 10, 17]) {
        await viewport.setImageIdIndex(index);
        await settle(3);
        expect(referencedIndex()).toBe(drawnLayerPlace());
      }

      expect(viewport.canRenderOrientation(SAGITTAL, 'pt')).toBe(
        mode === 'volume'
      );
      viewport.setOrientation(SAGITTAL);
      await settle(12);
      expect(viewport.getFidelityState()?.issues ?? []).toHaveLength(
        mode === 'volume' ? 0 : 1
      );
    }
  );

  it('shows nothing where a slice is missing, however little the others differ', async () => {
    const places = [0, 3, 6.4, 9.4, 12.8, 18.8, 21.8];

    createIndexed(places);
    await mount('ct', 'pt');
    await settle();
    expect(viewport.getCurrentMode('pt')).toBe('stack');

    const shown = [];

    for (const index of [0, 1, 2, 3, 4, 5, 6, 7]) {
      await viewport.setImageIdIndex(index);
      await settle(3);
      shown.push(drawnLayerPlace());
    }
    // 15 mm is 2.2 mm from one image and 3.8 mm from the other.
    expect(shown).toEqual([0, 1, 2, 3, 4, undefined, 5, 6]);
  });

  it('stays a volume when they do not, and its references name the image that shows', async () => {
    const places = ctPlaces.map((place, k) => place + (k % 2 ? 0.25 : -0.25));

    createIndexed(places);
    await mount('ct', 'pt');
    await settle();
    expect(viewport.getCurrentMode('pt')).toBe('volume');

    for (const index of ctPlaces.keys()) {
      await viewport.setImageIdIndex(index);
      await settle(3);
      expect(Math.abs(drawnLayerPlace() - index)).toBeLessThan(0.2);
      expect(referencedIndex()).toBe(index);
    }
  });
});

describe('A slab over an uneven layer', () => {
  const issues = () =>
    viewport.getFidelityState().issues?.map(({ code }) => code) ?? [];

  beforeEach(async () => {
    createLayer('pt', without(5));
    await mount('ct', 'pt');
    await settle();
  });

  it('is reported where it holds another image than the one that shows', async () => {
    viewport.setDisplaySetAppearance('pt', { slabThickness: 2 });
    await viewport.setImageIdIndex(8);
    await settle();
    expect(drawnLayerPlace()).toBe(24);
    expect(issues()).toEqual([]);

    viewport.setDisplaySetAppearance('pt', { slabThickness: 9 });
    await settle();
    expect(drawnLayerPlace()).toBe(24);
    expect(issues()).toEqual(['slabNotInLayer']);

    // In the gap nothing shows, though the slab reaches both neighbours.
    await viewport.setImageIdIndex(5);
    await settle();
    expect(drawnLayerPlace()).toBeUndefined();
    expect(issues()).toEqual(['slabNotInLayer']);

    viewport.setDisplaySetAppearance('pt', { visible: false });
    await settle();
    expect(issues()).toEqual([]);
    viewport.setDisplaySetAppearance('pt', {
      visible: true,
      slabThickness: undefined,
    });
    await settle();
    expect(issues()).toEqual([]);
  });

  it('gives the references of the layer no depth, also where the source has a slab', async () => {
    const volumeIdOf = (name) =>
      cornerstone3D.utilities.getDefaultVolumeId(
        displaySetRegistry.get(name).imageIds
      );
    const depthOf = (name) => {
      const reference = viewport.getViewReference({
        volumeId: volumeIdOf(name),
      });

      expect(reference.displaySetId).toBe(name);
      return reference.planeRestriction.referencePlaneThickness;
    };

    await viewport.setImageIdIndex(8);
    viewport.setDisplaySetAppearance('ct', { slabThickness: 24 });
    viewport.setDisplaySetAppearance('pt', { slabThickness: 24 });
    await settle(12);
    expect(depthOf('ct')).toBe(24);
    expect(depthOf('pt')).toBeUndefined();
  });
});

describe('While the images of an uneven layer load', () => {
  const places = without(5);

  it('it shows nothing in place of the image of another place', async () => {
    const pt = createLayer('pt', places);

    await mount('ct', 'pt');
    await settle();
    expect(drawnLayerPlace()).toBe(0);
    pt.hold(3);
    await viewport.setImageIdIndex(3);
    await settle();
    expect(viewport.getCurrentImageIdIndex()).toBe(3);
    expect(drawnLayerPlace()).toBeUndefined();
    pt.release(3);
    await settle();
    expect(drawnLayerPlace()).toBe(9);
  });

  it('it changes together with the source', async () => {
    createLayer('pt', places);

    const ct = createHeldSeries('slow-ct', { slices: CT_SLICES });

    await mount('slow-ct', 'pt');
    await settle();
    ct.hold(4);
    void viewport.setImageIdIndex(4);
    await settle();
    expect(drawnLayerPlace()).toBe(0);
    ct.release(4);
    await settle();
    expect(drawnLayerPlace()).toBe(12);
  });
});

describe('In a plane that its images do not show', () => {
  beforeEach(() => {
    createLayer('pt', without(5));
  });

  const expectNothingOfTheLayer = () => {
    expect(drawnLayerPlace()).toBeUndefined();
    expect(viewport.getCurrentMode('pt')).toBe('stack');
    expect(viewport.canRenderOrientation(SAGITTAL, 'pt')).toBe(false);
    expect(viewport.getFidelityState()).toMatchObject({
      shownState: 'lossy',
      cause: 'displayIssue',
      issues: [{ code: 'planeNotInLayer' }],
    });
  };

  it('an uneven layer shows nothing and says so, and is back in its plane', async () => {
    await mount('ct', 'pt');
    await settle();
    viewport.setOrientation(SAGITTAL);
    await settle(12);
    expect(viewport.getCurrentMode('ct')).toBe('volume');
    expectNothingOfTheLayer();
    viewport.setOrientation(AXIAL);
    viewport.setViewState({
      slice: { kind: 'volumePoint', sliceWorldPoint: [16, 16, 12] },
    });
    await settle(12);
    expect(drawnLayerPlace()).toBe(12);
    expect(viewport.getFidelityState().issues).toBeUndefined();
  });

  it('so does one that is mounted in that plane, and the source shows', async () => {
    await viewport.setDisplaySets(
      { displaySetId: 'ct', options: { orientation: SAGITTAL } },
      { displaySetId: 'pt', options: { orientation: SAGITTAL } }
    );
    await settle(12);
    expect(viewport.getCurrentMode('ct')).toBe('volume');
    expectNothingOfTheLayer();
  });

  it('a slab does not make a volume of it', async () => {
    await mount('ct', 'pt');
    await settle();
    viewport.setDisplaySetAppearance('pt', { slabThickness: 9 });
    await settle(12);
    expect(viewport.getCurrentMode('pt')).toBe('stack');
    expect(drawnLayerPlace()).toBe(0);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('no regular grid');
  });
});

describe('The same series alone in another viewport', () => {
  it('cannot turn, whatever another viewport or a tool put in the cache', async () => {
    const pt = createLayer('pt', without(5));
    const alone = createPlanarViewport('alone');

    await alone.setDisplaySets({ displaySetId: 'pt' });
    expect(alone.canRenderOrientation(SAGITTAL)).toBe(false);
    await mount('ct', 'pt');
    await settle();
    expect(alone.canRenderOrientation(SAGITTAL)).toBe(false);

    const other = createPlanarViewport('other');

    await other.setDisplaySets({
      displaySetId: 'pt',
      options: { orientation: SAGITTAL },
    });
    await settle();
    expect(
      cache.getVolume(cornerstone3D.utilities.getDefaultVolumeId(pt.imageIds))
    ).toBeDefined();
    expect(alone.canRenderOrientation(SAGITTAL)).toBe(false);
    alone.setOrientation(SAGITTAL);
    await settle();
    expect(alone.getCurrentMode()).toBe('stack');
  });
});

describe('When the source goes', () => {
  it.each([
    ['uneven', without(5)],
    ['even', without()],
  ])(
    'an %s layer becomes the source on the place that showed',
    async (_name, places) => {
      createLayer('pt', places);
      await mount('ct', 'pt');
      await settle();
      await viewport.setImageIdIndex(8);
      await settle();
      expect(drawnLayerPlace()).toBe(24);
      viewport.removeDisplaySet('ct');
      await settle();
      expect(drawnLayerPlace()).toBe(24);
      expect(viewport.getCurrentImageId()).toBe(
        `heldSeries:pt:${places.indexOf(24)}`
      );
    }
  );

  it('an uneven layer that the plane does not show becomes the source in its own plane', async () => {
    createLayer('pt', without(5));
    await mount('ct', 'pt');
    await settle();
    await viewport.setImageIdIndex(8);
    await settle();
    viewport.setOrientation(SAGITTAL);
    await settle(12);
    expect(drawnLayerPlace()).toBeUndefined();
    viewport.removeDisplaySet('ct');
    await settle();
    expect(viewport.getViewState().orientation).toBe('acquisition');
    expect(drawnLayerPlace()).toBe(24);
    expect(viewport.getFidelityState().issues).toBeUndefined();
    await viewport.setImageIdIndex(9);
    await settle();
    expect(drawnLayerPlace()).toBe(30);
  });
});
