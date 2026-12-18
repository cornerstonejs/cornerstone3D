import * as core from '@cornerstonejs/core';
import { Enums, segmentation, ToolGroupManager } from '@cornerstonejs/tools';
import { fillVolumeLabelmapWithMockData } from '../../test/fillVolumeLabelmapWithMockData';
import initDemo from './initDemo';
import type { DemoConfig } from './exampleParameters';
import { loadDemoSeries } from './loadDemoSeries';

/**
 * The CT and concentric masks shared by the labelmap styling examples.
 * `demoConfig` goes to `initDemo`.
 */
export async function createLabelmapExample(
  viewportIds: string[],
  masks: { segmentationId: string; offset: number }[],
  demoConfig?: DemoConfig
) {
  await initDemo(demoConfig);
  const imageIds = (
    await loadDemoSeries({
      StudyInstanceUID:
        '1.3.6.1.4.1.14519.5.2.1.7009.2403.334240657131972136850343327463',
      SeriesInstanceUID:
        '1.3.6.1.4.1.14519.5.2.1.7009.2403.226151125820845824875394858561',
    })
  ).slice(0, 3);
  const volumeId = 'cornerstoneStreamingImageVolume:CT_VOLUME_ID';
  const displaySetId = 'labelmap-styles:ct';
  const volume = await core.volumeLoader.createAndCacheVolume(volumeId, {
    imageIds,
  });
  core.displaySetRegistry.add(displaySetId, { imageIds, volumeId });
  volume.load();

  for (const { segmentationId, offset } of masks) {
    core.volumeLoader.createAndCacheDerivedLabelmapVolume(volumeId, {
      volumeId: segmentationId,
    });
    fillVolumeLabelmapWithMockData({
      volumeId: segmentationId,
      centerOffset: [offset, offset, 0],
      cornerstone: core,
    });
    segmentation.addSegmentations([
      {
        segmentationId,
        segments: { 1: { label: 'Center' }, 2: { label: 'Ring' } },
        representation: {
          type: Enums.SegmentationRepresentations.Labelmap,
          data: { volumeId: segmentationId },
        },
      },
    ]);
  }
  const engine = new core.RenderingEngine('myRenderingEngine');
  // The views join a tool group, although it has no tools: contours, such as
  // those of defaultRepresentation: 'Contour', draw only in a tool group.
  const toolGroup = ToolGroupManager.createToolGroup('labelmap-styles');
  const row = document.createElement('div');
  row.style.display = 'flex';
  document.getElementById('content').appendChild(row);
  return Promise.all(
    viewportIds.map(async (viewportId) => {
      const element = document.createElement('div');
      element.style.width = element.style.height = '512px';
      element.style.flexShrink = '0';
      row.appendChild(element);
      engine.enableElement({
        viewportId,
        element,
        type: core.Enums.ViewportType.PLANAR,
        defaultOptions: {
          orientation: core.Enums.OrientationAxis.AXIAL,
          background: [0.2, 0, 0.2],
        },
      });
      toolGroup.addViewport(viewportId, engine.id);
      const viewport = engine.getViewport<core.PlanarViewport>(viewportId);
      await viewport.setDisplaySets({ displaySetId });
      return viewport;
    })
  );
}
