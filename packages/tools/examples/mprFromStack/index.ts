import type { PlanarViewport, Types } from '@cornerstonejs/core';
import {
  RenderingEngine,
  Enums,
  displaySetRegistry,
  eventTarget,
} from '@cornerstonejs/core';
import {
  initDemo,
  createImageIdsAndCacheMetaData,
  setTitleAndDescription,
  addManipulationBindings,
  getLocalUrl,
  addButtonToToolbar,
} from '../../../../utils/demo/helpers';
import * as cornerstoneTools from '@cornerstonejs/tools';

console.warn(
  'Click on index.ts to open source code for this example --------->'
);

const {
  ToolGroupManager,
  Enums: csToolsEnums,
  CrosshairsTool,
} = cornerstoneTools;
const { MouseBindings } = csToolsEnums;
const { ViewportType, OrientationAxis, Events, BlendModes } = Enums;

const renderingEngineId = 'myRenderingEngine';
const toolGroupId = 'MPR_FROM_STACK_TOOLGROUP';
const displaySetId = 'CT_DISPLAY_SET_ID';
const slabThickness = 20;

/**
 * The three panes of the example. The first is mounted with no orientation,
 * so it draws the images of the series. The other two are mounted with a
 * named plane, so they draw cuts of the volume of the same images.
 */
const panes = [
  { viewportId: 'CT_IMAGES', label: 'Pane 1 (no orientation)', color: 'red' },
  {
    viewportId: 'CT_SAGITTAL',
    label: 'Pane 2 (SAGITTAL)',
    color: 'yellow',
    orientation: OrientationAxis.SAGITTAL,
  },
  {
    viewportId: 'CT_CORONAL',
    label: 'Pane 3 (CORONAL)',
    color: 'lime',
    orientation: OrientationAxis.CORONAL,
  },
];

setTitleAndDescription(
  'MPR from a stack',
  'One CT in three panes. Pane 1 is mounted with no orientation, so it draws the images of the series. Panes 2 and 3 are mounted SAGITTAL and CORONAL, so they draw cuts of the volume of the same images. The panel shows, for each pane, how its source is drawn (the slice of its render plan) and its content mode. Turn the crosshairs on, or set a slab on pane 1, and watch what pane 1 does.'
);

const size = '400px';
const content = document.getElementById('content');
const viewportGrid = document.createElement('div');

viewportGrid.style.display = 'flex';
viewportGrid.style.flexDirection = 'row';
viewportGrid.style.flexWrap = 'wrap';

const elements = panes.map(() => {
  const element = document.createElement('div');

  element.style.width = size;
  element.style.height = size;
  element.oncontextmenu = (e) => e.preventDefault();
  viewportGrid.appendChild(element);

  return element;
});

content.appendChild(viewportGrid);

const panel = document.createElement('pre');

panel.id = 'render-plan-panel';
panel.style.fontSize = '14px';
panel.style.lineHeight = '1.5';
content.appendChild(panel);

const instructions = document.createElement('p');

instructions.innerText = `
  Mouse wheel: scroll. Right drag: zoom. Middle drag: pan.
  With the crosshairs on: drag the centre to move the three panes, drag a round handle to turn two of them.
  `;
content.append(instructions);

let renderingEngine: RenderingEngine | undefined;

/** The viewport of an id in the rendering engine of the example. */
function getViewport(viewportId: string): PlanarViewport | undefined {
  return renderingEngine?.getViewport<PlanarViewport>(viewportId);
}

/**
 * Writes the panel: for each pane, the slice of the render plan of its
 * source, its content mode and the slab of its source.
 */
function updatePanel(): void {
  panel.innerText = panes
    .map(({ viewportId, label }) => {
      const viewport = getViewport(viewportId);
      const [source] = viewport?.getRenderPlan?.() ?? [];
      const appearance = viewport?.getDisplaySetAppearance?.(displaySetId) as
        | { slabThickness?: number }
        | undefined;

      return [
        label.padEnd(26),
        `render plan slice: ${String(source?.slice ?? '-').padEnd(10)}`,
        `getCurrentMode(): ${String(viewport?.getCurrentMode?.() ?? '-').padEnd(7)}`,
        `slab: ${appearance?.slabThickness ?? 0} mm`,
      ].join('  ');
    })
    .join('\n');
}

/** Mounts the series on the three panes as at the start of the example. */
async function mountPanes(): Promise<void> {
  const toolGroup = ToolGroupManager.getToolGroup(toolGroupId);

  toolGroup.setToolDisabled(CrosshairsTool.toolName);
  getViewport(panes[0].viewportId)?.setDisplaySetAppearance(displaySetId, {
    slabThickness: undefined,
    blendMode: undefined,
  });

  await Promise.all(
    panes.map(({ viewportId, orientation }) =>
      getViewport(viewportId).setDisplaySets({
        displaySetId,
        options: orientation ? { orientation } : {},
      })
    )
  );

  renderingEngine.render();
  updatePanel();
}

addButtonToToolbar({
  title: 'Crosshairs on',
  onClick: () => {
    ToolGroupManager.getToolGroup(toolGroupId).setToolActive(
      CrosshairsTool.toolName,
      { bindings: [{ mouseButton: MouseBindings.Primary }] }
    );
    renderingEngine.render();
    updatePanel();
  },
});

addButtonToToolbar({
  title: 'Crosshairs off',
  onClick: () => {
    ToolGroupManager.getToolGroup(toolGroupId).setToolDisabled(
      CrosshairsTool.toolName
    );
    renderingEngine.render();
    updatePanel();
  },
});

addButtonToToolbar({
  title: `MIP slab of ${slabThickness} mm on pane 1`,
  onClick: () => {
    getViewport(panes[0].viewportId).setDisplaySetAppearance(displaySetId, {
      slabThickness,
      blendMode: BlendModes.MAXIMUM_INTENSITY_BLEND,
    });
    updatePanel();
  },
});

addButtonToToolbar({
  title: 'Slab off on pane 1',
  onClick: () => {
    getViewport(panes[0].viewportId).setDisplaySetAppearance(displaySetId, {
      slabThickness: undefined,
      blendMode: undefined,
    });
    updatePanel();
  },
});

addButtonToToolbar({
  title: 'Mount again',
  onClick: () => {
    mountPanes();
  },
});

/** The colour of the reference line of a pane in the other panes. */
function getReferenceLineColor(viewportId: string): string {
  return panes.find((pane) => pane.viewportId === viewportId)?.color ?? 'white';
}

/**
 * Runs the demo
 */
async function run() {
  await initDemo();

  cornerstoneTools.addTool(CrosshairsTool);

  const imageIds = await createImageIdsAndCacheMetaData({
    StudyInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.3671.4754.298665348758363466150039312520',
    SeriesInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.3671.4754.230497515093449653192531406300',
    wadoRsRoot:
      getLocalUrl() || 'https://d14fa38qiwhyfd.cloudfront.net/dicomweb',
  });

  renderingEngine = new RenderingEngine(renderingEngineId);
  renderingEngine.setViewports(
    panes.map(({ viewportId }, index) => ({
      viewportId,
      type: ViewportType.PLANAR,
      element: elements[index],
      defaultOptions: {
        background: <Types.Point3>[0, 0, 0],
      },
    }))
  );

  displaySetRegistry.add(displaySetId, { imageIds });

  const toolGroup = ToolGroupManager.createToolGroup(toolGroupId);

  addManipulationBindings(toolGroup);
  panes.forEach(({ viewportId }) =>
    toolGroup.addViewport(viewportId, renderingEngineId)
  );
  toolGroup.addTool(CrosshairsTool.toolName, {
    getReferenceLineColor,
    getReferenceLineControllable: () => true,
    getReferenceLineDraggableRotatable: () => true,
    getReferenceLineSlabThicknessControlsOn: () => false,
  });

  elements.forEach((element) => {
    [
      Events.IMAGE_RENDERED,
      Events.DISPLAY_SETS_CHANGED,
      Events.RENDER_PLAN_CHANGED,
    ].forEach((eventName) => element.addEventListener(eventName, updatePanel));
  });
  eventTarget.addEventListener(Events.RENDERING_PIPELINE_CHANGED, updatePanel);
  window.setInterval(updatePanel, 500);

  await mountPanes();
}

run();
