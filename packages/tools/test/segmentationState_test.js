import { context } from '../src';
import { Enums, eventTarget, volumeLoader } from '@cornerstonejs/core';
import * as testUtils from '../../../utils/test/testUtils';
import { display, segmentation, Enums as toolsEnums } from '../src/index';

const {
  Events,
  SegmentationRepresentations: { Labelmap },
} = toolsEnums;

const renderingEngineId = 'renderingEngineId-segmentationState_test';
const toolGroupId = 'toolGroupId-segmentationState_test';

const viewportId = 'VIEWPORT';

describe('Segmentation State:', () => {
  let renderingEngine;
  let viewport;

  beforeEach(async () => {
    ({ renderingEngine } = testUtils.setupTestEnvironment({
      renderingEngineId,
      toolGroupIds: [toolGroupId],
      viewportIds: [viewportId],
    }));
    testUtils.createViewports(renderingEngine, {
      viewportType: Enums.ViewportType.PLANAR,
      orientation: Enums.OrientationAxis.AXIAL,
      viewportId: viewportId,
    });
    viewport = renderingEngine.getViewport(viewportId);
    const volume = await loadVolume('source');
    await testUtils.setVolumesOnNextViewport(viewport, [volume.volumeId]);
  });

  afterEach(() => {
    testUtils.cleanupTestEnvironment({
      renderingEngineId,
      toolGroupIds: [toolGroupId],
    });
  });

  function loadVolume(id) {
    const volumeId = testUtils.encodeVolumeIdInfo({
      loader: 'fakeVolumeLoader',
      id,
      rows: 100,
      columns: 100,
      slices: 10,
      xSpacing: 1,
      ySpacing: 1,
      zSpacing: 1,
    });
    return volumeLoader.createAndCacheVolume(volumeId, { imageIds: [] });
  }

  function nextRender() {
    return new Promise((resolve) =>
      eventTarget.addEventListenerOnce(Events.SEGMENTATION_RENDERED, resolve)
    );
  }

  it('creates the segmentation and displays its labelmap on a compatible viewport', async () => {
    const { volumeId } = await loadVolume('mask');
    const modified = new Promise((resolve) =>
      eventTarget.addEventListenerOnce(Events.SEGMENTATION_MODIFIED, resolve)
    );
    const rendered = nextRender();
    segmentation.addSegmentations([
      {
        segmentationId: 'mask',
        representation: { type: Labelmap, data: { volumeId } },
      },
    ]);
    const event = await modified;
    expect(event.detail.segmentationId).toBe('mask');
    const state = segmentation.state.getSegmentation('mask');
    expect(state.segmentationId).toBe('mask');
    expect(Object.keys(state.segments)).toEqual(['1']);
    expect(state.activeSegmentIndex).toBe(1);

    await rendered;
    const entries = context.forViewport(viewport).list('segmentation');
    expect(entries.length).toBe(1);
    expect(entries[0].target.segmentationId).toBe('mask');
    expect(entries[0].representation).toBe(Labelmap);
    expect(entries[0].visible).toBe(true);
  });

  it('provides the default global labelmap style before loading any mask', () => {
    expect(segmentation.getDefaultStyle(Labelmap).fillAlpha).toBe(0.5);
  });
});
