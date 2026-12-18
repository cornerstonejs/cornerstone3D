import type { PlanarViewport, Types } from '@cornerstonejs/core';
import type { Types as csToolTypes } from '@cornerstonejs/tools';
import {
  Enums,
  getRenderingEngine,
  RenderingEngine,
  displaySetRegistry,
} from '@cornerstonejs/core';
import * as cornerstoneTools from '@cornerstonejs/tools';
import {
  addButtonToToolbar,
  addDropdownToToolbar,
  createImageIdsAndCacheMetaData,
  initDemo,
  setTitleAndDescription,
  addManipulationBindings,
  contourSegmentationToolBindings,
} from '../../../../utils/demo/helpers';
const {
  add,
  subtract,
  intersect,
  xor,
  LogicalOperation,
  copy,
  deleteOperation,
} = cornerstoneTools.utilities.contourSegmentation;

// This is for debugging purposes
console.warn(
  'Click on index.ts to open source code for this example --------->'
);

const {
  SplineContourSegmentationTool,

  PlanarFreehandContourSegmentationTool,
  ToolGroupManager,
  Enums: csToolsEnums,
  segmentation,
} = cornerstoneTools;
const { ViewportType } = Enums;

// Define a unique id for the volume
const toolGroupId = 'STACK_TOOLGROUP_ID';

// Define a unique id for the volume
const renderingEngineId = 'myRenderingEngine';
const viewportIds = ['CT_STACK'];
const displaySetId = 'logicalOperators:stack';
const segmentationId = `SEGMENTATION_ID`;
let selectedOperation = LogicalOperation.Union;

// ======== Set up page ======== //

setTitleAndDescription(
  'Logical operations',
  'Here we demonstrate how to use logical operations to combine two segments in a new segment'
);

const size = '512px';
const content = document.getElementById('content');
const viewportGrid = document.createElement('div');

viewportGrid.style.display = 'flex';
viewportGrid.style.flexDirection = 'row';

const element1 = document.createElement('div');
const elements = [element1];

elements.forEach((element) => {
  element.style.width = size;
  element.style.height = size;

  // Disable right click context menu so we can have right click tool
  element.oncontextmenu = (e) => e.preventDefault();

  viewportGrid.appendChild(element);
});

content.appendChild(viewportGrid);

// ============================= //

const operationNames = [
  'Add',
  'Subtract',
  'Intersect',
  'XOR',
  'Copy',
  'Delete',
];

const Splines = {
  CatmullRomSplineROI: {
    splineType: SplineContourSegmentationTool.SplineTypes.CatmullRom,
  },
  LinearSplineROI: {
    splineType: SplineContourSegmentationTool.SplineTypes.Linear,
  },
  BSplineROI: {
    splineType: SplineContourSegmentationTool.SplineTypes.BSpline,
  },
};

const SplineToolNames = Object.keys(Splines);
const contourToolsNames = [
  ...SplineToolNames,
  PlanarFreehandContourSegmentationTool.toolName,
];
let selectedToolName = contourToolsNames[0];

const segmentIndices = [1, 2, 3, 4, 5];
let firstSegmentIndex = segmentIndices[0];
let secondSegmentIndex = segmentIndices[1];
let outputSegmentIndex = segmentIndices[0];

addDropdownToToolbar({
  labelText: 'Drawing segment',
  options: { values: segmentIndices, defaultValue: segmentIndices[0] },
  onSelectedValueChange: (nameAsStringOrNumber) => {
    const segmentIndex = Number(nameAsStringOrNumber);
    segmentation.segmentIndex.setActiveSegmentIndex(
      segmentationId,
      segmentIndex
    );
  },
});

addDropdownToToolbar({
  options: { values: contourToolsNames, defaultValue: selectedToolName },
  onSelectedValueChange: (newSelectedToolNameAsStringOrNumber) => {
    const newSelectedToolName = String(newSelectedToolNameAsStringOrNumber);
    const toolGroup = ToolGroupManager.getToolGroup(toolGroupId);

    // Set the old tool passive
    toolGroup.setToolPassive(selectedToolName);

    // Set the new tool active
    toolGroup.setToolActive(newSelectedToolName, {
      bindings: contourSegmentationToolBindings,
    });

    selectedToolName = <string>newSelectedToolName;
  },
});

addDropdownToToolbar({
  labelText: 'First segment',
  options: { values: segmentIndices, defaultValue: segmentIndices[0] },
  onSelectedValueChange: (nameAsStringOrNumber) => {
    firstSegmentIndex = Number(nameAsStringOrNumber);
  },
});

addDropdownToToolbar({
  options: { values: operationNames, defaultValue: selectedToolName },
  onSelectedValueChange: (selectedOperationName) => {
    const operationName = String(selectedOperationName);
    switch (operationName) {
      case 'Add':
        selectedOperation = LogicalOperation.Union;
        break;
      case 'Subtract':
        selectedOperation = LogicalOperation.Subtract;
        break;
      case 'Intersect':
        selectedOperation = LogicalOperation.Intersect;
        break;
      case 'XOR':
        selectedOperation = LogicalOperation.XOR;
        break;
      case 'Copy':
        selectedOperation = LogicalOperation.Copy;
        break;
      case 'Delete':
        selectedOperation = LogicalOperation.Delete;
        break;
    }
    // Enable/disable the second segment dropdown based on operation
    const secondDropdown = document.getElementById(
      'secondSegmentIndex'
    ) as HTMLSelectElement | null;
    if (secondDropdown) {
      if (
        selectedOperation === LogicalOperation.Copy ||
        selectedOperation === LogicalOperation.Delete
      ) {
        secondDropdown.disabled = true;
      } else {
        secondDropdown.disabled = false;
      }
    }

    // Enable/disable the output segment dropdown based on operation
    const outputDropDown = document.getElementById(
      'outputSegmentIndex'
    ) as HTMLSelectElement | null;
    if (outputDropDown) {
      if (selectedOperation === LogicalOperation.Delete) {
        outputDropDown.disabled = true;
      } else {
        outputDropDown.disabled = false;
      }
    }
  },
});

addDropdownToToolbar({
  id: 'secondSegmentIndex',
  labelText: 'Second segment',
  options: { values: segmentIndices, defaultValue: segmentIndices[1] },
  onSelectedValueChange: (nameAsStringOrNumber) => {
    secondSegmentIndex = Number(nameAsStringOrNumber);
  },
});

addDropdownToToolbar({
  id: 'outputSegmentIndex',
  labelText: '= Output segment',
  options: { values: segmentIndices, defaultValue: segmentIndices[0] },
  onSelectedValueChange: (nameAsStringOrNumber) => {
    outputSegmentIndex = Number(nameAsStringOrNumber);
  },
});

addButtonToToolbar({
  title: 'Apply operation',
  onClick: function () {
    performLogicalOperation(selectedOperation);
  },
});

function performLogicalOperation(operation: csToolTypes.LogicalOperation) {
  const viewport = getRenderingEngine(renderingEngineId).getViewport(
    viewportIds[0]
  );
  const view = cornerstoneTools.context.forViewport(viewport);
  const segmentationId = view.activeSegmentationId;
  if (!segmentationId) return;

  const first = { segmentationId, segmentIndex: firstSegmentIndex };
  const second = { segmentationId, segmentIndex: secondSegmentIndex };
  const result = {
    segmentationId,
    segmentIndex: outputSegmentIndex,
    viewport,
    recordHistory: true,
  };
  const combine = {
    [LogicalOperation.Union]: add,
    [LogicalOperation.Subtract]: subtract,
    [LogicalOperation.Intersect]: intersect,
    [LogicalOperation.XOR]: xor,
  };
  if (operation === LogicalOperation.Copy) copy(first, result);
  else if (operation === LogicalOperation.Delete)
    deleteOperation(first, { viewport, recordHistory: true });
  else combine[operation](first, second, result);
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
        defaultRepresentation: 'auto',
      },
    },
  });

  // Add tools to Cornerstone3D
  cornerstoneTools.addTool(SplineContourSegmentationTool);
  cornerstoneTools.addTool(PlanarFreehandContourSegmentationTool);

  const toolGroup = ToolGroupManager.createToolGroup(toolGroupId);
  addManipulationBindings(toolGroup);

  toolGroup.addTool(SplineContourSegmentationTool.toolName);
  toolGroup.addTool(PlanarFreehandContourSegmentationTool.toolName);

  toolGroup.addToolInstance(
    'CatmullRomSplineROI',
    SplineContourSegmentationTool.toolName,
    {
      spline: {
        type: SplineContourSegmentationTool.SplineTypes.CatmullRom,
      },
    }
  );

  toolGroup.addToolInstance(
    'LinearSplineROI',
    SplineContourSegmentationTool.toolName,
    {
      spline: {
        type: SplineContourSegmentationTool.SplineTypes.Linear,
      },
    }
  );

  toolGroup.addToolInstance(
    'BSplineROI',
    SplineContourSegmentationTool.toolName,
    {
      spline: {
        type: SplineContourSegmentationTool.SplineTypes.BSpline,
      },
    }
  );

  toolGroup.setToolActive(contourToolsNames[0], {
    bindings: contourSegmentationToolBindings,
  });

  // Spline curves may be converted into freehand contours when they overlaps (append/remove)
  toolGroup.setToolPassive(PlanarFreehandContourSegmentationTool.toolName, {
    removeAllBindings: contourSegmentationToolBindings,
  });

  // Get Cornerstone imageIds and fetch metadata into RAM
  const stackImageIds = await createImageIdsAndCacheMetaData({
    StudyInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.334240657131972136850343327463',
    SeriesInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.226151125820845824875394858561',
    wadoRsRoot: 'https://d14fa38qiwhyfd.cloudfront.net/dicomweb',
  });

  // Define a stack containing a single image
  const smallStackImageIds = [stackImageIds[0], stackImageIds[1]];

  // Instantiate a rendering engine
  const renderingEngine = new RenderingEngine(renderingEngineId);

  // Create a stack and a volume viewport
  const viewportInputArray = [
    {
      viewportId: viewportIds[0],
      type: ViewportType.PLANAR,
      element: elements[0],
      defaultOptions: {
        background: <Types.Point3>[0.2, 0, 0.2],
      },
    },
  ];

  renderingEngine.setViewports(viewportInputArray);

  // Set the tool group on the viewport
  viewportIds.forEach((viewportId) =>
    toolGroup.addViewport(viewportId, renderingEngineId)
  );

  // Get the viewports that were just created
  const stackViewport = renderingEngine.getViewport<PlanarViewport>(
    viewportIds[0]
  );

  // Set the stack on the viewport
  displaySetRegistry.add(displaySetId, {
    imageIds: smallStackImageIds,
  });

  await stackViewport.setDisplaySets({ displaySetId });

  // Render the image
  renderingEngine.renderViewports(viewportIds);

  // Render the image
  renderingEngine.render();

  // Add a segmentation for the contour annotations. The view matches the scope.
  // With 'auto', it uses the Contour supplied here.
  segmentation.addSegmentations([
    {
      segmentationId,
      representation: {
        type: csToolsEnums.SegmentationRepresentations.Contour,
      },
    },
  ]);

  segmentation.segmentIndex.setActiveSegmentIndex(segmentationId, 1);
}

run();
