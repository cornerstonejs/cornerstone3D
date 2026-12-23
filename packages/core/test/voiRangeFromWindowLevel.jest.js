import { VOILUTFunctionType } from '../src/enums';
import getVOIRangeFromWindowLevel from '../src/utilities/getVOIRangeFromWindowLevel';

describe('getVOIRangeFromWindowLevel', () => {
  it.each([
    ['no numbers', NaN, NaN],
    ['a width that is no number', NaN, 40],
    ['a centre that is no number', 400, NaN],
    ['an endless width', Infinity, 40],
    ['lists of no numbers', [NaN], [NaN]],
    ['empty lists', [], []],
    ['nothing', undefined, undefined],
  ])('gives no range for %s', (_name, width, center) => {
    expect(getVOIRangeFromWindowLevel(width, center)).toBeUndefined();
  });

  it('gives the range of a window', () => {
    expect(
      getVOIRangeFromWindowLevel(400, 40, VOILUTFunctionType.LINEAR_EXACT)
    ).toEqual({ lower: -160, upper: 240 });
    expect(
      getVOIRangeFromWindowLevel([400, 80], [40, 10], 'LINEAR_EXACT')
    ).toEqual({ lower: -160, upper: 240 });
  });
});
