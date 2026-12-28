import {
  getEnabledElement,
  getEnabledElementByIds,
  getRenderingEngines,
} from '@cornerstonejs/core';
import { drawLine, drawTextBox } from '../src/drawingSvg';
import addTool from '../src/store/addTool';
import { state } from '../src/store/state';
import { getToolGroup } from '../src/store/ToolGroupManager';
import { getToolCandidates } from '../src/stateManagement/annotation/toolAnnotations';
import { removeAnnotation } from '../src/stateManagement/annotation/annotationState';
import LengthTool from '../src/tools/annotation/LengthTool';
import ScaleOverlayTool from '../src/tools/ScaleOverlayTool';
import { getCalibratedLengthUnitsAndScale } from '../src/utilities/getCalibratedUnits';

jest.mock('@cornerstonejs/core', () => ({
  ...jest.requireActual('@cornerstonejs/core'),
  getEnabledElement: jest.fn(),
  getEnabledElementByIds: jest.fn(),
  getRenderingEngines: jest.fn(),
}));
jest.mock('../src/drawingSvg', () => ({
  ...jest.requireActual('../src/drawingSvg'),
  drawLine: jest.fn(),
  drawTextBox: jest.fn(),
}));
jest.mock('../src/store/ToolGroupManager', () => ({
  ...jest.requireActual('../src/store/ToolGroupManager'),
  getToolGroup: jest.fn(),
}));

const SIZE = 600;
const panes = [];

/**
 * A pane of 600 x 600 canvas pixels that shows `width` units of the world,
 * turned by `rotation` degrees. `image` is what `getImageData` gives, and
 * nothing is shown without it.
 */
function createPane(id, { width = 100, rotation = 0, image = {} } = {}) {
  const radians = (rotation * Math.PI) / 180;
  const [cos, sin] = [Math.cos(radians), Math.sin(radians)];
  const pane = {
    id,
    width,
    image,
    element: document.createElement('div'),
    canvas: { width: SIZE, height: SIZE },
    getViewReference: () => ({
      viewPlaneNormal: [0, 0, -1],
      viewUp: [0, -1, 0],
    }),
    getImageData: () => {
      if (!pane.image) {
        return;
      }
      const spacing = [0.5, 0.5, 1];
      return {
        dimensions: [2000, 2000, 1],
        hasPixelSpacing: true,
        spacing,
        imageData: {
          worldToIndex: (world) => world.map((v, axis) => v / spacing[axis]),
          indexToWorld: (index) => index.map((v, axis) => v * spacing[axis]),
        },
        ...pane.image,
      };
    },
    canvasToWorld: ([x, y]) => {
      const scale = pane.width / SIZE;
      const [u, v] = [(x - SIZE / 2) * scale, (y - SIZE / 2) * scale];
      return [500 + cos * u - sin * v, 500 + sin * u + cos * v, 0];
    },
    worldToCanvas: ([x, y]) => {
      const scale = SIZE / pane.width;
      const [u, v] = [(x - 500) * scale, (y - 500) * scale];
      return [SIZE / 2 + cos * u + sin * v, SIZE / 2 - sin * u + cos * v];
    },
  };
  panes.push(pane);
  return pane;
}

const renderingEngine = { id: 'engine' };
const enabled = (viewport) => ({
  viewport,
  viewportId: viewport.id,
  renderingEngine,
  FrameOfReferenceUID: 'frame-' + viewport.id,
});

/** Draws the scale of a pane, and gives its label and its length on screen. */
function draw(tool, viewport) {
  drawLine.mockClear();
  drawTextBox.mockClear();
  tool.renderAnnotation(enabled(viewport), {});

  if (!drawTextBox.mock.calls.length) {
    expect(drawLine).not.toHaveBeenCalled();
    return null;
  }
  const [, , , start, end] = drawLine.mock.calls[0];
  return {
    label: drawTextBox.mock.calls[0][3][0],
    length: Math.hypot(end[0] - start[0], end[1] - start[1]),
    ends: [start, end],
  };
}

/** What LengthTool measures over the same stretch of the screen. */
function measure(viewport, ends) {
  const image = viewport.getImageData();
  const points = ends.map((end) =>
    image.imageData.worldToIndex(viewport.canvasToWorld(end))
  );
  return LengthTool.calculateLengthInIndex(
    getCalibratedLengthUnitsAndScale(image, points),
    points
  );
}

const zoom = (tool, viewport, width) => {
  viewport.width = width;
  tool.onCameraModified({ detail: { viewportId: viewport.id } });
};

const scales = (viewport) =>
  getToolCandidates(ScaleOverlayTool.toolName, viewport.element);

describe('ScaleOverlayTool', () => {
  let group;
  let tool;

  beforeEach(() => {
    Object.defineProperty(window, 'devicePixelRatio', {
      configurable: true,
      value: 1,
    });
    if (!state.tools[ScaleOverlayTool.toolName]) {
      addTool(ScaleOverlayTool);
    }
    panes.length = 0;
    group = [];
    getRenderingEngines.mockReturnValue([renderingEngine]);
    getToolGroup.mockImplementation(() => ({
      viewportsInfo: group.map(({ id }) => ({ viewportId: id })),
    }));
    getEnabledElement.mockImplementation((element) =>
      enabled(panes.find((pane) => pane.element === element))
    );
    getEnabledElementByIds.mockImplementation((id) =>
      enabled(panes.find((pane) => pane.id === id))
    );
    tool = new ScaleOverlayTool();
  });

  afterEach(() => {
    panes.forEach((pane) =>
      scales(pane).forEach(({ annotationUID }) =>
        removeAnnotation(annotationUID)
      )
    );
  });

  describe('a viewport without a scale', () => {
    it('gets one when it joins the tool group after its image', () => {
      tool.onSetToolEnabled();
      const first = createPane('first');
      group.push(first);

      expect(draw(tool, first)).toMatchObject({ label: '5 cm', length: 300 });

      const second = createPane('second');
      group.push(second);

      expect(draw(tool, second)).toMatchObject({ label: '5 cm', length: 300 });
      expect(draw(tool, first)).toMatchObject({ label: '5 cm', length: 300 });
    });

    it('waits for its image', () => {
      const pane = createPane('early', { image: null });
      group.push(pane);
      tool.onSetToolEnabled();

      expect(draw(tool, pane)).toBeNull();
      expect(scales(pane)).toHaveLength(0);

      pane.image = {};

      expect(draw(tool, pane)).toMatchObject({ label: '5 cm', length: 300 });
    });

    it('gets no second one from more draws', () => {
      const pane = createPane('again');
      group.push(pane);

      draw(tool, pane);
      draw(tool, pane);
      zoom(tool, pane, 50);
      draw(tool, pane);

      expect(scales(pane)).toHaveLength(1);
    });
  });

  it('keeps a hidden scale hidden', () => {
    const pane = createPane('hidden');
    group.push(pane);
    tool.onSetToolEnabled();
    scales(pane)[0].isVisible = false;

    expect(draw(tool, pane)).toBeNull();
    zoom(tool, pane, 50);
    expect(draw(tool, pane)).toBeNull();
    expect(scales(pane)).toHaveLength(1);
  });

  describe('a view that no scale size fits', () => {
    it('shows no scale until it is zoomed out again', () => {
      const pane = createPane('zoomed');
      group.push(pane);
      tool.onSetToolEnabled();

      zoom(tool, pane, 2);
      expect(draw(tool, pane)).toBeNull();

      zoom(tool, pane, 100);
      expect(draw(tool, pane)).toMatchObject({ label: '5 cm', length: 300 });
    });

    it('shows no scale after a calibration that makes the view small', () => {
      const pane = createPane('calibrated', {
        image: { calibration: { type: 'User', scale: 50 } },
      });
      group.push(pane);
      tool.onSetToolEnabled();

      expect(draw(tool, pane)).toBeNull();
    });
  });

  describe('the unit', () => {
    it('is the pixel for an image without pixel spacing', () => {
      const pane = createPane('pixels', {
        width: 600,
        image: { hasPixelSpacing: false },
      });
      group.push(pane);
      tool.onSetToolEnabled();

      expect(draw(tool, pane)).toMatchObject({
        label: '250 px',
        length: 250,
      });
    });

    it('follows a calibration by one scale', () => {
      // 600 units of the world are 300 mm, and 100 mm cover 200 of them
      const pane = createPane('scaled', {
        width: 600,
        image: { calibration: { type: 'User', scale: 2 } },
      });
      group.push(pane);
      tool.onSetToolEnabled();

      const { label, length } = draw(tool, pane);
      expect(label).toBe('10 cm');
      expect(length).toBeCloseTo(200);
    });
  });

  describe.each(['bottom', 'top', 'left', 'right'])(
    'with rows of 0.4 mm and columns of 0.2 mm, at the %s',
    (scaleLocation) => {
      it.each([0, 30, 45, 90, 180, 270])(
        'covers the length of its label on a view turned by %d degrees',
        (rotation) => {
          const pane = createPane('unequal', {
            rotation,
            image: {
              calibration: {
                type: 'User',
                rowPixelSpacing: 0.4,
                columnPixelSpacing: 0.2,
              },
            },
          });
          group.push(pane);
          tool.configuration.scaleLocation = scaleLocation;
          tool.onSetToolEnabled();

          const { label, ends } = draw(tool, pane);
          const [size, unit] = label.split(' ');

          expect(measure(pane, ends)).toBeCloseTo(
            unit === 'cm' ? size * 10 : Number(size)
          );
        }
      );
    }
  );
});
