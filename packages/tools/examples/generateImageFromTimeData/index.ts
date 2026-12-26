import type { PlanarViewport, Types } from '@cornerstonejs/core';
import {
  RenderingEngine,
  Enums,
  eventTarget,
  volumeLoader,
  getRenderingEngine,
  displaySetRegistry,
} from '@cornerstonejs/core';
import {
  initDemo,
  createImageIdsAndCacheMetaData,
  setTitleAndDescription,
  addSliderToToolbar,
  addDropdownToToolbar,
  addButtonToToolbar,
  addInputToToolbar,
  get4DVolumeImageIds,
} from '../../../../utils/demo/helpers';
import * as cornerstoneTools from '@cornerstonejs/tools';

const {
  utilities: csToolsUtilities,
  Enums: csToolsEnums,
  PanTool,
  StackScrollTool,
  ZoomTool,
} = cornerstoneTools;

const { MouseBindings } = csToolsEnums;
// This is for debugging purposes
console.warn(
  'Click on index.ts to open source code for this example --------->'
);
const { ViewportType } = Enums;
const renderingEngineId = 'myRenderingEngine';
const viewportId1 = 'SOURCE_4D';
const viewportId2 = 'COMPUTED';
let dimensionGroups = '1,2,3,4,5';

const orientations = [
  Enums.OrientationAxis.AXIAL,
  Enums.OrientationAxis.SAGITTAL,
  Enums.OrientationAxis.CORONAL,
];
const { SUM, AVERAGE, SUBTRACT } = Enums.GenerateImageType;
const operations = [SUM, AVERAGE, SUBTRACT];
let dataOperation = SUM;
// ======== Set up page ======== //
setTitleAndDescription(
  '3D Volume Generation From 4D Data',
  'Computes the sum, the average or the difference of dimension groups of a dynamic PET series. The first group is number 1, and SUBTRACT takes two groups. The result waits until these groups have loaded.'
);

const size = '512px';
const content = document.getElementById('content');
const viewportGrid = document.createElement('div');

viewportGrid.style.display = 'flex';
viewportGrid.style.flexDirection = 'row';

const element1 = document.createElement('div');
const element2 = document.createElement('div');
element1.style.width = size;
element1.style.height = size;
element2.style.width = size;
element2.style.height = size;

element1.oncontextmenu = (e) => e.preventDefault();
element2.oncontextmenu = (e) => e.preventDefault();

// content.appendChild(element);
viewportGrid.appendChild(element1);
viewportGrid.appendChild(element2);

content.appendChild(viewportGrid);
const status = document.createElement('p');
status.id = 'status';
status.setAttribute('role', 'status');
content.appendChild(status);
// ============================= //
let volume: Types.IDynamicImageVolume;

/**
 * Resolves when the groups have loaded, or when the load ended without some of
 * their images. Other groups can still be on their way.
 */
function groupsSettled(groups: number[]): Promise<void> {
  const { Events } = Enums;
  const events = [
    Events.DYNAMIC_VOLUME_DIMENSION_GROUP_LOADED,
    Events.IMAGE_VOLUME_LOADING_COMPLETED,
  ];
  return new Promise((resolve) => {
    function check() {
      const loaded = groups.every((group) =>
        volume.isDimensionGroupLoaded(group)
      );
      if (!loaded && volume.loadStatus.loading) return;
      events.forEach((name) => eventTarget.removeEventListener(name, check));
      resolve();
    }
    events.forEach((name) => eventTarget.addEventListener(name, check));
    check();
  });
}

async function generateImage() {
  const groups = dimensionGroups.split(',').map(Number);
  const operation = dataOperation;
  const name = `${operation} of the groups ${groups.join(', ')}`;
  try {
    status.textContent = `${name}: waiting for the images`;
    // A number that does not exist would never load. The calculation reports it.
    await groupsSettled(
      groups.filter((group) => group >= 1 && group <= volume.numDimensionGroups)
    );
    // This throws when a group has no image of a slice, because the result would
    // be wrong there. Leave that group out.
    const result = csToolsUtilities.dynamicVolume.generateImageFromTimeData(
      volume,
      operation,
      { dimensionGroupNumbers: groups }
    );
    // Show it with the window of the source. A sum is that much brighter, and a
    // difference can be negative.
    const { lower, upper } =
      viewport.getEffectiveDisplaySetAppearance(displaySetId).voiRange;
    const scale = operation === SUM ? groups.length : 1;
    await showResult(result, {
      lower: operation === SUBTRACT ? -upper : lower * scale,
      upper: upper * scale,
    });
    status.textContent = `${name}: done`;
  } catch (error) {
    status.textContent = `${name}: ${(error as Error).message}`;
  }
}

addButtonToToolbar({ title: 'Generate Image', onClick: generateImage });

addDropdownToToolbar({
  options: {
    values: operations,
    defaultValue: operations[0],
  },
  onSelectedValueChange: (selectedValue) => {
    dataOperation = selectedValue as Enums.GenerateImageType;
  },
});

addDropdownToToolbar({
  options: {
    values: orientations,
    defaultValue: orientations[0],
  },
  onSelectedValueChange: (selectedValue) => {
    // Get the rendering engine
    const renderingEngine = getRenderingEngine(renderingEngineId);
    if (!renderingEngine) {
      return;
    }
    // Get the source viewport
    const viewport = renderingEngine.getViewport<PlanarViewport>(viewportId1);
    viewport.setOrientation(<Enums.OrientationAxis>selectedValue);
    viewport.render();
  },
});

addInputToToolbar({
  id: 'groups',
  title: 'Dimension groups',
  defaultValue: dimensionGroups,
  onSelectedValueChange: (value) => {
    dimensionGroups = String(value);
  },
});

function addDimensionGroupSlider() {
  addSliderToToolbar({
    title: 'Dimension Group Number',
    range: [1, volume.numDimensionGroups],
    defaultValue: 1,
    onSelectedValueChange: (value) => {
      const dimensionGroupNumber = Number(value);
      volume.dimensionGroupNumber = dimensionGroupNumber;
    },
  });
}

// ==================================== //
// Define a unique id for the volume
const volumeName = 'CT_VOLUME_ID'; // Id of the volume less loader prefix
const volumeLoaderScheme = 'cornerstoneStreamingDynamicImageVolume'; // Loader id which defines which volume loader to use
const volumeId = `${volumeLoaderScheme}:${volumeName}`; // VolumeId with loader id + volume id
const computedVolumeName = 'PT_VOLUME_ID';
const computedVolumeId = `cornerstoneStreamingImageVolume:${computedVolumeName}`; // VolumeId with loader id + volume id
const toolGroupId = 'MY_TOOLGROUP_ID';
const displaySetId = 'generateImageFromTimeData:pt';
const computedDisplaySetId = 'generateImageFromTimeData:computed';
let renderingEngine;
let viewport: PlanarViewport;
let viewport2: PlanarViewport;
let computedVolume: Types.IImageVolume;

async function showResult(result: Float32Array, voiRange: Types.VOIRange) {
  const { voxelManager, dimensions, imageData } = computedVolume;
  result.forEach((value, index) => voxelManager.setAtIndex(index, value));
  // Tell the volume which slices changed.
  for (let slice = 0; slice < dimensions[2]; slice++) {
    computedVolume.markFrameModified(slice);
  }
  imageData.modified();

  await viewport2.setDisplaySets({ displaySetId: computedDisplaySetId });
  viewport2.setDisplaySetAppearance(computedDisplaySetId, { voiRange });
  showSameSlice();
}

/** Both volumes have the same grid, so a place in one is a place in the other. */
function showSameSlice() {
  const { cameraFocalPoint, viewPlaneNormal, viewUp, FrameOfReferenceUID } =
    viewport.getViewReference();
  viewport2.setViewReference({
    cameraFocalPoint,
    viewPlaneNormal,
    viewUp,
    FrameOfReferenceUID,
  });
  viewport2.render();
}

/**
 * Runs the demo
 */
async function run() {
  // Init Cornerstone and related libraries
  await initDemo();
  // Add tools to Cornerstone3D
  cornerstoneTools.addTool(PanTool);
  cornerstoneTools.addTool(StackScrollTool);
  cornerstoneTools.addTool(ZoomTool);
  const toolGroup =
    cornerstoneTools.ToolGroupManager.createToolGroup(toolGroupId);
  toolGroup.addTool(PanTool.toolName);
  toolGroup.addTool(StackScrollTool.toolName);
  toolGroup.addTool(ZoomTool.toolName);
  toolGroup.setToolActive(StackScrollTool.toolName, {
    bindings: [{ mouseButton: MouseBindings.Wheel }],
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

  const seriesImageIds = await createImageIdsAndCacheMetaData({
    StudyInstanceUID: '2.25.79767489559005369769092179787138169587',
    SeriesInstanceUID: '2.25.87977716979310885152986847054790859463',
    wadoRsRoot: 'https://d14fa38qiwhyfd.cloudfront.net/dicomweb',
  });

  const imageIds = get4DVolumeImageIds(seriesImageIds, {
    fromGroup: 10,
    toGroup: 14,
  });

  // Instantiate a rendering engine
  renderingEngine = new RenderingEngine(renderingEngineId);

  // Create a viewport
  const viewportInput1 = {
    viewportId: viewportId1,
    type: ViewportType.PLANAR,
    element: element1,
    defaultOptions: {
      orientation: Enums.OrientationAxis.ACQUISITION,
      background: <Types.Point3>[0.2, 0, 0.2],
    },
  };
  const viewportInput2 = {
    viewportId: viewportId2,
    type: ViewportType.PLANAR,
    element: element2,
    defaultOptions: {
      orientation: Enums.OrientationAxis.ACQUISITION,
    },
  };

  renderingEngine.enableElement(viewportInput1);
  renderingEngine.enableElement(viewportInput2);

  // Add viewport to toolGroup
  toolGroup.addViewport(viewportId1, renderingEngineId);

  // Get the viewports that were created
  viewport = renderingEngine.getViewport(viewportId1);
  viewport2 = renderingEngine.getViewport(viewportId2);

  // Define a volume in memory
  volume = (await volumeLoader.createAndCacheVolume(volumeId, {
    imageIds,
  })) as Types.IDynamicImageVolume;

  // One 3D volume on the same grid. A sum can be large, and a difference can be
  // negative.
  computedVolume = volumeLoader.createAndCacheDerivedVolume(volumeId, {
    volumeId: computedVolumeId,
    targetBuffer: { type: 'Float32Array' },
  });

  // Set the volume to load
  volume.load();

  addDimensionGroupSlider();

  // Set the volume on the viewport
  displaySetRegistry.add(displaySetId, {
    imageIds,
    volumeId,
  });
  displaySetRegistry.add(computedDisplaySetId, {
    imageIds: computedVolume.imageIds,
    volumeId: computedVolumeId,
  });

  await viewport.setDisplaySets({ displaySetId });

  // Follow the source once a result shows.
  element1.addEventListener(Enums.Events.NEW_IMAGE, () => {
    if (viewport2.getDisplaySets().length) showSameSlice();
  });

  // Render the image
  viewport.render();
  viewport2.render();
}
run();
