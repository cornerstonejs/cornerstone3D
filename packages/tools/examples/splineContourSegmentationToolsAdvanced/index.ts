import type { PlanarViewport, Types } from '@cornerstonejs/core';
import {
  Enums,
  RenderingEngine,
  volumeLoader,
  displaySetRegistry,
} from '@cornerstonejs/core';
import * as cornerstoneTools from '@cornerstonejs/tools';
import {
  addButtonToToolbar,
  addSliderToToolbar,
  addDropdownToToolbar,
  addToggleButtonToToolbar,
  createImageIdsAndCacheMetaData,
  createInfoSection,
  initDemo,
  setTitleAndDescription,
} from '../../../../utils/demo/helpers';

// This is for debugging purposes
const renderingEngineId = 'myRenderingEngine';
console.warn(
  'Click on index.ts to open source code for this example --------->'
);

const {
  SplineContourSegmentationTool,

  PlanarFreehandContourSegmentationTool,
  ToolGroupManager,
  Enums: csToolsEnums,
  segmentation,
  ZoomTool,
  PanTool,
  StackScrollTool,
  TrackballRotateTool,
} = cornerstoneTools;
const { MouseBindings } = csToolsEnums;
const { ViewportType } = Enums;

// Define a unique id for the volume
const volumeName = 'CT_VOLUME_ID'; // Id of the volume less loader prefix
const volumeLoaderScheme = 'cornerstoneStreamingImageVolume'; // Loader id which defines which volume loader to use
const volumeId = `${volumeLoaderScheme}:${volumeName}`; // VolumeId with loader id + volume id
const stackDisplaySetId = 'splineContourSegmentationToolsAdvanced:stack';
const volumeDisplaySetId = 'splineContourSegmentationToolsAdvanced:volume';
const acquisitionToolGroupId = 'ACQUISITION_TOOLGROUP_ID';
const reformatToolGroupId = 'REFORMAT_TOOLGROUP_ID';
const numViewports = 3;
const viewportIds = ['CT_ACQUISITION', 'CT_CORONAL', 'CT_SAGITTAL'];
let segmentationSequenceId = 1;
const segmentationIds = [];
const segmentationsDropDownId = 'SEGMENTATION_DROPDOWN';
const segmentIndexes = [1, 2, 3, 4, 5];
const segmentVisibilityMap = new Map();
let activeSegmentationId = '';
let activeSegmentIndex = 1;

// ======== Set up page ======== //

setTitleAndDescription(
  'Advanced spline segmentation',
  'Draw spline contours in several views. Compare the styles of active and inactive segmentations.'
);

const size = '512px';
const content = document.getElementById('content');
const viewportGrid = document.createElement('div');

viewportGrid.style.display = 'flex';
viewportGrid.style.flexDirection = 'row';

const elements = new Array(numViewports);

for (let i = 0; i < numViewports; i++) {
  const element = document.createElement('div');

  element.oncontextmenu = () => false;
  element.style.width = size;
  element.style.height = size;
  elements[i] = element;

  viewportGrid.appendChild(element);
}

content.appendChild(viewportGrid);

createInfoSection(content)
  .addInstruction('Select a segmentation index')
  .addInstruction('Select a spline curve type')

  .addInstruction('Draw a spline curve on one or more viewports')
  .openNestedSection()
  .addInstruction('Left: axial/stack')
  .addInstruction('Right: coronal/volume')
  .addInstruction('Middle: sagittal/volume')
  .closeNestedSection()

  .addInstruction('Repeat the steps 1-3 as many times as you want')
  .addInstruction(
    'Notice that each segment index has a different color assigned to it'
  )

  .addInstruction('Change the style for the current segmentation')
  .openNestedSection()
  .addInstruction(
    'Change the style for both scenarios, active and inactive, as desired'
  )
  .closeNestedSection()

  .addInstruction('Click on "Add Segmentation"')
  .openNestedSection()
  .addInstruction('The new segmentation shall be the active one')
  .closeNestedSection()

  .addInstruction('Confirm the active/inactive style is applied properly');

function updateSegmentationDropdownOptions(activeSegmentationId) {
  const dropdown = document.getElementById(
    segmentationsDropDownId
  ) as HTMLSelectElement;

  dropdown.innerHTML = '';

  segmentationIds.forEach((segmentationId, i) => {
    const option: HTMLOptionElement = document.createElement('option');
    option.value = segmentationId;
    option.title = segmentationId;
    option.label = `Segmentation ${i + 1}`;
    dropdown.appendChild(option);
  });

  if (activeSegmentationId) {
    dropdown.value = activeSegmentationId;
  }
}

async function addNewSegmentation() {
  const newSegmentationId = `SEGMENTATION_${segmentationSequenceId++}`;

  // Declare every segment of the Segment Index dropdown, so that a segment
  // can be styled or hidden before anything is drawn in it.
  const segments: Record<number, { label: string }> = {};
  for (const segmentIndex of segmentIndexes) {
    segments[segmentIndex] = { label: `Segment ${segmentIndex}` };
  }
  // All three views match the scope. With 'source', they use the Contour supplied here.
  segmentation.addSegmentations([
    {
      segmentationId: newSegmentationId,
      segments,
      representation: {
        type: csToolsEnums.SegmentationRepresentations.Contour,
      },
    },
  ]);

  // Update global state
  segmentationIds.push(newSegmentationId);
  activeSegmentationId = newSegmentationId;

  updateSegmentationDropdownOptions(newSegmentationId);
  updateActiveSegmentationState();
}

function updateActiveSegmentationState() {
  const index = segmentationIds.indexOf(activeSegmentationId);

  viewportIds.forEach((viewportId) => {
    cornerstoneTools.context
      .forViewport({ renderingEngineId, viewportId })
      .configure({ activeSegmentationId: activeSegmentationId });
  });

  segmentation.segmentIndex.setActiveSegmentIndex(
    activeSegmentationId,
    activeSegmentIndex
  );
}

function getSegmentsVisibilityState(activeSegmentationId: string) {
  let segmentsVisibility = segmentVisibilityMap.get(activeSegmentationId);

  if (!segmentsVisibility) {
    segmentsVisibility = new Array(segmentIndexes.length + 1).fill(true);
    segmentVisibilityMap.set(activeSegmentationId, segmentsVisibility);
  }

  return segmentsVisibility;
}

// ============================= //

function updateCurrentSegmentationConfig(style) {
  const mask = segmentation.get(activeSegmentationId);
  // setStyle changes only the fields it is given. The other fields keep
  // following the default styles.
  mask.display.setStyle(
    style,
    csToolsEnums.SegmentationRepresentations.Contour
  );
}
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
const splineToolsNames = [...SplineToolNames];
let selectedToolName = splineToolsNames[0];

addButtonToToolbar({
  title: 'Add Segmentation',
  onClick: async () => addNewSegmentation(),
});

addDropdownToToolbar({
  id: segmentationsDropDownId,
  labelText: 'Active Segmentation',
  options: { values: [], defaultValue: '' },
  onSelectedValueChange: (nameAsStringOrNumber) => {
    activeSegmentationId = String(nameAsStringOrNumber);
    updateActiveSegmentationState();
  },
});

addDropdownToToolbar({
  labelText: 'Segment Index',
  options: { values: segmentIndexes, defaultValue: segmentIndexes[0] },
  onSelectedValueChange: (nameAsStringOrNumber) => {
    activeSegmentIndex = Number(nameAsStringOrNumber);
    updateActiveSegmentationState();
  },
});

addDropdownToToolbar({
  options: { values: splineToolsNames, defaultValue: selectedToolName },
  onSelectedValueChange: (newSelectedToolNameAsStringOrNumber) => {
    const newSelectedToolName = String(newSelectedToolNameAsStringOrNumber);
    const toolGroups = [acquisitionToolGroupId, reformatToolGroupId]
      .map((toolGroupId) => ToolGroupManager.getToolGroup(toolGroupId))
      .filter(Boolean);

    toolGroups.forEach((toolGroup) => {
      toolGroup.setToolPassive(selectedToolName);

      toolGroup.setToolActive(newSelectedToolName, {
        bindings: [
          {
            mouseButton: MouseBindings.Primary, // Left Click
          },
        ],
      });
    });

    selectedToolName = <string>newSelectedToolName;
  },
});

addToggleButtonToToolbar({
  title: 'Show/Hide All Segments',
  onClick: function (toggle) {
    const segmentsVisibility = getSegmentsVisibilityState(activeSegmentationId);
    const mask = segmentation.get(activeSegmentationId);

    viewportIds.forEach((viewportId) => {
      const viewport = { renderingEngineId, viewportId };
      mask.display.forViewport(viewport).setVisible(!toggle);
    });

    segmentsVisibility.fill(!toggle);
  },
});

addButtonToToolbar({
  title: 'Show/Hide Current Segment',
  onClick: function () {
    const segmentsVisibility = getSegmentsVisibilityState(activeSegmentationId);
    const visible = !segmentsVisibility[activeSegmentIndex];
    const mask = segmentation.get(activeSegmentationId);
    const segment = mask.segment(activeSegmentIndex);

    viewportIds.forEach((viewportId) => {
      const viewport = { renderingEngineId, viewportId };
      segment.display.forViewport(viewport).setVisible(visible);
    });

    segmentsVisibility[activeSegmentIndex] = visible;
  },
});

addSliderToToolbar({
  id: 'outlineWidth',
  title: 'Outline Thickness (active)',
  range: [0.1, 10],
  step: 0.1,
  defaultValue: 1,
  onSelectedValueChange: (value) => {
    updateCurrentSegmentationConfig({ outlineWidth: Number(value) });
  },
});

addSliderToToolbar({
  id: 'outlineWidthInactive',
  title: 'Outline Thickness  (inactive)',
  range: [0.1, 10],
  step: 0.1,
  defaultValue: 1,
  onSelectedValueChange: (value) => {
    updateCurrentSegmentationConfig({ outlineWidthInactive: Number(value) });
  },
});

addSliderToToolbar({
  id: 'outlineOpacity',
  title: 'Outline Opacity (active)',
  range: [0, 1],
  step: 0.05,
  defaultValue: 1,
  onSelectedValueChange: (value) => {
    updateCurrentSegmentationConfig({ outlineOpacity: Number(value) });
  },
});

addSliderToToolbar({
  id: 'outlineOpacityInactive',
  title: 'Outline Opacity (inactive)',
  range: [0, 1],
  step: 0.05,
  defaultValue: 1,
  onSelectedValueChange: (value) => {
    updateCurrentSegmentationConfig({ outlineOpacityInactive: Number(value) });
  },
});

addSliderToToolbar({
  id: 'fillAlpha',
  title: 'Fill Alpha (active)',
  range: [0, 1],
  step: 0.05,
  defaultValue: 0.5,
  onSelectedValueChange: (value) => {
    updateCurrentSegmentationConfig({ fillAlpha: Number(value) });
  },
});

addSliderToToolbar({
  id: 'fillAlphaInactive',
  title: 'Fill Alpha (inactive)',
  range: [0, 1],
  step: 0.05,
  defaultValue: 0.5,
  onSelectedValueChange: (value) => {
    updateCurrentSegmentationConfig({ fillAlphaInactive: Number(value) });
  },
});

addSliderToToolbar({
  id: 'outlineDash',
  title: 'Outline Dash (active)',
  range: [0, 10],
  step: 1,
  defaultValue: 0,
  onSelectedValueChange: (value) => {
    const outlineDash = value === '0' ? '' : `${value},${value}`;
    updateCurrentSegmentationConfig({ outlineDash: outlineDash });
  },
});

addSliderToToolbar({
  id: 'outlineDashInactive',
  title: 'Outline Dash (inactive)',
  range: [0, 10],
  step: 1,
  defaultValue: 0,
  onSelectedValueChange: (value) => {
    const outlineDash = value === '0' ? '' : `${value},${value}`;
    updateCurrentSegmentationConfig({ outlineDashInactive: outlineDash });
  },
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
  cornerstoneTools.addTool(SplineContourSegmentationTool);
  cornerstoneTools.addTool(PanTool);
  cornerstoneTools.addTool(ZoomTool);
  cornerstoneTools.addTool(StackScrollTool);
  cornerstoneTools.addTool(TrackballRotateTool);

  const acquisitionToolGroup = ToolGroupManager.createToolGroup(
    acquisitionToolGroupId
  );
  const reformatToolGroup =
    ToolGroupManager.createToolGroup(reformatToolGroupId);

  [acquisitionToolGroup, reformatToolGroup].forEach((toolGroup) => {
    toolGroup.addTool(PlanarFreehandContourSegmentationTool.toolName);
    toolGroup.addTool(SplineContourSegmentationTool.toolName);
    toolGroup.addTool(StackScrollTool.toolName);
    toolGroup.addTool(PanTool.toolName);
    toolGroup.addTool(ZoomTool.toolName);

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

    toolGroup.setToolActive(splineToolsNames[0], {
      bindings: [
        {
          mouseButton: MouseBindings.Primary, // Left Click
        },
      ],
    });

    toolGroup.setToolActive(PanTool.toolName, {
      bindings: [
        {
          mouseButton: MouseBindings.Auxiliary, // Middle Click
        },
      ],
    });

    toolGroup.setToolActive(ZoomTool.toolName, {
      bindings: [
        {
          mouseButton: MouseBindings.Secondary, // Right Click
        },
      ],
    });

    toolGroup.setToolActive(StackScrollTool.toolName, {
      bindings: [{ mouseButton: MouseBindings.Wheel }],
    });
    toolGroup.setToolPassive(PlanarFreehandContourSegmentationTool.toolName);
  });

  // Get Cornerstone imageIds for the source data and fetch metadata into RAM
  const imageIds = await createImageIdsAndCacheMetaData({
    StudyInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.334240657131972136850343327463',
    SeriesInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.226151125820845824875394858561',
    wadoRsRoot: 'https://d14fa38qiwhyfd.cloudfront.net/dicomweb',
  });

  // Define a volume in memory
  const volume = await volumeLoader.createAndCacheVolume(volumeId, {
    imageIds,
  });

  // Instantiate a rendering engine
  const renderingEngine = new RenderingEngine(renderingEngineId);

  // Create the viewports
  const viewportInputArray = [
    {
      viewportId: viewportIds[0],
      type: ViewportType.PLANAR,
      element: elements[0],
      defaultOptions: {
        background: <Types.Point3>[0.2, 0, 0.2],
      },
    },
    {
      viewportId: viewportIds[1],
      type: ViewportType.PLANAR,
      element: elements[1],
      defaultOptions: {
        orientation: Enums.OrientationAxis.CORONAL,
        background: <Types.Point3>[0.2, 0, 0.2],
      },
    },
    {
      viewportId: viewportIds[2],
      type: ViewportType.PLANAR,
      element: elements[2],
      defaultOptions: {
        orientation: Enums.OrientationAxis.SAGITTAL,
        background: <Types.Point3>[0.2, 0, 0.2],
      },
    },
  ];

  renderingEngine.setViewports(viewportInputArray);

  acquisitionToolGroup.addViewport(viewportIds[0], renderingEngineId);
  reformatToolGroup.addViewport(viewportIds[1], renderingEngineId);
  reformatToolGroup.addViewport(viewportIds[2], renderingEngineId);

  // Set the volume to load
  volume.load();

  // Get the acquisition viewport that was created
  const acquisitionViewport = renderingEngine.getViewport<PlanarViewport>(
    viewportIds[0]
  );

  displaySetRegistry.add(stackDisplaySetId, {
    imageIds,
  });
  displaySetRegistry.add(volumeDisplaySetId, {
    imageIds,
    volumeId,
  });

  // Set the stack on the viewport
  await acquisitionViewport.setDisplaySets({
    displaySetId: stackDisplaySetId,
    options: { initialImageIdIndex: 0 },
  });

  // Set volumes on the viewports
  await Promise.all(
    viewportIds.slice(1).map((viewportId) =>
      renderingEngine.getViewport<PlanarViewport>(viewportId).setDisplaySets({
        displaySetId: volumeDisplaySetId,
      })
    )
  );

  // Render the image
  renderingEngine.render();

  // Add the first segmentation that can be edited by the user
  addNewSegmentation();
}

run();
