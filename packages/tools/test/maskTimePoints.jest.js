import * as cornerstone3D from '@cornerstonejs/core';
import {
  createHeldSeries,
  createPlanarViewport,
  setUpHeldSeries,
  settle,
  SIZE,
  tearDownHeldSeries,
} from '../../core/test/utils/heldSeries';
import { segmentation } from '../src';
import { scopeContext } from '../src/display/scope';
import { resolveLabelmapGrid } from '../src/stateManagement/segmentation/labelmapModel/labelmapGrid';
import { getLabelmaps } from '../src/stateManagement/segmentation/labelmapModel/labelmapLayerStore';
import { StackLabelmapImageReferences } from '../src/stateManagement/segmentation/labelmapModel/stackLabelmapImageReferences';
import { getShownLabelmap } from '../src/stateManagement/segmentation/labelmapModel/shownLabelmap';
import { getLabelmapToCut } from '../src/tools/displayTools/Labelmap/labelmapToCut';
import { createPlanarSliceImageData } from '../src/tools/displayTools/Labelmap/volumeLabelmapResampledSliceData';
import { getSliceRenderingCamera } from '../src/tools/displayTools/Labelmap/volumeLabelmapSliceData';

const { cache, displaySetRegistry, Enums, imageLoader, metaData, utilities } =
  cornerstone3D;
const { ACQUISITION, AXIAL } = Enums.OrientationAxis;
const SCHEME = 'cornerstoneStreamingDynamicImageVolume';
const PHASES = [1, 2, 3];

/**
 * A mask belongs to the time point of the images that it was made on. The mask
 * image of the slice at `z` mm of time point `t` holds the label 10 * t + z / 3,
 * so a label says on which image it was made. Each pane draws a 4D PET, alone or
 * over a CT, and what is read is what the pane cuts of the mask.
 */
const PLACES = {
  even: [0, 3, 6, 9, 12],
  'a missing slice': [0, 3, 9, 12],
};

let viewport;

beforeEach(() => {
  setUpHeldSeries();
  // The plane of a mask image. The end of a test removes every provider.
  metaData.addProvider(utilities.genericMetadataProvider.get);
  createHeldSeries('ct', { slices: 5 });
  viewport = createPlanarViewport();
});

afterEach(() => {
  segmentation.removeAllSegmentations();
  tearDownHeldSeries();
});

async function open(timePoints, { over, orientation, asList, covered }) {
  const images = timePoints.flatMap((places, index) =>
    places.map((place) => ({ place, time: index + 1 }))
  );
  const { imageIds } = createHeldSeries('pt', {
    slices: images.length,
    position: (slice) => images[slice].place,
    instance: (slice) => ({ TemporalPositionIdentifier: images[slice].time }),
  });
  const options = { orientation };

  if (!asList) {
    displaySetRegistry.add('pt', { imageIds, volumeId: `${SCHEME}:pt` });
  }

  await viewport.setDisplaySets(
    ...[...(over ? ['ct'] : []), 'pt'].map((displaySetId) => ({
      displaySetId,
      options,
    }))
  );
  await Promise.all(imageIds.map((id) => imageLoader.loadAndCacheImage(id)));

  const sources = imageIds.filter((_, k) => covered.includes(images[k].time));
  const masks = imageLoader.createAndCacheDerivedLabelmapImages(sources);

  masks.forEach((mask, k) => {
    const { place, time } = images[imageIds.indexOf(sources[k])];

    for (let index = 0; index < SIZE * SIZE; index++) {
      mask.voxelManager.setAtIndex(index, 10 * time + place / 3);
    }
  });
  segmentation.addSegmentations([
    {
      segmentationId: 'mask',
      representation: {
        type: 'Labelmap',
        data: {
          imageIds: masks.map(({ imageId }) => imageId),
          referencedImageIds: sources,
        },
      },
    },
  ]);
  await settle();

  return { imageIds, images };
}

const layerOf = () =>
  getLabelmaps(segmentation.state.getSegmentation('mask'))[0];

async function goTo(time, place) {
  const slice = { kind: 'volumePoint', sliceWorldPoint: [16, 16, place] };

  if (viewport.getCurrentMode() === 'volume') {
    viewport.setViewState({ dimensionGroupNumber: time, slice });
  } else {
    viewport.setViewState({ dimensionGroupNumber: time });
    await viewport.setImageIdIndex(place / 3);
  }
  await settle(3);
}

/** The label that the pane cuts of the mask at the middle of its picture. */
function label() {
  const camera = getSliceRenderingCamera(viewport);
  const { volume } =
    getLabelmapToCut(
      segmentation.state.getSegmentation('mask'),
      layerOf(),
      viewport,
      camera
    ) ?? {};
  const slice = volume && createPlanarSliceImageData(volume, viewport, camera);

  return slice
    ? slice.imageData.getPointData().getScalars().getData()[
        (SIZE * SIZE) / 2 + SIZE / 2
      ]
    : 0;
}

describe.each(Object.entries(PLACES))('A 4D series with %s', (name, places) => {
  describe.each([
    ['alone', { over: false, orientation: ACQUISITION }],
    ['alone, as a reconstruction', { over: false, orientation: AXIAL }],
    ['over acquired images', { over: true, orientation: ACQUISITION }],
    ['over a reconstruction', { over: true, orientation: AXIAL }],
  ])('%s', (_name, pane) => {
    it.each([
      ['all time points', [1, 2, 3]],
      ['time points 2 and 3', [2, 3]],
    ])(
      'shows of a mask of %s the one of the time point on display',
      async (_covered, covered) => {
        await open([places, places, places], { ...pane, covered });

        for (const time of [1, 3, 2, 1]) {
          for (const place of [3, 9]) {
            await goTo(time, place);
            expect([time, place, label()]).toEqual([
              time,
              place,
              covered.includes(time) ? 10 * time + place / 3 : 0,
            ]);
          }
        }

        if (pane.over && name !== 'even') {
          await goTo(3, 6);
          expect(label()).toBe(0);
        }
      }
    );

    it('shows a mask with one image for each place at every time point', async () => {
      await open([places, places, places], { ...pane, covered: [2] });

      for (const time of PHASES) {
        await goTo(time, 9);
        expect(label()).toBe(23);
      }
    });
  });

  it('asks the display rules for the time point that a layer shows', async () => {
    await open([places, places, places], {
      over: true,
      orientation: ACQUISITION,
      covered: [2, 3],
    });

    for (const time of [2, 1, 3]) {
      await goTo(time, 3);
      expect(
        scopeContext(viewport).sources.map((source) => [
          source.displaySetId,
          source.dimensionGroupNumber,
        ])
      ).toEqual([
        ['ct', undefined],
        ['pt', time],
      ]);
    }
  });
});

describe('A series whose time points are not told apart, as one has fewer slices', () => {
  const TIME_POINTS = [PLACES.even, PLACES['a missing slice'], PLACES.even];

  it('shows as a layer only the mask of the image on display', async () => {
    await open(TIME_POINTS, {
      over: true,
      orientation: ACQUISITION,
      covered: PHASES,
    });
    // Core shows the first image of a place.
    for (const time of PHASES) {
      await goTo(time, 9);
      expect(label()).toBe(13);
    }
  });

  it('shows no mask of another image on an image without one', async () => {
    const { imageIds, images } = await open(TIME_POINTS, {
      asList: true,
      covered: [2, 3],
    });
    const segment = segmentation.state.getSegmentation('mask');
    const references = new StackLabelmapImageReferences(
      imageIds,
      getLabelmaps(segment)
    );

    for (const [index, { time }] of images.entries()) {
      await viewport.setImageIdIndex(index);
      await settle(2);
      expect(
        references
          .getLabelmapImageIds(imageIds[index], viewport)
          .map((id) => cache.getImage(id).referencedImageId)
      ).toEqual(time === 1 ? [] : [imageIds[index]]);
    }
  });
});

describe('What a tool reads and writes', () => {
  /** The image whose mask a brush changes on the pane, or undefined. */
  function edited() {
    const { imageId, volume } =
      resolveLabelmapGrid(
        segmentation.state.getSegmentation('mask'),
        layerOf(),
        viewport
      ) ?? {};

    expect(volume).toBeUndefined();

    return imageId && cache.getImage(imageId).referencedImageId;
  }

  const GAP = PLACES['a missing slice'];

  it('is no mask of another time point on an image without one', async () => {
    const { imageIds, images } = await open([GAP, GAP, GAP], {
      asList: true,
      covered: [1, 3],
    });

    for (const [index, { time }] of images.entries()) {
      await viewport.setImageIdIndex(index);
      await settle(2);
      expect(edited()).toBe(time === 2 ? undefined : imageIds[index]);
    }
  });

  it('is no mask of another slice on an image without one', async () => {
    const { imageIds } = createHeldSeries('long', { slices: 9 });

    await viewport.setDisplaySets({ displaySetId: 'long' });
    await Promise.all(imageIds.map((id) => imageLoader.loadAndCacheImage(id)));

    // The usual step of the mask is two slices, so each image reaches the next.
    const sources = [0, 2, 4, 6, 8]
      .filter((k) => k !== 4)
      .map((k) => imageIds[k]);

    segmentation.addSegmentations([
      {
        segmentationId: 'mask',
        representation: {
          type: 'Labelmap',
          data: {
            imageIds: imageLoader
              .createAndCacheDerivedLabelmapImages(sources)
              .map(({ imageId }) => imageId),
            referencedImageIds: sources,
          },
        },
      },
    ]);

    for (const [index, imageId] of imageIds.entries()) {
      await viewport.setImageIdIndex(index);
      await settle(2);
      expect(edited()).toBe(sources.includes(imageId) ? imageId : undefined);
    }
  });

  it.each([
    ['acquired images', ACQUISITION],
    ['a reconstruction', AXIAL],
  ])(
    'over %s is the mask that shows, and none in the gap',
    async (_name, orientation) => {
      const { imageIds, images } = await open([GAP, GAP, GAP], {
        over: true,
        orientation,
        covered: [1, 3],
      });

      for (const time of PHASES) {
        for (const place of [3, 6, 9]) {
          await goTo(time, place);

          const shown = images.findIndex(
            (image) => image.time === time && image.place === place
          );

          expect(edited()).toBe(time === 2 ? undefined : imageIds[shown]);
        }
      }
    }
  );
});

describe('The mask of a series with missing slices in a pane of its reconstruction', () => {
  it('is compared with the images of that volume once', async () => {
    const slices = 400;
    const { imageIds } = createHeldSeries('long', {
      slices,
      position: (slice) => 3 * slice + (slice > 9 ? 9 : 0),
    });

    await viewport.setDisplaySets({
      displaySetId: 'long',
      options: { orientation: AXIAL },
    });
    segmentation.addSegmentations([
      {
        segmentationId: 'mask',
        representation: {
          type: 'Labelmap',
          data: {
            imageIds: imageLoader
              .createAndCacheDerivedLabelmapImages(imageIds)
              .map(({ imageId }) => imageId),
            referencedImageIds: imageIds,
          },
        },
      },
    ]);

    const volume = cache.getVolume(viewport.getVolumeId());
    let reads = 0;

    Object.defineProperty(volume, 'imageIds', {
      value: new Proxy([...volume.imageIds], {
        get(target, key) {
          reads++;
          return target[key];
        },
      }),
    });
    const mask = segmentation.state.getSegmentation('mask');
    const shown = getShownLabelmap(mask, layerOf(), viewport);

    expect(shown.volume.imageIds).toHaveLength(slices);
    // It reads the list a few times, and not once for each image.
    expect(reads).toBeLessThan(10 * slices);
    reads = 0;
    expect(getShownLabelmap(mask, layerOf(), viewport).volume).toBe(
      shown.volume
    );
    expect(reads).toBeLessThan(10);
  });
});
