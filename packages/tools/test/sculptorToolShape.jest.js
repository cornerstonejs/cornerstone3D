import {
  addTool,
  annotation,
  PlanarFreehandROITool,
  SculptorTool,
} from '../src';
import CircleSculptCursor from '../src/tools/SculptorTool/CircleSculptCursor';
import { Freehand, openContourScene } from './contourScene';

let scene, sculptor, record, used;
const settle = () => new Promise((resolve) => setTimeout(resolve, 60));

/** A shape of an application, which notes that the tool uses it. */
class CustomShape extends CircleSculptCursor {
  configureToolSize(evt) {
    used.push('configureToolSize');
    super.configureToolSize(evt);
  }
  getMaxSpacing(minSpacing) {
    used.push('getMaxSpacing');
    return super.getMaxSpacing(minSpacing);
  }
}

beforeEach(async () => {
  used = [];
  scene = await openContourScene({ slices: 1, interpolation: false });
  const { group } = scene;
  for (const tool of [PlanarFreehandROITool, SculptorTool]) addTool(tool);
  group.addTool(PlanarFreehandROITool.toolName);
  group.addTool(SculptorTool.toolName);
  group.setToolPassive(Freehand.toolName);
  const bindings = [{ mouseButton: 1 }];
  group.setToolActive(PlanarFreehandROITool.toolName, { bindings });
  scene.draw(
    Array.from({ length: 60 }, (_, i) => [
      8 + 4 * Math.cos((i * Math.PI) / 30),
      8 + 4 * Math.sin((i * Math.PI) / 30),
    ])
  );
  [record] = annotation.state.getAllAnnotations();
  group.setToolPassive(PlanarFreehandROITool.toolName);
  group.setToolActive(SculptorTool.toolName, { bindings });
  sculptor = group.getToolInstance(SculptorTool.toolName);
  sculptor.registerShapes('Custom', CustomShape);
});
afterEach(() => scene.close());

/** Pushes the lower edge of the circle and says whether the contour changed. */
async function push() {
  const before = JSON.stringify(record.data.contour.polyline);
  const drag = scene.press([8, 11]);
  for (const y of [11.5, 12, 12.5]) drag.move([8, y]);
  drag.release();
  await settle();
  return JSON.stringify(record.data.contour.polyline) !== before;
}

describe('setToolShape of the sculptor', () => {
  it('sculpts with a registered shape', async () => {
    sculptor.setToolShape('Custom');

    expect(await push()).toBe(true);
    expect(new Set(used)).toEqual(
      new Set(['configureToolSize', 'getMaxSpacing'])
    );
  });

  it.each([
    ['the circle by its name', 'Circle'],
    ['a shape that is not registered', 'Unknown'],
  ])('sculpts with the circle for %s', async (_name, shape) => {
    sculptor.setToolShape('Custom');
    sculptor.setToolShape(shape);

    expect(await push()).toBe(true);
    expect(used).toEqual([]);
  });
});
