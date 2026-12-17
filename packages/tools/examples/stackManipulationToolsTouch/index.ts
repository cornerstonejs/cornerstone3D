import type { PlanarViewport, Types } from '@cornerstonejs/core';
import {
  RenderingEngine,
  Enums,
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
  StackScrollTool,
  ZoomTool,
  ToolGroupManager,
  Enums: csToolsEnums,
} = cornerstoneTools;

const { ViewportType } = Enums;
const { MouseBindings } = csToolsEnums;
const displaySetId = 'stackManipulationToolsTouch:ct';

// ======== Set up page ======== //
setTitleAndDescription(
  'Touch navigation',
  'Pan, zoom, adjust the window and scroll through the series using touch gestures.'
);

document.body.style.overflow = 'hidden';
document.body.style.touchAction = 'none';

const content = document.getElementById('content');
const element = document.createElement('div');

// Disable right click context menu so we can have right click tools
element.oncontextmenu = (e) => e.preventDefault();

element.id = 'cornerstone-element';
element.style.width = '100vw';
element.style.height = '300px';
document.body.style.margin = '0';

content.appendChild(element);

const instructions = document.createElement('p');
instructions.innerText = `
 One finger will change WW/WL,
 Two fingers will allow for pan/zoom,
 Three fingers will allow for stack scrolling
`;

content.append(instructions);
// ============================= //

element.addEventListener(csToolsEnums.Events.TOUCH_SWIPE, (evt: Event) => {
  const swiped = document.createElement('p');
  swiped.innerText = `Swiped: ${(<CustomEvent>evt).detail.swipe}`;
  content.append(swiped);
  setTimeout(() => {
    swiped.remove();
  }, 1000);
});

element.addEventListener(csToolsEnums.Events.TOUCH_TAP, (evt) => {
  const tapped = document.createElement('p');
  tapped.innerText = `Tapped: ${(<CustomEvent>evt).detail.taps}`;
  content.append(tapped);
  setTimeout(() => {
    tapped.remove();
  }, 1000);
});
/**
 * Runs the demo
 */
async function run() {
  // Init Cornerstone and related libraries
  await initDemo();

  const toolGroupId = 'STACK_TOOL_GROUP_ID';

  // Add tools to Cornerstone3D
  cornerstoneTools.addTool(PanTool);
  cornerstoneTools.addTool(WindowLevelTool);
  cornerstoneTools.addTool(StackScrollTool);
  cornerstoneTools.addTool(ZoomTool);

  // Define a tool group, which defines how mouse events map to tool commands for
  // Any viewport using the group
  const toolGroup = ToolGroupManager.createToolGroup(toolGroupId);

  // Add tools to the tool group
  toolGroup.addTool(WindowLevelTool.toolName);
  toolGroup.addTool(PanTool.toolName);
  toolGroup.addTool(ZoomTool.toolName);
  toolGroup.addTool(StackScrollTool.toolName);

  // Set the initial state of the tools, here all tools are active and bound to
  // Different mouse inputs
  toolGroup.setToolActive(ZoomTool.toolName, {
    bindings: [{ numTouchPoints: 2 }],
  });
  toolGroup.setToolActive(StackScrollTool.toolName, {
    bindings: [{ numTouchPoints: 3 }],
  });
  toolGroup.setToolActive(WindowLevelTool.toolName, {
    bindings: [
      {
        mouseButton: MouseBindings.Primary, // Left Click
      },
    ],
  });

  // Get Cornerstone imageIds and fetch metadata into RAM
  const imageIds = await createImageIdsAndCacheMetaData({
    StudyInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.334240657131972136850343327463',
    SeriesInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.226151125820845824875394858561',
    wadoRsRoot: 'https://d14fa38qiwhyfd.cloudfront.net/dicomweb',
  });

  // Instantiate a rendering engine
  const renderingEngineId = 'myRenderingEngine';
  const renderingEngine = new RenderingEngine(renderingEngineId);

  // Create a stack viewport
  const viewportId = 'CT_STACK';
  const viewportInput = {
    viewportId,
    type: ViewportType.PLANAR,
    element,
    defaultOptions: {
      background: <Types.Point3>[0.2, 0, 0.2],
    },
  };

  renderingEngine.enableElement(viewportInput);

  // Set the tool group on the viewport
  toolGroup.addViewport(viewportId, renderingEngineId);

  // Get the stack viewport that was created
  const viewport = renderingEngine.getViewport<PlanarViewport>(viewportId);

  // Define a stack containing a single image
  const stack = [imageIds[0], imageIds[1], imageIds[2]];

  // Set the stack on the viewport
  displaySetRegistry.add(displaySetId, {
    imageIds: stack,
  });

  await viewport.setDisplaySets({
    displaySetId,
    options: { initialImageIdIndex: 0 },
  });

  // Render the image
  viewport.render();
}

run();
