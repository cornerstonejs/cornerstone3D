import { addTool, annotation, LengthTool } from '../src';
import { Freehand, openContourScene, openSecondPane } from './contourScene';
import { pass } from './virtualTime';

const label = (pane) =>
  pane.element.querySelector('svg text tspan')?.textContent;

it('redraws both labels when the last length calculation finishes after release', async () => {
  const scene = await openContourScene({ slices: 1 });
  try {
    const panes = [scene.viewport, await openSecondPane(scene, 256)];
    addTool(LengthTool);
    scene.group.setToolPassive(Freehand.toolName);
    scene.group.addTool(LengthTool.toolName);
    scene.group.setToolActive(LengthTool.toolName, {
      bindings: [{ mouseButton: 1 }],
    });
    await pass(250);

    // Draw the last two positions within one statistics throttle interval.
    const drag = scene.press([2, 5]);
    drag.move([5, 5]);
    await pass(32);
    drag.move([7, 5]);
    await pass(32);
    drag.move([10, 5]);
    drag.release();
    await pass(250);

    const [record] = annotation.state.getAllAnnotations();
    expect(Object.values(record.data.cachedStats)[0].length).toBeCloseTo(8);
    expect(panes.map(label)).toEqual(['8.00 mm', '8.00 mm']);
  } finally {
    scene.close();
  }
});
