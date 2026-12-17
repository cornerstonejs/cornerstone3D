import type { PlanarViewport, Types } from '@cornerstonejs/core';
import {
  RenderingEngine,
  Enums,
  displaySetRegistry,
} from '@cornerstonejs/core';
import * as cornerstoneTools from '@cornerstonejs/tools';
import {
  initDemo,
  setTitleAndDescription,
  addButtonToToolbar,
  addDropdownToToolbar,
  addSliderToToolbar,
  ctVoiRange,
} from '../../../../utils/demo/helpers';
import { loadDemoSeries } from '../../../../utils/demo/helpers/loadDemoSeries';
import vtkColorMaps from '@kitware/vtk.js/Rendering/Core/ColorTransferFunction/ColorMaps';

const {
  PanTool,
  ZoomTool,
  StackScrollTool,
  ToolGroupManager,
  Enums: csToolsEnums,
} = cornerstoneTools;
const { MouseBindings } = csToolsEnums;

const { ViewportType } = Enums;
const renderingEngineId = 'myRenderingEngine';
const viewportId = 'CT_SAGITTAL_STACK_GENERIC';
const toolGroupId = 'myToolGroupNext';
const ctDisplaySetId = 'multi-volume-api-next:ct';
const ptDisplaySetId = 'multi-volume-api-next:pt';
const defaultOrientation = Enums.OrientationAxis.SAGITTAL;

const volumeLoaderScheme = 'cornerstoneStreamingImageVolume';
const ctVolumeName = 'CT_VOLUME_ID_GENERIC';
const ctVolumeId = `${volumeLoaderScheme}:${ctVolumeName}`;
const ptVolumeName = 'PT_VOLUME_ID_GENERIC';
const ptVolumeId = `${volumeLoaderScheme}:${ptVolumeName}`;
const PET_OPACITY = 0.4;
const PET_PALETTE = 'hsv';

setTitleAndDescription(
  'PET/CT fusion',
  'Drag or scroll to change slice. Middle-drag to pan and right-drag to zoom. Hide PET to inspect CT alone. The PET settings stay with the display set.'
);

const element = document.createElement('div');
element.id = 'cornerstone-element';
element.style.width = '512px';
element.style.height = '512px';
element.oncontextmenu = (event) => event.preventDefault();
document.getElementById('content').appendChild(element);

function applyInitialAppearance(viewport: PlanarViewport) {
  viewport.setDisplaySetAppearance(ctDisplaySetId, { voiRange: ctVoiRange });
  viewport.setDisplaySetAppearance(ptDisplaySetId, {
    colormap: { name: PET_PALETTE },
    opacity: PET_OPACITY,
  });
}

function addControls(viewport: PlanarViewport) {
  const orientations = {
    axial: Enums.OrientationAxis.AXIAL,
    sagittal: Enums.OrientationAxis.SAGITTAL,
    coronal: Enums.OrientationAxis.CORONAL,
    oblique: {
      viewUp: [-0.43474846, 0.39759962, 0.80802742] as Types.Point3,
      viewPlaneNormal: [-0.59626875, 0.54531816, -0.58914488] as Types.Point3,
    },
  };
  const orientation = addDropdownToToolbar({
    id: 'plane',
    labelText: 'Plane',
    options: { values: Object.keys(orientations), defaultValue: 'sagittal' },
    onSelectedValueChange: (plane) => {
      viewport.setOrientation(orientations[plane]);
      viewport.resetViewState({ resetOrientation: false });
    },
  });

  addButtonToToolbar({
    title: 'Set CT VOI Range',
    onClick: () =>
      viewport.setDisplaySetAppearance(ctDisplaySetId, {
        voiRange: { lower: -1500, upper: 2500 },
      }),
  });

  // Hiding a layer keeps its bindings, appearance and position.
  addButtonToToolbar({
    title: 'Toggle PET',
    onClick: () => {
      const { visible = true } =
        viewport.getEffectiveDisplaySetAppearance(ptDisplaySetId);
      viewport.setDisplaySetAppearance(ptDisplaySetId, { visible: !visible });
    },
  });
  const palette = addDropdownToToolbar({
    id: 'pet-palette',
    labelText: 'PET palette',
    options: { values: vtkColorMaps.rgbPresetNames, defaultValue: PET_PALETTE },
    onSelectedValueChange: (name) =>
      viewport.setDisplaySetAppearance(ptDisplaySetId, { colormap: { name } }),
  });
  addSliderToToolbar({
    id: 'pet-opacity',
    title: 'PET opacity',
    range: [0, 1],
    step: 0.05,
    defaultValue: PET_OPACITY,
    onSelectedValueChange: (value) =>
      viewport.setDisplaySetAppearance(ptDisplaySetId, {
        opacity: Number(value),
      }),
  });
  addSliderToToolbar({
    id: 'pet-threshold',
    title: 'PET threshold',
    range: [0, 5],
    step: 0.1,
    defaultValue: 0,
    onSelectedValueChange: (value) =>
      viewport.setDisplaySetAppearance(ptDisplaySetId, {
        colormap: { threshold: Number(value) || undefined },
      }),
  });
  addButtonToToolbar({
    title: 'Reset Camera',
    onClick: () => {
      viewport.resetViewState();
      orientation.value = 'sagittal';
    },
  });
  addButtonToToolbar({
    title: 'Reset Viewport',
    onClick: () => {
      viewport.reset();
      applyInitialAppearance(viewport);
      orientation.value = 'sagittal';
    },
  });

  // Reflect what Cornerstone actually draws, including a reset and zero opacity.
  const details = document.createElement('output');
  details.id = 'event-details';
  element.after(details);
  const opacityInput = document.querySelector<HTMLInputElement>('#pet-opacity');
  const thresholdInput =
    document.querySelector<HTMLInputElement>('#pet-threshold');
  element.addEventListener(
    Enums.Events.DISPLAY_SET_APPEARANCE_CHANGED,
    (event) => {
      const { displaySetId, effective, cause } = (
        event as Types.EventTypes.DisplaySetAppearanceChangedEvent
      ).detail;
      if (displaySetId !== ptDisplaySetId || !effective) return;
      const { colormap, opacity = 1, visible = true } = effective;
      palette.value = colormap?.name ?? PET_PALETTE;
      opacityInput.value = String(opacity);
      thresholdInput.value = String(colormap?.threshold ?? 0);
      details.value = `PET (${cause}) · ${visible ? 'shown' : 'hidden'} · ${palette.value} · Opacity ${opacity.toFixed(2)} · Threshold ${colormap?.threshold?.toFixed(2) ?? 'off'}`;
    }
  );
}

async function run() {
  await initDemo();

  const StudyInstanceUID =
    '1.3.6.1.4.1.14519.5.2.1.7009.2403.334240657131972136850343327463';

  const ctImageIds = await loadDemoSeries({
    StudyInstanceUID,
    SeriesInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.226151125820845824875394858561',
  });

  const ptImageIds = await loadDemoSeries({
    StudyInstanceUID,
    SeriesInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.879445243400782656317561081015',
  });

  const renderingEngine = new RenderingEngine(renderingEngineId);

  renderingEngine.enableElement({
    viewportId,
    type: ViewportType.PLANAR,
    element,
    defaultOptions: {
      orientation: defaultOrientation,
      background: [0, 0.2, 0] as Types.Point3,
    },
  });

  const viewport = renderingEngine.getViewport<PlanarViewport>(viewportId);

  cornerstoneTools.addTool(StackScrollTool);
  cornerstoneTools.addTool(PanTool);
  cornerstoneTools.addTool(ZoomTool);

  const toolGroup = ToolGroupManager.createToolGroup(toolGroupId);
  toolGroup.addViewport(viewportId, renderingEngineId);

  toolGroup.addTool(StackScrollTool.toolName);
  toolGroup.addTool(PanTool.toolName);
  toolGroup.addTool(ZoomTool.toolName);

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

  displaySetRegistry.add(ctDisplaySetId, {
    imageIds: ctImageIds,
    volumeId: ctVolumeId,
  });
  displaySetRegistry.add(ptDisplaySetId, {
    imageIds: ptImageIds,
    volumeId: ptVolumeId,
  });

  await viewport.setDisplaySets(
    {
      displaySetId: ctDisplaySetId,
      options: {
        orientation: defaultOrientation,
        initialImageIdIndex: Math.floor(ctImageIds.length / 2),
      },
    },
    {
      displaySetId: ptDisplaySetId,
      options: {
        orientation: defaultOrientation,
        initialImageIdIndex: Math.floor(ptImageIds.length / 2),
      },
    }
  );

  addControls(viewport);
  applyInitialAppearance(viewport);
  viewport.render();
}

run();
