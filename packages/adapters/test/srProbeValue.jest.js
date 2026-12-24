import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { metaData } from '@cornerstonejs/core';
import '../src/adapters/Cornerstone3D';
import {
  annotationOf,
  provider,
  roundTrip,
  world,
} from './helpers/srRoundTrip';

/**
 * https://github.com/cornerstonejs/cornerstone3D/issues/2597: the value and the
 * unit of a probe, through a whole report and its Part 10 file.
 */
const data = { handles: { points: [world(60, 50)] } };

describe.each([
  ['2D', false],
  ['3D', true],
])('the value of a probe in a %s SR file', (_dimension, is3D) => {
  beforeAll(() => metaData.addProvider(provider, 10000));
  afterAll(() => metaData.removeProvider(provider));

  function restore(stats) {
    const { nums, annotations } = roundTrip(
      'Probe',
      [annotationOf('Probe', data, stats)],
      is3D
    );
    expect(annotations).toHaveLength(1);
    annotations[0].data.handles.points[0].forEach((value, axis) =>
      expect(value).toBeCloseTo(world(60, 50)[axis], 3)
    );
    return {
      nums,
      cachedStats: Object.values(annotations[0].data.cachedStats),
    };
  }

  it.each([
    ['a CT value', { value: -873, modalityUnit: 'HU' }],
    ['a CT value of 0', { value: 0, modalityUnit: 'HU' }],
    ['a SUV', { value: 4.25, modalityUnit: 'SUV' }],
    ['a value without a known unit', { value: 117, modalityUnit: 'raw' }],
    ['a color', { value: [12, 0, 7], modalityUnit: 'raw' }],
    [
      'the time and the velocity in a Doppler region',
      { value: [1.5, -42.25], modalityUnit: ['seconds', 'cm/sec'] },
    ],
  ])('restores %s', (_name, stats) => {
    expect(
      restore({ index: [60, 50, 0], Modality: 'CT', ...stats }).cachedStats
    ).toEqual([stats]);
  });

  it('restores a value that has no unit', () => {
    expect(restore({ value: 12 }).cachedStats).toEqual([{ value: 12 }]);
  });

  it.each([
    ['without statistics', undefined],
    ['outside of the image', { index: [-1, 0, 0], Modality: 'CT' }],
    ['with a value that is not a number', { value: NaN, modalityUnit: 'HU' }],
  ])('restores no value for a probe %s', (_name, stats) => {
    const { nums, cachedStats } = restore(stats);

    expect(nums).toHaveLength(1);
    expect(cachedStats).toEqual([]);
  });
});
