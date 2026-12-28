import {
  Enums,
  RenderingEngine,
  imageLoader,
  volumeLoader,
  displaySetRegistry,
  utilities,
} from '@cornerstonejs/core';
import type { PlanarViewport } from '@cornerstonejs/core';
import * as cornerstoneTools from '@cornerstonejs/tools';
import {
  createImageIdsAndCacheMetaData,
  initDemo,
  addDropdownToToolbar,
  addButtonToToolbar,
  setTitleAndDescription,
  getLocalUrl,
  addSegmentIndexDropdown,
} from '../../../../utils/demo/helpers';
import {
  ONNXSegmentationController,
  MarkerIncludeTool,
  MarkerExcludeTool,
  BoxPromptTool,
} from '@cornerstonejs/ai';

const { ViewportType, OrientationAxis } = Enums;
const { MouseBindings, SegmentationRepresentations, Events, KeyboardBindings } =
  cornerstoneTools.Enums;
const { segmentation } = cornerstoneTools;

setTitleAndDescription(
  'Basic Single-Viewport AI Segmentation',
  'Click a structure to include it, Ctrl+click to exclude a part, or draw a box. The mask of the model is a preview: press Enter to accept it or Escape to reject it. Undo takes back the last prediction or decision. The page also shows the time that the model takes.'
);

// Logging elements and function
const logs = [];
function mlLogger(logName, ...args) {
  console.log(logName, ...args);
  const element = document.getElementById(logName);
  if (!element) {
    return;
  }
  if (logName === 'status') {
    logs.push(args.join(' '));
    if (logs.length > 5) {
      logs.splice(0, 1);
    }
    element.innerText = logs.join('\n');
    return;
  }
  element.innerText = args.join(' ');
}

// Model configuration for segmentation
const models = {
  sam_b: [
    {
      name: 'sam-b-encoder',
      url: 'https://huggingface.co/schmuell/sam-b-fp16/resolve/b64d0347d4d2cafd9a4e43b38853d6b5daa319fb/sam_vit_b_01ec64.encoder-fp16.onnx',
      size: 180,
      key: 'encoder',
    },
    {
      name: 'sam-b-decoder',
      url: 'https://huggingface.co/schmuell/sam-b-fp16/resolve/b64d0347d4d2cafd9a4e43b38853d6b5daa319fb/sam_vit_b_01ec64.decoder.onnx',
      size: 17,
      key: 'decoder',
    },
  ],
};

const ai = new ONNXSegmentationController({
  models,
  modelName: 'sam_b',
  listeners: [mlLogger],
});

ai.enabled = true;

const toolGroupId = 'DEFAULT_TOOLGROUP_ID';
const renderingEngineId = 'myRenderingEngine';
const volumeId = 'volumeId';
const stackDisplaySetId = 'SAMClientSide:stack';
const volumeDisplaySetId = 'SAMClientSide:volume';

let renderingEngine: RenderingEngine;
let viewport;
let activeViewport;
const currentViewportMode = 'stack' as 'stack' | 'volume';

// Tools to include: MarkerInclude, MarkerExclude, BoxPrompt, plus pan/zoom/scroll
const MarkerIncludeToolName = ONNXSegmentationController.MarkerInclude;
const MarkerExcludeToolName = ONNXSegmentationController.MarkerExclude;
const BoxPromptToolName = ONNXSegmentationController.BoxPrompt;

// Add the base tools we need
cornerstoneTools.addTool(cornerstoneTools.PanTool);
cornerstoneTools.addTool(cornerstoneTools.ZoomTool);
cornerstoneTools.addTool(cornerstoneTools.StackScrollTool);
for (const Tool of [MarkerIncludeTool, MarkerExcludeTool, BoxPromptTool]) {
  cornerstoneTools.addTool(Tool);
}

// Create a tool group and add the needed tools
const toolGroup =
  cornerstoneTools.ToolGroupManager.createToolGroup(toolGroupId);

toolGroup.addTool(cornerstoneTools.ZoomTool.toolName);
toolGroup.addTool(cornerstoneTools.StackScrollTool.toolName);
toolGroup.addTool(cornerstoneTools.PanTool.toolName);
// MarkerInclude - a probe variant
toolGroup.addTool(MarkerIncludeToolName, {
  getTextLines: () => null,
});
toolGroup.setToolActive(MarkerIncludeToolName, {
  bindings: [
    { mouseButton: MouseBindings.Primary },
    { mouseButton: MouseBindings.Primary, modifierKey: KeyboardBindings.Shift },
  ],
});

// MarkerExclude - a probe variant with right-click
toolGroup.addTool(MarkerExcludeToolName, {
  getTextLines: () => null,
});
toolGroup.setToolActive(MarkerExcludeToolName, {
  bindings: [
    { mouseButton: MouseBindings.Primary, modifierKey: KeyboardBindings.Ctrl },
  ],
});

for (const [toolName, color] of [
  [MarkerIncludeToolName, 'rgb(0, 255, 0)'],
  [MarkerExcludeToolName, 'rgb(255, 0, 0)'],
]) {
  cornerstoneTools.annotation.setDefaultStyle(toolName, {
    color,
    colorHighlighted: color,
    colorSelected: color,
  });
}

// BoxPrompt - a rectangle ROI variant with Ctrl+click
toolGroup.addTool(BoxPromptToolName, {
  getTextLines: () => null,
});
toolGroup.setToolActive(BoxPromptToolName, {
  bindings: [{ mouseButton: MouseBindings.Primary }],
});

// Pan (middle or Ctrl+drag)
toolGroup.setToolActive(cornerstoneTools.PanTool.toolName, {
  bindings: [{ mouseButton: MouseBindings.Auxiliary }],
});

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

addButtonToToolbar({
  title: 'Clear',
  onClick: () => {
    ai.clear(activeViewport);
    viewport.render();
  },
});

addButtonToToolbar({
  title: 'Remove Points',
  onClick: () => {
    // Get all prompt annotations and remove them
    ai.removePromptAnnotationsWithCache(activeViewport);
  },
});
// Ask for the preview on each click. A prediction, Undo and Redo open another one.
addButtonToToolbar({
  title: 'Accept',
  onClick: () => segmentation.getPreview(viewport)?.accept(),
});
addButtonToToolbar({
  title: 'Reject',
  onClick: () => segmentation.getPreview(viewport)?.reject(),
});
addButtonToToolbar({
  title: 'Undo',
  onClick: () => utilities.HistoryMemo.DefaultHistoryMemo.undo(),
});
addButtonToToolbar({
  title: 'Redo',
  onClick: () => utilities.HistoryMemo.DefaultHistoryMemo.redo(),
});
// The same with the keyboard, for the focused viewport.
cornerstoneTools.hotkeys.bind(content);
const segmentationId = 'segmentationId';

addSegmentIndexDropdown(segmentationId);

const viewportId = 'CURRENT_VIEWPORT';

addDropdownToToolbar({
  options: {
    values: [MarkerIncludeToolName, MarkerExcludeToolName, BoxPromptToolName],
    defaultValue: MarkerIncludeToolName,
  },
  onSelectedValueChange: (nameAsStringOrNumber) => {
    const name = String(nameAsStringOrNumber);

    // Disable all AI tools first
    toolGroup.setToolDisabled(MarkerIncludeToolName);
    toolGroup.setToolDisabled(MarkerExcludeToolName);
    toolGroup.setToolDisabled(BoxPromptToolName);

    // Enable the selected tool
    toolGroup.setToolActive(name, {
      bindings: [{ mouseButton: MouseBindings.Primary }],
    });
  },
});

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
    viewportInput.defaultOptions.orientation = OrientationAxis.AXIAL;
  }

  renderingEngine.setViewports([viewportInput]);
  toolGroup.addViewport(viewportId, renderingEngineId);

  const imageIds = await createAndLoadData();

  if (currentViewportMode === 'stack') {
    displaySetRegistry.add(stackDisplaySetId, {
      imageIds,
    });
    viewport = renderingEngine.getViewport<PlanarViewport>(viewportId);
    await viewport.setDisplaySets({ displaySetId: stackDisplaySetId });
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

  activeViewport = viewport;
  await ai.initModel();
  ai.initViewport(viewport);

  viewport.element.addEventListener(Events.KEY_DOWN, (evt) => {
    const { key, repeat, altKey, ctrlKey, metaKey } = evt.detail;
    if (key === 'n' && !repeat && !altKey && !ctrlKey && !metaKey) {
      evt.preventDefault();
      ai.interpolateScroll(viewport, 1);
    }
  });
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
