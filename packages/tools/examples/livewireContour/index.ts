import type { PlanarViewport, Types } from '@cornerstonejs/core';
import {
  RenderingEngine,
  Enums,
  volumeLoader,
  displaySetRegistry,
} from '@cornerstonejs/core';
import {
  initDemo,
  createImageIdsAndCacheMetaData,
  setTitleAndDescription,
  createInfoSection,
  addManipulationBindings,
} from '../../../../utils/demo/helpers';
import { ctPresentation } from '../../../../utils/demo/helpers/volumePresentationRecipes';
import * as cornerstoneTools from '@cornerstonejs/tools';

// This is for debugging purposes
console.warn(
  'Click on index.ts to open source code for this example --------->'
);

const {
  LivewireContourTool,
  StackScrollTool,
  ToolGroupManager,
  Enums: csToolsEnums,
} = cornerstoneTools;

const { ViewportType, Events } = Enums;
const { MouseBindings } = csToolsEnums;
const renderingEngineId = 'myRenderingEngine';
const acquisitionViewportId = 'CT_ACQUISITION';
const stackDisplaySetId = 'livewireContour:stack';
const volumeDisplaySetId = 'livewireContour:ct';

// ======== Set up page ======== //
setTitleAndDescription(
  'Livewire Tool',
  'Interactive segmentation with intelligent scissors that uses Laplacian of Gaussian filter to find the shortest-path'
);

const content = document.getElementById('content');

const viewoprtsContainer = document.createElement('div');

Object.assign(viewoprtsContainer.style, {
  display: 'grid',
  height: '512px',
  gridTemplateColumns: '1fr 1fr 1fr',
  gap: '5px',
});

content.appendChild(viewoprtsContainer);

const createViewportElement = (id: string) => {
  const element = document.createElement('div');

  // Disable right click context menu so we can have right click tools
  element.oncontextmenu = (e) => e.preventDefault();

  element.id = id;
  viewoprtsContainer.appendChild(element);

  return element;
};

const acquisitionViewportElement = createViewportElement('axial-element');
const coronalViewportElement = createViewportElement('coronal-element');
const sagittalViewportElement = createViewportElement('sagittal-element');

cornerstoneTools.hotkeys.bind(content);

createInfoSection(content)
  .addInstruction('Axial, coronal and sagittal views')
  .addInstruction('Left click to use the livewire tool')
  .addInstruction('Middle click to use the pan tool')
  .addInstruction('Right click to use the zoom tool')
  .addInstruction('Press "escape" to cancel drawing');

// ============================= //

const toolGroupId = 'STACK_TOOL_GROUP_ID';

/**
 * Runs the demo
 */
async function run() {
  // Init Cornerstone and related libraries
  await initDemo();

  // Add tools to Cornerstone3D
  cornerstoneTools.addTool(LivewireContourTool);

  // Define a tool group, which defines how mouse events map to tool commands for
  // Any viewport using the group
  const toolGroup = ToolGroupManager.createToolGroup(toolGroupId);

  // Add the tools to the tool group
  toolGroup.addTool(LivewireContourTool.toolName);

  // Set the initial state of the tools
  toolGroup.setToolActive(LivewireContourTool.toolName, {
    bindings: [
      {
        mouseButton: MouseBindings.Primary, // Left Click
      },
    ],
  });
  addManipulationBindings(toolGroup);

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

  // Create the acquisition viewport
  const acquisitionViewportInput = {
    viewportId: acquisitionViewportId,
    type: ViewportType.PLANAR,
    element: acquisitionViewportElement,
    defaultOptions: {
      background: <Types.Point3>[0.2, 0.2, 0],
    },
  };

  renderingEngine.enableElement(acquisitionViewportInput);

  // Set the tool group on stack the viewport
  toolGroup.addViewport(acquisitionViewportId, renderingEngineId);

  // Get the acquisition viewport that was created
  const acquisitionViewport = renderingEngine.getViewport<PlanarViewport>(
    acquisitionViewportId
  );

  // Define a stack containing a few images
  const stackImageIds = imageIds.slice(0, 5);

  // Set the stack on the viewport
  displaySetRegistry.add(stackDisplaySetId, {
    imageIds: stackImageIds,
  });

  await acquisitionViewport.setDisplaySets({ displaySetId: stackDisplaySetId });

  // Render the image
  acquisitionViewport.render();

  // Define a unique id for the volume
  const volumeName = 'CT_VOLUME_ID'; // Id of the volume less loader prefix
  const volumeLoaderScheme = 'cornerstoneStreamingImageVolume'; // Loader id which defines which volume loader to use
  const volumeId = `${volumeLoaderScheme}:${volumeName}`; // VolumeId with loader id + volume id

  // Define a volume in memory
  const volume = await volumeLoader.createAndCacheVolume(volumeId, {
    imageIds,
  });

  // Set the volume to load
  volume.load();

  displaySetRegistry.add(volumeDisplaySetId, {
    imageIds,
    volumeId,
  });

  // Create the coronal viewport
  const coronalViewportId = 'CT_CORONAL';
  const coronalViewportInput = {
    viewportId: coronalViewportId,
    type: ViewportType.PLANAR,
    element: coronalViewportElement,
    defaultOptions: {
      orientation: Enums.OrientationAxis.CORONAL,
      background: <Types.Point3>[0.2, 0, 0.2],
    },
  };

  renderingEngine.enableElement(coronalViewportInput);

  // Set the tool group on stack the viewport
  toolGroup.addViewport(coronalViewportId, renderingEngineId);

  // Get the coronal viewport that was created
  const coronalViewport =
    renderingEngine.getViewport<PlanarViewport>(coronalViewportId);

  // Set the volume on the viewport
  await coronalViewport.setDisplaySets({
    displaySetId: volumeDisplaySetId,
  });
  coronalViewport.setDisplaySetAppearance(volumeDisplaySetId, ctPresentation());

  // Render the image
  coronalViewport.render();

  // Create the sagittal viewport
  const sagittalViewportId = 'CT_SAGITTAL';
  const sagittalViewportInput = {
    viewportId: sagittalViewportId,
    type: ViewportType.PLANAR,
    element: sagittalViewportElement,
    defaultOptions: {
      orientation: Enums.OrientationAxis.SAGITTAL,
      background: <Types.Point3>[0.2, 0, 0.2],
    },
  };

  renderingEngine.enableElement(sagittalViewportInput);

  // Set the tool group on stack the viewport
  toolGroup.addViewport(sagittalViewportId, renderingEngineId);

  // Get the sagittal viewport that was created
  const sagittalViewport =
    renderingEngine.getViewport<PlanarViewport>(sagittalViewportId);

  // Set the volume on the viewport
  await sagittalViewport.setDisplaySets({
    displaySetId: volumeDisplaySetId,
  });
  sagittalViewport.setDisplaySetAppearance(
    volumeDisplaySetId,
    ctPresentation()
  );

  // Render the image
  sagittalViewport.render();
}

run();
