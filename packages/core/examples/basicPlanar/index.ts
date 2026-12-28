import {
  RenderingEngine,
  Enums,
  displaySetRegistry,
  type PlanarViewport,
} from '@cornerstonejs/core';
import {
  addTool,
  StackScrollTool,
  ToolGroupManager,
  Enums as ToolsEnums,
} from '@cornerstonejs/tools';
import {
  addButtonToToolbar,
  addDropdownToToolbar,
  initDemo,
  setTitleAndDescription,
  ctVoiRange,
} from '../../../../utils/demo/helpers';
import { loadDemoSeries } from '../../../../utils/demo/helpers/loadDemoSeries';

const { OrientationAxis, ViewportType } = Enums;
setTitleAndDescription(
  'Basic planar viewport',
  'Start with one CT image. Load the series, scroll with the wheel, then change planes. The same viewport keeps the selected location.'
);
const element = document.createElement('div');
element.id = 'cornerstone-element';
element.style.width = '512px';
element.style.height = '512px';
document.getElementById('content').appendChild(element);
const position = document.createElement('output');
element.after(position);

async function run() {
  await initDemo();
  const imageIds = await loadDemoSeries({
    StudyInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.334240657131972136850343327463',
    SeriesInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.226151125820845824875394858561',
  });

  const engine = new RenderingEngine('myRenderingEngine');
  const viewportId = 'CT';
  engine.enableElement({
    viewportId,
    type: ViewportType.PLANAR,
    element,
    defaultOptions: { background: [0.2, 0, 0.2] },
  });
  const viewport = engine.getViewport<PlanarViewport>(viewportId);
  displaySetRegistry.add('image', { imageIds: [imageIds[0]] });
  displaySetRegistry.add('series', { imageIds });

  // One tool scrolls the source images and the reconstructed planes.
  addTool(StackScrollTool);
  const tools = ToolGroupManager.createToolGroup('navigation');
  tools.addTool(StackScrollTool.toolName);
  tools.setToolActive(StackScrollTool.toolName, {
    bindings: [{ mouseButton: ToolsEnums.MouseBindings.Wheel }],
  });
  tools.addViewport(viewportId, engine.id);
  element.addEventListener(Enums.Events.IMAGE_RENDERED, () => {
    position.value = `Slice ${viewport.getCurrentImageIdIndex() + 1} of ${viewport.getNumberOfSlices()}`;
  });

  async function show(
    displaySetId: string,
    orientation = OrientationAxis.ACQUISITION
  ) {
    await viewport.setDisplaySets({ displaySetId, options: { orientation } });
    viewport.setDisplaySetAppearance({ voiRange: ctVoiRange });
    viewport.render();
  }

  const planes = [
    OrientationAxis.ACQUISITION,
    OrientationAxis.SAGITTAL,
    OrientationAxis.CORONAL,
  ];
  const initial = planes.find(
    (plane) => plane === new URLSearchParams(location.search).get('plane')
  );
  await show(initial ? 'series' : 'image', initial);

  const load = addButtonToToolbar({
    title: 'Load full series',
    onClick: async () => {
      load.disabled = true;
      await show('series');
      plane.disabled = false;
    },
  });
  const plane = addDropdownToToolbar({
    id: 'plane',
    labelText: 'Plane',
    options: {
      values: planes,
      defaultValue: initial ?? OrientationAxis.ACQUISITION,
    },
    // Cornerstone prepares the volume automatically when the plane needs it.
    onSelectedValueChange: (value) =>
      viewport.setOrientation(value as Enums.OrientationAxis),
  });
  load.disabled = !!initial;
  plane.disabled = !initial;
}
run();
