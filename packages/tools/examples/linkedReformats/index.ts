import {
  Enums,
  RenderingEngine,
  type PlanarViewport,
} from '@cornerstonejs/core';
import {
  Enums as ToolEnums,
  PanTool,
  StackScrollTool,
  ToolGroupManager,
  ZoomTool,
  addTool,
  synchronizers,
} from '@cornerstonejs/tools';
import {
  addButtonToToolbar,
  addDropdownToToolbar,
  initDemo,
  setTitleAndDescription,
} from '../../../../utils/demo/helpers';
import { createStudy } from '../viewportDisplay/createStudy';

setTitleAndDescription(
  'Link reconstructed slices',
  'Scroll either image with the wheel. Drag to pan and right-drag to zoom. Only the slice is linked. The two viewports show different phases of one synthetic study.'
);

async function run() {
  await initDemo();
  const { displaySetId, dispose } = createStudy('linked', 'linked-frame', 48);
  const engine = new RenderingEngine('linked');
  const sync = synchronizers.createImageSliceSynchronizer('slices');
  const group = ToolGroupManager.createToolGroup('navigation');
  const { Primary, Secondary, Wheel } = ToolEnums.MouseBindings;
  for (const [tool, mouseButton] of [
    [PanTool, Primary],
    [ZoomTool, Secondary],
    [StackScrollTool, Wheel],
  ] as const) {
    addTool(tool);
    group.addTool(tool.toolName);
    group.setToolActive(tool.toolName, { bindings: [{ mouseButton }] });
  }

  const { CORONAL, SAGITTAL, AXIAL } = Enums.OrientationAxis;
  const row = document.createElement('div');
  row.style.cssText = 'display:flex;gap:12px;flex-wrap:wrap';
  document.getElementById('content').append(row);
  const panes: PlanarViewport[] = [];
  for (const dimensionGroupNumber of [10, 20]) {
    const viewportId = 'phase-' + dimensionGroupNumber;
    const panel = document.createElement('div');
    const caption = document.createElement('p');
    const element = document.createElement('div');
    element.style.cssText = 'width:min(44vw,480px);aspect-ratio:1';
    element.oncontextmenu = (e) => e.preventDefault();
    panel.append(caption, element);
    row.append(panel);

    engine.enableElement({
      viewportId,
      element,
      type: Enums.ViewportType.PLANAR,
    });
    const viewport = engine.getViewport<PlanarViewport>(viewportId);
    await viewport.setDisplaySets({
      displaySetId,
      options: { orientation: CORONAL },
    });
    await viewport.ensureVolume();
    viewport.setViewState({ dimensionGroupNumber });
    viewport.setDisplaySetAppearance(displaySetId, {
      voiRange: { lower: 0, upper: 255 },
    });
    const update = () => {
      const phase = viewport.getViewState().dimensionGroupNumber;
      caption.textContent = `Group ${phase} · Slice ${viewport.getSliceIndex() + 1} of ${viewport.getNumberOfSlices()}`;
    };
    element.addEventListener(Enums.Events.NEW_IMAGE, update);
    update();
    viewport.render();
    group.addViewport(viewportId, engine.id);
    // add() links both directions. No camera synchronization is needed.
    sync.add({ viewportId, renderingEngineId: engine.id });
    panes.push(viewport);
  }

  addDropdownToToolbar({
    id: 'plane',
    labelText: 'Plane',
    options: {
      values: [CORONAL, SAGITTAL, AXIAL],
      labels: ['Coronal', 'Sagittal', 'Axial'],
      defaultValue: CORONAL,
    },
    onSelectedValueChange: (plane) => {
      for (const viewport of panes)
        viewport.setOrientation(plane as Enums.OrientationAxis);
    },
  });
  addButtonToToolbar({
    title: 'Zoom right',
    onClick: () => {
      const right = panes[1];
      const { clientWidth, clientHeight } = right.element;
      right.setZoom(1.5, [clientWidth * 0.7, clientHeight * 0.5]);
      right.render();
    },
  });
  addButtonToToolbar({
    title: 'Reset framing',
    onClick: () => {
      for (const viewport of panes) {
        viewport.setZoom(1);
        viewport.setPan([0, 0]);
        viewport.render();
      }
    },
  });
  window.addEventListener('pagehide', dispose, { once: true });
}

run();
