import type { InterpolationViewportData, Annotation } from '../../../types';
import { interpolationContours } from './interpolationContours';

export type FilterParam = {
  /**
   * Selects a parent value from the given annotation to get the comparison values from.
   * Was originally a key name, but this became too limited to match multiple levels
   * of selection, so was changed to a function returning the values.
   */
  parentKey?: (annotation: Annotation) => unknown;

  /**
   * The attribute to extract the value from the parent object, compared with
   * value to see if the filter matches.
   */
  key: string;

  /**
   * The comparison value to compare against.  If an array, will compare sub-values.
   */
  value: unknown;
};

/**
 * getInterpolationData - Gets the list of the slice locations of the 2D
 * polygons that make up the interpolated annotation, along with the annotations
 * which match the specified filterParams on that slice.
 *
 * @param viewportData - the annotation/viewport to start the interpolation from
 * @param filterParams - A selector for annotations for interpolation
 * @returns The list of interpolated locations in the stack
 */

export default function getInterpolationData(
  viewportData: InterpolationViewportData,
  filterParams: FilterParam[] = []
): Map<number, Annotation[]> {
  const { viewport, sliceData, annotation } = viewportData;
  const interpolationDatas = new Map<number, Annotation[]>();
  for (const candidate of interpolationContours(viewport, annotation)) {
    const i = candidate.metadata.sliceIndex;
    if (!Number.isInteger(i) || i < 0 || i >= sliceData.numberOfSlices)
      continue;
    const included = filterParams.every(({ key, value, parentKey }) => {
      const parent = parentKey ? parentKey(candidate) : candidate;
      const actual = parent?.[key];
      return Array.isArray(actual)
        ? Array.isArray(value) &&
            actual.length === value.length &&
            actual.every((item, j) => item === value[j])
        : actual === value;
    });
    if (!included) continue;
    const items = interpolationDatas.get(i) ?? [];
    items.push(candidate);
    interpolationDatas.set(i, items);
  }
  return interpolationDatas;
}
