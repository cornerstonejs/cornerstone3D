import type { PlanarViewport, Types } from '@cornerstonejs/core';
import {
  RenderingEngine,
  Enums,
  getRenderingEngine,
  volumeLoader,
  displaySetRegistry,
} from '@cornerstonejs/core';
import {
  initDemo,
  createImageIdsAndCacheMetaData,
  setTitleAndDescription,
  addButtonToToolbar,
  addSliderToToolbar,
  ctVoiRange,
} from '../../../../utils/demo/helpers';
import { ctPresentation } from '../../../../utils/demo/helpers/volumePresentationRecipes';
import * as cornerstoneTools from '@cornerstonejs/tools';

// This is for debugging purposes
console.warn(
  'Click on index.ts to open source code for this example --------->'
);

const { ViewportType } = Enums;

// ======== Constants ======= //
const renderingEngineId = 'myRenderingEngine';
const acquisitionViewportId = 'CT_ACQUISITION';
const acquisitionViewportId2 = 'CT_ACQUISITION_2';
const acquisitionViewportId3 = 'CT_ACQUISITION_3';
const stackDisplaySetId = 'sharpening:stack';
const stackDisplaySetId2 = 'sharpening:stack2';
const stackDisplaySetId3 = 'sharpening:stack3';
const volumeDisplaySetId = 'sharpening:volume';
const sagittalViewportId = 'CT_SAGITTAL';
const toolGroupId = 'myToolGroup';

// ======== Set up page ======== //
setTitleAndDescription(
  'Image sharpening',
  'Compare Laplacian sharpening on acquired images and a reconstruction.'
);

const content = document.getElementById('content');
const viewportsContainer = document.createElement('div');
viewportsContainer.style.display = 'flex';
viewportsContainer.style.flexDirection = 'row';
viewportsContainer.style.gap = '10px';

content.appendChild(viewportsContainer);

// Create the first acquisition viewport element
const acquisitionElement = document.createElement('div');
acquisitionElement.id = 'cornerstone-acquisition-element';
acquisitionElement.style.width = '400px';
acquisitionElement.style.height = '400px';

viewportsContainer.appendChild(acquisitionElement);

// Create the second acquisition viewport element
const acquisitionElement2 = document.createElement('div');
acquisitionElement2.id = 'cornerstone-acquisition-element-2';
acquisitionElement2.style.width = '400px';
acquisitionElement2.style.height = '400px';

viewportsContainer.appendChild(acquisitionElement2);

// Create the third acquisition viewport element
const acquisitionElement3 = document.createElement('div');
acquisitionElement3.id = 'cornerstone-acquisition-element-3';
acquisitionElement3.style.width = '400px';
acquisitionElement3.style.height = '400px';

viewportsContainer.appendChild(acquisitionElement3);

// Create the sagittal viewport element
const sagittalElement = document.createElement('div');
sagittalElement.id = 'cornerstone-sagittal-element';
sagittalElement.style.width = '400px';
sagittalElement.style.height = '400px';

viewportsContainer.appendChild(sagittalElement);

// Disable right-click context menu on all viewport elements
[
  acquisitionElement,
  acquisitionElement2,
  acquisitionElement3,
  sagittalElement,
].forEach((element) => {
  element.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    return false;
  });
});

// Add labels
const acquisitionLabel = document.createElement('div');
acquisitionLabel.innerText = 'Image 1';
acquisitionLabel.style.textAlign = 'center';
acquisitionLabel.style.marginTop = '10px';
acquisitionElement.appendChild(acquisitionLabel);

const acquisitionLabel2 = document.createElement('div');
acquisitionLabel2.innerText = 'Image 2';
acquisitionLabel2.style.textAlign = 'center';
acquisitionLabel2.style.marginTop = '10px';
acquisitionElement2.appendChild(acquisitionLabel2);

const acquisitionLabel3 = document.createElement('div');
acquisitionLabel3.innerText = 'Image 3';
acquisitionLabel3.style.textAlign = 'center';
acquisitionLabel3.style.marginTop = '10px';
acquisitionElement3.appendChild(acquisitionLabel3);

const sagittalLabel = document.createElement('div');
sagittalLabel.innerText = 'Reconstruction';
sagittalLabel.style.textAlign = 'center';
sagittalLabel.style.marginTop = '10px';
sagittalElement.appendChild(sagittalLabel);

const info = document.createElement('div');
content.appendChild(info);

const sharpeningInfo = document.createElement('div');
info.appendChild(sharpeningInfo);
sharpeningInfo.innerText = 'Sharpening: 0%';

// Add interaction instructions
const instructionsContainer = document.createElement('div');
instructionsContainer.style.marginTop = '20px';
instructionsContainer.style.padding = '10px';
instructionsContainer.style.backgroundColor = '#f0f0f0';
instructionsContainer.style.borderRadius = '5px';
content.appendChild(instructionsContainer);

const instructionsTitle = document.createElement('h3');
instructionsTitle.innerText = 'Interaction Instructions:';
instructionsTitle.style.marginTop = '0';
instructionsContainer.appendChild(instructionsTitle);

const instructionsList = document.createElement('ul');
instructionsList.style.marginTop = '10px';
instructionsList.innerHTML = `
  <li><strong>Left Click + Drag:</strong> Stack Scroll (navigate through slices)</li>
  <li><strong>Right Click + Drag:</strong> Zoom In/Out</li>
  <li><strong>Middle Click + Drag:</strong> Pan (move the image)</li>
  <li><strong>Mouse Wheel:</strong> Stack Scroll (navigate through slices)</li>
  <li><strong>Sharpening Slider:</strong> Adjust image sharpening (0-300%)</li>
`;
instructionsContainer.appendChild(instructionsList);

// Add sharpening slider with a unique ID so we can reference it later
addSliderToToolbar({
  id: 'sharpening-slider',
  title: 'Sharpening',
  range: [0, 300],
  defaultValue: 0,
  onSelectedValueChange: (percent) => {
    const value = Number(percent);
    // Get the rendering engine
    const renderingEngine = getRenderingEngine(renderingEngineId);

    // Update acquisition viewport 1
    const acquisitionViewport = renderingEngine.getViewport<PlanarViewport>(
      acquisitionViewportId
    );

    if (acquisitionViewport) {
      acquisitionViewport.setDisplaySetAppearance(stackDisplaySetId, {
        sharpening: value / 100, // Convert percentage to decimal
      });
      acquisitionViewport.render();
    }

    // Update acquisition viewport 2
    const acquisitionViewport2 = renderingEngine.getViewport<PlanarViewport>(
      acquisitionViewportId2
    );

    if (acquisitionViewport2) {
      acquisitionViewport2.setDisplaySetAppearance(stackDisplaySetId2, {
        sharpening: value / 100, // Convert percentage to decimal
      });
      acquisitionViewport2.render();
    }

    // Update acquisition viewport 3
    const acquisitionViewport3 = renderingEngine.getViewport<PlanarViewport>(
      acquisitionViewportId3
    );

    if (acquisitionViewport3) {
      acquisitionViewport3.setDisplaySetAppearance(stackDisplaySetId3, {
        sharpening: value / 100, // Convert percentage to decimal
      });
      acquisitionViewport3.render();
    }

    // Update the sagittal viewport
    const sagittalViewport =
      renderingEngine.getViewport<PlanarViewport>(sagittalViewportId);

    if (sagittalViewport) {
      sagittalViewport.setDisplaySetAppearance(volumeDisplaySetId, {
        sharpening: value / 100, // Convert percentage to decimal
      });
      sagittalViewport.render();
    }

    sharpeningInfo.innerText = `Sharpening: ${value}%`;
  },
});

addButtonToToolbar({
  title: 'Reset',
  onClick: () => {
    // Reset the slider value
    const slider = document.getElementById(
      'sharpening-slider'
    ) as HTMLInputElement;
    if (slider) {
      slider.value = '0';
    }

    // Get the rendering engine
    const renderingEngine = getRenderingEngine(renderingEngineId);

    // Reset acquisition viewport 1
    const acquisitionViewport = renderingEngine.getViewport<PlanarViewport>(
      acquisitionViewportId
    );

    if (acquisitionViewport) {
      acquisitionViewport.setDisplaySetAppearance(stackDisplaySetId, {
        sharpening: 0,
      });
      acquisitionViewport.resetDisplaySetAppearance(stackDisplaySetId);
      acquisitionViewport.render();
    }

    // Reset acquisition viewport 2
    const acquisitionViewport2 = renderingEngine.getViewport<PlanarViewport>(
      acquisitionViewportId2
    );

    if (acquisitionViewport2) {
      acquisitionViewport2.setDisplaySetAppearance(stackDisplaySetId2, {
        sharpening: 0,
      });
      acquisitionViewport2.resetDisplaySetAppearance(stackDisplaySetId2);
      acquisitionViewport2.render();
    }

    // Reset acquisition viewport 3
    const acquisitionViewport3 = renderingEngine.getViewport<PlanarViewport>(
      acquisitionViewportId3
    );

    if (acquisitionViewport3) {
      acquisitionViewport3.setDisplaySetAppearance(stackDisplaySetId3, {
        sharpening: 0,
      });
      acquisitionViewport3.resetDisplaySetAppearance(stackDisplaySetId3);
      acquisitionViewport3.render();
    }

    // Reset the sagittal viewport
    const sagittalViewport =
      renderingEngine.getViewport<PlanarViewport>(sagittalViewportId);

    if (sagittalViewport) {
      sagittalViewport.setDisplaySetAppearance(volumeDisplaySetId, {
        sharpening: 0,
      });
      sagittalViewport.resetDisplaySetAppearance(volumeDisplaySetId);
      sagittalViewport.render();
    }

    sharpeningInfo.innerText = 'Sharpening: 0%';
  },
});

/**
 * Runs the demo
 */
async function run() {
  // Init Cornerstone and related libraries
  await initDemo();

  // Initialize cornerstone tools
  const { ToolGroupManager, StackScrollTool, ZoomTool, PanTool } =
    cornerstoneTools;

  // Add tools to Cornerstone3D
  cornerstoneTools.addTool(StackScrollTool);
  cornerstoneTools.addTool(ZoomTool);
  cornerstoneTools.addTool(PanTool);

  // Get Cornerstone imageIds and fetch metadata into RAM for first series
  const imageIds = await createImageIdsAndCacheMetaData({
    StudyInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.334240657131972136850343327463',
    SeriesInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.226151125820845824875394858561',
    wadoRsRoot: 'https://d14fa38qiwhyfd.cloudfront.net/dicomweb',
  });

  // Get imageIds for second series
  const imageIds2 = await createImageIdsAndCacheMetaData({
    StudyInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.99.1071.55651399101931177647030363790032',
    SeriesInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.99.1071.87075509829481869121008947712950',
    wadoRsRoot: 'https://d14fa38qiwhyfd.cloudfront.net/dicomweb',
  });

  // Get imageIds for third series
  const imageIds3 = await createImageIdsAndCacheMetaData({
    StudyInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.1.84416332615988066829602832830236187384',
    SeriesInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.1.73259459389408720224591489579010582581',
    wadoRsRoot: 'https://d14fa38qiwhyfd.cloudfront.net/dicomweb',
  });

  // Instantiate a rendering engine
  const renderingEngine = new RenderingEngine(renderingEngineId);

  // Create the viewports
  const viewportInputArray = [
    {
      viewportId: acquisitionViewportId,
      type: ViewportType.PLANAR,
      element: acquisitionElement,
      defaultOptions: {
        background: [0.2, 0, 0.2] as Types.Point3,
      },
    },
    {
      viewportId: acquisitionViewportId2,
      type: ViewportType.PLANAR,
      element: acquisitionElement2,
      defaultOptions: {
        background: [0.2, 0, 0.2] as Types.Point3,
      },
    },
    {
      viewportId: acquisitionViewportId3,
      type: ViewportType.PLANAR,
      element: acquisitionElement3,
      defaultOptions: {
        background: [0.2, 0, 0.2] as Types.Point3,
      },
    },
    {
      viewportId: sagittalViewportId,
      type: ViewportType.PLANAR,
      element: sagittalElement,
      defaultOptions: {
        orientation: Enums.OrientationAxis.SAGITTAL,
        background: [0.2, 0, 0.2] as Types.Point3,
      },
    },
  ];

  renderingEngine.setViewports(viewportInputArray);

  // Get the first acquisition viewport
  const acquisitionViewport = renderingEngine.getViewport<PlanarViewport>(
    acquisitionViewportId
  );

  // Set the stack on the viewport
  displaySetRegistry.add(stackDisplaySetId, {
    imageIds,
  });

  await acquisitionViewport.setDisplaySets({
    displaySetId: stackDisplaySetId,
    options: { initialImageIdIndex: 0 },
  });

  // Set the VOI range
  acquisitionViewport.setDisplaySetAppearance(stackDisplaySetId, {
    voiRange: ctVoiRange,
  });

  // Render the first acquisition viewport
  acquisitionViewport.render();

  // Get the second acquisition viewport
  const acquisitionViewport2 = renderingEngine.getViewport<PlanarViewport>(
    acquisitionViewportId2
  );

  // Set the stack on the second viewport
  displaySetRegistry.add(stackDisplaySetId2, {
    imageIds: imageIds2,
  });

  await acquisitionViewport2.setDisplaySets({
    displaySetId: stackDisplaySetId2,
    options: { initialImageIdIndex: 0 },
  });

  // Set the VOI range with custom window/level for this viewport
  acquisitionViewport2.setDisplaySetAppearance(stackDisplaySetId2, {
    voiRange: {
      lower: 2000 - 4100 / 2, // Level - Window/2
      upper: 2000 + 4100 / 2, // Level + Window/2
    },
  });

  // Render the second acquisition viewport
  acquisitionViewport2.render();

  // Get the third acquisition viewport
  const acquisitionViewport3 = renderingEngine.getViewport<PlanarViewport>(
    acquisitionViewportId3
  );

  // Set the stack on the third viewport
  displaySetRegistry.add(stackDisplaySetId3, {
    imageIds: imageIds3,
  });

  await acquisitionViewport3.setDisplaySets({
    displaySetId: stackDisplaySetId3,
    options: { initialImageIdIndex: 0 },
  });

  // Set the VOI range with custom window/level for this viewport
  acquisitionViewport3.setDisplaySetAppearance(stackDisplaySetId3, {
    voiRange: {
      lower: 5393 - 1751 / 2, // Level - Window/2
      upper: 5393 + 1751 / 2, // Level + Window/2
    },
  });

  // Render the third acquisition viewport
  acquisitionViewport3.render();

  // Get the sagittal viewport
  const sagittalViewport =
    renderingEngine.getViewport<PlanarViewport>(sagittalViewportId);

  // Define a unique id for the volume
  const volumeName = 'CT_VOLUME_ID';
  const volumeLoaderScheme = 'cornerstoneStreamingImageVolume';
  const volumeId = `${volumeLoaderScheme}:${volumeName}`;

  // Define a volume in memory
  const volume = await volumeLoader.createAndCacheVolume(volumeId, {
    imageIds,
  });

  // Set the volume to load
  volume.load();

  // Set the volume on the viewport
  displaySetRegistry.add(volumeDisplaySetId, {
    imageIds,
    volumeId,
  });

  await sagittalViewport.setDisplaySets({
    displaySetId: volumeDisplaySetId,
  });
  sagittalViewport.setDisplaySetAppearance(
    volumeDisplaySetId,
    ctPresentation()
  );

  // Render the sagittal viewport
  sagittalViewport.render();

  // Create a tool group
  const toolGroup = ToolGroupManager.createToolGroup(toolGroupId);

  // Add all viewports to the tool group
  toolGroup.addViewport(acquisitionViewportId, renderingEngineId);
  toolGroup.addViewport(acquisitionViewportId2, renderingEngineId);
  toolGroup.addViewport(acquisitionViewportId3, renderingEngineId);
  toolGroup.addViewport(sagittalViewportId, renderingEngineId);

  // Add all tools to the tool group
  toolGroup.addTool(StackScrollTool.toolName);
  toolGroup.addTool(ZoomTool.toolName);
  toolGroup.addTool(PanTool.toolName);

  // Set up tool bindings
  // Left click (Primary) - Stack Scroll
  toolGroup.setToolActive(StackScrollTool.toolName, {
    bindings: [{ mouseButton: cornerstoneTools.Enums.MouseBindings.Primary }],
  });

  // Right click (Secondary) - Zoom
  toolGroup.setToolActive(ZoomTool.toolName, {
    bindings: [{ mouseButton: cornerstoneTools.Enums.MouseBindings.Secondary }],
  });

  // Middle click (Auxiliary/Middle) - Pan
  toolGroup.setToolActive(PanTool.toolName, {
    bindings: [{ mouseButton: cornerstoneTools.Enums.MouseBindings.Auxiliary }],
  });

  // Mouse wheel - Stack Scroll
  toolGroup.setToolActive(StackScrollTool.toolName, {
    bindings: [{ mouseButton: cornerstoneTools.Enums.MouseBindings.Wheel }],
  });
}

run();
