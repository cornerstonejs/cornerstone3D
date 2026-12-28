import {
  Enums,
  RenderingEngine,
  imageLoader,
  volumeLoader,
  displaySetRegistry,
} from '@cornerstonejs/core';
import type { PlanarViewport } from '@cornerstonejs/core';
import * as cornerstoneTools from '@cornerstonejs/tools';
import {
  createImageIdsAndCacheMetaData,
  initDemo,
  addToggleButtonToToolbar,
  addSliderToToolbar,
  setTitleAndDescription,
  getLocalUrl,
  addSegmentIndexDropdown,
} from '../../../../utils/demo/helpers';
import { LabelmapSlicePropagationTool } from '@cornerstonejs/ai';

const { MouseBindings, SegmentationRepresentations, KeyboardBindings } =
  cornerstoneTools.Enums;
const { ViewportType, OrientationAxis } = Enums;

const { segmentation } = cornerstoneTools;
const { segmentation: segmentationUtils } = cornerstoneTools.utilities;
const currentViewportMode = 'stack' as 'stack' | 'volume';

setTitleAndDescription(
  'Segment Assistant',
  'Segment Assistant for Segmentation'
);

addSliderToToolbar({
  title: 'Brush Size',
  range: [5, 50],
  defaultValue: 25,
  onSelectedValueChange: (valueAsStringOrNumber) => {
    const value = Number(valueAsStringOrNumber);
    segmentationUtils.setBrushSizeForToolGroup(toolGroupId, value);
  },
});

addToggleButtonToToolbar({
  title: 'Toggle Enable',
  onClick: () => {
    const currentToolConfiguration = toolGroup.getToolConfiguration(
      LabelmapSlicePropagationTool.toolName
    ) as { enabled?: boolean };
    toolGroup.setToolConfiguration(LabelmapSlicePropagationTool.toolName, {
      ...currentToolConfiguration,
      enabled: !currentToolConfiguration.enabled,
      sourceViewportId: activeViewport.id,
    });
  },
});

const toolGroupId = 'DEFAULT_TOOLGROUP_ID';
const renderingEngineId = 'myRenderingEngine';
const volumeId = 'volumeId';
const stackDisplaySetId = 'autoSegmentAI:stack';
const volumeDisplaySetId = 'autoSegmentAI:volume';

let renderingEngine: RenderingEngine;
let viewport: PlanarViewport;
let activeViewport;

// Add the base tools we need
cornerstoneTools.addTool(cornerstoneTools.PanTool);
cornerstoneTools.addTool(cornerstoneTools.ZoomTool);
cornerstoneTools.addTool(cornerstoneTools.StackScrollTool);
cornerstoneTools.addTool(LabelmapSlicePropagationTool);
cornerstoneTools.addTool(cornerstoneTools.ProbeTool); // Needed as a base for MarkerInclude/Exclude
cornerstoneTools.addTool(cornerstoneTools.RectangleROITool); // Base for BoxPrompt
cornerstoneTools.addTool(cornerstoneTools.BrushTool); // Base for BoxPrompt
// Create a tool group and add the needed tools
const toolGroup =
  cornerstoneTools.ToolGroupManager.createToolGroup(toolGroupId);

toolGroup.addTool(cornerstoneTools.ZoomTool.toolName);
toolGroup.addTool(cornerstoneTools.StackScrollTool.toolName);
toolGroup.addTool(cornerstoneTools.PanTool.toolName);
toolGroup.addTool(cornerstoneTools.ProbeTool.toolName);
toolGroup.addTool(LabelmapSlicePropagationTool.toolName);

toolGroup.addToolInstance(
  'CircularBrush',
  cornerstoneTools.BrushTool.toolName,
  {
    activeStrategy: 'FILL_INSIDE_CIRCLE',
    preview: {
      enabled: true,
    },
    useCenterSegmentIndex: true,
  }
);

// Pan (middle or Ctrl+drag)
toolGroup.setToolActive(cornerstoneTools.PanTool.toolName, {
  bindings: [{ mouseButton: MouseBindings.Auxiliary }],
});
toolGroup.setToolPassive(cornerstoneTools.ProbeTool.toolName, {});

// Zoom (right mouse)
toolGroup.setToolActive(cornerstoneTools.ZoomTool.toolName, {
  bindings: [
    { mouseButton: MouseBindings.Secondary },
    { mouseButton: MouseBindings.Wheel, modifierKey: KeyboardBindings.Ctrl },
  ],
});

// Stack Scroll (mouse wheel or Alt+drag)
toolGroup.setToolActive(cornerstoneTools.StackScrollTool.toolName, {
  bindings: [{ mouseButton: MouseBindings.Wheel }],
});
toolGroup.setToolActive('CircularBrush', {
  bindings: [{ mouseButton: MouseBindings.Primary }],
});

const content = document.getElementById('content');
const viewportContainer = document.createElement('div');
viewportContainer.style.width = '512px';
viewportContainer.style.height = '512px';
viewportContainer.style.position = 'relative';
content.appendChild(viewportContainer);

// Logging elements on the page
const encoderLatency = document.createElement('div');
encoderLatency.id = 'encoder';
content.appendChild(encoderLatency);

const decoderLatency = document.createElement('div');
decoderLatency.id = 'decoder';
content.appendChild(decoderLatency);

const logDiv = document.createElement('div');
logDiv.id = 'status';
content.appendChild(logDiv);

// disable context menu
viewportContainer.oncontextmenu = () => false;

segmentationUtils.setBrushSizeForToolGroup(toolGroupId, 15);

const viewportId = 'CURRENT_VIEWPORT';
const segmentationId = 'segmentationId';

addSegmentIndexDropdown(segmentationId);

async function updateViewport() {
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

  if (renderingEngine) {
    // renderingEngine.destroy();
    segmentation.removeAllSegmentations();
  }

  renderingEngine = new RenderingEngine(renderingEngineId);

  const viewportInput: Parameters<RenderingEngine['enableElement']>[0] = {
    viewportId,
    element: viewportContainer,
    type: ViewportType.PLANAR,
    defaultOptions: {},
  };

  if (currentViewportMode === 'volume') {
    viewportInput.defaultOptions.orientation = OrientationAxis.SAGITTAL;
  }

  renderingEngine.setViewports([viewportInput]);
  toolGroup.addViewport(viewportId, renderingEngineId);

  const imageIds = await createAndLoadData();

  if (currentViewportMode === 'stack') {
    displaySetRegistry.add(stackDisplaySetId, {
      imageIds: imageIds.reverse().slice(50, 190),
    });
    viewport = renderingEngine.getViewport<PlanarViewport>(viewportId);
    await viewport.setDisplaySets({ displaySetId: stackDisplaySetId });

    cornerstoneTools.utilities.stackContextPrefetch.enable(viewportContainer);
    viewport.render();
  } else {
    // For sagittal, create volume and set it
    const volume = await volumeLoader.createAndCacheVolume(volumeId, {
      imageIds,
    });
    volume.load();
    displaySetRegistry.add(volumeDisplaySetId, {
      imageIds,
      volumeId,
    });
    viewport = renderingEngine.getViewport<PlanarViewport>(viewportId);
    await viewport.setDisplaySets({
      displaySetId: volumeDisplaySetId,
    });
    viewport.render();
  }

  const segmentationImages =
    await imageLoader.createAndCacheDerivedLabelmapImages(imageIds);

  const segmentationImageIds = segmentationImages.map((image) => image.imageId);

  // The view matches the scope. With 'source', it uses the Labelmap supplied here.
  segmentation.addSegmentations([
    {
      segmentationId,
      representation: {
        type: SegmentationRepresentations.Labelmap,
        data: {
          imageIds: segmentationImageIds,
        },
      },
    },
  ]);
  // The viewport makes its only segmentation the active one, so the brush
  // paints into it. With several, choose one with
  // context.forViewport(viewport).configure({ activeSegmentationId }).

  activeViewport = viewport;
}

async function createAndLoadData() {
  const imageIdsFull = await createImageIdsAndCacheMetaData({
    StudyInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.334240657131972136850343327463',
    SeriesInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.226151125820845824875394858561',
    wadoRsRoot:
      getLocalUrl() || 'https://d14fa38qiwhyfd.cloudfront.net/dicomweb',
  });
  return imageIdsFull.reverse();
}

updateViewport();
