import {
  RenderingEngine,
  displaySetRegistry,
  Enums,
  viewportProjection,
  volumeLoader,
  type PlanarViewport,
} from '@cornerstonejs/core';
import {
  ToolGroupManager,
  LengthTool,
  Enums as ToolsEnums,
  utilities,
} from '@cornerstonejs/tools';
import {
  addButtonToToolbar,
  addManipulationBindings,
  initDemo,
  loadDemoSeries,
  setTitleAndDescription,
} from '../../../../utils/demo/helpers';

setTitleAndDescription(
  'Keep measurements when a reconstruction becomes available',
  'Draw a length on the original CT. Switch to an axial reconstruction of the same series, draw another length, then switch back. Both measurements stay on the selected slice.'
);

const element = document.createElement('div');
element.id = 'cornerstone-element';
element.style.width = '512px';
element.style.height = '512px';
element.oncontextmenu = (event) => event.preventDefault();
document.getElementById('content').appendChild(element);

async function run() {
  await initDemo();
  const imageIds = await loadDemoSeries({
    StudyInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.334240657131972136850343327463',
    SeriesInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.226151125820845824875394858561',
  });
  const group = ToolGroupManager.createToolGroup('navigation');
  addManipulationBindings(group);
  group.setToolActive(LengthTool.toolName, {
    bindings: [{ mouseButton: ToolsEnums.MouseBindings.Primary }],
  });
  const engine = new RenderingEngine('myRenderingEngine');
  const viewportId = 'CT_VIEWPORT';
  engine.enableElement({
    viewportId,
    type: Enums.ViewportType.PLANAR,
    element,
    defaultOptions: { background: [0.2, 0, 0.2] },
  });
  const viewport = engine.getViewport<PlanarViewport>(viewportId);
  group.addViewport(viewportId, engine.id);
  const displaySetId = 'CT';
  displaySetRegistry.add(displaySetId, { imageIds });
  await viewport.setDisplaySets({
    displaySetId,
    options: { initialImageIdIndex: 80 },
  });
  utilities.stackContextPrefetch.enable(element);
  viewport.render();

  // An application can supply its own cached volume for the same display set.
  // For an ordinary change of plane, viewport.setOrientation() is enough.
  const volumeId = 'cornerstoneStreamingImageVolume:CT';
  const volume = await volumeLoader.createAndCacheVolume(volumeId, {
    imageIds,
  });
  volume.load();

  let reconstructed = false;
  const toggle = addButtonToToolbar({
    title: 'Show axial reconstruction',
    onClick: async () => {
      toggle.disabled = true;
      const framing = viewportProjection.getFraming(viewport);
      const initialViewReference = viewport.getViewReference();
      const { AXIAL, ACQUISITION } = Enums.OrientationAxis;
      try {
        await viewport.setDisplaySets({
          displaySetId,
          options: {
            orientation: reconstructed ? ACQUISITION : AXIAL,
            volumeId: reconstructed ? undefined : volumeId,
            initialViewReference,
          },
        });
        const state = viewportProjection.withFraming(viewport, framing);
        if (state) viewport.setViewState(state);
        viewport.render();
        reconstructed = !reconstructed;
        toggle.textContent = reconstructed
          ? 'Show original images'
          : 'Show axial reconstruction';
      } finally {
        toggle.disabled = false;
      }
    },
  });
}
run();
