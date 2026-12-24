import { describe, expect, it } from '@jest/globals';
import { layIntoPlane } from '../src/utilities/layIntoPlane';

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Numbers from 0 to 1, the same in each run. */
function randomNumbers(seed) {
  let state = seed;

  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
}

describe('A slice that is laid into the plane of a view', () => {
  it('has one depth, and each pixel keeps its place on the screen', () => {
    const random = randomNumbers(7);

    for (let run = 0; run < 500; run++) {
      const vector = () => [random() - 0.5, random() - 0.5, random() - 0.5];
      const unit = (v) => v.map((value) => value / Math.sqrt(dot(v, v)));
      const row = unit(vector());
      const across = vector();
      const column = unit(across.map((v, i) => v - dot(across, row) * row[i]));
      const facing = [
        row[1] * column[2] - row[2] * column[1],
        row[2] * column[0] - row[0] * column[2],
        row[0] * column[1] - row[1] * column[0],
      ];
      const sign = random() < 0.5 ? -1 : 1;
      const tilt = 10 ** (-7 + 6 * random());
      const normal = unit(
        facing.map((v, i) => sign * v + tilt * row[i] - tilt * column[i])
      );
      const spacing = [0.3 + random(), 0.3 + random()];
      const laid = layIntoPlane(
        { xDirection: row, yDirection: column, spacing },
        normal
      );

      expect(Math.abs(dot(laid.xDirection, normal))).toBeLessThan(1e-14);
      expect(Math.abs(dot(laid.yDirection, normal))).toBeLessThan(1e-14);
      expect(dot(laid.zDirection, facing)).toBeGreaterThan(0.9);

      const place = (x, y, sx, sy) =>
        row.map((_, i) => 512 * (sx * x[i] + sy * y[i]));
      const before = place(row, column, ...spacing);
      const after = place(laid.xDirection, laid.yDirection, ...laid.spacing);
      const depth = dot(before, normal);

      before.forEach((value, i) =>
        expect(after[i]).toBeCloseTo(value - depth * normal[i], 9)
      );
    }
  });

  it('stays as it is when it lies in the plane', () => {
    const slice = {
      xDirection: [1, 0, 0],
      yDirection: [0, 1, 0],
      spacing: [0.7, 0.9],
    };

    expect(layIntoPlane(slice, [0, 0, -2])).toEqual({
      ...slice,
      zDirection: [0, 0, 1],
    });
  });
});
