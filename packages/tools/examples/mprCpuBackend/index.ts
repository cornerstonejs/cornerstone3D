import type { PlanarViewport } from '@cornerstonejs/core';
import {
  Enums,
  RenderingEngine,
  displaySetRegistry,
} from '@cornerstonejs/core';
import {
  Enums as ToolEnums,
  PanTool,
  StackScrollTool,
  ToolGroupManager,
  WindowLevelTool,
  ZoomTool,
  addTool,
} from '@cornerstonejs/tools';
import {
  ctVoiRange,
  initDemo,
  setTitleAndDescription,
} from '../../../../utils/demo/helpers';
import { loadDemoSeries } from '../../../../utils/demo/helpers/loadDemoSeries';

const { OrientationAxis, RenderBackends, ViewportType } = Enums;
const { MouseBindings } = ToolEnums;
const renderingEngineId = 'mprCpuBackend';
const displaySetId = 'mprCpuBackend:ct';

setTitleAndDescription(
  'MPR on the CPU',
  'One CT in its acquisition plane and two orthogonal reformats. Each viewport pins the CPU render backend, so a 2D canvas draws it, with or without WebGL. Under each viewport is what getRenderPlan() reports. Scroll with the wheel, adjust the window with the left button, zoom with the right button and pan with the middle button.'
);

const content = document.getElementById('content');
const viewportGrid = document.createElement('div');
viewportGrid.style.cssText = 'display:flex;flex-wrap:wrap;gap:12px';
content.append(viewportGrid);

const planes = [
  {
    viewportId: 'acquisition',
    title: 'Acquisition plane',
    orientation: OrientationAxis.ACQUISITION,
  },
  {
    viewportId: 'sagittal',
    title: 'Sagittal reformat',
    orientation: OrientationAxis.SAGITTAL_REFORMAT,
  },
  {
    viewportId: 'coronal',
    title: 'Coronal reformat',
    orientation: OrientationAxis.CORONAL_REFORMAT,
  },
];

function addViewportElement(viewportId: string, title: string) {
  const panel = document.createElement('div');
  const caption = document.createElement('p');
  const element = document.createElement('div');
  const status = document.createElement('ul');
  caption.textContent = title;
  element.id = viewportId + '-viewport';
  status.id = viewportId + '-status';
  element.style.cssText = 'width:320px;height:320px';
  element.oncontextmenu = (event) => event.preventDefault();
  panel.style.width = '320px';
  panel.append(caption, element, status);
  viewportGrid.append(panel);
  return element;
}

/** What the render plan, the slice, the zoom and the window of a viewport are. */
function describe(viewport: PlanarViewport) {
  const [layer] = viewport.getRenderPlan();
  if (!layer) return ['Render plan: not drawn yet'];
  const { zoom = 1 } = viewport.getViewFraming({ zoom: true }) ?? {};
  const appearance = viewport.getEffectiveDisplaySetAppearance(displaySetId);
  const { lower, upper } = appearance.voiRange;
  const slice = viewport.getSliceIndex() + 1;
  return [
    `Render plan: backend ${layer.backend}, draw ${layer.draw}, ` +
      `reslice ${layer.reslice}, reason ${layer.reason ?? 'none'}`,
    `Slice ${slice} of ${viewport.getNumberOfSlices()}, ` +
      `zoom ${zoom.toFixed(2)}, ` +
      `window ${Math.round(upper - lower)}, level ${Math.round((upper + lower) / 2)}`,
  ];
}

async function run() {
  await initDemo();

  const imageIds = await loadDemoSeries({
    StudyInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.334240657131972136850343327463',
    SeriesInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.226151125820845824875394858561',
  });
  // The reformats read the volume that the library makes from these images.
  displaySetRegistry.add(displaySetId, { imageIds });

  const renderingEngine = new RenderingEngine(renderingEngineId);
  renderingEngine.setViewports(
    planes.map(({ viewportId, title }) => ({
      viewportId,
      type: ViewportType.PLANAR,
      element: addViewportElement(viewportId, title),
    }))
  );

  for (const tool of [WindowLevelTool, ZoomTool, PanTool, StackScrollTool]) {
    addTool(tool);
  }
  const toolGroup = ToolGroupManager.createToolGroup('mprCpuBackend');
  const bindings = [
    [WindowLevelTool, MouseBindings.Primary],
    [ZoomTool, MouseBindings.Secondary],
    [PanTool, MouseBindings.Auxiliary],
    [StackScrollTool, MouseBindings.Wheel],
  ] as const;
  for (const [tool, mouseButton] of bindings) {
    toolGroup.addTool(tool.toolName);
    toolGroup.setToolActive(tool.toolName, { bindings: [{ mouseButton }] });
  }

  for (const { viewportId, orientation } of planes) {
    toolGroup.addViewport(viewportId, renderingEngineId);
    const viewport = renderingEngine.getViewport<PlanarViewport>(viewportId);
    const status = document.getElementById(viewportId + '-status');
    const refresh = () => {
      const lines = describe(viewport);
      status.replaceChildren(
        ...lines.map((text) => {
          const item = document.createElement('li');
          item.textContent = text;
          return item;
        })
      );
    };
    viewport.element.addEventListener(Enums.Events.IMAGE_RENDERED, refresh);
    viewport.element.addEventListener(
      Enums.Events.RENDER_PLAN_CHANGED,
      refresh
    );

    // Pin the CPU for this display set in this viewport. Without the option,
    // the global rendering.planar.renderBackend decides, and its default,
    // 'auto', draws with WebGL where the device has it.
    await viewport.setDisplaySets({
      displaySetId,
      options: {
        orientation,
        renderBackend: RenderBackends.CPU,
        // The acquisition plane opens on the middle image. A reformat
        // opens in the middle of the volume.
        initialImageIdIndex: Math.floor(imageIds.length / 2),
        appearance: { voiRange: ctVoiRange },
      },
    });
    viewport.render();
  }
}

run();
