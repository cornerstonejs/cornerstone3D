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

const { Enums } = cornerstone3D;
const { AXIAL } = Enums.OrientationAxis;

/**
 * What a planar viewport announces when its source goes. While setDisplaySets
 * replaces the scene, the display set that is left goes too, and an event of it
 * would send every pane that follows this one to another slice.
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

  it('a layer that is removed, and a viewport that is destroyed, announce nothing', async () => {
    viewport.removeDisplaySet('pt');
    await settle();
    viewport.destroy();
    expect(announced).toEqual([]);
  });
});
