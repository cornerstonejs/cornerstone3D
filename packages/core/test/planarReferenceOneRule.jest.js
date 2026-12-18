import * as cornerstone3D from '../src/index';
import {
  fakeImageLoader,
  fakeMetaDataProvider,
} from '../../../utils/test/testUtilsImageLoader';
import { describe, it, expect, afterEach } from '@jest/globals';
import { displaySetRegistry } from '@cornerstonejs/metadata';
import { createPlanarViewportOnStandInEngine } from './utils/planarViewportOnStandInEngine';
import { createLocalVolume } from './utils/cpuPlanarViewport';

const {
  setRenderBackend,
  imageLoader,
  metaData,
  init,
  cache,
  utilities,
  volumeLoader,
  Enums,
} = cornerstone3D;

/**
 * A planar viewport draws the images of a display set as they are, or cuts
 * its slices from their volume, and moves to the volume by itself when it
 * turns. These tests mount one display set both ways on the same image and
 * ask the same references and lookups of each: one rule answers, by what
 * the viewport has mounted and by the plane, the slice and the dimension
 * group on display.
 */

const FRAME = 'one-rule-frame';
const DISPLAY_SET_ID = 'one-rule';
const ON_DISPLAY = 2;

function setSize(element, width, height) {
  Object.defineProperty(element, 'offsetWidth', { value: width });
  Object.defineProperty(element, 'offsetHeight', { value: height });
  Object.defineProperty(element, 'clientWidth', { value: width });
  Object.defineProperty(element, 'clientHeight', { value: height });
  Object.defineProperty(element, 'getBoundingClientRect', {
    value: () => ({ width, height }),
  });
}

/** Six 16 by 16 axial images, one per millimetre, in `FRAME`. */
function createImageIds(name = DISPLAY_SET_ID) {
  return [0, 1, 2, 3, 4, 5].map(
    (sliceIndex) =>
      `fakeImageLoader:${encodeURIComponent(
        JSON.stringify({
          loader: 'fakeImageLoader',
          name,
          rows: 16,
          columns: 16,
          barStart: 2,
          barWidth: 4,
          xSpacing: 1,
          ySpacing: 1,
          sliceIndex,
        })
      )}`
  );
}

function frameProvider(type, imageId) {
  if (type !== 'imagePlaneModule') {
    return;
  }

  const plane = fakeMetaDataProvider(type, imageId);

  return plane && { ...plane, frameOfReferenceUID: FRAME };
}

/** The options asked, in the order of the letters of `TABLE`. */
const OPTIONS = [
  {},
  { withNavigation: true },
  { withOrientation: true },
  { withNavigation: true, withOrientation: true },
  { asVolume: true },
  { asNearbyProjection: true },
  { asOverlay: true },
];

/**
 * The answer for each reference with the image of index 2 (z = 2 mm) on
 * display, one letter per option of `OPTIONS`: plain, `withNavigation`,
 * `withOrientation`, both, `asVolume`, `asNearbyProjection`, `asOverlay`.
 * `T` is viewable. Before, the images and the volume answered differently
 * for the references marked so.
 */
const TABLE = {
  // Before: not viewable with any option where the volume was drawn.
  'image id only, on display': 'TTTTTTT',
  // Before: not viewable with navigation where the volume was drawn.
  'another image of the display set, by its id only': '.T.T...',
  // Before: not viewable with any option where the volume was drawn.
  'image URI only, on display': 'TTTTTTT',
  'image id and frame of reference, on display': 'TTTTTTT',
  'image of another series': '......T',
  // Before: not viewable without asVolume or asNearbyProjection where the
  // images were drawn, and viewable on every slice where the volume was.
  'frame of reference, plane and point, on display': 'TTTTTTT',
  // withOrientation alone turns the view about its focal point and moves it
  // through no slice.
  'frame of reference, plane and point, on another slice': '.T.TT..',
  'frame of reference, other plane and point': '..TTT..',
  'frame of reference and point, on display': 'TTTTTTT',
  'point only, on display': 'TTTTTTT',
  'frame of reference only': 'TTTTTTT',
  'another frame of reference': '.......',
  'display set only': 'TTTTTTT',
  'another display set and its slice index': '.......',
  // Before: not viewable where the images were drawn.
  'volume of the display set only': 'TTTTTTT',
  'volume of the display set, with plane, point and slice index': 'TTTTTTT',
  'plane restriction, on display': 'TTTTTTT',
  // Before: withOrientation alone did not move the images, and went to the
  // slice where the volume was drawn.
  'plane restriction, on another slice': '.T.TT..',
  'range over the slice on display': 'TTTTTTT',
  'reference that the images give': 'TTTTTTT',
  'reference that the volume gives': 'TTTTTTT',
};

function references({
  imageIds,
  otherImageIds,
  volumeId,
  volumeSliceIndex,
  imagesReference,
  volumeReference,
}) {
  const z = ON_DISPLAY;
  const point = (depth) => [7.5, 7.5, depth];
  const restriction = (depth) => ({
    FrameOfReferenceUID: FRAME,
    point: point(depth),
    inPlaneVector1: [1, 0, 0],
    inPlaneVector2: [0, 1, 0],
  });

  return {
    'image id only, on display': { referencedImageId: imageIds[z] },
    'another image of the display set, by its id only': {
      referencedImageId: imageIds[z + 1],
    },
    'image URI only, on display': {
      referencedImageURI: utilities.imageIdToURI(imageIds[z]),
    },
    'image id and frame of reference, on display': {
      FrameOfReferenceUID: FRAME,
      referencedImageId: imageIds[z],
    },
    'image of another series': {
      FrameOfReferenceUID: FRAME,
      referencedImageId: otherImageIds[z],
    },
    'frame of reference, plane and point, on display': {
      FrameOfReferenceUID: FRAME,
      viewPlaneNormal: [0, 0, 1],
      cameraFocalPoint: point(z),
    },
    'frame of reference, plane and point, on another slice': {
      FrameOfReferenceUID: FRAME,
      viewPlaneNormal: [0, 0, 1],
      cameraFocalPoint: point(z + 2),
    },
    'frame of reference, other plane and point': {
      FrameOfReferenceUID: FRAME,
      viewPlaneNormal: [1, 0, 0],
      cameraFocalPoint: point(z),
    },
    'frame of reference and point, on display': {
      FrameOfReferenceUID: FRAME,
      cameraFocalPoint: point(z),
    },
    'point only, on display': { cameraFocalPoint: point(z) },
    'frame of reference only': { FrameOfReferenceUID: FRAME },
    'another frame of reference': {
      FrameOfReferenceUID: 'another-frame',
      viewPlaneNormal: [0, 0, 1],
      cameraFocalPoint: point(z),
    },
    'display set only': { displaySetId: DISPLAY_SET_ID },
    'another display set and its slice index': {
      displaySetId: 'other',
      sliceIndex: z,
    },
    'volume of the display set only': { volumeId },
    'volume of the display set, with plane, point and slice index': {
      FrameOfReferenceUID: FRAME,
      volumeId,
      viewPlaneNormal: [0, 0, 1],
      cameraFocalPoint: point(z),
      sliceIndex: volumeSliceIndex,
    },
    'plane restriction, on display': {
      FrameOfReferenceUID: FRAME,
      planeRestriction: restriction(z),
    },
    'plane restriction, on another slice': {
      FrameOfReferenceUID: FRAME,
      planeRestriction: restriction(z + 2),
    },
    'range over the slice on display': {
      FrameOfReferenceUID: FRAME,
      referencedImageId: imageIds[z - 1],
      viewPlaneNormal: [0, 0, 1],
      sliceIndex: z - 1,
      multiSliceReference: {
        referencedImageId: imageIds[z + 1],
        sliceIndex: z + 1,
      },
    },
    'reference that the images give': imagesReference,
    'reference that the volume gives': volumeReference,
  };
}

/** The letters of the answers of a viewport for a reference. */
function answers(viewport, reference) {
  return OPTIONS.map((options) =>
    viewport.isReferenceViewable(reference, options) ? 'T' : '.'
  ).join('');
}

describe('One rule for the references and the volume of a planar viewport, however it draws', () => {
  const renderingEngines = [];

  afterEach(() => {
    renderingEngines
      .splice(0)
      .forEach((renderingEngine) => renderingEngine.destroy());
    setRenderBackend('auto');
    cache.purgeCache();
    displaySetRegistry.clear();
    metaData.removeAllProviders();
  });

  function setUp() {
    window.devicePixelRatio = 1;
    init({});
    setRenderBackend('cpu');
    imageLoader.registerImageLoader('fakeImageLoader', fakeImageLoader);
    metaData.addProvider(fakeMetaDataProvider, 10000);
    metaData.addProvider(frameProvider, 20000);

    const imageIds = createImageIds();

    displaySetRegistry.add(DISPLAY_SET_ID, { imageIds });

    return imageIds;
  }

  function createViewport(viewportId) {
    const element = document.createElement('div');

    document.body.appendChild(element);
    setSize(element, 64, 64);

    const { renderingEngine, viewport } = createPlanarViewportOnStandInEngine(
      element,
      viewportId
    );

    renderingEngines.push(renderingEngine);

    return viewport;
  }

  /**
   * A viewport that draws the images as they are, and one that cuts the
   * same image from their volume.
   */
  async function mountBothWays() {
    const imageIds = setUp();
    const images = createViewport('images');
    const volume = createViewport('volume');

    await images.setDisplaySets({
      displaySetId: DISPLAY_SET_ID,
      options: { initialImageIdIndex: ON_DISPLAY },
    });
    await volume.setDisplaySets({
      displaySetId: DISPLAY_SET_ID,
      options: {
        orientation: Enums.OrientationAxis.AXIAL,
        initialImageIdIndex: ON_DISPLAY,
      },
    });

    return { imageIds, images, volume, volumeId: volume.getVolumeId() };
  }

  it('draws the same image from the images and from their volume', async () => {
    const { imageIds, images, volume } = await mountBothWays();

    expect(images.getCurrentMode()).toBe('stack');
    expect(volume.getCurrentMode()).toBe('volume');
    expect(images.getCurrentImageId()).toBe(imageIds[ON_DISPLAY]);
    expect(volume.getCurrentImageId()).toBe(imageIds[ON_DISPLAY]);
  });

  it.each(Object.entries(TABLE))(
    'answers the same where it draws the images and where it cuts them from their volume: %s (%s)',
    async (name, expected) => {
      const { imageIds, images, volume, volumeId } = await mountBothWays();
      const reference = references({
        imageIds,
        otherImageIds: createImageIds('other'),
        volumeId,
        volumeSliceIndex: volume.getCurrentImageIdIndex(),
        imagesReference: images.getViewReference(),
        volumeReference: volume.getViewReference(),
      })[name];

      expect(answers(images, reference)).toBe(expected);
      expect(answers(volume, reference)).toBe(expected);
    }
  );

  it('answers as before after the images of a viewport move to their volume in place, on the same image', async () => {
    const { imageIds, images, volumeId } = await mountBothWays();
    const all = references({
      imageIds,
      otherImageIds: createImageIds('other'),
      volumeId,
      volumeSliceIndex: 0,
      imagesReference: images.getViewReference(),
      volumeReference: images.getViewReference(),
    });
    const names = Object.keys(TABLE).filter(
      (name) =>
        name !== 'volume of the display set, with plane, point and slice index'
    );
    const before = names.map((name) => answers(images, all[name]));

    await images.ensureVolume();

    expect(images.getCurrentMode()).toBe('volume');
    expect(images.getCurrentImageId()).toBe(imageIds[ON_DISPLAY]);
    expect(names.map((name) => answers(images, all[name]))).toEqual(before);
  });

  it('counts a bare slice index in the slices of the viewport, as its own getCurrentImageIdIndex gives them', async () => {
    const { images, volume } = await mountBothWays();

    for (const viewport of [images, volume]) {
      const sliceIndex = viewport.getCurrentImageIdIndex();

      expect(viewport.isReferenceViewable({ sliceIndex })).toBe(true);
      expect(
        viewport.isReferenceViewable({
          displaySetId: DISPLAY_SET_ID,
          sliceIndex,
        })
      ).toBe(true);
      expect(
        viewport.isReferenceViewable({ sliceIndex: (sliceIndex + 1) % 6 })
      ).toBe(false);
      expect(
        viewport.isReferenceViewable(
          { sliceIndex: (sliceIndex + 1) % 6 },
          { withNavigation: true }
        )
      ).toBe(true);
    }
  });

  it('places the reference that it gives for another slice on that slice, so its plane and its frame of reference agree with the image it names', async () => {
    const { images, volume } = await mountBothWays();

    for (const viewport of [images, volume]) {
      const sliceIndex = (viewport.getCurrentImageIdIndex() + 2) % 6;
      const reference = viewport.getViewReference({ sliceIndex });
      const imageZ = Number(
        JSON.parse(
          decodeURIComponent(
            reference.referencedImageId.replace('fakeImageLoader:', '')
          )
        ).sliceIndex
      );
      const plane = {
        FrameOfReferenceUID: reference.FrameOfReferenceUID,
        displaySetId: reference.displaySetId,
        planeRestriction: reference.planeRestriction,
        sliceIndex,
      };

      expect(reference.cameraFocalPoint[2]).toBeCloseTo(imageZ);
      expect(reference.planeRestriction.point[2]).toBeCloseTo(imageZ);
      expect(viewport.isReferenceViewable(plane)).toBe(false);
      expect(
        viewport.isReferenceViewable(plane, { withNavigation: true })
      ).toBe(true);
      expect(
        viewport.isReferenceViewable({
          FrameOfReferenceUID: reference.FrameOfReferenceUID,
        })
      ).toBe(true);
    }
  });

  it('finds the viewport that draws the images once the cache holds their volume, and makes no volume to answer', async () => {
    const imageIds = setUp();
    const images = createViewport('images');
    const volumeId = utilities.getDefaultVolumeId(imageIds);

    await images.setDisplaySets({ displaySetId: DISPLAY_SET_ID });

    expect(images.hasVolumeId(volumeId)).toBe(false);
    expect(images.hasVolumeURI(volumeId.split(':')[1])).toBe(false);
    expect(images.getVolumeId()).toBeUndefined();
    expect(images.getVolumeId({ volumeId })).toBeUndefined();
    expect(images.getVolumeIds()).toEqual([]);
    expect(utilities.getViewportsWithVolumeId(volumeId)).toEqual([]);
    expect(images.isReferenceViewable({ volumeId })).toBe(false);
    expect(cache.getVolume(volumeId)).toBeUndefined();

    const volume = createViewport('volume');

    await volume.setDisplaySets({
      displaySetId: DISPLAY_SET_ID,
      options: { orientation: Enums.OrientationAxis.SAGITTAL },
    });

    expect(volume.getVolumeId()).toBe(volumeId);
    expect(images.getCurrentMode()).toBe('stack');
    expect(images.hasVolumeId(volumeId)).toBe(true);
    expect(images.hasVolumeURI(volumeId.split(':')[1])).toBe(true);
    expect(images.isReferenceViewable({ volumeId })).toBe(true);
    expect(
      utilities
        .getViewportsWithVolumeId(volumeId)
        .map(({ id }) => id)
        .sort()
    ).toEqual(['images', 'volume']);
    // It names the volume as hasVolumeId does, and still draws the images.
    expect(images.getVolumeId()).toBe(volumeId);
    expect(images.getVolumeId({ volumeId })).toBe(volumeId);
    expect(images.getVolumeIds()).toEqual([volumeId]);
    expect(images.getCurrentMode()).toBe('stack');
    expect(volume.getVolumeIds()).toEqual([volumeId]);
  });

  it('names the same volume through a turn to another plane and back, and makes no volume to answer', async () => {
    const { images, volumeId } = await mountBothWays();
    const volumesBefore = cache.getVolumes().length;

    expect(images.getCurrentMode()).toBe('stack');
    expect(images.getVolumeId()).toBe(volumeId);
    expect(images.getVolumeIds()).toEqual([volumeId]);
    expect(cache.getVolumes()).toHaveLength(volumesBefore);

    images.setViewState({ orientation: Enums.OrientationAxis.SAGITTAL });
    expect(images.getVolumeId()).toBe(volumeId);

    for (let i = 0; i < 50 && images.getCurrentMode() !== 'volume'; i++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }

    expect(images.getCurrentMode()).toBe('volume');
    expect(images.getVolumeId()).toBe(volumeId);

    images.setViewState({ orientation: Enums.OrientationAxis.ACQUISITION });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(images.getVolumeId()).toBe(volumeId);
    expect(images.getVolumeIds()).toEqual([volumeId]);
    expect(images.hasVolumeId(volumeId)).toBe(true);
    expect(cache.getVolumes()).toHaveLength(volumesBefore);
  });

  it('takes the volume id that the registration names, and no volume of the same images under another id', async () => {
    const imageIds = setUp();
    const registered = volumeLoader.createAndCacheVolumeFromImagesSync(
      'registered-volume',
      imageIds
    );
    const sameImages = volumeLoader.createAndCacheVolumeFromImagesSync(
      'same-images-volume',
      imageIds
    );

    displaySetRegistry.add('registered', {
      imageIds,
      volumeId: registered.volumeId,
    });

    const images = createViewport('images');

    await images.setDisplaySets({ displaySetId: 'registered' });

    expect(images.getCurrentMode()).toBe('stack');
    expect(images.hasVolumeId(registered.volumeId)).toBe(true);
    expect(images.hasVolumeId(sameImages.volumeId)).toBe(false);
    expect(images.getVolumeId()).toBe(registered.volumeId);
    expect(images.getVolumeIds()).toEqual([registered.volumeId]);
    expect(
      images.getVolumeId({ volumeId: sameImages.volumeId })
    ).toBeUndefined();
    expect(utilities.getViewportsWithVolumeId(sameImages.volumeId)).toEqual([]);
    expect(images.isReferenceViewable({ volumeId: sameImages.volumeId })).toBe(
      false
    );
  });

  it('finds a display set drawn from its images by the volume of its mount, which getVolumeIds names, once the cache holds it', async () => {
    const imageIds = setUp();
    const mounted = volumeLoader.createAndCacheVolumeFromImagesSync(
      'mounted-volume',
      imageIds
    );
    const images = createViewport('images');

    await images.setDisplaySets({
      displaySetId: DISPLAY_SET_ID,
      options: { volumeId: mounted.volumeId, initialImageIdIndex: ON_DISPLAY },
    });

    expect(images.getCurrentMode()).toBe('stack');
    expect(images.getVolumeIds()).toEqual([mounted.volumeId]);
    expect(images.getDisplaySetIdForVolumeId(mounted.volumeId)).toBe(
      DISPLAY_SET_ID
    );
    // The image data and the window of that display set, by that volume id.
    expect(images.getImageData(mounted.volumeId)?.origin).toEqual(
      images.getImageData()?.origin
    );
    expect(images.getVOILUTState(mounted.volumeId)).toEqual(
      images.getVOILUTState()
    );
    // Still by the id that its images have as a volume, cached or not.
    expect(
      images.getDisplaySetIdForVolumeId(utilities.getDefaultVolumeId(imageIds))
    ).toBe(DISPLAY_SET_ID);
    expect(images.getDisplaySetIdForVolumeId('other-volume')).toBeUndefined();
  });

  it('does not find a display set drawn from its images by a volume of its mount that the cache does not hold', async () => {
    setUp();
    const images = createViewport('images');

    await images.setDisplaySets({
      displaySetId: DISPLAY_SET_ID,
      options: { volumeId: 'not-cached-volume' },
    });

    expect(images.getCurrentMode()).toBe('stack');
    expect(images.getVolumeIds()).toEqual([]);
    expect(
      images.getDisplaySetIdForVolumeId('not-cached-volume')
    ).toBeUndefined();
    expect(images.getImageData('not-cached-volume')).toBeUndefined();
  });

  it('keeps an unrelated series of the same frame of reference out of the lookups, and takes its references by plane and point only', async () => {
    const imageIds = setUp();
    const other = createLocalVolume('other-series', {
      dimensions: [16, 16, 6],
      frameOfReferenceUID: FRAME,
    });
    const images = createViewport('images');

    await images.setDisplaySets({
      displaySetId: DISPLAY_SET_ID,
      options: { initialImageIdIndex: ON_DISPLAY },
    });

    expect(images.getFrameOfReferenceUID()).toBe(FRAME);
    expect(images.hasVolumeId(other.volumeId)).toBe(false);
    expect(utilities.getViewportsWithVolumeId(other.volumeId)).toEqual([]);
    expect(
      images.isReferenceViewable(
        { volumeId: other.volumeId },
        { withNavigation: true }
      )
    ).toBe(false);
    expect(
      images.isReferenceViewable(
        {
          FrameOfReferenceUID: FRAME,
          volumeId: other.volumeId,
          referencedImageId: other.imageIds[ON_DISPLAY],
        },
        { withNavigation: true }
      )
    ).toBe(false);
    expect(
      images.isReferenceViewable({
        FrameOfReferenceUID: FRAME,
        volumeId: other.volumeId,
        viewPlaneNormal: [0, 0, 1],
        cameraFocalPoint: [7.5, 7.5, ON_DISPLAY],
      })
    ).toBe(true);
    expect(images.getCurrentImageId()).toBe(imageIds[ON_DISPLAY]);
  });

  it('finds a fusion by the volume of its overlay, which draws from its own volume beside images drawn as they are', async () => {
    setUp();
    const pt = createLocalVolume('pt-volume', {
      dimensions: [8, 8, 6],
      spacing: [2, 2, 1],
      frameOfReferenceUID: FRAME,
    });
    const fusion = createViewport('fusion');
    const ctOnly = createViewport('ct');

    await fusion.setDisplaySets(
      {
        displaySetId: DISPLAY_SET_ID,
        options: { initialImageIdIndex: ON_DISPLAY },
      },
      { displaySetId: pt.volumeId, options: { role: 'overlay' } }
    );
    await ctOnly.setDisplaySets({
      displaySetId: DISPLAY_SET_ID,
      options: { initialImageIdIndex: ON_DISPLAY },
    });

    expect(fusion.getCurrentMode()).toBe('stack');
    expect(fusion.getCurrentMode(pt.volumeId)).toBe('volume');
    expect(fusion.hasVolumeId(pt.volumeId)).toBe(true);
    expect(ctOnly.hasVolumeId(pt.volumeId)).toBe(false);
    // The CT has no volume in the cache, so only the PT is named.
    expect(fusion.getVolumeId()).toBeUndefined();
    expect(fusion.getVolumeId({ volumeId: pt.volumeId })).toBe(pt.volumeId);
    expect(fusion.getVolumeIds()).toEqual([pt.volumeId]);
    expect(ctOnly.getVolumeIds()).toEqual([]);
    expect(
      utilities.getViewportsWithVolumeId(pt.volumeId).map(({ id }) => id)
    ).toEqual(['fusion']);

    for (const reference of [
      { volumeId: pt.volumeId },
      { displaySetId: pt.volumeId },
    ]) {
      expect(fusion.isReferenceViewable(reference)).toBe(true);
      expect(
        ctOnly.isReferenceViewable(reference, { withNavigation: true })
      ).toBe(false);
    }
  });
});
