import type { PlanarViewport, Types } from '@cornerstonejs/core';
import {
  RenderingEngine,
  Enums,
  imageLoader,
  displaySetRegistry,
} from '@cornerstonejs/core';
import {
  initDemo,
  createImageIdsAndCacheMetaData,
  setTitleAndDescription,
} from '../../../../utils/demo/helpers';
import * as cornerstoneTools from '@cornerstonejs/tools';

// This is for debugging purposes
console.warn(
  'Click on index.ts to open source code for this example --------->'
);

const {
  PanTool,
  WindowLevelTool,
  ZoomTool,
  ToolGroupManager,
  StackScrollTool,
  Enums: csToolsEnums,
  synchronizers,
  SynchronizerManager,
  segmentation,
  BrushTool,
} = cornerstoneTools;

const { ViewportType } = Enums;
const { MouseBindings } = csToolsEnums;
const { SegmentationRepresentations } = csToolsEnums;

const { createImageSliceSynchronizer } = synchronizers;

// Define unique ids
const imageSliceSync = 'IMAGE_SLICE_SYNCHRONIZER_ID';
const renderingEngineId = 'myRenderingEngine';
const viewportIds = ['CT_ACQUISITION_1', 'CT_ACQUISITION_2'];
const toolGroupId1 = 'TOOL_GROUP_ID_1'; // Tool group for left viewport (with segmentation)
const toolGroupId2 = 'TOOL_GROUP_ID_2'; // Tool group for right viewport (without segmentation)
const segmentationId = 'MY_SEGMENTATION_ID';
const displaySetId = 'acquisitionViewportsWithSegmentationSync:ct';

// ======== Set up page ======== //
setTitleAndDescription(
  'Synchronized views with and without a mask',
  'Paint on the left and compare with the original CT on the right. Scroll either view to move both together.'
);

const size = '512px';
const content = document.getElementById('content');
const viewportGrid = document.createElement('div');

viewportGrid.style.display = 'flex';
viewportGrid.style.flexDirection = 'row';

const element1 = document.createElement('div');
const element2 = document.createElement('div');
element1.style.width = size;
element1.style.height = size;
element2.style.width = size;
element2.style.height = size;

// Disable right click context menu so we can have right click tools
element1.oncontextmenu = (e) => e.preventDefault();
element2.oncontextmenu = (e) => e.preventDefault();

viewportGrid.appendChild(element1);
viewportGrid.appendChild(element2);

content.appendChild(viewportGrid);

const instructions = document.createElement('p');
instructions.innerText = `
Left Viewport: CT with Segmentation
- Left Click: Brush tool for segmentation
- Middle Click: Pan
- Right Click: Zoom
- Mouse Wheel: Scroll through the series

Right Viewport: CT without Segmentation
- Left Click: Window/Level
- Middle Click: Pan
- Right Click: Zoom
- Mouse Wheel: Scroll through the series

Both viewports are synchronized - scrolling in one will update the other.
`;

content.append(instructions);
// ============================= //

/**
 * Runs the demo
 */
async function run() {
  // These are the built-in defaults. An app can omit them or set them once at startup.
  // Cornerstone also checks the frame of reference automatically.
  await initDemo({
    tools: {
      display: {
        scope: {
          annotation: { displaySet: 'same', dimensionGroup: 'same' },
          segmentation: { dimensionGroup: 'same' },
        },
        defaultRepresentation: 'source',
      },
    },
  });

  // Add tools to Cornerstone3D
  cornerstoneTools.addTool(PanTool);
  cornerstoneTools.addTool(WindowLevelTool);
  cornerstoneTools.addTool(StackScrollTool);
  cornerstoneTools.addTool(ZoomTool);
  cornerstoneTools.addTool(BrushTool);

  // Create tool group for left viewport (with segmentation)
  const toolGroup1 = ToolGroupManager.createToolGroup(toolGroupId1);

  // Add tools to the first tool group
  toolGroup1.addTool(PanTool.toolName);
  toolGroup1.addTool(ZoomTool.toolName);
  toolGroup1.addTool(StackScrollTool.toolName);
  toolGroup1.addTool(BrushTool.toolName);

  // Set tool bindings for first viewport (segmentation viewport)
  toolGroup1.setToolActive(BrushTool.toolName, {
    bindings: [
      {
        mouseButton: MouseBindings.Primary, // Left Click for brush
      },
    ],
  });
  toolGroup1.setToolActive(PanTool.toolName, {
    bindings: [
      {
        mouseButton: MouseBindings.Auxiliary, // Middle Click
      },
    ],
  });
  toolGroup1.setToolActive(ZoomTool.toolName, {
    bindings: [
      {
        mouseButton: MouseBindings.Secondary, // Right Click
      },
    ],
  });
  toolGroup1.setToolActive(StackScrollTool.toolName, {
    bindings: [{ mouseButton: MouseBindings.Wheel }],
  });

  // Create tool group for right viewport (without segmentation)
  const toolGroup2 = ToolGroupManager.createToolGroup(toolGroupId2);

  // Add tools to the second tool group
  toolGroup2.addTool(WindowLevelTool.toolName);
  toolGroup2.addTool(PanTool.toolName);
  toolGroup2.addTool(ZoomTool.toolName);
  toolGroup2.addTool(StackScrollTool.toolName);

  // Set tool bindings for second viewport (no segmentation)
  toolGroup2.setToolActive(WindowLevelTool.toolName, {
    bindings: [
      {
        mouseButton: MouseBindings.Primary, // Left Click for window/level
      },
    ],
  });
  toolGroup2.setToolActive(PanTool.toolName, {
    bindings: [
      {
        mouseButton: MouseBindings.Auxiliary, // Middle Click
      },
    ],
  });
  toolGroup2.setToolActive(ZoomTool.toolName, {
    bindings: [
      {
        mouseButton: MouseBindings.Secondary, // Right Click
      },
    ],
  });
  toolGroup2.setToolActive(StackScrollTool.toolName, {
    bindings: [{ mouseButton: MouseBindings.Wheel }],
  });

  // Create synchronizers
  createImageSliceSynchronizer(imageSliceSync);

  // Get Cornerstone imageIds and fetch metadata into RAM
  const imageIds = await createImageIdsAndCacheMetaData({
    StudyInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.334240657131972136850343327463',
    SeriesInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.226151125820845824875394858561',
    wadoRsRoot: 'https://d14fa38qiwhyfd.cloudfront.net/dicomweb',
  });

  // Instantiate a rendering engine
  const renderingEngine = new RenderingEngine(renderingEngineId);

  // Create the viewports
  const viewportInputArray = [
    {
      viewportId: viewportIds[0],
      type: ViewportType.PLANAR,
      element: element1,
      defaultOptions: {
        background: <Types.Point3>[0.2, 0, 0.2],
      },
    },
    {
      viewportId: viewportIds[1],
      type: ViewportType.PLANAR,
      element: element2,
      defaultOptions: {
        background: <Types.Point3>[0.2, 0, 0.2],
      },
    },
  ];

  renderingEngine.setViewports(viewportInputArray);

  // Set the tool groups on the viewports
  toolGroup1.addViewport(viewportIds[0], renderingEngineId); // Left viewport with segmentation
  toolGroup2.addViewport(viewportIds[1], renderingEngineId); // Right viewport without segmentation

  const acquisitionViewports = viewportIds.map((viewportId) =>
    renderingEngine.getViewport<PlanarViewport>(viewportId)
  );

  displaySetRegistry.add(displaySetId, {
    imageIds,
  });

  // Set the stack on each viewport
  await acquisitionViewports[0].setDisplaySets({ displaySetId });
  await acquisitionViewports[1].setDisplaySets({ displaySetId });

  // Enable stack prefetch for both viewports
  cornerstoneTools.utilities.stackPrefetch.enable(
    acquisitionViewports[0].element
  );
  cornerstoneTools.utilities.stackPrefetch.enable(
    acquisitionViewports[1].element
  );

  // Render the viewports
  renderingEngine.renderViewports(viewportIds);

  // Create segmentation labelmap images
  const segmentationImages =
    await imageLoader.createAndCacheDerivedLabelmapImages(imageIds);

  // Both views match the scope. With 'source', they use the Labelmap supplied here.
  await segmentation.addSegmentations([
    {
      segmentationId,
      representation: {
        type: SegmentationRepresentations.Labelmap,
        data: {
          imageIds: segmentationImages.map((image) => image.imageId),
        },
      },
    },
  ]);

  // Set up the synchronizer
  const synchronizer = SynchronizerManager.getSynchronizer(imageSliceSync);

  if (synchronizer) {
    synchronizer.add({ renderingEngineId, viewportId: viewportIds[0] });
    synchronizer.add({ renderingEngineId, viewportId: viewportIds[1] });
  }
  // Show the mask on the left viewport only.
  const mask = segmentation.get(segmentationId);
  const right = acquisitionViewports[1];
  mask.display.forViewport(right).setVisible(false);
}

run();
