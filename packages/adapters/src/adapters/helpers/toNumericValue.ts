import { utilities } from '@cornerstonejs/core';
import { hasNoValue } from '@cornerstonejs/metadata';

/**
 * The SR `NumericValue` for a measurement: `undefined` when it has no value
 * (dcmjs 1.x reads an empty DICOMweb JSON value as `[]`), else `asSingleOrArray`.
 */
export const toNumericValue = (value) =>
  hasNoValue(value) ? undefined : utilities.asSingleOrArray(value);
