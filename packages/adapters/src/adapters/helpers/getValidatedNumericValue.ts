function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * Returns a measurement statistic in a form that is valid to export as an SR
 * `NumericValue` (VR DS), which cannot hold `NaN`, `Infinity` or `-Infinity`.
 *
 * - a number gives the number when it is finite
 * - an array of numbers, such as the `[R, G, B]` statistics of a color
 *   image, gives a plain array copy when it is non-empty and every entry is
 *   finite
 * - anything else gives `undefined`, so the statistic is left out of the export
 *   instead of written as an invalid or partial value
 *
 * @param value - The statistic to validate
 * @returns The finite number, the array of finite numbers, or `undefined`
 */
export function getValidatedNumericValue(
  value: unknown
): number | number[] | undefined {
  if (typeof value === 'number') {
    return isFiniteNumber(value) ? value : undefined;
  }

  if (Array.isArray(value) || ArrayBuffer.isView(value)) {
    const values = Array.from(value as ArrayLike<unknown>);
    return values.length > 0 && values.every(isFiniteNumber)
      ? values
      : undefined;
  }

  return undefined;
}
