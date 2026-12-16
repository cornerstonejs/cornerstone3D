import {
  RenderingEngine,
  displaySetRegistry,
  Enums,
  type PlanarViewport,
} from '@cornerstonejs/core';
import {
  ToolGroupManager,
  context,
  LengthTool,
  Enums as ToolsEnums,
} from '@cornerstonejs/tools';
import {
  addManipulationBindings,
  initDemo,
  loadDemoSeries,
  setTitleAndDescription,
} from '../../../../utils/demo/helpers';

setTitleAndDescription(
  'Shared measurements in two planar viewports',
  'Draw a length in either viewport. Both show the same CT slice, with a different line color on the right. Scroll one view away and back to see how the slice controls visibility.'
);

const grid = document.createElement('div');
grid.style.display = 'flex';
grid.style.flexWrap = 'wrap';
document.getElementById('content').appendChild(grid);

async function run() {
  await initDemo();
  const imageIds = await loadDemoSeries({
    StudyInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.334240657131972136850343327463',
    SeriesInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.226151125820845824875394858561',
  });
  const displaySetId = 'CT';
  displaySetRegistry.add(displaySetId, { imageIds: imageIds.slice(42, 44) });
  const engine = new RenderingEngine('myRenderingEngine');
  const group = ToolGroupManager.createToolGroup('navigation');
  addManipulationBindings(group);
  group.setToolActive(LengthTool.toolName, {
    bindings: [{ mouseButton: ToolsEnums.MouseBindings.Primary }],
  });

  // Both views reference the same registered source and dimension group.
  // Each has its own camera and presentation.
  for (const [id, orientation] of [
    ['original', Enums.OrientationAxis.ACQUISITION],
    ['axial', Enums.OrientationAxis.AXIAL],
  ] as const) {
    const element = document.createElement('div');
    element.style.width = '512px';
    element.style.height = '512px';
    element.oncontextmenu = (event) => event.preventDefault();
    grid.appendChild(element);
    engine.enableElement({
      viewportId: id,
      type: Enums.ViewportType.PLANAR,
      element,
    });
    group.addViewport(id, engine.id);
    const viewport = engine.getViewport<PlanarViewport>(id);
    if (id === 'axial') {
      context
        .forViewport(viewport)
        .setDefaultStyle({ toolName: LengthTool.toolName }, { color: 'cyan' });
    }
    await viewport.setDisplaySets({
      displaySetId,
      options: { orientation, initialImageIdIndex: 0 },
    });
    viewport.render();
  }
}
run();
