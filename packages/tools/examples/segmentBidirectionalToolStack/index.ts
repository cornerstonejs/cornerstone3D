import { hotkeys } from '@cornerstonejs/tools';
import type { PlanarViewport, Types } from '@cornerstonejs/core';
import {
  RenderingEngine,
  Enums,
  imageLoader,
  displaySetRegistry,
} from '@cornerstonejs/core';
import * as cornerstoneTools from '@cornerstonejs/tools';

import {
  initDemo,
  createImageIdsAndCacheMetaData,
  setTitleAndDescription,
  addDropdownToToolbar,
  addSliderToToolbar,
  addButtonToToolbar,
  addManipulationBindings,
} from '../../../../utils/demo/helpers';

// This is for debugging purposes
console.warn(
  'Click on index.ts to open source code for this example --------->'
);

const {
  ToolGroupManager,
  Enums: csToolsEnums,
  segmentation,
  BrushTool,
  PanTool,
  BidirectionalTool,
  SegmentBidirectionalTool,
  utilities: cstUtils,
} = cornerstoneTools;

let segmentIndices = [1];

const { MouseBindings, KeyboardBindings } = csToolsEnums;
const { ViewportType } = Enums;
const { segmentation: segmentationUtils } = cstUtils;
let renderingEngine;
const viewportId1 = 'STACK_VIEWPORT';

// Define a unique id for the segmentation
const segmentationId = 'STACK_SEGMENTATION';
const displaySetId = 'segmentBidirectionalToolStack:ct';
const toolGroupId = 'TOOL_GROUP_ID';

setTitleAndDescription(
  'Segment bidirectional tool',
  'Measure the largest pair of perpendicular axes in one segment or in the union of several segments.'
);

const size = '512px';
const content = document.getElementById('content');
const viewportGrid = document.createElement('div');

viewportGrid.style.display = 'flex';
viewportGrid.style.flexDirection = 'row';

const element1 = document.createElement('div');
element1.style.width = size;
element1.style.height = size;

// Disable right click context menu so we can have right click tools
element1.oncontextmenu = (e) => e.preventDefault();

viewportGrid.appendChild(element1);

content.appendChild(viewportGrid);

const instructions = document.createElement('p');
instructions.innerText = `
  Select a segment and draw with the left mouse button.
  Choose 3,2,1 to paint segment 3 and measure the union of segments 3, 2 and 1.
  Press C or choose Find Bidirectional to measure the selection.
  Use the middle mouse button to pan, the right button to zoom and the wheel to scroll.
`;
content.append(instructions);

const brushInstanceNames = {
  CircularBrush: 'CircularBrush',
  CircularEraser: 'CircularEraser',
  SphereBrush: 'SphereBrush',
  SphereEraser: 'SphereEraser',
  ThresholdBrush: 'ThresholdBrush',
};

const brushStrategies = {
  [brushInstanceNames.CircularBrush]: 'FILL_INSIDE_CIRCLE',
  [brushInstanceNames.CircularEraser]: 'ERASE_INSIDE_CIRCLE',
  [brushInstanceNames.SphereBrush]: 'FILL_INSIDE_SPHERE',
  [brushInstanceNames.SphereEraser]: 'ERASE_INSIDE_SPHERE',
  [brushInstanceNames.ThresholdBrush]: 'THRESHOLD_INSIDE_CIRCLE',
};

const brushValues = [
  brushInstanceNames.CircularBrush,
  brushInstanceNames.CircularEraser,
  brushInstanceNames.SphereBrush,
  brushInstanceNames.SphereEraser,
  brushInstanceNames.ThresholdBrush,
];

const optionsValues = [...brushValues, BidirectionalTool.toolName];

// ============================= //
addDropdownToToolbar({
  options: { values: optionsValues, defaultValue: BrushTool.toolName },
  onSelectedValueChange: (nameAsStringOrNumber) => {
    const name = String(nameAsStringOrNumber);
    const toolGroup = ToolGroupManager.getToolGroup(toolGroupId);

    // Set the currently active tool disabled
    const toolName = toolGroup.getActivePrimaryMouseButtonTool();

    if (toolName) {
      toolGroup.setToolDisabled(toolName);
    }

    toolGroup.setToolActive(name, {
      bindings: [{ mouseButton: MouseBindings.Primary }],
    });
  },
});

addSliderToToolbar({
  title: 'Brush Size',
  range: [5, 100],
  defaultValue: 25,
  onSelectedValueChange: (valueAsStringOrNumber) => {
    const value = Number(valueAsStringOrNumber);
    segmentationUtils.setBrushSizeForToolGroup(toolGroupId, value);
  },
});

addDropdownToToolbar({
  options: { values: ['1', '2', '3,2,1', '4'], defaultValue: '1' },
  labelText: 'Segment',
  onSelectedValueChange: (segmentIndex) => {
    segmentIndices = String(segmentIndex).split(',').map(Number);
    segmentation.segmentIndex.setActiveSegmentIndex(
      segmentationId,
      segmentIndices[0]
    );
  },
});

async function measure() {
  const viewport = renderingEngine.getViewport(viewportId1);
  const current = cstUtils.captureRevision({ segmentationId }, viewport);
  const [measurement] = await segmentationUtils.getSegmentLargestBidirectional({
    segmentationId,
    segmentIndices,
    viewport,
    mode: 'collective',
  });
  if (!current() || !measurement) return;
  const { majorAxis, minorAxis, segmentIndex } = measurement;
  SegmentBidirectionalTool.hydrate(viewport, [majorAxis, minorAxis], {
    segmentationId,
    segmentIndex,
  });
}

addButtonToToolbar({ title: 'Find Bidirectional', onClick: measure });

// ============================= //

async function addSegmentationsToState(imageIds) {
  // Create a segmentation of the same resolution as the source data
  const segImages =
    await imageLoader.createAndCacheDerivedLabelmapImages(imageIds);

  // The view matches the scope. With 'source', it uses the Labelmap supplied here.
  segmentation.addSegmentations([
    {
      segmentationId,
      segments: { 1: {}, 2: {}, 3: {}, 4: {} },
      representation: {
        // The type of segmentation
        type: csToolsEnums.SegmentationRepresentations.Labelmap,
        // The actual segmentation data
        data: {
          imageIds: segImages.map((it) => it.imageId),
        },
      },
    },
  ]);
}

const wadoRsRoot = 'https://d14fa38qiwhyfd.cloudfront.net/dicomweb';
const StudyInstanceUID =
  '1.3.6.1.4.1.14519.5.2.1.7009.2403.334240657131972136850343327463';

async function getCtImageIds() {
  const imageIds = await createImageIdsAndCacheMetaData({
    StudyInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.1188.2803.137585363493444318569098508293',
    SeriesInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.1188.2803.699272945123913604672897602509',
    SOPInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.1188.2803.295285318555680716246271899544',
    wadoRsRoot: 'https://d14fa38qiwhyfd.cloudfront.net/dicomweb',
  });
  return imageIds;
}

function getMGImageIds() {
  return createImageIdsAndCacheMetaData({
    StudyInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.4792.2001.105216574054253895819671475627',
    SeriesInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.4792.2001.326862698868700146219088322924',
    wadoRsRoot: 'https://d14fa38qiwhyfd.cloudfront.net/dicomweb',
  });
}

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
  cornerstoneTools.addTool(BidirectionalTool);
  cornerstoneTools.addTool(BrushTool);
  cornerstoneTools.addTool(SegmentBidirectionalTool);
  const toolGroup = ToolGroupManager.createToolGroup(toolGroupId);
  toolGroup.addTool(SegmentBidirectionalTool.toolName, {});

  addManipulationBindings(toolGroup, { enableShiftClickZoom: true });

  toolGroup.addTool(BidirectionalTool.toolName);
  hotkeys.bind(viewportGrid, { c: measure });

  // Segmentation Tools
  toolGroup.addToolInstance(
    brushInstanceNames.CircularBrush,
    BrushTool.toolName,
    {
      activeStrategy: brushStrategies.CircularBrush,
    }
  );
  toolGroup.addToolInstance(
    brushInstanceNames.CircularEraser,
    BrushTool.toolName,
    {
      activeStrategy: brushStrategies.CircularEraser,
    }
  );
  toolGroup.addToolInstance(
    brushInstanceNames.SphereBrush,
    BrushTool.toolName,
    {
      activeStrategy: brushStrategies.SphereBrush,
    }
  );
  toolGroup.addToolInstance(
    brushInstanceNames.SphereEraser,
    BrushTool.toolName,
    {
      activeStrategy: brushStrategies.SphereEraser,
    }
  );
  toolGroup.addToolInstance(
    brushInstanceNames.ThresholdBrush,
    BrushTool.toolName,
    {
      activeStrategy: brushStrategies.ThresholdBrush,
    }
  );
  toolGroup.setToolPassive(SegmentBidirectionalTool.toolName, {});

  toolGroup.setToolActive(brushInstanceNames.CircularBrush, {
    bindings: [{ mouseButton: MouseBindings.Primary }],
  });

  toolGroup.setToolActive(PanTool.toolName, {
    bindings: [
      {
        mouseButton: MouseBindings.Auxiliary, // Middle Click
      },
      {
        mouseButton: MouseBindings.Primary,
        modifierKey: KeyboardBindings.Ctrl,
      },
    ],
  });
  toolGroup.setToolActive(BidirectionalTool.toolName);

  // Get Cornerstone imageIds for the source data and fetch metadata into RAM
  // const imageIds = await getCtImageIds();
  // const imageIds = await getMGImageIds();
  const imageIds = await getCtImageIds();

  // Instantiate a rendering engine
  const renderingEngineId = 'myRenderingEngine';
  renderingEngine = new RenderingEngine(renderingEngineId);

  // Create the viewports
  const viewportInputArray = [
    {
      viewportId: viewportId1,
      type: ViewportType.PLANAR,
      element: element1,
      defaultOptions: {
        background: <Types.Point3>[255, 0, 0],
      },
    },
  ];

  cornerstoneTools.utilities.stackContextPrefetch.enable(element1);

  renderingEngine.setViewports(viewportInputArray);

  // Add the viewport to the toolgroup
  toolGroup.addViewport(viewportId1, renderingEngineId);

  const viewport: PlanarViewport = renderingEngine.getViewport(viewportId1);

  displaySetRegistry.add(displaySetId, {
    imageIds,
  });

  await viewport.setDisplaySets({
    displaySetId,
    options: { initialImageIdIndex: 0 },
  });

  // Add some segmentations based on the source data
  await addSegmentationsToState(imageIds);
  segmentation.segmentIndex.setActiveSegmentIndex(segmentationId, 1);

  // Enable stack prefetch
  cornerstoneTools.utilities.stackContextPrefetch.enable(element1);

  // Render the image
  renderingEngine.render();
}

run();
