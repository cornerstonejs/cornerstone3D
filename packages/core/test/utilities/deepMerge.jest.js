import { deepMerge } from '../../src/utilities';
import { describe, it, expect } from '@jest/globals';

describe('deepMerge', () => {
  it('overrides array values that also appear elsewhere in the target', () => {
    const target = { colors: { SAGITTAL: [1, 1, 0] } };
    const source = { colors: { SAGITTAL: [0, 1, 1] } };

    expect(deepMerge(target, source).colors.SAGITTAL).toEqual([0, 1, 1]);
  });

  it('applies a reordered array', () => {
    expect(deepMerge({ order: [1, 2, 3] }, { order: [3, 1, 2] })).toEqual({
      order: [3, 1, 2],
    });
    expect(deepMerge(['a', 'b'], ['b', 'a'])).toEqual(['b', 'a']);
  });

  it('does not mutate the caller arrays', () => {
    const target = { values: [1, 0] };
    const source = { values: [0, 1] };

    deepMerge(target, source);

    expect(target.values).toEqual([1, 0]);
    expect(source.values).toEqual([0, 1]);
  });
});

describe('deepMerge arrays', () => {
  it('uses a shorter source array as is', () => {
    expect(
      deepMerge(
        { zoomFactorList: [1.5, 2, 2.5, 3] },
        { zoomFactorList: [2, 4] }
      )
    ).toEqual({ zoomFactorList: [2, 4] });
  });

  it('uses source values that appear elsewhere in the target', () => {
    expect(deepMerge({ a: [1, 3, 6] }, { a: [2, 6, 12] })).toEqual({
      a: [2, 6, 12],
    });
    expect(deepMerge({ color: [1, 1, 0] }, { color: [0, 1, 1] })).toEqual({
      color: [0, 1, 1],
    });
  });

  it('does not merge objects of the source array with target objects', () => {
    const target = {
      bindings: [{ mouseButton: 1, modifierKey: 16 }, { mouseButton: 2 }],
    };
    const source = { bindings: [{ mouseButton: 2 }] };

    expect(deepMerge(target, source)).toEqual({
      bindings: [{ mouseButton: 2 }],
    });
  });

  it('uses an empty source array as is', () => {
    expect(deepMerge({ list: [1, 2] }, { list: [] })).toEqual({ list: [] });
  });

  it('uses a top level source array as is', () => {
    expect(deepMerge([1, 2, 3], [3])).toEqual([3]);
  });

  // Guards: these pass before and after the change.
  it('keeps the target array when the source has no value for it', () => {
    expect(deepMerge({ list: [1, 2], b: 1 }, { b: 2 })).toEqual({
      list: [1, 2],
      b: 2,
    });
  });

  it('uses a source array where the target has none', () => {
    expect(deepMerge({}, { list: [1, 2] })).toEqual({ list: [1, 2] });
    expect(deepMerge({ list: 5 }, { list: [1, 2] })).toEqual({ list: [1, 2] });
  });

  it('keeps a longer source array', () => {
    expect(deepMerge({ list: [1] }, { list: [3, 2, 1] })).toEqual({
      list: [3, 2, 1],
    });
  });

  it('still merges objects outside of arrays', () => {
    expect(
      deepMerge({ a: { b: 1, c: [1, 2] } }, { a: { d: 2, c: [0, 0, 0] } })
    ).toEqual({ a: { b: 1, c: [0, 0, 0], d: 2 } });
  });

  it('does not mutate or return the arrays of the inputs', () => {
    const target = { values: [1, 0], items: [{ a: 1 }] };
    const source = { values: [0, 1], items: [{ b: [1, 2] }] };

    const result = deepMerge(target, source);

    expect(target).toEqual({ values: [1, 0], items: [{ a: 1 }] });
    expect(source).toEqual({ values: [0, 1], items: [{ b: [1, 2] }] });
    expect(result.values).not.toBe(source.values);
    expect(result.values).not.toBe(target.values);
  });

  it('copies the elements with the clone option', () => {
    const source = { items: [{ b: [1, 2] }] };

    const result = deepMerge({ items: [{ a: 1 }] }, source, { clone: true });

    expect(result).toEqual({ items: [{ b: [1, 2] }] });
    expect(result.items[0]).not.toBe(source.items[0]);
    expect(result.items[0].b).not.toBe(source.items[0].b);
  });

  it('keeps typed arrays inside a source array', () => {
    const point = new Float32Array([1, 2, 3]);

    const result = deepMerge({ points: [[0, 0, 0]] }, { points: [point] });

    expect(result.points[0]).toBe(point);
  });

  it('keeps non numeric array elements', () => {
    const fn = () => 1;
    const date = new Date(0);
    expect(
      deepMerge({ list: ['a', null, 3] }, { list: [fn, undefined, date, NaN] })
    ).toEqual({ list: [fn, undefined, date, NaN] });
  });
});
