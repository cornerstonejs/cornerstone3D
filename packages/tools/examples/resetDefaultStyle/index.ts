import { RenderingEngine } from '@cornerstonejs/core';
import {
  addTool,
  AngleTool,
  annotation,
  batch,
  LengthTool,
  segmentation,
  ToolGroupManager,
  utilities,
} from '@cornerstonejs/tools';
import {
  addButtonToToolbar,
  initDemo,
  setTitleAndDescription,
} from '../../../../utils/demo/helpers';
import {
  createIntensityStudy,
  showSpheres,
} from '../../../../utils/demo/helpers/createIntensityStudy';

setTitleAndDescription(
  'Reset style defaults',
  'Reset the dash or fill on the left, then change the application defaults. The right pane always inherits them. Reset the whole Length tool to restore its width too.'
);

async function run() {
  await initDemo();
  const study = createIntensityStudy();
  const { mask, source, segmentationId } = study;
  utilities.segmentation.thresholdVolumeByRange(
    mask,
    [{ volume: source, lower: 100, upper: 300 }],
    { segmentationId, segmentIndex: 1, overwrite: true }
  );
  const engine = new RenderingEngine('styles');
  const row = document.createElement('div');
  row.style.cssText = 'display:flex;gap:12px;flex-wrap:wrap';
  document.getElementById('content').append(row);
  const left = await showSpheres(engine, row, 'left', study);
  const right = await showSpheres(engine, row, 'right', study);
  const group = ToolGroupManager.createToolGroup('measurements');
  for (const tool of [LengthTool, AngleTool]) {
    addTool(tool);
    group.addTool(tool.toolName);
    group.setToolEnabled(tool.toolName);
  }
  for (const pane of [left, right])
    group.addViewport(pane.viewport.id, engine.id);

  const length = { toolName: LengthTool.toolName };
  const view = left.view;
  annotation.setDefaultStyle('Length', { lineWidth: 2, lineDash: '6,4' });
  segmentation.setDefaultStyle('Labelmap', { fillAlpha: 0.35 });
  view.setDefaultStyle({ toolName: 'Angle' }, { color: 'orange' });
  function override() {
    view.setDefaultStyle(length, { lineWidth: 5, lineDash: '2,5' });
    view.setDefaultStyle('Labelmap', { fillAlpha: 0.9 });
  }
  override();
  LengthTool.hydrate(left.viewport, [
    [10, 14, 12],
    [70, 14, 12],
  ]);
  AngleTool.hydrate(left.viewport, [
    [10, 78, 12],
    [28, 87, 12],
    [48, 78, 12],
  ]);

  function refresh() {
    for (const pane of [left, right]) {
      const { lineDash, lineWidth } = pane.view.getDefaultStyle(length);
      const { fillAlpha } = pane.view.getDefaultStyle('Labelmap');
      pane.caption.textContent = `${pane === left ? 'Left' : 'Right'} · Dash ${lineDash || 'solid'} · Width ${lineWidth} · Fill ${Math.round(100 * fillAlpha)}%`;
    }
  }
  function button(title: string, action: () => void) {
    addButtonToToolbar({
      title,
      onClick: () => {
        batch(action);
        refresh();
      },
    });
  }
  button('Reset left dash', () => view.resetDefaultStyle(length, 'lineDash'));
  button('Reset left fill', () =>
    view.resetDefaultStyle('Labelmap', 'fillAlpha')
  );
  button('Reset left Length', () => view.resetDefaultStyle(length));
  button('Change app defaults', () => {
    const alternate = annotation.getDefaultStyle('Length').lineDash !== '16,6';
    annotation.setDefaultStyle('Length', {
      lineDash: alternate ? '16,6' : '6,4',
    });
    segmentation.setDefaultStyle('Labelmap', {
      fillAlpha: alternate ? 0.65 : 0.35,
    });
  });
  button('Reset app defaults', () => {
    annotation.resetDefaultStyle('Length', 'lineDash');
    segmentation.resetDefaultStyle('Labelmap', 'fillAlpha');
  });
  button('Override left again', override);
  refresh();
}

run();
