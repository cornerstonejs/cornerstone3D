import { hotkeys } from '@cornerstonejs/tools';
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
  addButtonToToolbar,
  addDropdownToToolbar,
  addManipulationBindings,
  contourSegmentationToolBindings,
} from '../../../../utils/demo/helpers';
import * as cornerstoneTools from '@cornerstonejs/tools';

// This is for debugging purposes
console.warn(
  'Click on index.ts to open source code for this example --------->'
);

const {
  PlanarFreehandContourSegmentationTool,
  PlanarFreehandROITool,
  SplineContourSegmentationTool,
  SplineROITool,
  LivewireContourSegmentationTool,
  LivewireContourTool,
  ToolGroupManager,
  Enums: csToolsEnums,
  segmentation,
} = cornerstoneTools;

const { ViewportType, InterpolationType } = Enums;

// Define a unique id for the volume
const volumeName = 'CT_VOLUME_ID'; // Id of the volume less loader prefix
const volumeLoaderScheme = 'cornerstoneStreamingImageVolume'; // Loader id which defines which volume loader to use
const volumeId = `${volumeLoaderScheme}:${volumeName}`; // VolumeId with loader id + volume id
const renderingEngineId = 'myRenderingEngine';
const stackDisplaySetId = 'interpolationContourSegmentation:stack';
const volumeDisplaySetId = 'interpolationContourSegmentation:volume';
let renderingEngine;
const viewportIds = ['CT_ACQUISITION', 'CT_SAGITTAL'];
const viewports = [];
const segmentationIdStack = `SEGMENTATION_ID_STACK`;
const segmentationIdVolume = `SEGMENTATION_ID_VOLUME`;
const segmentationIds = [segmentationIdStack, segmentationIdVolume];
let frameOfReferenceUID;

const interpolationTools = new Map<string, any>();
const interpolation = {
  enabled: true,
  showInterpolationPolyline: true,
};

const configuration = {
  interpolation,
};

interpolationTools.set('SplineInterpolation', {
  baseTool: SplineContourSegmentationTool.toolName,
  configuration,
});
interpolationTools.set('FreeformInterpolation', {
  baseTool: PlanarFreehandContourSegmentationTool.toolName,
  configuration,
  passive: true,
});
interpolationTools.set('LivewireInterpolation', {
  baseTool: LivewireContourSegmentationTool.toolName,
  configuration,
});
interpolationTools.set('LivewireInterpolationNearest3', {
  baseTool: LivewireContourSegmentationTool.toolName,
  configuration: {
    ...interpolation,
    interpolation: { ...interpolation, nearestEdge: 3 },
  },
});
interpolationTools.set('LivewireInterpolationNearest3RepeatInterpolation', {
  baseTool: LivewireContourSegmentationTool.toolName,
  configuration: {
    ...configuration,
    interpolation: { enabled: true, nearestEdge: 3, repeatInterpolation: true },
  },
});
interpolationTools.set(PlanarFreehandContourSegmentationTool.toolName, {
  passive: true,
});

const interpolationToolName = [...interpolationTools.keys()][0];

const segmentIndexes = [1, 2, 3, 4, 5];

// ======== Set up page ======== //
setTitleAndDescription(
  'Contour Freehand Annotation Tool',
  'Here we demonstrate how to use the Contour Freehand Annotation Tool to draw 2D closed ROIs'
);

const size = '800px';
const content = document.getElementById('content');
hotkeys.bind(content, { Enter: acceptCurrent });
const viewportGrid = document.createElement('div');

viewportGrid.style.display = 'flex';
viewportGrid.style.display = 'flex';
viewportGrid.style.flexDirection = 'row';
viewportGrid.style.flexWrap = 'wrap';

const element1 = document.createElement('div');
const element2 = document.createElement('div');
element1.style.width = size;
element1.style.height = size;
element1.style.flexShrink = '0';
element2.style.width = size;
element2.style.height = size;
element2.style.flexShrink = '0';

// Disable right click context menu so we can have right click tool
element1.oncontextmenu = (e) => e.preventDefault();
element2.oncontextmenu = (e) => e.preventDefault();

viewportGrid.appendChild(element1);
viewportGrid.appendChild(element2);

content.appendChild(viewportGrid);

addDropdownToToolbar({
  labelText: 'Segment Index',
  options: { values: segmentIndexes, defaultValue: segmentIndexes[0] },
  onSelectedValueChange: (nameAsStringOrNumber) => {
    updateActiveSegmentIndex(Number(nameAsStringOrNumber));
  },
});

const toolsNames = [
  ...interpolationTools.keys(),
  PlanarFreehandROITool.toolName,
  SplineContourSegmentationTool.toolName,
  SplineROITool.toolName,
  LivewireContourSegmentationTool.toolName,
  LivewireContourTool.toolName,
];
let selectedToolName = toolsNames[0];

addDropdownToToolbar({
  options: { values: toolsNames, defaultValue: selectedToolName },
  onSelectedValueChange: (newSelectedToolNameAsStringOrNumber) => {
    const newSelectedToolName = String(newSelectedToolNameAsStringOrNumber);
    for (const toolGroupId of toolGroupIds) {
      const toolGroup = ToolGroupManager.getToolGroup(toolGroupId);

      // Set the new tool active
      toolGroup.setToolActive(newSelectedToolName, {
        bindings: contourSegmentationToolBindings,
      });

      // Set the old tool passive
      toolGroup.setToolPassive(selectedToolName, {
        removeAllBindings: contourSegmentationToolBindings,
      });
    }
    selectedToolName = <string>newSelectedToolName;
  },
});

addButtonToToolbar({
  title: 'Accept All',
  onClick: () => {
    for (const segmentationId of segmentationIds) {
      cornerstoneTools.utilities.contours.acceptAutogeneratedInterpolations(
        { FrameOfReferenceUID: frameOfReferenceUID },
        {
          recordHistory: true,
          segmentIndex:
            segmentation.segmentIndex.getActiveSegmentIndex(segmentationId),
          segmentationId,
          // Could also specify only for the active tool, but that doesn't seem useful here.
        }
      );
    }
    renderingEngine.render();
  },
});

function acceptCurrent() {
  viewports.forEach((viewport) => {
    for (const segmentationId of segmentationIds) {
      cornerstoneTools.utilities.contours.acceptAutogeneratedInterpolations(
        { viewport },
        {
          recordHistory: true,
          segmentIndex:
            segmentation.segmentIndex.getActiveSegmentIndex(segmentationId),
          segmentationId,
          sliceIndex: viewport.getSliceIndex(),
        }
      );
    }
  });

  renderingEngine.render();
}

addButtonToToolbar({
  title: 'Accept Current',
  onClick: acceptCurrent,
});

const instructions = document.createElement('p');
instructions.innerText = `
Drawing:

- Left click and drag to draw a contour.
- The default label will be assigned or you can select any label from label list (dropdown).
- Draw a contour in one slice and move to another slice (skip some slice in between) and draw contour there. After drawing the second contour, the interpolated contours will be created in intermediate slices.
- To create the interpolated contour there should be at least 1 or more slices in between manually drawn contours and the contours should be assigned with same label.
- Interpolated contours will not be created if more than one contour with same label is on a single slice.

--- Example:
-- 1) draw the contour in slice 1
-- 2) draw another contour in slice 5 with same label drawn in slice 1.
-- 3) check interpolated contours are created in intermediate slices.

Editing:
- Left click and drag on the line of an existing contour to edit it.
- Check related contours are adjusted based on the edited contour. If you are editing the interpolated contour then that contour will be considered as manually drawn.

Deleting:
- When manually drawn contour is deleted, then it will delete other interpolated contours connected to this contour.
- If the deleted the contour is in between two slices having manually drawn contours with same label, interpolated contours will be regenerated to connect those contours.
`;

content.append(instructions);

let shouldInterpolate = true;
function addToggleInterpolationButton(toolGroupIds) {
  addButtonToToolbar({
    title: 'Toggle interpolation',
    onClick: () => {
      shouldInterpolate = !shouldInterpolate;

      toolGroupIds.forEach((toolGroupId) => {
        const toolGroup = ToolGroupManager.getToolGroup(toolGroupId);
        toolGroup.setToolConfiguration(interpolationToolName, {
          interpolation: {
            enabled: shouldInterpolate,
          },
        });
      });
    },
  });
}

const toolGroupIds = ['STACK_TOOL_GROUP_ID', 'VOLUME_TOOL_GROUP_ID'];

/** Adds the bindings for the tool group  */
function addBindings(toolGroupId) {
  const toolGroup = ToolGroupManager.createToolGroup(toolGroupId);
  addManipulationBindings(toolGroup);

  // Add the tools to the tool group

  for (const [toolName, config] of interpolationTools.entries()) {
    if (config.baseTool) {
      toolGroup.addToolInstance(
        toolName,
        config.baseTool,
        config.configuration
      );
    } else {
      toolGroup.addTool(toolName, config.configuration);
    }
    if (config.passive) {
      // This can be applied during add/remove contours
      toolGroup.setToolPassive(toolName);
    }
  }
  toolGroup.addTool(PlanarFreehandROITool.toolName);
  toolGroup.addTool(SplineContourSegmentationTool.toolName);
  toolGroup.addTool(SplineROITool.toolName);
  toolGroup.addTool(LivewireContourSegmentationTool.toolName);
  toolGroup.addTool(LivewireContourTool.toolName);

  // Set the initial state of the tools.
  toolGroup.setToolActive(interpolationToolName, {
    bindings: contourSegmentationToolBindings,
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
  cornerstoneTools.addTool(PlanarFreehandContourSegmentationTool);
  cornerstoneTools.addTool(PlanarFreehandROITool);
  cornerstoneTools.addTool(SplineContourSegmentationTool);
  cornerstoneTools.addTool(SplineROITool);
  cornerstoneTools.addTool(LivewireContourSegmentationTool);
  cornerstoneTools.addTool(LivewireContourTool);

  // Define a tool group, which defines how mouse events map to tool commands for
  // Any viewport using the group
  addBindings(toolGroupIds[0]);
  addBindings(toolGroupIds[1]);
  // set up toggle interpolation tool button.
  addToggleInterpolationButton(toolGroupIds);

  // Get Cornerstone imageIds and fetch metadata into RAM
  const stackImageIds = await createImageIdsAndCacheMetaData({
    StudyInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.334240657131972136850343327463',
    SeriesInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.226151125820845824875394858561',
    wadoRsRoot: 'https://d14fa38qiwhyfd.cloudfront.net/dicomweb',
  });

  const volumeImageIds = await createImageIdsAndCacheMetaData({
    StudyInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.334240657131972136850343327463',
    SeriesInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.226151125820845824875394858561',
    wadoRsRoot: 'https://d14fa38qiwhyfd.cloudfront.net/dicomweb',
  });

  // Instantiate a rendering engine
  renderingEngine = new RenderingEngine(renderingEngineId);

  // Create an acquisition and a sagittal viewport
  const viewportInputArray = [
    {
      viewportId: viewportIds[0],
      type: ViewportType.PLANAR,
      element: element1,
      defaultOptions: {
        background: <Types.Point3>[0.2, 0, 0.2],
      },
    },
    {
      viewportId: viewportIds[1],
      type: ViewportType.PLANAR,
      element: element2,
      defaultOptions: {
        orientation: Enums.OrientationAxis.SAGITTAL,
        background: <Types.Point3>[0.2, 0, 0.2],
      },
    },
  ];

  renderingEngine.setViewports(viewportInputArray);

  // Set the tool group on the viewport
  viewportIds.forEach((viewportId, index) => {
    console.log(
      'Setting tool group/viewport id',
      index,
      viewportId,
      toolGroupIds[index]
    );
    ToolGroupManager.getToolGroup(toolGroupIds[index]).addViewport(
      viewportId,
      renderingEngineId
    );
  });

  // Define a volume in memory
  const volume = await volumeLoader.createAndCacheVolume(volumeId, {
    imageIds: volumeImageIds,
  });

  // Get the viewports that were just created
  const acquisitionViewport: PlanarViewport = renderingEngine.getViewport(
    viewportIds[0]
  );
  const sagittalViewport: PlanarViewport = renderingEngine.getViewport(
    viewportIds[1]
  );

  // Set the stack on the viewport
  displaySetRegistry.add(stackDisplaySetId, {
    imageIds: stackImageIds,
  });

  await acquisitionViewport.setDisplaySets({
    displaySetId: stackDisplaySetId,
    options: { initialImageIdIndex: 0 },
  });
  viewports.push(acquisitionViewport);
  acquisitionViewport.setViewState({
    displayArea: {
      imageArea: [0.9, 0.9],
    },
  });
  acquisitionViewport.setDisplaySetAppearance(stackDisplaySetId, {
    interpolationType: InterpolationType.NEAREST,
  });

  // Set the volume to load
  volume.load();

  // Set the volume on the viewport
  displaySetRegistry.add(volumeDisplaySetId, {
    imageIds: volumeImageIds,
    volumeId,
  });

  await sagittalViewport.setDisplaySets({
    displaySetId: volumeDisplaySetId,
  });
  viewports.push(sagittalViewport);

  // Render the image
  renderingEngine.renderViewports(viewportIds);

  // Both views match the scope of each segmentation. Each view keeps its own
  // collection below and, with 'source', uses the Contour supplied here.
  for (const [index, segmentationId] of segmentationIds.entries()) {
    segmentation.addSegmentations([
      {
        segmentationId,
        collectionId: segmentationId,
        representation: {
          type: csToolsEnums.SegmentationRepresentations.Contour,
        },
      },
    ]);
    const viewport = renderingEngine.getViewport(viewportIds[index]);
    const view = cornerstoneTools.context.forViewport(viewport);
    view.configure({
      collections: { [segmentationId]: 'edit' },
      activeSegmentationId: segmentationId,
    });
  }

  frameOfReferenceUID = sagittalViewport.getFrameOfReferenceUID();
}

function updateActiveSegmentIndex(segmentIndex: number): void {
  for (const segmentationId of segmentationIds) {
    segmentation.segmentIndex.setActiveSegmentIndex(
      segmentationId,
      segmentIndex
    );
  }
}

run();
