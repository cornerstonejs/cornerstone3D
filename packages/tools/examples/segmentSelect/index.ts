import type { PlanarViewport } from '@cornerstonejs/core';
import { Enums, RenderingEngine, imageLoader } from '@cornerstonejs/core';
import * as cornerstone from '@cornerstonejs/core';
import * as cornerstoneTools from '@cornerstonejs/tools';
import {
  addManipulationBindings,
  createImageIdsAndCacheMetaData,
  initDemo,
  setTitleAndDescription,
} from '../../../../utils/demo/helpers';
import { ctPresentation } from '../../../../utils/demo/helpers/volumePresentationRecipes';
import {
  fillStackSegmentationWithMockData,
  fillVolumeLabelmapWithMockData,
  addMockContourSegmentation,
} from '../../../../utils/test/testUtils';
import type { IStreamingImageVolume } from '@cornerstonejs/core/types';

// This is for debugging purposes
console.warn(
  'Click on index.ts to open source code for this example --------->'
);

const {
  ToolGroupManager,

  Enums: csToolsEnums,
  SegmentSelectTool,
  segmentation,
  PlanarFreehandContourSegmentationTool,
} = cornerstoneTools;

const { MouseBindings } = csToolsEnums;
const { ViewportType } = Enums;

// Define a unique id for the volume
let renderingEngine;
const volumeId = 'myVolume';
const renderingEngineId = 'myRenderingEngine';
const stackDisplaySetId = 'segmentSelect:stack';
const volumeDisplaySetId = 'segmentSelect:volume';

// ======== Set up page ======== //
setTitleAndDescription(
  'Select a segment',
  'Hold the pointer over a visible segment to select it. Use the top row for labelmaps and the bottom row for contours.'
);

const size = '512px';

const content = document.getElementById('content');
const viewportGrid = document.createElement('div');

viewportGrid.style.display = 'flex';
viewportGrid.style.flexWrap = 'wrap';
viewportGrid.style.width = '1000px'; // Add this line to limit grid width

const row1 = document.createElement('div');
row1.style.display = 'flex';
row1.style.flexDirection = 'row';

const row2 = document.createElement('div');
row2.style.display = 'flex';
row2.style.flexDirection = 'row';

const elements = [];
for (let i = 1; i <= 4; i++) {
  const element = document.createElement('div');
  element.oncontextmenu = () => false;
  element.style.width = size;
  element.style.height = size;
  elements.push(element);

  if (i <= 2) {
    row1.appendChild(element);
  } else {
    row2.appendChild(element);
  }
}

const [element1, element2, element3, element4] = elements;

viewportGrid.appendChild(row1);
viewportGrid.appendChild(row2);

content.appendChild(viewportGrid);

const stackSegLabelmapId = 'SEGMENTATION_LABELMAP_STACK';
const volumeSegLabelmapId = 'SEGMENTATION_LABELMAP_VOLUME';
const stackSegContourId = 'SEGMENTATION_CONTOUR_STACK';
const volumeSegContourId = 'SEGMENTATION_CONTOUR_VOLUME';

const acquisitionLabelmapToolGroupId = 'TOOL_GROUP_ACQUISITION';
const sagittalLabelmapToolGroupId = 'TOOL_GROUP_SAGITTAL';
const acquisitionContourToolGroupId = 'TOOL_GROUP_ACQUISITION_CONTOUR';
const sagittalContourToolGroupId = 'TOOL_GROUP_SAGITTAL_CONTOUR';

const viewportId1 = 'viewport1';
const viewportId2 = 'viewport2';
const viewportId3 = 'viewport3';
const viewportId4 = 'viewport4';

// ============================= //

cornerstoneTools.addTool(SegmentSelectTool);
cornerstoneTools.addTool(PlanarFreehandContourSegmentationTool);

function setupTools(toolGroupId, isContour = false) {
  // Define a tool group, which defines how mouse events map to tool commands for
  // Any viewport using the group
  const toolGroup = ToolGroupManager.createToolGroup(toolGroupId);

  if (isContour) {
    toolGroup.addTool(PlanarFreehandContourSegmentationTool.toolName);
    toolGroup.setToolPassive(PlanarFreehandContourSegmentationTool.toolName);
  }

  addManipulationBindings(toolGroup);

  // Segmentation Tools
  toolGroup.addTool(SegmentSelectTool.toolName, {
    mode: SegmentSelectTool.SelectMode.Inside,
  });

  toolGroup.setToolActive(SegmentSelectTool.toolName);

  if (isContour) {
    toolGroup.setToolActive(PlanarFreehandContourSegmentationTool.toolName, {
      bindings: [
        {
          mouseButton: MouseBindings.Primary,
        },
      ],
    });
  }

  return toolGroup;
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

  const acquisitionLabelmapToolGroup = setupTools(
    acquisitionLabelmapToolGroupId
  );
  const sagittalLabelmapToolGroup = setupTools(sagittalLabelmapToolGroupId);
  const acquisitionContourToolGroup = setupTools(
    acquisitionContourToolGroupId,
    true
  );
  const sagittalContourToolGroup = setupTools(sagittalContourToolGroupId, true);

  const stackImageIds = await createImageIdsAndCacheMetaData({
    StudyInstanceUID: '1.2.840.113663.1500.1.248223208.1.1.20110323.105903.687',
    SeriesInstanceUID:
      '1.2.840.113663.1500.1.248223208.2.1.20110323.105903.687',
    SOPInstanceUID: '1.2.840.113663.1500.1.248223208.3.10.20110323.110423.875',
    wadoRsRoot: 'https://d14fa38qiwhyfd.cloudfront.net/dicomweb',
  });

  const volumeImageIds = await createImageIdsAndCacheMetaData({
    StudyInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.871108593056125491804754960339',
    SeriesInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.367700692008930469189923116409',
    wadoRsRoot: 'https://d14fa38qiwhyfd.cloudfront.net/dicomweb',
  });

  // Instantiate a rendering engine
  renderingEngine = new RenderingEngine(renderingEngineId);

  // Create the viewports
  const viewportInputArray = [
    {
      viewportId: viewportId1,
      type: ViewportType.PLANAR,
      element: element1,
    },
    {
      viewportId: viewportId2,
      type: ViewportType.PLANAR,
      element: element2,
      defaultOptions: {
        orientation: Enums.OrientationAxis.SAGITTAL,
      },
    },
    {
      viewportId: viewportId3,
      type: ViewportType.PLANAR,
      element: element3,
    },
    {
      viewportId: viewportId4,
      type: ViewportType.PLANAR,
      element: element4,
      defaultOptions: {
        orientation: Enums.OrientationAxis.SAGITTAL,
      },
    },
  ];
  renderingEngine.setViewports(viewportInputArray);

  acquisitionLabelmapToolGroup.addViewport(viewportId1, renderingEngineId);
  sagittalLabelmapToolGroup.addViewport(viewportId2, renderingEngineId);
  acquisitionContourToolGroup.addViewport(viewportId3, renderingEngineId);
  sagittalContourToolGroup.addViewport(viewportId4, renderingEngineId);

  _handleAcquisitionViewports(stackImageIds);
  _handleSagittalViewports(volumeImageIds, renderingEngine);

  // set the fillAlpha for the labelmap to 0
  cornerstoneTools.segmentation.setDefaultStyle(
    csToolsEnums.SegmentationRepresentations.Labelmap,
    {
      fillAlpha: 0.05,
      activeSegmentOutlineWidthDelta: 3,
    }
  );
  cornerstoneTools.segmentation.setDefaultStyle(
    csToolsEnums.SegmentationRepresentations.Contour,
    {
      fillAlpha: 0,
      activeSegmentOutlineWidthDelta: 3,
    }
  );
}

run();

async function _handleSagittalViewports(volumeImageIds, renderingEngine) {
  const volume = (await cornerstone.volumeLoader.createAndCacheVolume(
    volumeId,
    {
      imageIds: volumeImageIds,
    }
  )) as IStreamingImageVolume;

  // Set the volume to load
  await volume.load();

  // Set volumes on the viewports
  cornerstone.displaySetRegistry.add(volumeDisplaySetId, {
    imageIds: volumeImageIds,
    volumeId,
  });

  await Promise.all(
    [viewportId2, viewportId4].map(async (viewportId) => {
      const viewport: PlanarViewport = renderingEngine.getViewport(viewportId);

      await viewport.setDisplaySets({
        displaySetId: volumeDisplaySetId,
      });
      viewport.setDisplaySetAppearance(volumeDisplaySetId, ctPresentation());
    })
  );

  // Create a segmentation of the same resolution as the source data
  cornerstone.volumeLoader.createAndCacheDerivedLabelmapVolume(volumeId, {
    volumeId: volumeSegLabelmapId,
  });

  fillVolumeLabelmapWithMockData({
    volumeId: volumeSegLabelmapId,
    cornerstone,
  });

  // Both CT views match the scope, and the one configured below keeps this
  // collection. With 'source', it uses the Labelmap supplied here.
  segmentation.addSegmentations([
    {
      segmentationId: volumeSegLabelmapId,
      collectionId: volumeSegLabelmapId,
      representation: {
        // The type of segmentation
        type: csToolsEnums.SegmentationRepresentations.Labelmap,
        // The actual segmentation data, in the case of labelmap this is a
        // reference to the source volume of the segmentation.
        data: {
          volumeId: volumeSegLabelmapId,
        },
      },
    },
  ]);

  const viewport2: PlanarViewport = renderingEngine.getViewport(viewportId2);
  const labelmapView = cornerstoneTools.context.forViewport(viewport2);
  labelmapView.configure({
    collections: { [volumeSegLabelmapId]: 'edit' },
    activeSegmentationId: volumeSegLabelmapId,
  });

  // The other CT view keeps this collection. With 'source', it uses the Contour
  // supplied here.
  segmentation.addSegmentations([
    {
      segmentationId: volumeSegContourId,
      collectionId: volumeSegContourId,
      representation: {
        type: csToolsEnums.SegmentationRepresentations.Contour,
      },
    },
  ]);

  const viewport4: PlanarViewport = renderingEngine.getViewport(viewportId4);
  const contourView = cornerstoneTools.context.forViewport(viewport4);
  contourView.configure({
    collections: { [volumeSegContourId]: 'edit' },
    activeSegmentationId: volumeSegContourId,
  });

  addMockContourSegmentation({
    segmentationId: volumeSegContourId,
    viewport: renderingEngine.getViewport(viewportId4),
    contours: [
      {
        segmentIndex: 1,
        radius: 75,
      },
      {
        segmentIndex: 2,
        radius: 75,
        centerOffset: [0, -150],
      },
    ],
  });
}

async function _handleAcquisitionViewports(stackImageIds: string[]) {
  const viewport1: PlanarViewport = renderingEngine.getViewport(viewportId1);
  const viewport3: PlanarViewport = renderingEngine.getViewport(viewportId3);

  const imageIdsArray = [stackImageIds[0]];

  const segImages =
    await imageLoader.createAndCacheDerivedLabelmapImages(imageIdsArray);

  const segmentationImageIds = segImages.map((it) => it.imageId);

  cornerstone.displaySetRegistry.add(stackDisplaySetId, {
    imageIds: imageIdsArray,
  });

  await viewport1.setDisplaySets({
    displaySetId: stackDisplaySetId,
    options: { initialImageIdIndex: 0 },
  });
  await viewport3.setDisplaySets({
    displaySetId: stackDisplaySetId,
    options: { initialImageIdIndex: 0 },
  });

  fillStackSegmentationWithMockData({
    imageIds: imageIdsArray,
    segmentationImageIds,
    cornerstone,
  });

  // Both ultrasound views match the scope, and the one configured below keeps
  // this collection. With 'source', it uses the Labelmap supplied here.
  segmentation.addSegmentations([
    {
      segmentationId: stackSegLabelmapId,
      collectionId: stackSegLabelmapId,
      representation: {
        type: csToolsEnums.SegmentationRepresentations.Labelmap,
        data: {
          imageIds: segmentationImageIds,
        },
      },
    },
  ]);

  const labelmapView = cornerstoneTools.context.forViewport(viewport1);
  labelmapView.configure({
    collections: { [stackSegLabelmapId]: 'edit' },
    activeSegmentationId: stackSegLabelmapId,
  });

  // The other ultrasound view keeps this collection. With 'source', it uses the
  // Contour supplied here.
  segmentation.addSegmentations([
    {
      segmentationId: stackSegContourId,
      collectionId: stackSegContourId,
      representation: {
        type: csToolsEnums.SegmentationRepresentations.Contour,
      },
    },
  ]);

  const contourView = cornerstoneTools.context.forViewport(viewport3);
  contourView.configure({
    collections: { [stackSegContourId]: 'edit' },
    activeSegmentationId: stackSegContourId,
  });

  addMockContourSegmentation({
    segmentationId: stackSegContourId,
    viewport: renderingEngine.getViewport(viewportId3),
    contours: [
      {
        segmentIndex: 1,
        radius: 50,
        centerOffset: [50, 0],
      },
      {
        segmentIndex: 2,
        radius: 50,
        centerOffset: [-50, 0],
      },
    ],
  });

  setTimeout(() => {
    [viewport1, viewport3].forEach((viewport) => {
      viewport.setViewFraming({ zoom: 5 });
    });
    renderingEngine.render();
  }, 100);
}
