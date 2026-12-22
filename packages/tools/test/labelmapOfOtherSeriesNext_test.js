import * as cornerstone3D from '@cornerstonejs/core';
import * as csTools3d from '../src/index';
import * as testUtils from '../../../utils/test/testUtils';
import { createNextPlanarViewport } from './nextLabelmapScenes';

const { imageLoader, eventTarget, utilities, Enums } = cornerstone3D;
const { segmentation, Enums: csToolsEnums } = csTools3d;

const renderingEngineId = utilities.uuidv4();
const toolGroupId = 'labelmapOfOtherSeries';
const segmentationId = 'labelmapOfOtherSeries';

/**
 * Audit row 9 (Vikunja #94): a segmentation of another series on a pane
 * drawn from its images. The pane shows a coarse series (32 by 32 pixels of
 * 2 mm, five images 3 mm apart, as a PET); the labelmap is made on a fine
 * series of the same frame of reference (64 by 64 pixels of 1 mm, nine
 * images 1.5 mm apart, as a CT), with a square of segment 1 on its image at
 * z = 6 mm only. Before the change the pane refused the labelmap ("the
 * viewport is not a compatible destination for it").
 */
const COARSE_POSITIONS = [0, 3, 6, 9, 12];
const FINE_POSITIONS = [0, 1.5, 3, 4.5, 6, 7.5, 9, 10.5, 12];
const LABELLED_Z = 6;
const SQUARE = { from: 36, to: 52 };

async function frames(count = 4) {
  for (let index = 0; index < count; index++) {
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }
}

async function settle() {
  await frames();
  await new Promise((resolve) => setTimeout(resolve, 200));
  await frames();
}

function createImageIds(name, positions, size, spacing) {
  return positions.map((z) =>
    testUtils.encodeImageIdInfo({
      loader: 'fakeImageLoader',
      name,
      rows: size,
      columns: size,
      barStart: 2,
      barWidth: 2,
      xSpacing: spacing,
      ySpacing: spacing,
      ipp: [0, 0, z],
      frameOfReferenceUID: 'matching-series-frame',
    })
  );
}

/**
 * Makes the labelmap images of the fine series, with the square of segment
 * 1 on its image at `LABELLED_Z` only, as the segmentation of the tests.
 */
function addFineSegmentation(fineImageIds) {
  const labelmapImages =
    imageLoader.createAndCacheDerivedLabelmapImages(fineImageIds);
  const { voxelManager } = labelmapImages[FINE_POSITIONS.indexOf(LABELLED_Z)];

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
}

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
 * The colour of the canvas at the centre of the square, on the plane of the
 * image on display. The images are grey there, so a colour that is not grey
 * is the labelmap.
 */
function colourAtSquare(viewport) {
  const centre = (SQUARE.from + SQUARE.to) / 2;
  const z = viewport.getImageData().imageData.indexToWorld([0, 0, 0])[2];
  const [x, y] = viewport.worldToCanvas([centre, centre, z]);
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

function isLabelled([red, green, blue]) {
  return Math.max(red, green, blue) - Math.min(red, green, blue) > 20;
}

function labelmapActors(viewport) {
  return viewport
    .getActors()
    .filter((entry) => entry.reference?.kind === 'segmentation');
}

describe('The labelmap of another series on a pane that draws its images -- ', () => {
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

  it('draws the mask on a second reconstruction with identical planes and different image IDs', async function () {
    const viewport = createNextPlanarViewport(
      renderingEngine,
      'sameGeometry',
      Enums.OrientationAxis.ACQUISITION
    );
    const source = createImageIds('original', FINE_POSITIONS, 64, 1);
    const other = createImageIds('reconstruction', FINE_POSITIONS, 64, 1);
    const index = FINE_POSITIONS.indexOf(LABELLED_Z);
    await testUtils.setStackOnNextViewport(viewport, other, index);
    await settle();
    addFineSegmentation(source);
    await addLabelmapAndWaitForRender(viewport);
    await settle();

    expect(viewport.getCurrentImageId()).toBe(other[index]);
    expect(labelmapActors(viewport).length).toBe(1);
    expect(isLabelled(colourAtSquare(viewport))).toBe(true);
    await viewport.setImageIdIndex(index + 1);
    await settle();
    expect(isLabelled(colourAtSquare(viewport))).toBe(false);
  });

  it('is drawn cut at the plane of the image on display, as a 2D image, and the pane stays on its images', async function () {
    const viewport = createNextPlanarViewport(
      renderingEngine,
      'labelmapOfOtherSeries',
      Enums.OrientationAxis.ACQUISITION
    );
    const coarseImageIds = createImageIds('coarse', COARSE_POSITIONS, 32, 2);
    const fineImageIds = createImageIds('fine', FINE_POSITIONS, 64, 1);
    const labelledIndex = COARSE_POSITIONS.indexOf(LABELLED_Z);

    await testUtils.setStackOnNextViewport(
      viewport,
      coarseImageIds,
      labelledIndex
    );
    await settle();
    addFineSegmentation(fineImageIds);
    await addLabelmapAndWaitForRender(viewport);
    await settle();

    expect(
      csTools3d.context.forViewport(viewport).list('segmentation').length
    ).toBe(1);
    expect(viewport.getCurrentMode()).toBe('stack');
    expect(viewport.getRenderPlan()[0].reslice).toBe('none');
    expect(labelmapActors(viewport).length).toBe(1);
    const [{ actor }] = labelmapActors(viewport);
    if (cornerstone3D.getEffectiveRenderBackend() === 'cpu') {
      expect(actor.getClassName()).toBe('CanvasActor');
    } else {
      expect(actor.getMapper().getClassName()).toBe('vtkImageMapper');
    }
    expect(isLabelled(colourAtSquare(viewport))).toBe(true);

    for (const index of [labelledIndex - 1, labelledIndex + 1]) {
      await viewport.setImageIdIndex(index);
      await settle();

      expect(viewport.getCurrentImageId()).toBe(coarseImageIds[index]);
      expect(isLabelled(colourAtSquare(viewport))).toBe(false);
    }

    await viewport.setImageIdIndex(labelledIndex);
    await settle();

    expect(isLabelled(colourAtSquare(viewport))).toBe(true);
  });
});
