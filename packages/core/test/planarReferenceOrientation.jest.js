import { describe, expect, it } from '@jest/globals';
import { vec3 } from 'gl-matrix';
import { MPR_CAMERA_VALUES } from '../src/constants';
import {
  getOrientationOfReference,
  getPlaneNormalOfRestriction,
  getStandardViewOfPlane,
} from '../src/RenderingEngine/Viewports/Planar/planarReferenceOrientation';

/**
 * A reference without an up direction shows its plane as the standard axial,
 * sagittal or coronal view does, whatever the side its normal points to and
 * whatever the direction of the shape that it comes from.
 */
const standard = Object.entries(MPR_CAMERA_VALUES).map(
  ([name, { viewPlaneNormal, viewUp }]) => ({ name, viewPlaneNormal, viewUp })
);
const unit = (vector) => Array.from(vec3.normalize(vec3.create(), vector));
const restriction = (inPlaneVector1, inPlaneVector2 = null) => ({
  FrameOfReferenceUID: 'frame',
  point: [0, 0, 0],
  inPlaneVector1,
  inPlaneVector2,
});
const parallel = (a, b) => Math.abs(vec3.dot(unit(a), unit(b)));

describe('The standard view of a plane', () => {
  it.each(standard)(
    'is the $name view for its plane, from either side',
    ({ viewPlaneNormal, viewUp }) => {
      for (const side of [1, -1, 3, -0.2]) {
        expect(
          getStandardViewOfPlane(viewPlaneNormal.map((value) => value * side))
        ).toEqual({ viewPlaneNormal, viewUp });
      }
    }
  );

  it.each(standard)(
    'starts from the $name view for a plane tilted out of it',
    ({ viewPlaneNormal, viewUp }) => {
      for (const tilt of [
        [0.02, 0.01, -0.03],
        [0.3, -0.2, 0.25],
      ]) {
        const normal = unit(vec3.add(vec3.create(), viewPlaneNormal, tilt));
        const view = getStandardViewOfPlane(normal.map((value) => -value));

        expect(vec3.distance(view.viewPlaneNormal, normal)).toBeLessThan(1e-5);
        expect(vec3.dot(view.viewPlaneNormal, viewPlaneNormal)).toBeGreaterThan(
          0.8
        );
        expect(vec3.dot(view.viewUp, view.viewPlaneNormal)).toBeCloseTo(0, 5);
        expect(vec3.length(view.viewUp)).toBeCloseTo(1, 5);
        expect(vec3.dot(view.viewUp, viewUp)).toBeGreaterThan(0.8);
      }
    }
  );

  it('gives way to the view up of a reference that has one', () => {
    const reference = { viewPlaneNormal: [0, 0, 1], viewUp: [1, 0, 0] };

    expect(getOrientationOfReference(reference)).toEqual(reference);
    expect(getOrientationOfReference({ viewPlaneNormal: [0, 0, 1] })).toEqual({
      viewPlaneNormal: [0, 0, -1],
      viewUp: [0, -1, 0],
    });
  });
});

describe('The plane of a plane restriction', () => {
  it('is the one that two directions span, at a right angle or not', () => {
    for (const second of [
      [0, 1, 0],
      [0.9, 0.1, 0],
    ]) {
      expect(
        parallel(
          getPlaneNormalOfRestriction(restriction([1, 0, 0], second)),
          [0, 0, 1]
        )
      ).toBeCloseTo(1, 5);
    }
  });

  it('is, for a line, a standard plane that holds it, also along a patient axis', () => {
    expect(getPlaneNormalOfRestriction(restriction([0.86, 0.51, 0]))).toEqual([
      0, 0, -1,
    ]);
    expect(getPlaneNormalOfRestriction(restriction([1, 0, 0]))).toEqual([
      0, 0, -1,
    ]);
    expect(getPlaneNormalOfRestriction(restriction([0, 0.6, 0.8]))).toEqual([
      1, 0, 0,
    ]);
  });

  it('is, for a line, the plane of the acquired images when they hold it', () => {
    const acquired = unit([0, 0.3, 1]);
    const line = unit([0.4, 1, -0.3]);

    expect(getPlaneNormalOfRestriction(restriction(line), acquired)).toEqual(
      acquired
    );
  });

  it('holds a line that lies in no standard plane', () => {
    const line = unit([1, 2, 3]);

    for (const acquired of [undefined, [0, 0, 1], line]) {
      const normal = getPlaneNormalOfRestriction(restriction(line), acquired);

      expect(vec3.length(normal)).toBeCloseTo(1, 5);
      expect(vec3.dot(normal, line)).toBeCloseTo(0, 5);
    }
  });

  it('takes two parallel directions as one line, and a point as no plane', () => {
    expect(
      getPlaneNormalOfRestriction(restriction([1, 0, 0], [-1, 0, 0]))
    ).toEqual([0, 0, -1]);
    expect(getPlaneNormalOfRestriction(restriction(null))).toBeUndefined();
  });
});
