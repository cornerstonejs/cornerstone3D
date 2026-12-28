import { context as csContext } from '../src';
import { Enums, eventTarget, volumeLoader } from '@cornerstonejs/core';
import * as testUtils from '../../../utils/test/testUtils';
import { display, segmentation, Enums as toolsEnums } from '../src/index';

const {
  Events,
  SegmentationRepresentations: { Labelmap },
} = toolsEnums;

const renderingEngineId =
  'renderingEngineId-segmentationVisibilityController_test';
const toolGroupId = 'toolGroupId-segmentationVisibilityController_test';

const viewportId1 = 'AXIAL';

describe('Segmentation Controller:', () => {
  let renderingEngine;
  let viewport;

  beforeEach(async () => {
    ({ renderingEngine } = testUtils.setupTestEnvironment({
      renderingEngineId,
      toolGroupIds: [toolGroupId],
      viewportIds: [viewportId1],
    }));
    testUtils.createViewports(renderingEngine, {
      viewportType: Enums.ViewportType.PLANAR,
      orientation: Enums.OrientationAxis.AXIAL,
      viewportId: viewportId1,
    });
    viewport = renderingEngine.getViewport(viewportId1);
    const volume = await loadVolume('source');
    await testUtils.setVolumesOnNextViewport(viewport, [volume.volumeId]);
  });

  afterEach(() => {
    testUtils.cleanupTestEnvironment({
      renderingEngineId,
      toolGroupIds: [toolGroupId],
    });
  });

  function loadVolume(id, exactRegion = {}) {
    const volumeId = testUtils.encodeVolumeIdInfo({
      loader: 'fakeVolumeLoader',
      id,
      rows: 100,
      columns: 100,
      slices: 10,
      xSpacing: 1,
      ySpacing: 1,
      zSpacing: 1,
      exactRegion,
    });
    return volumeLoader.createAndCacheVolume(volumeId, { imageIds: [] });
  }

  function nextRender() {
    return new Promise((resolve) =>
      eventTarget.addEventListenerOnce(Events.SEGMENTATION_RENDERED, resolve)
    );
  }

  function pixel(x, y) {
    const canvas = viewport.getCanvas();
    const copy = document.createElement('canvas');
    copy.width = canvas.width;
    copy.height = canvas.height;
    const context = copy.getContext('2d');
    context.drawImage(canvas, 0, 0);
    const scale = canvas.width / canvas.clientWidth;
    const [cx, cy] = viewport.worldToCanvas([x, y, 4]);
    return context.getImageData(
      Math.round(cx * scale),
      Math.round(cy * scale),
      1,
      1
    ).data;
  }

  it('shows both labelmaps, then only the active one when the viewport hides inactive segmentations', async () => {
    const region = {
      startColumn: 20,
      endColumn: 60,
      startSlice: 2,
      endSlice: 8,
    };
    const a = await loadVolume('a', { ...region, startRow: 20, endRow: 60 });
    const b = await loadVolume('b', { ...region, startRow: 35, endRow: 80 });
    const view = csContext.forViewport(viewport);
    const rendered = nextRender();
    segmentation.addSegmentations(
      [a, b].map(({ volumeId }) => ({
        segmentationId: volumeId,
        representation: { type: Labelmap, data: { volumeId } },
      }))
    );
    expect(view.activeSegmentationId).toBeUndefined();
    view.configure({ activeSegmentationId: b.volumeId });
    segmentation
      .get(a.volumeId)
      .segment(1)
      .display.forViewport(viewport)
      .setStyle({ color: [255, 0, 0, 255] });
    segmentation
      .get(b.volumeId)
      .segment(1)
      .display.forViewport(viewport)
      .setStyle({ color: [0, 255, 0, 255] });
    await rendered;
    expect(
      view.list('segmentation').map((item) => item.target.segmentationId)
    ).toEqual([a.volumeId, b.volumeId]);
    expect(view.activeSegmentationId).toBe(b.volumeId);
    const red = pixel(25, 26);
    const green = pixel(25, 70);
    expect(red[0] - red[1]).toBeGreaterThan(50);
    expect(green[1] - green[0]).toBeGreaterThan(50);

    const changed = nextRender();
    view.configure({ renderInactiveSegmentations: false });
    await changed;
    const hidden = pixel(25, 26);
    expect(hidden[0]).toBe(hidden[1]);
    expect(pixel(25, 70)).toEqual(green);
  });
});
