import {
  Enums,
  RenderingEngine,
  utilities,
  type VolumeViewport3D,
} from '@cornerstonejs/core';
import {
  Enums as ToolEnums,
  TrackballRotateTool,
  ToolGroupManager,
  addTool,
  context,
  segmentation,
  utilities as toolUtilities,
} from '@cornerstonejs/tools';
import {
  addButtonToToolbar,
  initDemo,
  setTitleAndDescription,
} from '../../../../utils/demo/helpers';
import {
  createIntensityStudy,
  makePane,
  showSpheres,
} from '../../../../utils/demo/helpers/createIntensityStudy';

setTitleAndDescription(
  'Threshold a mask and update its surface',
  'The top row has intensities 99, 100, 101. The bottom row has 299, 300, 301. Both range limits are included. Hide the surface, change the range, then show it again. Drag to rotate the mesh.'
);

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
  // The study adds its mask once, and both views match the scope. With 'auto',
  // the planar view uses the Labelmap it supplies; the 3D view prefers surfaces.
  const study = createIntensityStudy();
  const { source, mask, segmentationId, values } = study;
  const engine = new RenderingEngine('threshold');
  const row = document.createElement('div');
  row.style.cssText = 'display:flex;gap:12px;flex-wrap:wrap';
  document.getElementById('content').append(row);
  const left = await showSpheres(engine, row, 'mask', study);
  // The planar view joins a tool group, although it has no tools: contours,
  // such as a defaultRepresentation of 'Contour', draw only in a tool group.
  const maskGroup = ToolGroupManager.createToolGroup('mask');
  maskGroup.addViewport(left.viewport.id, engine.id);
  const { element, caption } = makePane(row);
  const viewportId = 'surface';
  engine.enableElement({
    viewportId,
    element,
    type: Enums.ViewportType.VOLUME_3D,
    defaultOptions: { orientation: Enums.OrientationAxis.AXIAL },
  });
  const viewport = engine.getViewport<VolumeViewport3D>(viewportId);
  // Fit the whole study, even when only one of the six spheres is selected.
  element.addEventListener(Enums.Events.CAMERA_RESET, () => {
    viewport.setViewState({
      parallelProjection: true,
      parallelScale: 48,
      focalPoint: [48, 48, 12],
      position: [48, 48, -120],
      viewUp: [0, -1, 0],
    });
  });
  const group = ToolGroupManager.createToolGroup('rotate');
  addTool(TrackballRotateTool);
  group.addTool(TrackballRotateTool.toolName);
  group.addViewport(viewportId, engine.id);
  group.setToolActive(TrackballRotateTool.toolName, {
    bindings: [{ mouseButton: ToolEnums.MouseBindings.Primary }],
  });

  // This is the only edit. No surface conversion or refresh call is needed.
  function apply(lower: number, upper: number, recordHistory = true) {
    toolUtilities.segmentation.thresholdVolumeByRange(
      mask,
      [{ volume: source, lower, upper }],
      {
        segmentationId,
        segmentIndex: 1,
        overwrite: true,
        recordHistory,
      }
    );
    updateCaption();
  }
  function updateCaption() {
    const selected = values.filter(
      (_, i) =>
        mask.voxelManager.getAtIJK(16 + 32 * (i % 3), i < 3 ? 32 : 64, 12) === 1
    );
    left.caption.textContent = 'Selected · ' + selected.join(', ');
  }
  apply(100, 300, false);
  // Prefer surfaces in the 3D view. It draws one generated from the labelmap
  // and updates it after each edit. The planar view keeps the labelmap.
  context.forViewport(viewport).configure({ defaultRepresentation: 'Surface' });
  // The eye button hides this segmentation in the 3D view only.
  const surface = segmentation
    .get(segmentationId)
    .display.forViewport(viewport);
  caption.textContent = '3D surface';
  for (const [lower, upper] of [
    [100, 300],
    [100, 100],
    [300, 300],
    [99, 301],
  ]) {
    addButtonToToolbar({
      title: `${lower}–${upper}`,
      onClick: () => apply(lower, upper),
    });
  }
  const toggle = addButtonToToolbar({
    title: 'Hide surface',
    onClick: () => {
      const show = !surface.visible;
      surface.setVisible(show);
      toggle.textContent = show ? 'Hide surface' : 'Show surface';
      caption.textContent = show
        ? '3D surface'
        : 'Hidden · Change the range, then show the surface';
    },
  });
  const history = utilities.HistoryMemo.DefaultHistoryMemo;
  addButtonToToolbar({
    title: 'Undo',
    onClick: () => {
      history.undo();
      updateCaption();
    },
  });
  addButtonToToolbar({
    title: 'Redo',
    onClick: () => {
      history.redo();
      updateCaption();
    },
  });
}

run();
