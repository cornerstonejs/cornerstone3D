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

const { displaySetRegistry, Enums, utilities } = cornerstone3D;
const { AXIAL, SAGITTAL } = Enums.OrientationAxis;

/**
 * What the references of a layer name: the image of the layer at the place
 * that shows, by its position in mm. The slice index of the view state of a
 * viewport that draws acquired images is an index of the source, and says
 * nothing of the slices of a layer.
 */

let viewport;
let layers;

/** Registers a layer with images at these places, in mm. */
function createLayer(name, places, options = {}) {
  const { imageIds } = createHeldSeries(name, {
    slices: places.length,
    position: (slice) => places[slice],
    ...options,
  });

  layers.set(name, {
    places,
    volumeId: utilities.getDefaultVolumeId(imageIds),
  });
}

/** The place of the image that a reference names, or undefined. */
function placeOf(name, imageId) {
  const slice = imageId?.split(`${name}:`)[1];

  return slice === undefined ? undefined : layers.get(name).places[slice];
}

/** The place of the image, and of the plane, of the references of a layer. */
function referenceOf(name) {
  const { volumeId } = layers.get(name);
  const reference = viewport.getViewReference({ volumeId });
  const image = placeOf(name, reference.referencedImageId);

  expect(reference.displaySetId).toBe(name);
  expect(placeOf(name, viewport.getCurrentImageId({ volumeId }))).toBe(image);

  return { image, plane: rounded(reference.cameraFocalPoint)[2] };
}

async function goTo(place) {
  if (viewport.getCurrentMode() === 'stack') {
    await viewport.setImageIdIndex(place / 3);
  } else {
    viewport.setViewState({
      slice: { kind: 'volumePoint', sliceWorldPoint: [16, 16, place] },
    });
  }
  await settle();
}

beforeEach(() => {
  layers = new Map();
  setUpHeldSeries();
  createHeldSeries('ct', { slices: 12 });
  viewport = createPlanarViewport();
});

afterEach(tearDownHeldSeries);

describe.each([
  ['acquired images', undefined],
  ['a reconstruction', AXIAL],
])('Over %s, the reference of a layer', (_name, orientation) => {
  const mount = async (name) => {
    await viewport.setDisplaySets(
      { displaySetId: 'ct', options: { orientation } },
      { displaySetId: name, options: { orientation } }
    );
    await settle();
  };

  it.each([
    ['the same slices as the source', [0, 3, 6, 9, 12, 15, 18, 21, 24, 27, 30]],
    ['fewer slices at larger steps', [6, 12, 18]],
    ['a missing slice', [0, 3, 6, 12, 15, 18, 21, 24]],
  ])('with %s names its image at that place', async (_layer, places) => {
    createLayer('pt', places);
    await mount('pt');

    for (const place of [6, 18, 12]) {
      await goTo(place);
      expect(referenceOf('pt')).toEqual({ image: place, plane: place });
    }
  });

  it.each([
    ['before its first slice', [6, 12, 18], 0],
    ['after its last slice', [6, 12, 18], 30],
    ['in a gap of its slices', [0, 3, 6, 12, 15, 18, 21, 24], 9],
  ])('names no image %s, but the place', async (_where, places, place) => {
    createLayer('pt', places);
    await mount('pt');
    await goTo(place);
    expect(referenceOf('pt')).toEqual({ image: undefined, plane: place });
  });

  it('goes to the same place in this and in another viewport', async () => {
    createLayer('pt', [6, 12, 18]);
    await mount('pt');
    await goTo(18);

    const { volumeId } = layers.get('pt');
    const reference = viewport.getViewReference({ volumeId });
    const other = createPlanarViewport('other');

    await other.setDisplaySets({ displaySetId: 'pt' });
    other.setViewReference(reference);
    await settle();
    expect(placeOf('pt', other.getCurrentImageId())).toBe(18);

    await goTo(6);
    viewport.setViewReference(reference);
    await settle();
    expect(rounded(viewport.getViewReference().cameraFocalPoint)[2]).toBe(18);
  });

  it('shows only at its place', async () => {
    createLayer('pt', [6, 12, 18]);
    await mount('pt');

    const { volumeId } = layers.get('pt');

    await goTo(18);

    const reference = viewport.getViewReference({ volumeId });

    for (const place of [0, 3, 6, 12, 18, 24]) {
      await goTo(place);
      expect([place, viewport.isReferenceViewable(reference)]).toEqual([
        place,
        place === 18,
      ]);
    }
  });

  it('of a time point names the image of that time point', async () => {
    const places = [6, 12, 18, 6, 12, 18];

    createLayer('pt', places, {
      instance: (slice) => ({
        TemporalPositionIdentifier: slice < 3 ? 1 : 2,
      }),
    });

    const volumeId = 'cornerstoneStreamingDynamicImageVolume:pt';
    const { imageIds } = displaySetRegistry.get('pt');

    displaySetRegistry.add('pt', { imageIds, volumeId });
    await mount('pt');
    viewport.setViewState({ dimensionGroupNumber: 2 });
    await goTo(18);
    expect(viewport.getCurrentImageId({ volumeId })).toBe(imageIds[5]);
    expect(viewport.getViewReference({ volumeId })).toMatchObject({
      referencedImageId: imageIds[5],
      dimensionGroupNumber: 2,
    });
  });
});

describe('The slice index of a layer', () => {
  const SLICES = 8;
  const places = Array.from({ length: SLICES }, (_, slice) => 3 * slice);
  /** An axial view looks against the order of the images. */
  const alongTheView = (image) => SLICES - 1 - image;
  const indexOf = (name) => {
    const { volumeId } = layers.get(name);
    const { sliceIndex, referencedImageId } = viewport.getViewReference({
      volumeId,
    });

    return { sliceIndex, place: placeOf(name, referencedImageId) };
  };

  it.each([
    ['acquired images', undefined],
    ['a reconstruction', AXIAL],
  ])(
    'counts along the view over %s, also when the view is flipped',
    async (_name, orientation) => {
      createHeldSeries('ct', { slices: SLICES });
      createLayer('pt', places);
      await viewport.setDisplaySets(
        { displaySetId: 'ct', options: { orientation } },
        { displaySetId: 'pt', options: { orientation } }
      );
      await goTo(9);

      const expected = { sliceIndex: alongTheView(3), place: 9 };

      expect(indexOf('pt')).toEqual(expected);
      viewport.setViewState({ flipHorizontal: true, rotation: 90 });
      expect(indexOf('pt')).toEqual(expected);
    }
  );

  it('is of the image that the source shows, not of a point that a stack does not go to', async () => {
    createLayer('pt', places);
    await viewport.setDisplaySets(
      { displaySetId: 'ct' },
      { displaySetId: 'pt' }
    );
    await goTo(6);
    viewport.setViewState({
      slice: { kind: 'volumePoint', sliceWorldPoint: [16, 16, 15] },
    });
    await settle();
    expect(viewport.getCurrentImageId()).toBe('heldSeries:ct:2');
    expect(indexOf('pt')).toEqual({ sliceIndex: alongTheView(2), place: 6 });
  });
});

describe('Over acquired images, the reference of a layer that was acquired in another plane', () => {
  it('names the plane that shows, and no image', async () => {
    createLayer('mr', [0, 3, 6, 9, 12], {
      orientation: [0, 1, 0, 0, 0, -1],
      origin: (slice) => [3 * slice, 0, 31],
    });
    await viewport.setDisplaySets(
      { displaySetId: 'ct' },
      { displaySetId: 'mr' }
    );
    await goTo(12);

    const { volumeId } = layers.get('mr');
    const reference = viewport.getViewReference({ volumeId });

    expect(reference.referencedImageId).toBeUndefined();
    expect(rounded(reference.viewPlaneNormal).map(Math.abs)).toEqual([0, 0, 1]);
    expect(rounded(reference.cameraFocalPoint)[2]).toBe(12);
  });
});

describe('An uneven layer in a plane that its images do not show', () => {
  it('names no image, and the plane that shows', async () => {
    createLayer('pt', [0, 3, 6, 12, 15, 18]);
    await viewport.setDisplaySets(
      { displaySetId: 'ct' },
      { displaySetId: 'pt' }
    );
    viewport.setOrientation(SAGITTAL);
    await settle(12);

    const { volumeId } = layers.get('pt');
    const reference = viewport.getViewReference({ volumeId });

    expect(viewport.getCurrentImageId({ volumeId })).toBeUndefined();
    expect(reference.referencedImageId).toBeUndefined();
    expect(rounded(reference.viewPlaneNormal).map(Math.abs)).toEqual([1, 0, 0]);
  });
});
