import { describe, it, expect } from '@jest/globals';
import type { Types } from '@cornerstonejs/core';
import { CatmullRomSpline } from './CatmullRomSpline';
import { CardinalSpline } from './CardinalSpline';
import { LinearSpline } from './LinearSpline';
import { BSpline } from './BSpline';
import type { Spline } from './Spline';

const distance = (a: Types.Point2, b: Types.Point2) =>
  Math.hypot(a[0] - b[0], a[1] - b[1]);

function createSpline<T extends Spline>(
  spline: T,
  points: Types.Point2[],
  closed: boolean
): T {
  spline.setControlPoints(points);
  spline.closed = closed;
  return spline;
}

// A curved, non-symmetric outline, with real canvas values
const curvedPoints: Types.Point2[] = [
  [103.25, 51.5],
  [251.75, 88.25],
  [287.5, 213.125],
  [140.375, 260.5],
  [60.5, 170.75],
];

describe('Spline.addControlPointAtU', () => {
  describe('places the new control point at the given position on the curve', () => {
    const cases: Array<[string, () => Spline]> = [
      [
        'closed Catmull-Rom',
        () => createSpline(new CatmullRomSpline(), curvedPoints, true),
      ],
      [
        'open Catmull-Rom',
        () => createSpline(new CatmullRomSpline(), curvedPoints, false),
      ],
      [
        'closed Cardinal with resolution 7',
        () =>
          createSpline(
            new CardinalSpline({ resolution: 7, scale: 0.3 }),
            curvedPoints,
            true
          ),
      ],
      [
        'closed B-spline',
        () => createSpline(new BSpline(), curvedPoints, true),
      ],
      [
        'closed Catmull-Rom partly outside the canvas',
        () =>
          createSpline(
            new CatmullRomSpline(),
            curvedPoints.map(([x, y]) => [x - 150, y - 120] as Types.Point2),
            true
          ),
      ],
    ];

    it.each(cases)('%s', (_name, create) => {
      // Points near the curve, the way the SplineROITool picks them: the
      // closest point on the curve gives the `u` value.
      const clickPoints: Types.Point2[] = [
        [180.3, 66.1],
        [275.2, 150.7],
        [210.9, 243.6],
        [95.4, 214.2],
      ];

      clickPoints.forEach((clickPoint) => {
        const spline = create();
        // Click points of the shifted outline are shifted the same way
        if (spline.getControlPoints()[0][0] < 0) {
          clickPoint = [clickPoint[0] - 150, clickPoint[1] - 120];
        }
        const closest = spline.getClosestPoint(clickPoint);
        const { index, point } = spline.addControlPointAtU(closest.uValue);

        expect(distance(point, closest.point)).toBeLessThan(1e-6);
        expect(spline.getControlPoints()[index]).toEqual(point);
      });
    });
  });

  it('places the point at the start of the line segment for a whole u', () => {
    const spline = createSpline(new CatmullRomSpline(), curvedPoints, true);
    const { index, point } = spline.addControlPointAtU(2);

    expect(index).toBe(3);
    expect(distance(point, curvedPoints[2])).toBeLessThan(1e-6);
  });

  it('keeps the midpoint of a linear spline edge (guard)', () => {
    const spline = createSpline(new LinearSpline(), curvedPoints, true);
    const { index, point } = spline.addControlPointAtU(1.5);

    expect(index).toBe(2);
    expect(point[0]).toBeCloseTo((251.75 + 287.5) / 2, 9);
    expect(point[1]).toBeCloseTo((88.25 + 213.125) / 2, 9);
  });

  it('adds a point at the end of an open spline', () => {
    const spline = createSpline(new CatmullRomSpline(), curvedPoints, false);
    // 5.5 px beyond the last control point: the closest curve point is the
    // end of the curve.
    const closest = spline.getClosestPoint([56.5, 167]);

    expect(closest.distance).toBeLessThan(6);
    expect(closest.uValue).toBe(curvedPoints.length - 1);

    const { index, point } = spline.addControlPointAtU(closest.uValue);

    // On the last curve segment, which starts at the next to last control point
    expect(index).toBe(curvedPoints.length - 1);
    // The open curve ends just before its last control point
    expect(distance(point, curvedPoints[curvedPoints.length - 1])).toBeLessThan(
      1e-4
    );
  });

  it('adds a point at the end of the closing segment of a closed spline', () => {
    const spline = createSpline(new LinearSpline(), curvedPoints, true);
    // 5.5 px outside the corner at the first control point. The closing
    // segment is checked first and its end is the closest point.
    const closest = spline.getClosestPoint([100, 47]);

    expect(closest.distance).toBeLessThan(6);
    expect(closest.uValue).toBe(curvedPoints.length);

    const { index, point } = spline.addControlPointAtU(closest.uValue);

    // The closing segment starts at the last control point
    expect(index).toBe(curvedPoints.length);
    expect(distance(point, curvedPoints[0])).toBeLessThan(1e-6);
  });
});
