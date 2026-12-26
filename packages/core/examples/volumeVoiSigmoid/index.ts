import type { PlanarViewport, Types } from '@cornerstonejs/core';
import {
  RenderingEngine,
  Enums,
  volumeLoader,
  getRenderingEngine,
  displaySetRegistry,
} from '@cornerstonejs/core';
import {
  initDemo,
  createImageIdsAndCacheMetaData,
  setTitleAndDescription,
  addButtonToToolbar,
  addLabelToToolbar,
  addToggleButtonToToolbar,
} from '../../../../utils/demo/helpers';

import * as cornerstoneTools from '@cornerstonejs/tools';

const {
  WindowLevelTool,
  ToolGroupManager,
  Enums: csToolsEnums,
} = cornerstoneTools;

const { MouseBindings } = csToolsEnums;
const toolGroupId = 'CT_VOLUME_TOOLS';
const renderingEngineId = 'myRenderingEngine';
const viewportId = 'CT_SAGITTAL_VOLUME';

// This is for debugging purposes
console.warn(
  'Click on index.ts to open source code for this example --------->'
);

const { ViewportType } = Enums;
const displaySetId = 'volumeVoiSigmoid:ct';

// ======== Set up page ======== //
setTitleAndDescription(
  'Sigmoid VOI on a sagittal reformat',
  'Compare the two curves at WW 1000 and WC -300. Look for differences in the lung and bone. Drag to change the window.'
);

const voiRange = { lower: -800, upper: 200 };

function getViewport() {
  return getRenderingEngine(renderingEngineId)?.getViewport<PlanarViewport>(
    viewportId
  );
}

function updateVoiLabel() {
  const appearance = getViewport()?.getDisplaySetAppearance(displaySetId);
  if (!appearance?.voiRange) {
    return;
  }
  const {
    voiLUTFunction,
    invert,
    voiRange: { lower, upper },
  } = appearance;
  voiLabel.textContent = `${voiLUTFunction} · WW ${Math.round(upper - lower)} / WC ${Math.round((upper + lower) / 2)}${invert ? ' · inverted' : ''}`;
}

function setCurve(voiLUTFunction: Enums.VOILUTFunctionType) {
  const viewport = getViewport();
  if (!viewport) {
    return;
  }
  viewport.setDisplaySetAppearance(displaySetId, { voiLUTFunction, voiRange });
  viewport.render();
  updateVoiLabel();
}

addButtonToToolbar({
  title: 'Set Linear VOI',
  onClick: () => setCurve(Enums.VOILUTFunctionType.LINEAR),
});
addButtonToToolbar({
  title: 'Set Sigmoid VOI',
  onClick: () => setCurve(Enums.VOILUTFunctionType.SAMPLED_SIGMOID),
});
addToggleButtonToToolbar({
  id: 'invert',
  title: 'Invert',
  defaultToggle: false,
  onClick: (invert) => {
    const viewport = getViewport();
    viewport?.setDisplaySetAppearance(displaySetId, { invert });
    viewport?.render();
    updateVoiLabel();
  },
});
const voiLabel = addLabelToToolbar({
  id: 'voiState',
  title: 'Loading…',
  style: { paddingLeft: '10px' },
});

const content = document.getElementById('content');
const element = document.createElement('div');
element.id = 'cornerstone-element';
element.style.width = '512px';
element.style.height = '512px';

content.appendChild(element);
// ============================= //

/**
 * Runs the demo
 */
async function run() {
  // Init Cornerstone and related libraries
  await initDemo();

  cornerstoneTools.addTool(WindowLevelTool);
  // Define a tool group, which defines how mouse events map to tool commands for
  // Any viewport using the group
  const toolGroup = ToolGroupManager.createToolGroup(toolGroupId);

  // Add the tools to the tool group
  toolGroup.addTool(WindowLevelTool.toolName);

  // Set the initial state of the tools, here we set one tool active on left click.
  // This means left click will draw that tool.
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
  const renderingEngine = new RenderingEngine(renderingEngineId);

  // Create a sagittal viewport
  const viewportInput = {
    viewportId,
    type: ViewportType.PLANAR,
    element,
    defaultOptions: {
      orientation: Enums.OrientationAxis.SAGITTAL,
      background: [0.2, 0, 0.2] as Types.Point3,
    },
  };

  renderingEngine.enableElement(viewportInput);
  toolGroup.addViewport(viewportId, renderingEngineId);

  const viewport = renderingEngine.getViewport<PlanarViewport>(viewportId);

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

  // Set the volume on the viewport
  displaySetRegistry.add(displaySetId, {
    imageIds,
    volumeId,
  });

  await viewport.setDisplaySets({ displaySetId });

  element.addEventListener(
    Enums.Events.DISPLAY_SET_APPEARANCE_CHANGED,
    updateVoiLabel
  );
  setCurve(Enums.VOILUTFunctionType.LINEAR);
}

run();
