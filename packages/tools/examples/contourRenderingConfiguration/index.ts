import type { PlanarViewport, Types } from '@cornerstonejs/core';
import {
  Enums,
  RenderingEngine,
  volumeLoader,
  displaySetRegistry,
} from '@cornerstonejs/core';
import * as cornerstoneTools from '@cornerstonejs/tools';
import {
  addSliderToToolbar,
  addToggleButtonToToolbar,
  createAndCacheGeometriesFromContours,
  loadDemoSeries,
  initDemo,
  setTitleAndDescription,
} from '../../../../utils/demo/helpers';

// This is for debugging purposes
const renderingEngineId = 'myRenderingEngine';
console.debug(
  'Click on index.ts to open source code for this example --------->'
);

const {
  ToolGroupManager,
  Enums: csToolsEnums,
  segmentation,
  ZoomTool,
  PanTool,
  StackScrollTool,
} = cornerstoneTools;
const { MouseBindings } = csToolsEnums;
const { ViewportType } = Enums;

// Define a unique id for the volume
const volumeName = 'CT_VOLUME_ID'; // Id of the volume less loader prefix
const volumeLoaderScheme = 'cornerstoneStreamingImageVolume'; // Loader id which defines which volume loader to use
const volumeId = `${volumeLoaderScheme}:${volumeName}`; // VolumeId with loader id + volume id
const segmentationId = 'MY_SEGMENTATION_ID';
const toolGroupId = 'MY_TOOLGROUP_ID';
const displaySetId = 'contourRenderingConfiguration:ct';

// ======== Set up page ======== //
setTitleAndDescription(
  'Contour Segmentation Configuration',
  'Hide individual segments or the entire segmentation. Restoring the segmentation keeps your individual choices. Change outline width in this viewport with the slider.'
);

const size = '512px';
const content = document.getElementById('content');
const viewportGrid = document.createElement('div');

viewportGrid.style.display = 'flex';
viewportGrid.style.flexDirection = 'row';

const element1 = document.createElement('div');
element1.oncontextmenu = () => false;

element1.style.width = size;
element1.style.height = size;

viewportGrid.appendChild(element1);

content.appendChild(viewportGrid);

const viewportId = 'CT_AXIAL';

function addDisplayControls(viewport: PlanarViewport) {
  const mask = segmentation.get(segmentationId);
  const appearance = mask.display.forViewport(viewport);
  addToggleButtonToToolbar({
    title: 'Hide All Segments',
    onClick: (hide) => appearance.setVisible(!hide),
  });
  const { segmentOrder } = segmentation.state.getSegmentation(segmentationId);
  for (const index of segmentOrder) {
    const segment = mask.segment(index).display.forViewport(viewport);
    const button = addToggleButtonToToolbar({
      title: `Hide segment ${index}`,
      onClick: (hide) => segment.setVisible(!hide),
    });
    const [r, g, b] = segment.getColor();
    button.style.borderBottom = `4px solid rgb(${r},${g},${b})`;
  }
  addSliderToToolbar({
    id: 'contourOutlineWidth',
    title: 'Outline width',
    range: [0.1, 10],
    step: 0.1,
    defaultValue: appearance.getStyle('Contour').outlineWidth,
    onSelectedValueChange: (value) =>
      appearance.setStyle({ outlineWidth: Number(value) }, 'Contour'),
  });
}

async function addSegmentationsToState(imageIds: string[]) {
  // load the contour data

  const geometryIds =
    await createAndCacheGeometriesFromContours('CircleContour');

  // The view matches the scope. With 'source', it uses the Contour supplied here.
  segmentation.addSegmentations([
    {
      segmentationId,
      representation: {
        // The type of segmentation
        type: csToolsEnums.SegmentationRepresentations.Contour,
        // The actual segmentation data, in the case of contour geometry
        // this is a reference to the geometry data
        data: {
          geometryIds,
          referencedImageIds: imageIds,
        },
      },
    },
  ]);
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
  cornerstoneTools.addTool(PanTool);
  cornerstoneTools.addTool(ZoomTool);
  cornerstoneTools.addTool(StackScrollTool);

  const toolGroup = ToolGroupManager.createToolGroup(toolGroupId);

  toolGroup.addTool(PanTool.toolName);
  toolGroup.addTool(ZoomTool.toolName);
  toolGroup.addTool(StackScrollTool.toolName);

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
    bindings: [
      {
        mouseButton: MouseBindings.Wheel,
      },
    ],
  });

  // Get Cornerstone imageIds for the source data and fetch metadata into RAM
  const imageIds = await loadDemoSeries({
    StudyInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.334240657131972136850343327463',
    SeriesInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.226151125820845824875394858561',
  });

  // Define a volume in memory
  const volume = await volumeLoader.createAndCacheVolume(volumeId, {
    imageIds,
  });

  // Add some segmentations based on the source data volume
  await addSegmentationsToState(imageIds);

  // Instantiate a rendering engine
  const renderingEngine = new RenderingEngine(renderingEngineId);

  // Create the viewports
  const viewportInputArray = [
    {
      viewportId,
      type: ViewportType.PLANAR,
      element: element1,
      defaultOptions: {
        orientation: Enums.OrientationAxis.AXIAL,
        background: <Types.Point3>[0.2, 0, 0.2],
      },
    },
  ];

  renderingEngine.setViewports(viewportInputArray);

  toolGroup.addViewport(viewportId, renderingEngineId);

  // Set the volume to load
  volume.load();

  // Set volumes on the viewports
  displaySetRegistry.add(displaySetId, {
    imageIds,
    volumeId,
  });

  const viewport = renderingEngine.getViewport<PlanarViewport>(viewportId);
  await viewport.setDisplaySets({ displaySetId });
  addDisplayControls(viewport);
  renderingEngine.render();
}

run();
