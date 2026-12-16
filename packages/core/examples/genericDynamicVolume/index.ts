import type { PlanarViewport, Types } from '@cornerstonejs/core';
import {
  RenderingEngine,
  Enums,
  volumeLoader,
  eventTarget,
  displaySetRegistry,
} from '@cornerstonejs/core';
import * as cornerstoneTools from '@cornerstonejs/tools';
import { loadDemoSeries } from '../../../../utils/demo/helpers/loadDemoSeries';
import {
  initDemo,
  get4DVolumeImageIds,
  setTitleAndDescription,
  addButtonToToolbar,
  addSliderToToolbar,
  addDropdownToToolbar,
} from '../../../../utils/demo/helpers';

const {
  PanTool,
  WindowLevelTool,
  ZoomTool,
  StackScrollTool,
  ToolGroupManager,
  Enums: csToolsEnums,
} = cornerstoneTools;
const { MouseBindings } = csToolsEnums;

const { ViewportType } = Enums;
const renderingEngineId = 'myRenderingEngine';
const viewportId = 'PT_4D_VOLUME_GENERIC';
const toolGroupId = 'myToolGroupGeneric4D';
const displaySetId = 'dynamic-pet';
const dimensionGroupSliderId = 'dimension-group-slider';

// Registering the display set with a volumeId that carries the dynamic
// loader scheme is what makes the PlanarViewport mount this data as a
// StreamingDynamicImageVolume (4D) instead of a regular streaming volume.
const volumeLoaderScheme = 'cornerstoneStreamingDynamicImageVolume';
const volumeName = 'PT_4D_VOLUME_GENERIC_ID';
const volumeId = `${volumeLoaderScheme}:${volumeName}`;

// The first group has an empty central slice. These defaults are specific to
// this dataset, which has no useful DICOM window. Apply them only once.
const initialGroup = 15;
const voiRange = { lower: 0, upper: 2000000 };

setTitleAndDescription(
  'Dynamic PET',
  '40 dimension groups of 235 images (112 × 112 pixels). Choose a group or play the sequence. Scroll or drag to change slice, Shift-drag to adjust the window, middle-drag to pan and right-drag to zoom.'
);

const content = document.getElementById('content');
const element = document.createElement('div');
element.id = 'cornerstone-element';
element.style.width = '512px';
element.style.height = '512px';

content.appendChild(element);

function addControls(
  viewport: PlanarViewport,
  volume: Types.IDynamicImageVolume
) {
  let timer: ReturnType<typeof setInterval> | undefined;
  const stop = () => {
    clearInterval(timer);
    timer = undefined;
    play.textContent = 'Play';
  };
  const play = addButtonToToolbar({
    title: 'Play',
    onClick: () => {
      if (timer !== undefined) {
        stop();
        return;
      }
      timer = setInterval(() => volume.scroll(1), 200);
      play.textContent = 'Stop';
    },
  });
  addDropdownToToolbar({
    id: 'plane',
    labelText: 'Plane',
    options: {
      values: [
        Enums.OrientationAxis.ACQUISITION,
        Enums.OrientationAxis.AXIAL,
        Enums.OrientationAxis.SAGITTAL,
        Enums.OrientationAxis.CORONAL,
      ],
      defaultValue: Enums.OrientationAxis.ACQUISITION,
    },
    onSelectedValueChange: (value) =>
      viewport.setOrientation(value as Enums.OrientationAxis),
  });
  addSliderToToolbar({
    id: dimensionGroupSliderId,
    title: 'Dimension group',
    range: [1, volume.numDimensionGroups],
    step: 1,
    defaultValue: volume.dimensionGroupNumber,
    onSelectedValueChange: (value) => {
      stop();
      volume.dimensionGroupNumber = Number(value);
    },
  });

  const slider = document.getElementById(
    dimensionGroupSliderId
  ) as HTMLInputElement;
  const group = document.createElement('output');
  group.id = 'event-details';
  slider.after(group);
  function update() {
    slider.value = String(volume.dimensionGroupNumber);
    group.value = `${slider.value} / ${volume.numDimensionGroups}`;
  }
  update();
  eventTarget.addEventListener(
    Enums.Events.DYNAMIC_VOLUME_DIMENSION_GROUP_CHANGED,
    update
  );
  window.addEventListener('pagehide', stop);
}

async function run() {
  // Init Cornerstone and related libraries
  await initDemo();

  // Get Cornerstone imageIds and fetch metadata into RAM
  const seriesImageIds = await loadDemoSeries({
    StudyInstanceUID: '2.25.79767489559005369769092179787138169587',
    SeriesInstanceUID: '2.25.87977716979310885152986847054790859463',
  });
  const imageIds = get4DVolumeImageIds(seriesImageIds);

  // Create the dynamic (4D) volume up front so the toolbar can be built from
  // its dimension group count and so the display set mounts against it.
  const volume = (await volumeLoader.createAndCacheVolume(volumeId, {
    imageIds,
  })) as Types.IDynamicImageVolume;

  volume.dimensionGroupNumber = initialGroup;
  volume.load();

  // Instantiate a rendering engine and create a PlanarViewport
  const renderingEngine = new RenderingEngine(renderingEngineId);

  renderingEngine.enableElement({
    viewportId,
    type: ViewportType.PLANAR,
    element,
    defaultOptions: {
      orientation: Enums.OrientationAxis.ACQUISITION,
      background: [0.2, 0, 0.2] as Types.Point3,
    },
  });

  const viewport = renderingEngine.getViewport<PlanarViewport>(viewportId);

  cornerstoneTools.addTool(StackScrollTool);
  cornerstoneTools.addTool(PanTool);
  cornerstoneTools.addTool(ZoomTool);
  cornerstoneTools.addTool(WindowLevelTool);

  const toolGroup = ToolGroupManager.createToolGroup(toolGroupId);
  toolGroup.addViewport(viewportId, renderingEngineId);

  toolGroup.addTool(StackScrollTool.toolName);
  toolGroup.addTool(PanTool.toolName);
  toolGroup.addTool(ZoomTool.toolName);
  toolGroup.addTool(WindowLevelTool.toolName);
  toolGroup.setToolActive(WindowLevelTool.toolName, {
    bindings: [
      {
        mouseButton: MouseBindings.Primary,
        modifierKey: csToolsEnums.KeyboardBindings.Shift,
      },
    ],
  });

  toolGroup.setToolActive(StackScrollTool.toolName, {
    bindings: [
      { mouseButton: MouseBindings.Primary },
      { mouseButton: MouseBindings.Wheel },
    ],
  });
  toolGroup.setToolActive(PanTool.toolName, {
    bindings: [{ mouseButton: MouseBindings.Auxiliary }],
  });
  toolGroup.setToolActive(ZoomTool.toolName, {
    bindings: [{ mouseButton: MouseBindings.Secondary }],
  });

  element.addEventListener('contextmenu', (e) => e.preventDefault());

  // Register the display set. The volumeId ties the display set to the
  // dynamic volume created above; the PlanarViewport resolves it through
  // the volume render path.
  displaySetRegistry.add(displaySetId, {
    imageIds,
    volumeId,
  });

  await viewport.setDisplaySets({
    displaySetId,
    options: {
      orientation: Enums.OrientationAxis.ACQUISITION,
    },
  });

  viewport.setDisplaySetAppearance(displaySetId, { voiRange });
  addControls(viewport, volume);
  viewport.render();
}

run();
