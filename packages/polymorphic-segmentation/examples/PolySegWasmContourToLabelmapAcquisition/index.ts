import type { PlanarViewport } from '@cornerstonejs/core';
import {
  RenderingEngine,
  Enums,
  eventTarget,
  displaySetRegistry,
} from '@cornerstonejs/core';
import {
  initDemo,
  createImageIdsAndCacheMetaData,
  setTitleAndDescription,
  addButtonToToolbar,
  addDropdownToToolbar,
  createInfoSection,
  addManipulationBindings,
  addLabelToToolbar,
} from '../../../../utils/demo/helpers';
import * as cornerstoneTools from '@cornerstonejs/tools';

// This is for debugging purposes
console.warn(
  'Click on index.ts to open source code for this example --------->'
);

const {
  ToolGroupManager,
  Enums: csToolsEnums,
  segmentation,
  batch,
  PlanarFreehandContourSegmentationTool,
} = cornerstoneTools;

setTitleAndDescription(
  'Contour Segmentation to Labelmap Segmentation on the Acquisition Plane',
  'This demonstration showcases the usage of PolySEG WASM module to convert a contour segmentation to a labelmap segmentation on two single images in their acquisition plane. Use the left viewport to draw a contour segmentation and then click on the button to convert it to a labelmap segmentation. The right viewport shows the labelmap segmentation.'
);

const { MouseBindings, KeyboardBindings } = csToolsEnums;
const { ViewportType } = Enums;

// Define a unique id for the display set
const displaySetId = 'PolySegWasmContourToLabelmapAcquisition:images';
const segmentationId = 'MY_SEGMENTATION_ID';

// ======== Set up page ======== //

const size = '512px';
const content = document.getElementById('content');

const inlineContainer = document.createElement('div');
inlineContainer.style.display = 'flex';
inlineContainer.style.alignItems = 'center';
inlineContainer.style.height = '40px';

// Append the container to the main content
content.appendChild(inlineContainer);

const viewportGrid = document.createElement('div');

viewportGrid.style.display = 'flex';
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

createInfoSection(content, { ordered: true })
  .addInstruction('Draw a contour segmentation on the left viewport')
  .addInstruction(
    'Click on the button to convert the contour segmentation to a labelmap segmentation'
  );

// ============================= //
let toolGroup1, toolGroup2;
let renderingEngine;
const toolGroupId1 = 'ToolGroup_Contour';
const toolGroupId2 = 'ToolGroup_Labelmap';
const viewportId1 = 'CT_SAGITTAL_CONTOUR';
const viewportId2 = 'CT_SAGITTAL_LABELMAP';

const segmentIndexes = [1, 2, 3, 4, 5];

addButtonToToolbar({
  title: 'Convert contour segmentation to labelmap segmentation',
  onClick: () => {
    const mask = segmentation.get(segmentationId);
    if (!mask) return;

    const output = renderingEngine.getViewport(viewportId2);
    const onOutput = mask.display.forViewport(output);
    // Asking for a labelmap runs the conversion. Choose it before opening
    // the eye so that the contour is never drawn here.
    batch(() => {
      onOutput.setRepresentation('Labelmap');
      onOutput.resetVisibility();
    });
  },
});

addDropdownToToolbar({
  labelText: 'Segment Index',
  options: { values: segmentIndexes, defaultValue: segmentIndexes[0] },
  onSelectedValueChange: (number) => {
    segmentation.segmentIndex.setActiveSegmentIndex(
      segmentationId,
      Number(number)
    );
  },
});

addLabelToToolbar({
  id: 'progress',
  title: 'Progress:',
  style: {
    paddingLeft: '10px',
  },
});

eventTarget.addEventListener(Enums.Events.WEB_WORKER_PROGRESS, (evt) => {
  const label = document.getElementById('progress');

  const { progress } = evt.detail;
  label.innerHTML = `Progress: ${(progress * 1).toFixed(2)}%`;
});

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
  cornerstoneTools.addTool(PlanarFreehandContourSegmentationTool);

  toolGroup1 = ToolGroupManager.createToolGroup(toolGroupId1);
  toolGroup2 = ToolGroupManager.createToolGroup(toolGroupId2);

  addManipulationBindings(toolGroup1);
  addManipulationBindings(toolGroup2);

  // Manipulation Tools
  toolGroup1.addTool(PlanarFreehandContourSegmentationTool.toolName);

  toolGroup1.setToolActive(PlanarFreehandContourSegmentationTool.toolName, {
    bindings: [
      {
        mouseButton: MouseBindings.Primary,
      },
      {
        mouseButton: MouseBindings.Primary, // Shift + Left Click
        modifierKey: KeyboardBindings.Shift,
      },
    ],
  });

  // Get Cornerstone imageIds for the source data and fetch metadata into RAM
  // Get Cornerstone imageIds for the source data and fetch metadata into RAM
  const usImageId = await createImageIdsAndCacheMetaData({
    StudyInstanceUID: '1.2.840.113663.1500.1.248223208.1.1.20110323.105903.687',
    SeriesInstanceUID:
      '1.2.840.113663.1500.1.248223208.2.1.20110323.105903.687',
    SOPInstanceUID: '1.2.840.113663.1500.1.248223208.3.10.20110323.110423.875',
    wadoRsRoot: 'https://d14fa38qiwhyfd.cloudfront.net/dicomweb',
  });

  const mgImageIds = await createImageIdsAndCacheMetaData({
    StudyInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.4792.2001.105216574054253895819671475627',
    SeriesInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.4792.2001.326862698868700146219088322924',
    wadoRsRoot: 'https://d14fa38qiwhyfd.cloudfront.net/dicomweb',
  });
  const imageIds = [usImageId[0], mgImageIds[0]];

  // Instantiate a rendering engine
  const renderingEngineId = 'myRenderingEngine';
  renderingEngine = new RenderingEngine(renderingEngineId);

  const viewportInputArray = [
    {
      viewportId: viewportId1,
      type: ViewportType.PLANAR,
      element: element1,
    },
    {
      viewportId: viewportId2,
      type: ViewportType.PLANAR,
      element: element2,
    },
  ];

  renderingEngine.setViewports(viewportInputArray);

  toolGroup1.addViewport(viewportId1, renderingEngineId);
  toolGroup2.addViewport(viewportId2, renderingEngineId);

  displaySetRegistry.add(displaySetId, {
    imageIds,
  });

  const viewport1: PlanarViewport = renderingEngine.getViewport(viewportId1);
  await viewport1.setDisplaySets({
    displaySetId,
    options: { initialImageIdIndex: 0 },
  });

  const viewport2: PlanarViewport = renderingEngine.getViewport(viewportId2);
  await viewport2.setDisplaySets({
    displaySetId,
    options: { initialImageIdIndex: 0 },
  });

  cornerstoneTools.utilities.stackContextPrefetch.enable(element1);
  // Both views match the scope. With 'source', they use the Contour supplied here.
  await segmentation.addSegmentations([
    {
      segmentationId,
      representation: {
        // The type of segmentation
        type: csToolsEnums.SegmentationRepresentations.Contour,
      },
    },
  ]);

  // The right viewport shows the same images, so it would draw the contour
  // at once. Keep it hidden there until the user converts it.
  const mask = segmentation.get(segmentationId);
  mask.display.forViewport(viewport2).setVisible(false);

  // Render the image
  renderingEngine.renderViewports([viewportId1, viewportId2]);
}

run();
