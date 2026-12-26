import {
  Enums,
  RenderingEngine,
  type PlanarViewport,
} from '@cornerstonejs/core';
import { ToolGroupManager, hotkeys, utilities } from '@cornerstonejs/tools';
import {
  addBrushSizeSlider,
  addDropdownToToolbar,
  addManipulationBindings,
  initDemo,
  labelmapTools,
  setTitleAndDescription,
} from './index';
import { loadDemoSeries } from './loadDemoSeries';
import type { DemoConfig } from './exampleParameters';

const study =
  '1.3.6.1.4.1.14519.5.2.1.7009.2403.334240657131972136850343327463';
const ctSeries =
  '1.3.6.1.4.1.14519.5.2.1.7009.2403.226151125820845824875394858561';
const petSeries =
  '1.3.6.1.4.1.14519.5.2.1.7009.2403.879445243400782656317561081015';

/**
 * Shared controls and public sample data for the PET/CT labelmap examples.
 * `demoConfig` goes to `initDemo`.
 */
export async function preparePetCtMask(
  title: string,
  description: string,
  demoConfig?: DemoConfig
) {
  setTitleAndDescription(title, description);
  await initDemo(demoConfig);
  const content = document.getElementById('content');
  const grid = document.createElement('div');
  grid.style.cssText = 'display:flex; flex-wrap:wrap; gap:8px;';
  const instructions = document.createElement('p');
  instructions.textContent =
    'Paint with the left button, pan with the middle button, zoom with the right button and scroll with the wheel. Use Enter to accept a threshold preview or Escape to reject it. Undo with Ctrl+Z or ⌘Z.';
  content.append(grid, instructions);
  hotkeys.bind(content);

  const toolGroup = ToolGroupManager.createToolGroup('TOOL_GROUP_ID');
  addDropdownToToolbar({
    id: 'LABELMAP_TOOLS_DROPDOWN',
    options: { map: labelmapTools.toolMap, defaultValue: 'CircularBrush' },
    onSelectedValueChange: (name) => toolGroup.setActivePrimaryTool(name),
    labelText: 'Tool',
  });
  addManipulationBindings(toolGroup, { toolMap: labelmapTools.toolMap });
  addBrushSizeSlider({ toolGroupId: toolGroup.id });
  addDropdownToToolbar({
    labelText: 'Threshold',
    options: {
      values: Array.from(labelmapTools.thresholdOptions.keys()),
      defaultValue: 'Dynamic Radius 2',
    },
    onSelectedValueChange: (name) =>
      utilities.segmentation.setBrushThresholdForToolGroup(
        toolGroup.id,
        labelmapTools.thresholdOptions.get(name)
      ),
  });

  const engine = new RenderingEngine('myRenderingEngine');
  function addPane(name: string) {
    const panel = document.createElement('div');
    panel.textContent = name;
    const element = document.createElement('div');
    element.style.cssText = 'width:min(512px,90vw);aspect-ratio:1;';
    element.oncontextmenu = () => false;
    panel.append(element);
    grid.append(panel);
    engine.enableElement({
      viewportId: name,
      element,
      type: Enums.ViewportType.PLANAR,
    });
    toolGroup.addViewport(name, engine.id);
    return engine.getViewport<PlanarViewport>(name);
  }
  const ct = addPane('CT');
  const pet = addPane('PET');
  const [ctImageIds, petImageIds] = await Promise.all(
    [ctSeries, petSeries].map((SeriesInstanceUID) =>
      loadDemoSeries({ StudyInstanceUID: study, SeriesInstanceUID })
    )
  );
  return { ct, pet, ctImageIds, petImageIds };
}
