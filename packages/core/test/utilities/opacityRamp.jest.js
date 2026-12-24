import { describe, it, expect } from '@jest/globals';
import vtkPiecewiseFunction from '@kitware/vtk.js/Common/DataModel/PiecewiseFunction';
import {
  getOpacityRampPoints,
  getOpacityRampValue,
  hasOpacityRamp,
} from '../../src/utilities/opacityRamp';

const MAPPING = [
  { value: 128, opacity: 1 },
  { value: 0, opacity: 0 },
  { value: 224, opacity: 0.5 },
];

/** The vtk.js function that the GPU draws a ramp with. */
function createVtkRamp(ramp) {
  const ofun = vtkPiecewiseFunction.newInstance();

  getOpacityRampPoints(ramp).forEach(([value, alpha]) =>
    ofun.addPoint(value, alpha)
  );

  return ofun;
}

/** The alpha of a value by the points of a ramp. */
function alphaAt(ramp, value, range) {
  return getOpacityRampValue(getOpacityRampPoints(ramp, range), value);
}

/** A hard step at 1, as a mapping writes it: two points with one value. */
const STEP = [
  { value: 0, opacity: 0 },
  { value: 1, opacity: 0 },
  { value: 1, opacity: 1 },
  { value: 2, opacity: 1 },
];

describe('The opacity rule of every render path: opacity * ramp(value), 0 below the threshold', () => {
  it('scales the points of the mapping, sorted by value, by the opacity', () => {
    expect(
      getOpacityRampPoints({ opacity: 0.5, opacityMapping: MAPPING })
    ).toEqual([
      [0, 0],
      [128, 0.5],
      [224, 0.25],
    ]);
  });

  it('is linear between two points and constant past the first and the last', () => {
    const ramp = { opacity: 0.6, opacityMapping: MAPPING };

    expect(alphaAt(ramp, 64)).toBeCloseTo(0.3, 10);
    expect(alphaAt(ramp, 176)).toBeCloseTo(0.45, 10);
    expect(alphaAt(ramp, -50)).toBe(0);
    expect(alphaAt(ramp, 1000)).toBeCloseTo(0.3, 10);
  });

  it('gives 0 below the threshold and the ramp from the threshold on, not a jump to the next point', () => {
    const ramp = { opacity: 0.6, opacityMapping: MAPPING, threshold: 48 };

    expect(alphaAt(ramp, 32)).toBe(0);
    expect(alphaAt(ramp, 47.7)).toBe(0);
    expect(alphaAt(ramp, 48)).toBeCloseTo(0.6 * (48 / 128), 10);
    expect(alphaAt(ramp, 64)).toBeCloseTo(0.3, 10);
    expect(alphaAt(ramp, 160)).toBeCloseTo(0.5, 10);
  });

  it('is flat over the range of the data without a mapping, with a step at the threshold', () => {
    expect(getOpacityRampPoints({ opacity: 0.4 }, [-1000, 3000])).toEqual([
      [-1000, 0.4],
      [3000, 0.4],
    ]);
    expect(alphaAt({ opacity: 0.6, threshold: 100 }, 99, [0, 224])).toBe(0);
    expect(alphaAt({ opacity: 0.6, threshold: 100 }, 100, [0, 224])).toBe(0.6);
    expect(alphaAt({ opacity: 0.6, threshold: 100 }, 224, [0, 224])).toBe(0.6);
  });

  it('makes everything transparent with a threshold above the data, and opaque with one below', () => {
    expect(alphaAt({ threshold: 500 }, 224, [0, 224])).toBe(0);
    expect(alphaAt({ threshold: -500 }, 0, [0, 224])).toBe(1);
  });

  it('reads a null threshold as none, and an opacity of 1 when none is given', () => {
    expect(getOpacityRampPoints({ threshold: null }, [0, 10])).toEqual([
      [0, 1],
      [10, 1],
    ]);
    expect(hasOpacityRamp({ threshold: null })).toBe(false);
    expect(hasOpacityRamp({ opacityMapping: [] })).toBe(false);
    expect(hasOpacityRamp({ threshold: 0 })).toBe(true);
    expect(hasOpacityRamp({ opacityMapping: MAPPING })).toBe(true);
  });

  it('clamps the opacity and the opacities of the mapping to 0 to 1', () => {
    expect(
      getOpacityRampPoints({
        opacity: 2,
        opacityMapping: [
          { value: 0, opacity: -1 },
          { value: 1, opacity: 3 },
        ],
      })
    ).toEqual([
      [0, 0],
      [1, 1],
    ]);
  });

  it('keeps the upper opacity of a hard step on the threshold', () => {
    const ramp = { opacityMapping: STEP, threshold: 1 };

    expect(alphaAt(ramp, 0.5)).toBe(0);
    expect(alphaAt(ramp, 1)).toBe(1);
    expect(alphaAt(ramp, 1.5)).toBe(1);
  });

  it('takes the last of the points with the first value below a mapping', () => {
    const ramp = {
      opacityMapping: [
        { value: 1, opacity: 0.2 },
        { value: 1, opacity: 0.7 },
        { value: 2, opacity: 0.7 },
      ],
      threshold: 0,
    };

    expect(alphaAt(ramp, 0)).toBeCloseTo(0.7, 10);
    expect(alphaAt(ramp, 0.5)).toBeCloseTo(0.7, 10);
    expect(alphaAt(ramp, 1.5)).toBeCloseTo(0.7, 10);
  });

  it.each([-0.5, 0.25, 0.5, 1, 1.5, 3])(
    'gives a hard step the same opacity from the threshold %s on as without one, as vtk.js reads it',
    (threshold) => {
      const plain = createVtkRamp({ opacityMapping: STEP });
      const cut = createVtkRamp({ opacityMapping: STEP, threshold });

      for (const value of [threshold, threshold + 0.1, threshold + 0.6, 4]) {
        expect(cut.getValue(value)).toBeCloseTo(plain.getValue(value), 10);
        expect(alphaAt({ opacityMapping: STEP, threshold }, value)).toBeCloseTo(
          plain.getValue(value),
          10
        );
        expect(alphaAt({ opacityMapping: STEP }, value)).toBeCloseTo(
          plain.getValue(value),
          10
        );
      }

      expect(cut.getValue(threshold - 0.1)).toBe(0);
    }
  );
});
