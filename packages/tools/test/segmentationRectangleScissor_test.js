import * as cornerstone3D from '@cornerstonejs/core';
import * as csTools3d from '../src/index';
import * as testUtils from '../../../utils/test/testUtils';

import * as volumeURI_100_100_10_1_1_1_0_SEG_RectangleScissor from './groundTruth/volumeURI_100_100_10_1_1_1_0_SEG_RectangleScissor.png';
import * as volumeURI_100_100_10_1_1_1_0_SEG_SAG_RectangleScissor from './groundTruth/volumeURI_100_100_10_1_1_1_0_SEG_SAG_RectangleScissor.png';

const { cache, Enums, volumeLoader, eventTarget } = cornerstone3D;
const {
  segmentation,
  Enums: { Events, SegmentationRepresentations },
  utilities,
  RectangleScissorsTool,
  context,
} = csTools3d;
const { createNormalizedMouseEvent, compareImages } = testUtils;
const toolGroupId = 'toolGroupId-segmentationRectangleScissor_test';
const axial = 'AXIAL';
const sagittal = 'SAGITTAL';

describe('Segmentation Tools:', () => {
  let renderingEngine;

  beforeEach(() => {
    renderingEngine = testUtils.setupTestEnvironment({
      toolGroupIds: [toolGroupId],
      tools: [RectangleScissorsTool],
      toolActivations: {
        [RectangleScissorsTool.toolName]: { bindings: [{ mouseButton: 1 }] },
      },
      viewportIds: [axial, sagittal],
    }).renderingEngine;
  });

  afterEach(() => {
    testUtils.cleanupTestEnvironment({
      toolGroupIds: [toolGroupId],
      renderingEngineId: renderingEngine.id,
    });
  });

  // Read the canvas in the event, before another layer or an idle redraw
  // could conceal an early SEGMENTATION_RENDERED.
  function nextFrame(segmentationId, viewport) {
    return new Promise((resolve) => {
      function capture({ detail }) {
        if (
          detail.renderingEngineId !== renderingEngine.id ||
          detail.segmentationId !== segmentationId ||
          detail.viewportId !== viewport.id
        )
          return;
        eventTarget.removeEventListener(Events.SEGMENTATION_RENDERED, capture);
        resolve(viewport.getCanvas().toDataURL('image/png'));
      }
      eventTarget.addEventListener(Events.SEGMENTATION_RENDERED, capture);
    });
  }

  async function setup(viewportIds) {
    testUtils.createViewports(
      renderingEngine,
      viewportIds.map((viewportId) => ({
        viewportId,
        orientation:
          viewportId === axial
            ? Enums.OrientationAxis.AXIAL
            : Enums.OrientationAxis.SAGITTAL,
      }))
    );
    const volumeId = testUtils.encodeVolumeIdInfo({
      loader: 'fakeVolumeLoader',
      name: 'volumeURI',
      rows: 100,
      columns: 100,
      slices: 10,
      xSpacing: 1,
      ySpacing: 1,
      zSpacing: 1,
    });
    await volumeLoader.createAndCacheVolume(volumeId, { imageIds: [] });
    await testUtils.setVolumesOnNextViewports(
      renderingEngine,
      [volumeId],
      viewportIds
    );
    const panes = viewportIds.map((id) => renderingEngine.getViewport(id));
    const segmentationId =
      await utilities.segmentation.createLabelmapVolumeForViewport({
        viewportId: axial,
        renderingEngineId: renderingEngine.id,
      });
    const firstFrames = panes.map((pane) => nextFrame(segmentationId, pane));
    segmentation.addSegmentations([
      {
        segmentationId,
        representation: {
          type: SegmentationRepresentations.Labelmap,
          data: { volumeId: segmentationId },
        },
      },
    ]);
    for (const pane of panes) {
      context
        .forViewport(pane)
        .configure({ activeSegmentationId: segmentationId });
    }
    await Promise.all(firstFrames);
    return {
      panes,
      segmentationId,
      voxels: cache.getVolume(segmentationId).voxelManager,
    };
  }

  async function cut(viewportIds) {
    const { panes, segmentationId, voxels } = await setup(viewportIds);
    const [viewport] = panes;
    const { element } = viewport;
    const { imageData } = viewport.getImageData();
    const at = (index) => ({
      buttons: 1,
      ...createNormalizedMouseEvent(imageData, index, element, viewport),
    });
    const frames = panes.map((pane) => nextFrame(segmentationId, pane));
    element.dispatchEvent(new MouseEvent('mousedown', at([11, 5, 0])));
    document.dispatchEvent(new MouseEvent('mousemove', at([80, 80, 0])));
    document.dispatchEvent(new MouseEvent('mouseup'));
    const [front, side] = await Promise.all(frames);
    expect(voxels.getAtIJK(20, 20, 4)).toBe(1);
    expect(voxels.getAtIJK(0, 0, 4)).toBe(0);
    expect(voxels.getAtIJK(20, 20, 5)).toBe(0);
    await compareImages(
      front,
      volumeURI_100_100_10_1_1_1_0_SEG_RectangleScissor,
      'volumeURI_100_100_10_1_1_1_0_SEG_RectangleScissor'
    );
    if (panes.length === 2) {
      await compareImages(
        side,
        volumeURI_100_100_10_1_1_1_0_SEG_SAG_RectangleScissor,
        'volumeURI_100_100_10_1_1_1_0_SEG_SAG_RectangleScissor'
      );
    }
  }

  it('should be able to create a new segmentation from a viewport', async () => {
    const { voxels } = await setup([axial]);
    expect(voxels.getAtIJK(20, 20, 4)).toBe(0);
  });
  it('should be able to edit the segmentation data with the rectangle scissor', () =>
    cut([axial]));
  it('should be able to edit the segmentation data with the rectangle scissor with two viewports to render', () =>
    cut([axial, sagittal]));
});
