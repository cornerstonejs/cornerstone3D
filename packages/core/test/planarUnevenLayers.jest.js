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
