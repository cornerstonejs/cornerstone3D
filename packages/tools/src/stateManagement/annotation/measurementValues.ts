// Read the values of a stored result. Each helper returns undefined for a
// missing or invalid value, so a tool can tell an incomplete result.

/** A finite number. Zero is a valid measurement. */
export function finite(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : undefined;
}

export function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function list(value: unknown): unknown[] | undefined {
  return Array.isArray(value) || ArrayBuffer.isView(value)
    ? Array.from(value as unknown as ArrayLike<unknown>)
    : undefined;
}

/** One number, or one per channel of a colour image. */
export function channels(value: unknown): number | number[] | undefined {
  const values = list(value);
  if (!values) return finite(value);
  return values.length && values.every((item) => finite(item) !== undefined)
    ? (values as number[])
    : undefined;
}

/** One unit, or one per value. */
export function units(value: unknown): string | string[] | undefined {
  const values = list(value);
  if (!values) return text(value);
  return values.length && values.every((item) => typeof item === 'string')
    ? (values as string[])
    : undefined;
}

/** Leaves out the values a result does not have. */
export function present<T extends object>(values: T): T {
  return Object.fromEntries(
    Object.entries(values).filter(([, value]) => value !== undefined)
  ) as T;
}

/** The pixel statistics of an area or a range of slices. */
export function intensityValues(stats: Record<string, unknown>) {
  return {
    mean: channels(stats.mean),
    max: channels(stats.max),
    min: channels(stats.min),
    stdDev: channels(stats.stdDev),
    modalityUnit: text(stats.modalityUnit),
  };
}

/** An area and its unit, or undefined while either is missing. */
export function areaValues(stats: Record<string, unknown>) {
  const area = finite(stats.area);
  const areaUnit = text(stats.areaUnit);
  return area === undefined || areaUnit === undefined
    ? undefined
    : { area, areaUnit };
}
