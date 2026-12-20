import type { Types } from '@cornerstonejs/core';
import ETDRSGridTool from './ETDRSGridTool';
import { getAnnotations } from '../../stateManagement/annotation/annotationState';
import { drawCircle, drawLine } from '../../drawingSvg';

jest.mock('../../stateManagement/annotation/annotationState', () => ({
  ...jest.requireActual('../../stateManagement/annotation/annotationState'),
  getAnnotations: jest.fn(),
}));

jest.mock('../../stateManagement/annotation/annotationVisibility', () => ({
  ...jest.requireActual(
    '../../stateManagement/annotation/annotationVisibility'
  ),
  isAnnotationVisible: () => true,
}));

jest.mock('../../drawingSvg', () => ({
  ...jest.requireActual('../../drawingSvg'),
  drawCircle: jest.fn(),
  drawLine: jest.fn(),
}));

/**
 * A parallel projection of one image plane onto the canvas, with
 * `pixelsPerMm` canvas pixels for each mm. The plane is spanned by `right`
 * and `down`, which are unit vectors, and `origin` is at the canvas origin.
 */
function createViewport({
  pixelsPerMm,
  origin,
  right,
  down,
}: {
  pixelsPerMm: number;
  origin: Types.Point3;
  right: Types.Point3;
  down: Types.Point3;
}) {
  const dot = (a: number[], b: number[]) =>
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const normal = [
    right[1] * down[2] - right[2] * down[1],
    right[2] * down[0] - right[0] * down[2],
    right[0] * down[1] - right[1] * down[0],
  ] as Types.Point3;

  return {
    id: 'viewport',
    element: {},
    canvas: { width: 600, height: 400 },
    getRenderingEngine: () => ({}),
    getViewReference: () => ({
      viewPlaneNormal: normal,
      viewUp: [-down[0], -down[1], -down[2]] as Types.Point3,
    }),
    worldToCanvas: (point: Types.Point3): Types.Point2 => {
      const offset = [
        point[0] - origin[0],
        point[1] - origin[1],
        point[2] - origin[2],
      ];
      return [
        dot(offset, right) * pixelsPerMm,
        dot(offset, down) * pixelsPerMm,
      ];
    },
    canvasToWorld: ([x, y]: Types.Point2): Types.Point3 =>
      [0, 1, 2].map(
        (axis) =>
          origin[axis] +
          (x / pixelsPerMm) * right[axis] +
          (y / pixelsPerMm) * down[axis]
      ) as Types.Point3,
  };
}

function renderGrid(
  tool: ETDRSGridTool,
  viewport: ReturnType<typeof createViewport>,
  center: Types.Point3
) {
  (getAnnotations as jest.Mock).mockReturnValue([
    {
      annotationUID: 'grid',
      metadata: {},
      data: { handles: { points: [center, center] } },
    },
  ]);
  tool.filterInteractableAnnotationsForElement = (_element, annotations) =>
    annotations;
  tool.getAnnotationStyle = () => ({
    color: 'yellow',
    lineWidth: 1,
    lineDash: '',
  });

  return tool.renderAnnotation(
    { viewport } as unknown as Types.IEnabledElement,
    {} as never
  );
}

/** The radii of the drawn rings, in mm. */
function drawnRingRadiiInMm(pixelsPerMm: number) {
  return (drawCircle as jest.Mock).mock.calls.map(
    ([, , , , radius]) => radius / pixelsPerMm
  );
}

/** The distances of the quadrant line ends from the centre, in mm. */
function drawnQuadrantLineRadiiInMm(center: Types.Point2, pixelsPerMm: number) {
  return (drawLine as jest.Mock).mock.calls
    .filter(([, , lineUID]) => lineUID.includes('-line-'))
    .map(([, , , start, end]) =>
      [start, end].map(
        (point) =>
          Math.hypot(point[0] - center[0], point[1] - center[1]) / pixelsPerMm
      )
    );
}

describe('ETDRSGridTool', () => {
  // An OCT en face image: about 85 canvas pixels per mm, in patient
  // coordinates away from the origin.
  const pixelsPerMm = 85.3;
  const origin: Types.Point3 = [-112.4, 37.9, 251.6];
  const center: Types.Point3 = [-109.1, 40.2, 251.6];

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('draws the standard 1, 3 and 6 mm rings by default', () => {
    const viewport = createViewport({
      pixelsPerMm,
      origin,
      right: [1, 0, 0],
      down: [0, 1, 0],
    });

    expect(renderGrid(new ETDRSGridTool(), viewport, center)).toBe(true);

    const radii = drawnRingRadiiInMm(pixelsPerMm);
    expect(radii).toHaveLength(3);
    expect(radii[0]).toBeCloseTo(0.5, 4);
    expect(radii[1]).toBeCloseTo(1.5, 4);
    expect(radii[2]).toBeCloseTo(3, 4);
  });

  it('draws the default quadrant lines from the 1 mm ring to the 6 mm ring', () => {
    const viewport = createViewport({
      pixelsPerMm,
      origin,
      right: [1, 0, 0],
      down: [0, 1, 0],
    });

    renderGrid(new ETDRSGridTool(), viewport, center);

    const lines = drawnQuadrantLineRadiiInMm(
      viewport.worldToCanvas(center),
      pixelsPerMm
    );
    expect(lines).toHaveLength(4);
    for (const [start, end] of lines) {
      expect(start).toBeCloseTo(0.5, 4);
      expect(end).toBeCloseTo(3, 4);
    }
  });

  it('draws the default rings at their size in mm on an oblique plane', () => {
    const s = Math.SQRT1_2;
    const viewport = createViewport({
      pixelsPerMm: 12.5,
      origin,
      right: [s, s, 0],
      down: [0, 0, -1],
    });

    renderGrid(new ETDRSGridTool(), viewport, center);

    const radii = drawnRingRadiiInMm(12.5);
    expect(radii[0]).toBeCloseTo(0.5, 4);
    expect(radii[1]).toBeCloseTo(1.5, 4);
    expect(radii[2]).toBeCloseTo(3, 4);
  });

  it('draws the configured diameters in mm', () => {
    const viewport = createViewport({
      pixelsPerMm,
      origin,
      right: [1, 0, 0],
      down: [0, 1, 0],
    });
    const tool = new ETDRSGridTool({
      configuration: { diameters: [10, 30, 60] },
    });

    renderGrid(tool, viewport, center);

    const radii = drawnRingRadiiInMm(pixelsPerMm);
    expect(radii[0]).toBeCloseTo(5, 4);
    expect(radii[1]).toBeCloseTo(15, 4);
    expect(radii[2]).toBeCloseTo(30, 4);
  });

  it('keeps configured diameters that share values with the defaults', () => {
    // BaseTool merges arrays element by element and keeps a default element
    // when the configured value appears elsewhere in the defaults.
    const viewport = createViewport({
      pixelsPerMm,
      origin,
      right: [1, 0, 0],
      down: [0, 1, 0],
    });
    const tool = new ETDRSGridTool({
      configuration: { diameters: [2, 6, 12] },
    });

    expect(tool.configuration.diameters).toEqual([2, 6, 12]);
    renderGrid(tool, viewport, center);

    const radii = drawnRingRadiiInMm(pixelsPerMm);
    expect(radii[0]).toBeCloseTo(1, 4);
    expect(radii[1]).toBeCloseTo(3, 4);
    expect(radii[2]).toBeCloseTo(6, 4);
  });
});
