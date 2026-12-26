import type { Types, PlanarViewport } from '@cornerstonejs/core';
import {
  Enums,
  RenderingEngine,
  displaySetRegistry,
  cache,
  getEffectiveRenderBackend,
  metaData,
  setRenderBackend,
  utilities,
} from '@cornerstonejs/core';
import cornerstoneDICOMImageLoader from '@cornerstonejs/dicom-image-loader';
import * as cornerstoneTools from '@cornerstonejs/tools';

import {
  initDemo,
  setTitleAndDescription,
  addButtonToToolbar,
  addToggleButtonToToolbar,
  addDropdownToToolbar,
} from '../../../../utils/demo/helpers';
import { prefetchMetadataInformation } from '../../../../utils/demo/helpers/convertMultiframeImageIds';

const {
  PanTool,
  WindowLevelTool,
  ZoomTool,
  StackScrollTool,
  ToolGroupManager,
  Enums: csToolsEnums,
} = cornerstoneTools;

const { MouseBindings } = csToolsEnums;
const { ViewportType, VOILUTFunctionType } = Enums;

// This is for debugging purposes
console.warn(
  'Click on index.ts to open source code for this example --------->'
);

// ======== Set up page ======== //
setTitleAndDescription(
  'VOI LUT Function and VOI LUT Sequence (local DICOM)',
  'Drop a local DICOM P10 file (or pick one) to inspect how its VOI is applied. ' +
    'Shows VOI LUT Function (0028,1056) - LINEAR, LINEAR_EXACT and SIGMOID - and, ' +
    'when the file carries a VOI LUT Sequence (0028,3010), lets you compare the ' +
    'sequence against a plain window.'
);

const renderingEngineId = 'VOI_LUT_RENDERING_ENGINE';
const viewportId = 'VOI_LUT_STACK';
const toolGroupId = 'VOI_LUT_TOOL_GROUP';

const content = document.getElementById('content');

const instructions = document.createElement('p');
instructions.innerText =
  'Left click drag: window level | Middle drag: pan | Right drag: zoom';
content.appendChild(instructions);

const form = document.createElement('form');
form.style.marginBottom = '10px';
const fileInput = document.createElement('input');
fileInput.type = 'file';
fileInput.accept = '.dcm,application/dicom';
form.appendChild(fileInput);
content.appendChild(form);

const layout = document.createElement('div');
layout.style.display = 'flex';
layout.style.flexDirection = 'row';
content.appendChild(layout);

const element = document.createElement('div');
element.id = 'cornerstone-element';
element.style.width = '512px';
element.style.height = '512px';
element.style.border = '1px dashed #999';
element.oncontextmenu = (e) => e.preventDefault();
layout.appendChild(element);

const info = document.createElement('div');
info.style.marginLeft = '20px';
info.style.fontFamily = 'monospace';
info.style.whiteSpace = 'pre';
info.innerText = 'Drop a DICOM file on the viewport, or use the file picker.';
layout.appendChild(info);

// ============================= //

let renderingEngine: RenderingEngine;
let viewport: PlanarViewport;
let currentImageId: string;
// Kept here so that the inversion survives a reload of the image, which the CPU
// toggle does, and so both pipelines are compared in the same state
let invertRequested = false;

/**
 * (Re)creates the stack viewport.
 */
function createViewport() {
  renderingEngine.enableElement({
    viewportId,
    type: ViewportType.PLANAR,
    element,
    defaultOptions: {
      background: [0.2, 0, 0.2] as Types.Point3,
    },
  });

  viewport = renderingEngine.getViewport(viewportId) as PlanarViewport;

  ToolGroupManager.getToolGroup(toolGroupId).addViewport(
    viewportId,
    renderingEngineId
  );
}

/**
 * Renders everything that decides how the VOI is applied for the loaded image:
 * the window from the file, the VOI LUT Function, the VOI LUT Sequence (if any)
 * and what the viewport ended up using.
 */
function updateInfo() {
  if (!currentImageId) {
    return;
  }

  const voiLutModule = metaData.get('voiLutModule', currentImageId) || {};
  const properties = viewport.getEffectiveDisplaySetAppearance(viewportId);
  const state = viewport.getVOILUTState();
  if (!properties || !state) {
    return;
  }
  // image.voiLUT is the normalized VOI LUT Sequence the loader attached
  const voiLUT = cache.getImage(currentImageId)?.voiLUT;

  const lines = [
    `rendering            : ${
      getEffectiveRenderBackend() === 'cpu' ? 'CPU fallback' : 'GPU (vtk.js)'
    }`,
    `windowCenter (0028,1050): ${voiLutModule.windowCenter ?? '-'}`,
    `windowWidth  (0028,1051): ${voiLutModule.windowWidth ?? '-'}`,
    `VOILUTFunction (0028,1056): ${voiLutModule.voiLUTFunction ?? '(absent)'}`,
    `VOI LUT Sequence (0028,3010): ${
      voiLUT
        ? `${voiLUT.lut.length} entries, firstValueMapped ${
            voiLUT.firstValueMapped
          }, ${voiLUT.numBitsPerEntry ?? '?'} bits/entry`
        : '(absent)'
    }`,
    '',
    `viewport VOILUTFunction : ${state.VOILUTFunction}`,
    `viewport invert         : ${properties.invert ? 'yes' : 'no'}`,
    `viewport voiRange       : ${
      properties.voiRange
        ? `${properties.voiRange.lower.toFixed(
            2
          )} .. ${properties.voiRange.upper.toFixed(2)}`
        : '-'
    }`,
    `voiRange source         : ${
      !viewport.getDisplaySetAppearance(viewportId)?.voiRange
        ? 'metadata / VOI LUT'
        : 'set explicitly'
    }`,
    `applied VOI             : ${
      state.voiLUTSequenceApplied
        ? 'VOI LUT Sequence, stretched over voiRange'
        : `${state.VOILUTFunction} over voiRange`
    }`,
  ];

  info.innerText = lines.join('\n');
}

async function loadAndViewImage(imageId: string) {
  currentImageId = imageId;

  await prefetchMetadataInformation([imageId]);

  // A newer file was selected while this one was prefetching
  if (currentImageId !== imageId) {
    return;
  }

  displaySetRegistry.add(viewportId, { imageIds: [imageId] });
  await viewport.setDisplaySets({ displaySetId: viewportId });

  // A new stack starts from the state of the file, so put the requested
  // inversion back on the viewport
  if (invertRequested) {
    viewport.setDisplaySetAppearance({ invert: true });
  }

  viewport.render();
  updateInfo();
}

async function reloadCurrentImage() {
  if (!currentImageId) {
    return;
  }

  await loadAndViewImage(currentImageId);
}

fileInput.addEventListener('change', (evt: Event) => {
  const file = (evt.target as HTMLInputElement).files?.[0];

  if (!file) {
    return;
  }

  void loadAndViewImage(
    cornerstoneDICOMImageLoader.wadouri.fileManager.add(file)
  );
});

element.addEventListener('dragover', (evt: DragEvent) => {
  evt.stopPropagation();
  evt.preventDefault();
  evt.dataTransfer.dropEffect = 'copy';
});

element.addEventListener('drop', (evt: DragEvent) => {
  evt.stopPropagation();
  evt.preventDefault();

  const file = evt.dataTransfer.files[0];

  if (!file) {
    return;
  }

  void loadAndViewImage(
    cornerstoneDICOMImageLoader.wadouri.fileManager.add(file)
  );
});

// Keyed by the DICOM defined term of VOI LUT Function (0028,1056)
const voiLUTFunctions = {
  LINEAR: VOILUTFunctionType.LINEAR,
  LINEAR_EXACT: VOILUTFunctionType.LINEAR_EXACT,
  SIGMOID: VOILUTFunctionType.SAMPLED_SIGMOID,
};

addDropdownToToolbar({
  labelText: 'VOI LUT Function: ',
  options: {
    values: Object.keys(voiLUTFunctions),
    defaultValue: 'LINEAR',
  },
  onSelectedValueChange: (key) => {
    viewport.setDisplaySetAppearance({
      voiLUTFunction: voiLUTFunctions[key as keyof typeof voiLUTFunctions],
    });
    viewport.render();
    updateInfo();
  },
});

addButtonToToolbar({
  title: 'Back to the VOI LUT Sequence',
  onClick: () => {
    // resetProperties drops the requested VOI LUT Function and the
    // useVOILUTSequence choice, which opts back in to the VOI LUT Sequence
    viewport.resetDisplaySetAppearance();

    // resetProperties also puts the inversion back to the state of the file, so
    // keep the choice that the Invert toggle shows
    if (invertRequested) {
      viewport.setDisplaySetAppearance({ invert: true });
    }

    viewport.render();
    updateInfo();
  },
});

addButtonToToolbar({
  title: "Use the file's window instead",
  onClick: () => {
    const voiLutModule = metaData.get('voiLutModule', currentImageId) || {};
    const windowWidth = Array.isArray(voiLutModule.windowWidth)
      ? voiLutModule.windowWidth[0]
      : voiLutModule.windowWidth;
    const windowCenter = Array.isArray(voiLutModule.windowCenter)
      ? voiLutModule.windowCenter[0]
      : voiLutModule.windowCenter;

    if (windowWidth === undefined || windowCenter === undefined) {
      info.innerText = 'This file has no Window Center/Width to fall back to.';

      return;
    }

    // useVOILUTSequence: false is the opt out from the VOI LUT Sequence. A
    // function equal to the function of the file keeps the sequence, and an
    // explicit range alone would only stretch the curve of the sequence.
    const voiLUTFunction =
      viewport.getVOILUTState()?.VOILUTFunction ?? VOILUTFunctionType.LINEAR;
    const voiRange = utilities.windowLevel.toLowHighRange(
      Number(windowWidth),
      Number(windowCenter),
      voiLUTFunction
    );

    viewport.setDisplaySetAppearance({
      voiLUTFunction,
      useVOILUTSequence: false,
      voiRange,
    });
    viewport.render();
    updateInfo();
  },
});

// A VOI LUT Sequence and a sigmoid each put a curve on the actor, and a window
// level drag makes that curve again from the new window. The inversion belongs
// to the viewport and not to the curve, so it has to survive each rebuild. Use
// this toggle with a window level drag, on the GPU and on the CPU, to see that
// the inversion stays. A MONOCHROME1 file is inverted from the start, and the
// same rule holds for that inversion.
addToggleButtonToToolbar({
  title: 'Invert',
  defaultToggle: false,
  onClick: (toggle) => {
    invertRequested = toggle;
    viewport.setDisplaySetAppearance({ invert: toggle });
    viewport.render();
    updateInfo();
  },
});

addToggleButtonToToolbar({
  title: 'Use CPU rendering',
  defaultToggle: false,
  onClick: (toggle) => {
    setRenderBackend(toggle ? 'cpu' : 'gpu');

    // Rebuild the element so the engine re-registers the viewport for the new
    // pipeline. See createViewport.
    renderingEngine.disableElement(viewportId);
    createViewport();

    void reloadCurrentImage();
  },
});

/**
 * Runs the demo
 */
async function run() {
  await initDemo();

  cornerstoneTools.addTool(PanTool);
  cornerstoneTools.addTool(WindowLevelTool);
  cornerstoneTools.addTool(ZoomTool);
  cornerstoneTools.addTool(StackScrollTool);

  const toolGroup = ToolGroupManager.createToolGroup(toolGroupId);

  toolGroup.addTool(WindowLevelTool.toolName);
  toolGroup.addTool(PanTool.toolName);
  toolGroup.addTool(ZoomTool.toolName);
  toolGroup.addTool(StackScrollTool.toolName);

  toolGroup.setToolActive(WindowLevelTool.toolName, {
    bindings: [{ mouseButton: MouseBindings.Primary }],
  });
  toolGroup.setToolActive(PanTool.toolName, {
    bindings: [{ mouseButton: MouseBindings.Auxiliary }],
  });
  toolGroup.setToolActive(ZoomTool.toolName, {
    bindings: [{ mouseButton: MouseBindings.Secondary }],
  });
  toolGroup.setToolActive(StackScrollTool.toolName, {
    bindings: [{ mouseButton: MouseBindings.Wheel }],
  });

  renderingEngine = new RenderingEngine(renderingEngineId);

  createViewport();

  element.addEventListener(
    Enums.Events.DISPLAY_SET_APPEARANCE_CHANGED,
    updateInfo
  );
}

run();
