import { describe, it, expect } from '@jest/globals';
import * as helpers from '../src/adapters/helpers';
import { getValidatedNumericValue } from '../src/adapters/helpers/getValidatedNumericValue';

describe('getValidatedNumericValue', () => {
  it('is internal: `helpers` is a public export of the package', () => {
    expect(helpers).not.toHaveProperty('getValidatedNumericValue');
  });

  it.each([12.5, 0, -3])('keeps the finite number %s', (value) => {
    expect(getValidatedNumericValue(value)).toBe(value);
  });

  it.each([
    ['5', 5],
    [' 12.5 ', 12.5],
    ['-3e2', -300],
  ])('converts "%s", such as a DS value restored from an SR', (text, value) => {
    expect(getValidatedNumericValue(text)).toBe(value);
  });

  it.each([
    NaN,
    Infinity,
    -Infinity,
    '',
    '  ',
    'abc',
    'NaN',
    'Infinity',
    undefined,
    null,
    true,
    {},
  ])('drops %p', (value) => {
    expect(getValidatedNumericValue(value)).toBeUndefined();
  });

  it('keeps an [R, G, B] array whose entries are all finite, as a copy', () => {
    const rgb = [10, 0, -30];
    const value = getValidatedNumericValue(rgb);
    expect(value).toEqual(rgb);
    expect(value).not.toBe(rgb);
    expect(getValidatedNumericValue(['1', 2, '3'])).toEqual([1, 2, 3]);
  });

  it('keeps a typed array as a plain array', () => {
    const value = getValidatedNumericValue(new Float32Array([1, 2, 3]));
    expect(Array.isArray(value)).toBe(true);
    expect(value).toEqual([1, 2, 3]);
  });

  it.each([
    [[]],
    [[10, NaN, 30]],
    [[10, Infinity, 30]],
    [[10, undefined, 30]],
    [[10, 'abc', 30]],
    [[10, '', 30]],
  ])('drops the whole array %p', (value) => {
    expect(getValidatedNumericValue(value)).toBeUndefined();
  });
});
