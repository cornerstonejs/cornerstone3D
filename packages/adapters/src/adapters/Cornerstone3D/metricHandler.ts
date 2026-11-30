import { utilities as cornerstoneUtilities } from '@cornerstonejs/core';
import { mapUnitFromUCUM } from './unitMapper';
import { toArray } from '../helpers';
import { INTENSITY_METRICS } from './constants';
import { getCalibrationType } from './calibrationType';

export interface AdditionalMetrics {
  mean?: number | number[];
  stdDev?: number | number[];
  max?: number | number[];
  min?: number | number[];
  area?: number;
  radius?: number;
  perimeter?: number;
  length?: number;
  width?: number;
  modalityUnit?: string;
  widthUnit?: string;
  areaUnit?: string;
  radiusUnit?: string;
  unit?: string;
  [key: string]: number | number[] | string | undefined;
}

/**
 * Extracts all NUM (numeric measurement) groups from a TID1500 Measurement Group’s
 * `ContentSequence`, organizing them by their referenced SOP Instance UID.
 *
 * Each NUM group represents a quantitative measurement (e.g., Mean, Area, Length)
 * recorded in the DICOM SR. This function collects all such entries, extracting
 * their numeric values, units, and associated DICOM concept meanings.
 *
 * The result is a dictionary keyed by `ReferencedSOPInstanceUID`, where each value
 * contains a set of measurements for that instance (e.g., `{ Mean: { value, unit }, Area: { value, unit } }`).
 *
 * @param {Object} MeasurementGroup - The TID1500 Measurement Group content item to parse.
 * @param referencedSOPInstanceUID - The key of the result. The adapters pass
 *   the `statsTargetId` of `getSetupMeasurementData`, which also covers an SR
 *   that references the frame of reference only.
 *
 * @returns {Object} A dictionary of extracted NUM groups organized by SOP Instance UID.
 */

export function extractAllNUMGroups(
  MeasurementGroup,
  referencedSOPInstanceUID
) {
  const numGroupsBySOPInstanceUID = {};

  if (MeasurementGroup.ContentSequence) {
    toArray(MeasurementGroup.ContentSequence).forEach((item) => {
      if (item.ValueType === 'NUM' && item.ConceptNameCodeSequence) {
        const codeMeaning = item.ConceptNameCodeSequence.CodeMeaning;
        const numericValue = cornerstoneUtilities.asSingleOrArray(
          item.MeasuredValueSequence?.NumericValue
        );
        // resolveUnit reads both CodeValue and CodeMeaning: px is written as
        // the UCUM unity code "1" with CodeMeaning "px"
        const unitCode =
          item.MeasuredValueSequence?.MeasurementUnitsCodeSequence;

        if (numericValue !== undefined && referencedSOPInstanceUID) {
          if (!numGroupsBySOPInstanceUID[referencedSOPInstanceUID]) {
            numGroupsBySOPInstanceUID[referencedSOPInstanceUID] = {};
          }

          let unit = '';
          if (unitCode) {
            unit = resolveUnit(codeMeaning, unitCode);
          }

          numGroupsBySOPInstanceUID[referencedSOPInstanceUID][codeMeaning] = {
            value: numericValue,
            unit,
            calibrationType: getCalibrationType(item),
          };
        }
      }
    });
  }

  return numGroupsBySOPInstanceUID;
}

/**
 * Restores additional measurement metrics from previously extracted NUM groups.
 *
 * Maps DICOM Concept Name Code Meanings (e.g., "Mean", "Area") to internal
 * `cachedStats` property names, reconstructing a flat metrics object
 * (e.g., `{ mean, stdDev, area, length, ... }`) with proper units.
 *
 * Also detects and assigns the appropriate unit category for each metric
 * (e.g., modalityUnit, areaUnit, radiusUnit) and formats area units with
 * superscripts where applicable.
 *
 * @param {Object} numGroups - An object of NUM groups extracted via {@link extractAllNUMGroups}.
 * @returns {AdditionalMetrics} An object containing reconstructed measurement metrics and their associated units.
 *
 */

export function restoreAdditionalMetrics(numGroups): AdditionalMetrics {
  const additionalMetrics: AdditionalMetrics = {};
  let modalityUnit: string = '';

  const metricMapping = {
    Mean: 'mean',
    'Standard Deviation': 'stdDev',
    Maximum: 'max',
    Minimum: 'min',
    Area: 'area',
    Radius: 'radius',
    Perimeter: 'perimeter',
    Length: 'length',
    Width: 'width',
    // The axes of a Bidirectional measurement
    'Long Axis': 'length',
    'Short Axis': 'width',
  };

  // Define what kind of unit each metric type should use
  const unitCategory = {
    mean: 'modalityUnit',
    stdDev: 'modalityUnit',
    max: 'modalityUnit',
    min: 'modalityUnit',
    area: 'areaUnit',
    radius: 'radiusUnit',
    perimeter: 'unit',
    length: 'unit',
    width: 'widthUnit',
  };

  for (const [codeMeaning, metricKey] of Object.entries(metricMapping)) {
    const group = numGroups[codeMeaning];
    if (!group) {
      continue;
    }

    const { value, unit, calibrationType } = group;
    if (value == null) {
      continue;
    }

    additionalMetrics[metricKey] = value;

    if (!unit) {
      continue;
    }

    let mappedUnit = mapUnitFromUCUM(unit);

    if (!mappedUnit) {
      continue;
    }
    if (calibrationType) {
      mappedUnit = `${mappedUnit} ${calibrationType}`;
    }

    if (INTENSITY_METRICS.has(codeMeaning) && !modalityUnit) {
      modalityUnit = mappedUnit;
    }

    const category = unitCategory[metricKey];
    if (category) {
      if (!additionalMetrics[category]) {
        additionalMetrics[category] = mappedUnit;
      }
    } else {
      additionalMetrics[`${metricKey}Unit`] = mappedUnit;
    }
  }

  additionalMetrics.modalityUnit = modalityUnit;

  return additionalMetrics;
}

/**
 * Handles dimensionless UCUM units ("1"), intensity metrics (unitless),
 * and geometric metrics such as Area (squared units).
 *
 * @param codeMeaning - DICOM Concept Name (e.g. "Mean", "Area")
 * @param unitCode - Measurement Units Code Sequence
 * @returns Formatted unit string or empty string if unitless
 */

function resolveUnit(
  codeMeaning: string,
  unitCode?: {
    CodeValue: string;
    CodeMeaning: string;
  }
): string {
  if (!unitCode) {
    return '';
  }

  const { CodeValue, CodeMeaning } = unitCode;

  if (CodeValue === '1') {
    if (!INTENSITY_METRICS.has(codeMeaning) && codeMeaning === 'Area') {
      return `${CodeMeaning}\u00B2`;
    }
    return INTENSITY_METRICS.has(codeMeaning) ? '' : CodeMeaning;
  }

  return CodeValue;
}
