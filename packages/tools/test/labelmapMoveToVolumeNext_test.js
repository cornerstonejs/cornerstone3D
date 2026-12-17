import * as cornerstone3D from '@cornerstonejs/core';
import * as csTools3d from '../src/index';
import * as testUtils from '../../../utils/test/testUtils';
import { createNextPlanarViewport } from './nextLabelmapScenes';

const { imageLoader, eventTarget, utilities } = cornerstone3D;
const { segmentation, Enums: csToolsEnums } = csTools3d;

const renderingEngineId = utilities.uuidv4();
const toolGroupId = 'labelmapMoveToVolume';
const segmentationId = 'labelmapMoveToVolume';

/** The slice whose labelmap image holds a square of segment 1. */
const LABELLED_SLICE = 2;

/** The voxels of the square, away from the bar of the fake images. */
const SQUARE = { from: 36, to: 52 };

/** Resolves after a few animation frames. */
async function frames(count = 4) {
  for (let index = 0; index < count; index++) {
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }
}

/** Waits until the draws that a change asked for have come. */
async function settle() {
  await frames();
  await new Promise((resolve) => setTimeout(resolve, 200));
  await frames();
}

/** The ids of five images of 64 by 64 pixels of the fake image loader. */
function createImageIds() {
  return [0, 1, 2, 3, 4].map((sliceIndex) =>
    testUtils.encodeImageIdInfo({
      loader: 'fakeImageLoader',
      name: 'labelmapMoveToVolume',
      rows: 64,
      columns: 64,
      barStart: 10,
      barWidth: 5,
      xSpacing: 1,
      ySpacing: 1,
      sliceIndex,
    })
  );
}

/**
 * Makes the labelmap images of the stack, with the square of segment 1 on
 * `LABELLED_SLICE` only, as the segmentation of the tests.
 */
function addStackSegmentation(imageIds) {
  const labelmapImages =
    imageLoader.createAndCacheDerivedLabelmapImages(imageIds);
  const { voxelManager } = labelmapImages[LABELLED_SLICE];

  for (let j = SQUARE.from; j < SQUARE.to; j++) {
    for (let i = SQUARE.from; i < SQUARE.to; i++) {
      voxelManager.setAtIJK(i, j, 0, 1);
    }
  }

  segmentation.addSegmentations([
    {
      segmentationId,
      representation: {
        type: csToolsEnums.SegmentationRepresentations.Labelmap,
        data: { imageIds: labelmapImages.map(({ imageId }) => imageId) },
      },
    },
  ]);

  return labelmapImages.map(({ imageId }) => imageId);
}

/** Adds the labelmap to the viewport and resolves when it is drawn. */
function addLabelmapAndWaitForRender(viewport) {
  const rendered = new Promise((resolve) => {
    eventTarget.addEventListenerOnce(
      csToolsEnums.Events.SEGMENTATION_RENDERED,
      resolve
    );
  });

  csTools3d.segmentation
    .get(segmentationId)
    .display.forViewport(viewport)
    .setVisible(true);

  return rendered;
}

/**
 * The colour of the canvas of the viewport at the centre of the square. The
 * image is grey there, so a colour that is not grey is the labelmap.
 */
function colourAtSquare(viewport) {
  const { imageData } = viewport.getImageData();
  const centre = (SQUARE.from + SQUARE.to) / 2;
  const [x, y] = viewport.worldToCanvas(
    imageData.indexToWorld([centre, centre, 0])
  );
  const canvas = viewport.getCanvas();
  const scale = canvas.width / canvas.clientWidth;
  const copy = document.createElement('canvas');

  copy.width = canvas.width;
  copy.height = canvas.height;

  const context = copy.getContext('2d');

  context.drawImage(canvas, 0, 0);

  return Array.from(
    context.getImageData(Math.round(x * scale), Math.round(y * scale), 1, 1)
      .data
  ).slice(0, 3);
}

/** Whether a colour of the canvas is a colour of the labelmap, not a grey. */
function isLabelled([red, green, blue]) {
  return Math.max(red, green, blue) - Math.min(red, green, blue) > 20;
}

/** The labelmap actor entries of the viewport. */
function labelmapActors(viewport) {
  return viewport
    .getActors()
    .filter((entry) => entry.reference?.kind === 'segmentation');
}

describe('The labelmap of a pane that draws images, when the pane moves to the volume of those images -- ', () => {
  let renderingEngine;

  beforeEach(function () {
    renderingEngine = testUtils.setupTestEnvironment({
      renderingEngineId,
      toolGroupIds: [toolGroupId],
    }).renderingEngine;
  });

  afterEach(function () {
    testUtils.cleanupTestEnvironment({
      renderingEngineId,
      toolGroupIds: [toolGroupId],
    });
  });

  it('is still drawn after ensureVolume(), on the slice that holds it and not on the others', async function () {
    const viewport = createNextPlanarViewport(
      renderingEngine,
      'labelmapMoveToVolume'
    );
    const imageIds = createImageIds();

    await testUtils.setStackOnNextViewport(viewport, imageIds, LABELLED_SLICE);
    await settle();
    addStackSegmentation(imageIds);
    await addLabelmapAndWaitForRender(viewport);
    await settle();

    expect(viewport.getCurrentMode()).toBe('stack');
    expect(viewport.getRenderPlan()[0].reslice).toBe('none');
    expect(viewport.getCurrentImageId()).toBe(imageIds[LABELLED_SLICE]);
    expect(labelmapActors(viewport).length).toBe(1);
    expect(isLabelled(colourAtSquare(viewport))).toBe(true);

    expect(await viewport.ensureVolume()).toBe(true);
    await settle();

    expect(viewport.getCurrentMode()).toBe('volume');
    expect(viewport.getCurrentImageId()).toBe(imageIds[LABELLED_SLICE]);
    expect(labelmapActors(viewport).length).toBeGreaterThan(0);
    expect(isLabelled(colourAtSquare(viewport))).toBe(true);

    const showSlice = async (sliceIndex) => {
      viewport.setViewState({
        slice: { kind: 'volumePoint', sliceWorldPoint: [32, 32, sliceIndex] },
      });
      await settle();
    };

    await showSlice(LABELLED_SLICE + 1);

    expect(viewport.getCurrentImageId()).toBe(imageIds[LABELLED_SLICE + 1]);
    expect(isLabelled(colourAtSquare(viewport))).toBe(false);

    await showSlice(LABELLED_SLICE);

    expect(viewport.getCurrentImageId()).toBe(imageIds[LABELLED_SLICE]);
    expect(isLabelled(colourAtSquare(viewport))).toBe(true);
  });
});
