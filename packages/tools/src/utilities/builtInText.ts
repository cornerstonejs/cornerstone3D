import { utilities as csUtils } from '@cornerstonejs/core';
import type { Statistics } from '../types';

/** The names of the measured values in the text lines of the tools. */
const MEASUREMENT_LABELS = {
  area: 'Area',
  mean: 'Mean',
  max: 'Max',
  min: 'Min',
  stdDev: 'Std Dev',
  perimeter: 'Perimeter',
  radius: 'Radius',
  length: 'L',
  width: 'W',
};

export type MeasurementName = keyof typeof MEASUREMENT_LABELS;

/**
 * The label of a measured value, for example `Area`, through the `translate`
 * hook of the core configuration.
 */
export function getMeasurementLabel(name: MeasurementName): string {
  return csUtils.translate(`measurement.${name}`, MEASUREMENT_LABELS[name]);
}

/** One text line for a measured value, for example `Area: 12.3 mm²`. */
export function getMeasurementLine(
  name: MeasurementName,
  value: number | number[],
  unit: string
): string {
  return `${getMeasurementLabel(name)}: ${csUtils.roundNumber(value)} ${unit}`;
}

/** The text line for a value that the tool cannot measure on an oblique view. */
export function getObliqueNotSupportedLine(name: MeasurementName): string {
  const text = csUtils.translate(
    'measurement.obliqueNotSupported',
    'Oblique not supported'
  );

  return `${getMeasurementLabel(name)}: ${text}`;
}

/** Asks the user for the text of an annotation, with the prompt of the browser. */
export function promptForAnnotationText(): string | null {
  return prompt(
    csUtils.translate('annotation.enterText', 'Enter your annotation:')
  );
}

/**
 * The label to show for a statistic, through the `translate` hook of the core
 * configuration, with the key `statistics.<name>`.
 *
 * The `label` of a statistic itself is always in English: a worker computes
 * most of the statistics and has no hook, and annotations store them. Call this
 * when the statistic is shown, so that the label follows a change of the
 * language.
 */
export function getStatisticLabel({
  name,
  label,
}: Pick<Statistics, 'name' | 'label'>): string {
  return csUtils.translate(`statistics.${name}`, label ?? name);
}
