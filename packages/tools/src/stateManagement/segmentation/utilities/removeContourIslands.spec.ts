import { getEnabledElementByViewportId } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';

import { getSegmentation } from '../getSegmentation';
import { getViewportIdsWithSegmentation } from '../getViewportIdsWithSegmentation';
import { getAnnotation } from '../../annotation/annotationState';
import { removeCompleteContourAnnotation } from './removeCompleteContourAnnotation';
import removeContourIslands from './removeContourIslands';

jest.mock('@cornerstonejs/core', () => ({
  ...jest.requireActual('@cornerstonejs/core'),
  getEnabledElementByViewportId: jest.fn(),
}));
jest.mock('../getSegmentation', () => ({ getSegmentation: jest.fn() }));
jest.mock('../getViewportIdsWithSegmentation', () => ({
  getViewportIdsWithSegmentation: jest.fn(),
}));
jest.mock('../../annotation/annotationState', () => ({
  ...jest.requireActual('../../annotation/annotationState'),
  getAnnotation: jest.fn(),
}));
jest.mock('./removeCompleteContourAnnotation', () => ({
  removeCompleteContourAnnotation: jest.fn(),
}));

type ViewOptions = { zoom?: number; pan?: Types.Point2; rotation?: number };
type Plane = { u: Types.Point3; v: Types.Point3; n: Types.Point3 };

const AXIAL: Plane = { u: [1, 0, 0], v: [0, 1, 0], n: [0, 0, 1] };
const SAGITTAL: Plane = { u: [0, 1, 0], v: [0, 0, 1], n: [1, 0, 0] };
const OBLIQUE: Plane = {
  u: [2 / 3, 2 / 3, 1 / 3],
  v: [-2 / 3, 1 / 3, 2 / 3],
  n: [1 / 3, -2 / 3, 2 / 3],
};

const dot = (a: Types.Point3, b: Types.Point3) =>
  a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** A square with sides of `size` mm, drawn in the plane away from the origin. */
function square(size: number, { u, v, n }: Plane): Types.Point3[] {
  return [
    [0, 0],
    [size, 0],
    [size, size],
    [0, size],
  ].map(
    ([x, y]) =>
      [0, 1, 2].map(
        (i) => (x - 80) * u[i] + (y + 45) * v[i] + 120 * n[i]
      ) as Types.Point3
  );
}

function setView(
  plane: Plane,
  { zoom = 1, pan = [0, 0], rotation = 0 }: ViewOptions = {}
) {
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  const viewport = {
    getCamera: () => ({ viewPlaneNormal: plane.n }),
    getViewReference: () => ({ viewPlaneNormal: plane.n }),
    worldToCanvas: (point: Types.Point3): Types.Point2 => {
      const x = dot(point, plane.u);
      const y = dot(point, plane.v);
      return [
        zoom * (cos * x - sin * y) + pan[0],
        zoom * (sin * x + cos * y) + pan[1],
      ];
    },
  };
  (getViewportIdsWithSegmentation as jest.Mock).mockReturnValue(['viewport']);
  (getEnabledElementByViewportId as jest.Mock).mockReturnValue({ viewport });
}

type ContourOptions = { closed?: boolean; holes?: string[]; parent?: string };

const annotations = new Map<string, unknown>();

function addContour(
  annotationUID: string,
  polyline: Types.Point3[],
  plane: Plane,
  { closed = true, holes = [], parent }: ContourOptions = {}
) {
  annotations.set(annotationUID, {
    annotationUID,
    childAnnotationUIDs: holes,
    parentAnnotationUID: parent,
    metadata: { viewPlaneNormal: plane.n },
    data: { contour: { polyline, closed } },
  });
}

/** Runs the utility and returns the UIDs of the contours it removes. */
function removeIslands(options?: { threshold: number }) {
  (removeCompleteContourAnnotation as jest.Mock).mockClear();
  removeContourIslands('seg', 1, options);
  return (removeCompleteContourAnnotation as jest.Mock).mock.calls.map(
    ([annotation]) => annotation.annotationUID
  );
}

describe('removeContourIslands', () => {
  beforeEach(() => {
    annotations.clear();
    (getAnnotation as jest.Mock).mockImplementation((uid) =>
      annotations.get(uid)
    );
    (getSegmentation as jest.Mock).mockImplementation(() => ({
      representationData: {
        Contour: {
          annotationUIDsMap: new Map([[1, new Set(annotations.keys())]]),
        },
      },
    }));
  });

  const planes: [string, Plane][] = [
    ['axial', AXIAL],
    ['sagittal', SAGITTAL],
    ['oblique', OBLIQUE],
  ];
  const views: [string, ViewOptions][] = [
    ['zoomed out', { zoom: 0.5 }],
    ['at 1 pixel per mm', { zoom: 1 }],
    ['zoomed in', { zoom: 7.84 }],
    ['panned', { zoom: 2, pan: [150, -60] }],
    ['rotated', { zoom: 2, rotation: Math.PI / 6 }],
  ];
  const cases = planes.flatMap(([planeName, plane]) =>
    views.map(([viewName, view]) => [planeName, viewName, plane, view] as const)
  );

  it.each(cases)(
    'uses the area in cm2 (%s plane, %s)',
    (_planeName, _viewName, plane, view) => {
      setView(plane, view);
      // 4 cm2 and 9 cm2
      addContour('small', square(20, plane), plane);
      addContour('large', square(30, plane), plane);

      expect(removeIslands({ threshold: 3.9 })).toEqual([]);
      expect(removeIslands({ threshold: 4.1 })).toEqual(['small']);
      expect(removeIslands({ threshold: 8.9 })).toEqual(['small']);
      expect(removeIslands({ threshold: 9.1 })).toEqual(['small', 'large']);
    }
  );

  it('uses a default threshold of 3 cm2', () => {
    setView(AXIAL, { zoom: 4 });
    // 2.89 cm2 and 3.24 cm2
    addContour('below', square(17, AXIAL), AXIAL);
    addContour('above', square(18, AXIAL), AXIAL);

    expect(removeIslands()).toEqual(['below']);
  });

  it.each([0.5, 8])(
    'removes only the small hole of a large contour at zoom %s',
    (zoom) => {
      setView(AXIAL, { zoom });
      addContour('outer', square(60, AXIAL), AXIAL, {
        holes: ['smallHole', 'largeHole'],
      });
      addContour('smallHole', square(10, AXIAL), AXIAL, { parent: 'outer' });
      addContour('largeHole', square(30, AXIAL), AXIAL, { parent: 'outer' });

      expect(removeIslands({ threshold: 3 })).toEqual(['smallHole']);
    }
  );

  it('keeps open contours', () => {
    setView(AXIAL);
    addContour('open', square(10, AXIAL), AXIAL, { closed: false });

    expect(removeIslands({ threshold: 3 })).toEqual([]);
  });

  it('keeps straight open contours', () => {
    setView(AXIAL);
    const lines: Record<string, Types.Point3> = {
      alongX: [10, 0, 0],
      alongY: [0, 10, 0],
      diagonal: [10, 10, 0],
    };
    Object.entries(lines).forEach(([uid, [x, y, z]]) =>
      addContour(
        uid,
        [
          [0, 0, 0],
          [x, y, z],
          [2 * x, 2 * y, 2 * z],
        ],
        AXIAL,
        { closed: false }
      )
    );

    expect(removeIslands({ threshold: 3 })).toEqual([]);
  });

  it('removes a contour with no area', () => {
    setView(AXIAL);
    const point: Types.Point3 = [5, 5, 5];
    addContour('point', [point, point, point], AXIAL);

    expect(removeIslands({ threshold: 3 })).toEqual(['point']);
  });

  it('does nothing when the segment has no contours', () => {
    setView(AXIAL);
    (getSegmentation as jest.Mock).mockReturnValue({
      representationData: { Contour: {} },
    });

    expect(removeIslands({ threshold: 3 })).toEqual([]);
  });
});
