import { toArray } from '../helpers';
import { getValidatedNumericValue } from '../helpers/getValidatedNumericValue';

/** The arguments that the dcmjs TID 300 writers write as a NumericValue. */
const VALUE_KEYS = [
  'perimeter',
  'area',
  'radius',
  'max',
  'min',
  'mean',
  'stdDev',
  // Length, Bidirectional and CobbAngle
  'distance',
  'longAxisLength',
  'shortAxisLength',
  'rAngle',
  // Probe
  'value',
];

/**
 * Wraps a dcmjs TID 300 class so that the SR holds only valid measurement
 * values, https://github.com/cornerstonejs/cornerstone3D/issues/2875
 *
 * dcmjs copies a value into `NumericValue` as it is, also `NaN`, an infinity
 * or `[1, NaN, 3]`. The wrapper leaves such a value out. The Length,
 * Bidirectional and CobbAngle writers write their NUM item in any case, and
 * without a value it would hold a unit and no number, so it gets an empty
 * Measured Value Sequence, which is how a NUM says that it has no value
 * (PS3.3 C.18.1). It still carries the shape.
 */
export function withValidValues(Representation) {
  if (!Representation || Representation.withValidValues) {
    return Representation;
  }
  return class extends Representation {
    static withValidValues = true;

    constructor(args) {
      const validArgs = { ...args };
      for (const key of VALUE_KEYS) {
        if (key in validArgs) {
          validArgs[key] = getValidatedNumericValue(validArgs[key]);
        }
      }
      super(validArgs);
    }

    contentItem(...rest) {
      const items = super.contentItem(...rest);
      for (const item of toArray(items)) {
        if (
          item?.ValueType === 'NUM' &&
          toArray(item.MeasuredValueSequence)[0]?.NumericValue === undefined
        ) {
          item.MeasuredValueSequence = [];
        }
      }
      return items;
    }
  };
}
