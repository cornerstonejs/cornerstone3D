/**
 * Returns the value as a finite number, or `undefined`. A numeric string, such
 * as a DS value restored from an SR, is converted to its number.
 */
function toFiniteNumber(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined;
  }

  if (typeof value === 'string' && value.trim() !== '') {
    const number = Number(value);
    return Number.isFinite(number) ? number : undefined;
  }

  return undefined;
}

/**
 * Returns a measurement statistic in a form that is valid to export as an SR
 * `NumericValue` (VR DS), which cannot hold `NaN`, `Infinity` or `-Infinity`.
 *
 * - a number gives the number when it is finite
 * - a numeric string, such as a value restored from an SR, gives its number
 *   when it is finite
 * - an array of numbers, such as the `[R, G, B]` statistics of a color
 *   image, gives a plain array of numbers when it is non-empty and every
 *   entry is finite
 * - anything else gives `undefined`, so the statistic is left out of the export
 *   instead of written as an invalid or partial value
 *
 * @param value - The statistic to validate
 * @returns The finite number, the array of finite numbers, or `undefined`
 */
export function getValidatedNumericValue(
  value: unknown
): number | number[] | undefined {
  if (typeof value === 'number' || typeof value === 'string') {
    return toFiniteNumber(value);
  }

  if (Array.isArray(value) || ArrayBuffer.isView(value)) {
    const values = Array.from(value as ArrayLike<unknown>, toFiniteNumber);
    return values.length > 0 && values.every((entry) => entry !== undefined)
      ? values
      : undefined;
  }

  return undefined;
}
