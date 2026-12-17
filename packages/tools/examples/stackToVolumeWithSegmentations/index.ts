import {
  RenderingEngine,
  displaySetRegistry,
  Enums,
  imageLoader,
  utilities,
  type PlanarViewport,
} from '@cornerstonejs/core';
import {
  addTool,
  BrushTool,
  ToolGroupManager,
  Enums as ToolsEnums,
  context,
  segmentation,
  utilities as toolUtilities,
} from '@cornerstonejs/tools';
import {
  addButtonToToolbar,
  addDropdownToToolbar,
  addManipulationBindings,
  initDemo,
  loadDemoSeries,
  setTitleAndDescription,
} from '../../../../utils/demo/helpers';

setTitleAndDescription(
  'Edit one labelmap across planes',
  'Paint with the left button. Choose a circular brush for the current plane or a sphere for a 3D stroke. Switch planes, scroll with the wheel and undo either stroke.'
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
  const group = ToolGroupManager.createToolGroup('editing');
  addManipulationBindings(group);
  addTool(BrushTool);
  group.addTool(BrushTool.toolName, { activeStrategy: 'FILL_INSIDE_CIRCLE' });
  group.setToolActive(BrushTool.toolName, {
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
  displaySetRegistry.add('CT', { imageIds });
  await viewport.setDisplaySets({ displaySetId: 'CT' });
  toolUtilities.stackContextPrefetch.enable(element);
  viewport.render();

  // Register the mask once and explicitly choose it for editing. Both brush
  // strategies write the same data, irrespective of how the CT is rendered.
  const images = imageLoader.createAndCacheDerivedLabelmapImages(imageIds);
  const segmentationId = 'SegId';
  await segmentation.addSegmentations([
    {
      segmentationId,
      representation: {
        type: ToolsEnums.SegmentationRepresentations.Labelmap,
        data: { imageIds: images.map((image) => image.imageId) },
      },
    },
  ]);
  context
    .forViewport(viewport)
    .configure({ activeSegmentationId: segmentationId });

  const { ACQUISITION, AXIAL, SAGITTAL, CORONAL } = Enums.OrientationAxis;
  addDropdownToToolbar({
    id: 'plane',
    labelText: 'Plane',
    options: {
      values: [ACQUISITION, AXIAL, SAGITTAL, CORONAL],
      defaultValue: ACQUISITION,
    },
    onSelectedValueChange: (plane) =>
      viewport.setOrientation(plane as Enums.OrientationAxis),
  });
  addDropdownToToolbar({
    id: 'brush',
    labelText: 'Brush',
    options: { values: ['Circle', 'Sphere'], defaultValue: 'Circle' },
    onSelectedValueChange: (brush) =>
      group.setActiveStrategy(
        BrushTool.toolName,
        brush === 'Circle' ? 'FILL_INSIDE_CIRCLE' : 'FILL_INSIDE_SPHERE'
      ),
  });
  const history = utilities.HistoryMemo.DefaultHistoryMemo;
  addButtonToToolbar({ title: 'Undo', onClick: () => history.undo() });
  addButtonToToolbar({ title: 'Redo', onClick: () => history.redo() });
}
run();
