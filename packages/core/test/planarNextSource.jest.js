import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import * as cornerstone3D from '../src/index';
import {
  createHeldSeries,
  createPlanarViewport,
  rounded,
  setUpHeldSeries,
  settle,
  tearDownHeldSeries,
} from './utils/heldSeries';

const { Enums, imageLoader } = cornerstone3D;
const { AXIAL } = Enums.OrientationAxis;

/**
 * What a planar viewport announces when its source goes. The first display set
 * that is left becomes the source. When the source was removed for good, its
 * image is on display now, at the same place, and NEW_IMAGE says so once. While
 * setDisplaySets replaces the scene, that display set goes too, and an event of
 * it would send every pane that follows this one to another slice.
 */

const EVEN = [0, 6, 12, 18, 24, 30, 36, 42];
const UNEVEN = [0, 6, 12, 18, 30, 36, 42];

let viewport;
let announced;

const placeNow = () => rounded(viewport.getViewReference().cameraFocalPoint)[2];

beforeEach(() => {
  setUpHeldSeries();
  createHeldSeries('ct', { slices: 16 });
  createHeldSeries('other', { slices: 8 });
  viewport = createPlanarViewport();
  announced = [];
});

afterEach(tearDownHeldSeries);

/** Shows a layer over the CT, both at 18 mm, and listens from then on. */
async function open(places, orientation) {
  const options = { orientation };

  createHeldSeries('pt', {
    slices: places.length,
    position: (slice) => places[slice],
  });
  await viewport.setDisplaySets(
    { displaySetId: 'ct', options },
    { displaySetId: 'pt', options }
  );

  if (orientation) {
    viewport.setViewState({
      slice: { kind: 'volumePoint', sliceWorldPoint: [16, 16, 18] },
    });
  } else {
    await viewport.setImageIdIndex(6);
  }
  await settle();
  expect(placeNow()).toBe(18);
  viewport.element.addEventListener(Enums.Events.NEW_IMAGE, ({ detail }) =>
    announced.push({
      cause: detail.cause,
      displaySetId: detail.displaySetId,
      sliceIndex: detail.sliceIndex,
      numberOfSlices: detail.numberOfSlices,
      imageId: detail.imageId,
      // What a listener reads from the viewport.
      place: placeNow(),
      sameIndex: detail.sliceIndex === viewport.getSliceIndex(),
    })
  );
}

describe.each([
  ['an even layer over acquired images', EVEN, undefined],
  ['an uneven layer over acquired images', UNEVEN, undefined],
  ['an even layer over a reconstruction', EVEN, AXIAL],
  ['an uneven layer over a reconstruction', UNEVEN, AXIAL],
])('With %s', (_name, places, orientation) => {
  beforeEach(() => open(places, orientation));

  it('another scene announces only its own image', async () => {
    await viewport.setDisplaySets({ displaySetId: 'other' });
    await settle();
    expect(announced).toEqual([
      expect.objectContaining({ cause: 'mount', displaySetId: 'other' }),
    ]);
  });

  it('the same scene again announces only its own image', async () => {
    await viewport.setDisplaySets(
      { displaySetId: 'ct', options: { orientation } },
      { displaySetId: 'pt', options: { orientation } }
    );
    await settle();
    expect(announced).toEqual([
      expect.objectContaining({ cause: 'mount', displaySetId: 'ct' }),
    ]);
  });

  it('a scene that is emptied announces nothing', async () => {
    await viewport.setDisplaySets();
    await settle();
    expect(viewport.getDisplaySets()).toEqual([]);
    expect(announced).toEqual([]);
  });

  it('a source that is removed for good hands over at the same place, with one event', async () => {
    viewport.removeDisplaySet('ct');
    await settle();
    expect(placeNow()).toBe(18);
    expect(announced).toEqual([
      expect.objectContaining({
        cause: 'navigation',
        displaySetId: 'pt',
        imageId: `heldSeries:pt:${places.indexOf(18)}`,
        numberOfSlices: places.length,
        place: 18,
        sameIndex: true,
      }),
    ]);

    // From then on it is a source like any other.
    announced.length = 0;
    viewport.setZoom(2);
    expect(announced).toEqual([]);
    viewport.scroll(1);
    await settle();
    expect(announced).toHaveLength(1);
  });

  it('a layer that is removed, and a viewport that is destroyed, announce nothing', async () => {
    viewport.removeDisplaySet('pt');
    await settle();
    viewport.destroy();
    expect(announced).toEqual([]);
  });
});

describe('An uneven layer over a place in its gap', () => {
  it('takes over with its nearest image, and announces that one alone', async () => {
    await open(UNEVEN);
    await viewport.setImageIdIndex(9);
    await settle();
    announced.length = 0;
    viewport.removeDisplaySet('ct');
    await settle();
    expect(announced).toEqual([
      expect.objectContaining({
        cause: 'navigation',
        displaySetId: 'pt',
        imageId: 'heldSeries:pt:4',
        place: 30,
      }),
    ]);
  });
});

describe('While the next image of the source loads', () => {
  it.each([
    ['even', EVEN, 27],
    ['uneven', UNEVEN, 27],
    ['uneven', UNEVEN, 36],
  ])(
    'an %s layer takes over at the place on display, with one event',
    async (_name, places, next) => {
      const ct = createHeldSeries('ct', { slices: 16 });

      await open(places);
      ct.hold(next / 3);
      void viewport.setImageIdIndex(next / 3);
      await settle();
      announced.length = 0;
      viewport.removeDisplaySet('ct');
      await settle();
      ct.release(next / 3);
      await settle();
      expect(announced).toEqual([
        expect.objectContaining({
          displaySetId: 'pt',
          imageId: `heldSeries:pt:${places.indexOf(18)}`,
          place: 18,
        }),
      ]);
      expect(placeNow()).toBe(18);
    }
  );
});

describe('A mask that is left alone', () => {
  it('is no picture, and announces nothing', async () => {
    const { imageIds } = createHeldSeries('mask');

    await viewport.setDisplaySets({ displaySetId: 'ct' });
    await imageLoader.loadAndCacheImage(imageIds[0]);
    await viewport.addImages([
      {
        imageId: imageIds[0],
        displaySetId: 'mask',
        reference: { kind: 'segmentation', representationUID: 'mask' },
      },
    ]);
    viewport.element.addEventListener(Enums.Events.NEW_IMAGE, (event) =>
      announced.push(event)
    );
    viewport.removeDisplaySet('ct');
    await settle();
    expect(announced).toEqual([]);
  });
});
