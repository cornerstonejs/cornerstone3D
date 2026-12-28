import { describe, expect, it } from '@jest/globals';
import PointsManager from '../../src/utilities/PointsManager';

describe('PointsManager.subselect', () => {
  it.each([2, 3])('keeps an empty %iD selection empty', (dimensions) => {
    const points = new PointsManager({ dimensions });
    const selected = points.subselect();

    expect(selected.dimensions).toBe(dimensions);
    expect(selected.length).toBe(0);
    expect(selected.points).toEqual([]);
  });

  it('still samples nonempty inputs with wraparound', () => {
    const points = PointsManager.fromXYZ({ x: [1, 2, 3, 4], y: [0, 0, 0, 0] });
    expect(points.subselect(2, -1).toXYZ().x).toEqual([4, 2]);
  });
});
