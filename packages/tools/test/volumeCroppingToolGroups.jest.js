jest.mock('@cornerstonejs/core', () => {
  const actual = jest.requireActual('@cornerstonejs/core');

  return { ...actual, getEnabledElement: jest.fn() };
});

import {
  eventTarget,
  getEnabledElement,
  utilities,
} from '@cornerstonejs/core';
import { Events, ToolModes } from '../src/enums';
import { addTool, removeTool } from '../src/store/addTool';
import * as ToolGroupManager from '../src/store/ToolGroupManager';
import VolumeCroppingTool from '../src/tools/VolumeCroppingTool';
import VolumeCroppingControlTool from '../src/tools/VolumeCroppingControlTool';

// Real tools in real tool groups, which talk through the real event target.
// Only what draws is replaced.

const BOX = VolumeCroppingTool.toolName;
const LINES = VolumeCroppingControlTool.toolName;

/** The six planes of a box whose lower x plane is at `x`. */
const planesAt = (x) =>
  [
    [1, 0, 0],
    [-1, 0, 0],
    [0, 1, 0],
    [0, -1, 0],
    [0, 0, 1],
    [0, 0, -1],
  ].map((normal, i) => ({ origin: [i === 0 ? x : 50, 50, 50], normal }));

const lowerX = (planes) => planes[0]?.origin[0];

function getOrCreateGroup(id) {
  return (
    ToolGroupManager.getToolGroup(id) ?? ToolGroupManager.createToolGroup(id)
  );
}

/** A crop box in a tool group, which is on. */
function addBox(groupId, x) {
  const group = getOrCreateGroup(groupId);
  group.addTool(BOX);
  const box = group.getToolInstance(BOX);

  box._getViewport = () => ({ render: jest.fn(), getActors: () => [] });
  for (const name of [
    '_updateFaceSpheresFromClippingPlanes',
    '_updateCornerSpheresFromFaces',
    '_updateFaceSpheresFromCorners',
    '_updateCornerSpheres',
    '_setHandlesInScene',
  ]) {
    box[name] = jest.fn();
  }
  box.sphereStates = [{}];
  // Core states no series on the image data of a volume.
  box.seriesInstanceUID = 'unknown';
  box.originalClippingPlanes = planesAt(x);

  const setMode = (mode) => {
    box.mode = mode;
    if (mode === ToolModes.Active) {
      box.onSetToolActive();
    } else {
      box.onSetToolDisabled();
    }
  };
  setMode(ToolModes.Active);

  return { setMode, x: () => lowerX(box.originalClippingPlanes), box };
}

/** The crop lines in a tool group, and a drag of the lower x line. */
function addLines(groupId, configuration) {
  const group = getOrCreateGroup(groupId);
  group.addTool(LINES, configuration);
  const lines = group.getToolInstance(LINES);
  lines.seriesInstanceUID = 'unknown';
  lines.mode = ToolModes.Enabled;
  lines.onSetToolEnabled();

  const drag = (delta) => {
    const annotation = {
      data: {
        handles: {
          activeOperation: 1,
          activePlaneIndex: 0,
          clippingPlanes: planesAt(lowerX(lines.clippingPlanes)),
        },
      },
    };
    lines._getAnnotations = () => [annotation];
    lines.filterInteractableAnnotationsForElement = () => [annotation];
    getEnabledElement.mockReturnValue({ viewport: {} });
    lines._dragCallback({
      detail: { element: {}, deltaPoints: { world: [delta, 0, 0] } },
    });
  };

  return { drag, x: () => lowerX(lines.clippingPlanes), lines };
}

beforeEach(() => {
  addTool(VolumeCroppingTool);
  addTool(VolumeCroppingControlTool);
});

afterEach(() => {
  ToolGroupManager.destroy();
  removeTool(VolumeCroppingTool);
  removeTool(VolumeCroppingControlTool);
});

describe('two crop boxes with lines of their own', () => {
  const layouts = [
    [
      'each in one tool group',
      () => ({
        a: { ...pick(addBox('a', 10), addLines('a')) },
        b: { ...pick(addBox('b', 20), addLines('b')) },
      }),
    ],
    [
      'with the lines in other tool groups that name the box',
      () => ({
        a: pick(
          addBox('box-a', 10),
          addLines('lines-a', { sourceToolGroupId: 'box-a' })
        ),
        b: pick(
          addBox('box-b', 20),
          addLines('lines-b', { sourceToolGroupId: 'box-b' })
        ),
      }),
    ],
  ];
  const pick = (box, lines) => ({ box, lines });

  /** Starts from the lines at their own box, whatever the order of creation. */
  const settle = ({ a, b }) => {
    for (const { box } of [a, b]) {
      box.box._notifyClippingPlanesChanged();
    }
    expect([a.lines.x(), b.lines.x()]).toEqual([10, 20]);
  };

  it.each(layouts)('%s: a drag of a line moves its box only', (_name, make) => {
    const { a, b } = make();
    settle({ a, b });

    a.lines.drag(5);

    expect([a.box.x(), a.lines.x()]).toEqual([15, 15]);
    expect([b.box.x(), b.lines.x()]).toEqual([20, 20]);
  });

  it.each(layouts)('%s: a move of a box moves its lines only', (_n, make) => {
    const { a, b } = make();
    settle({ a, b });

    b.box.box.originalClippingPlanes = planesAt(33);
    b.box.box._notifyClippingPlanesChanged();

    expect([a.box.x(), a.lines.x()]).toEqual([10, 10]);
    expect([b.box.x(), b.lines.x()]).toEqual([33, 33]);
  });

  it.each(layouts)(
    '%s: a box that is switched on takes the move of its lines only',
    (_name, make) => {
      const { a, b } = make();
      settle({ a, b });

      a.box.setMode(ToolModes.Disabled);
      b.box.setMode(ToolModes.Disabled);
      a.lines.drag(5);
      b.box.setMode(ToolModes.Active);
      expect(b.box.x()).toBe(20);

      a.box.setMode(ToolModes.Active);
      expect([a.box.x(), a.lines.x()]).toEqual([15, 15]);
      expect([b.box.x(), b.lines.x()]).toEqual([20, 20]);
    }
  );
});

describe('the crop box of lines that name none', () => {
  it('is the only one, also in another tool group', () => {
    const box = addBox('box', 10);
    const lines = addLines('lines');

    expect(lines.x()).toBe(10);
    lines.drag(5);
    expect([box.x(), lines.x()]).toEqual([15, 15]);
  });

  it('is none of several in other tool groups, which is said once', () => {
    const boxes = [addBox('box-a', 10), addBox('box-b', 20)];
    const warn = jest
      .spyOn(
        utilities.logger.toolsLog.getLogger('tools.VolumeCroppingControlTool'),
        'warn'
      )
      .mockImplementation(() => {});
    const { lines } = addLines('lines');
    lines._syncWithVolumeCroppingTool(planesAt(1));
    const warnings = warn.mock.calls.flat().join('\n');
    warn.mockRestore();

    boxes[0].box._notifyClippingPlanesChanged();
    lines._notifyVolumeCroppingTool({ clippingPlanes: planesAt(2) });

    expect(boxes.map((box) => box.x())).toEqual([10, 20]);
    expect(lowerX(lines.clippingPlanes)).toBe(1);
    expect(warnings.match(/sourceToolGroupId/g)).toHaveLength(1);
  });

  it('may be missing: an application still hears of the lines', () => {
    const heard = [];
    const listener = ({ detail }) => heard.push(lowerX(detail.clippingPlanes));
    const { lines } = addLines('lines');
    const type = Events.VOLUMECROPPINGCONTROL_TOOL_CHANGED;

    eventTarget.addEventListener(type, listener);
    lines._notifyVolumeCroppingTool({ clippingPlanes: planesAt(2) });
    eventTarget.removeEventListener(type, listener);

    expect(heard).toEqual([2]);
  });

  it('still takes an event that names no tool group', () => {
    const box = addBox('box', 10);
    const { lines } = addLines('lines');

    eventTarget.dispatchEvent(
      new CustomEvent(Events.VOLUMECROPPINGCONTROL_TOOL_CHANGED, {
        detail: { seriesInstanceUID: 'unknown', clippingPlanes: planesAt(12) },
      })
    );

    expect([box.x(), lowerX(lines.clippingPlanes)]).toEqual([12, 12]);
  });
});
