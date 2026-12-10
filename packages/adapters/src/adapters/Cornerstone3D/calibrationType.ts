import { addAccessors } from '@dcmjs-org/core';
import { toArray } from '../helpers';
import {
  CALIBRATION_TYPE_CODE,
  CS3D_DESIGNATOR,
  INTENSITY_METRICS,
} from './constants';

/**
 * The calibration types that Cornerstone appends to a unit ("cm US Region"),
 * with the `99CS3D` code of each one. DICOM has no standard code for them.
 */
const CALIBRATION_CODES: Record<string, { value: string; meaning: string }> = {
  ERMF: {
    value: 'ERMF',
    meaning: 'Estimated radiographic magnification factor',
  },
  User: { value: 'User', meaning: 'User calibration' },
  Proj: {
    value: 'Proj',
    meaning: 'Projection, not corrected for magnification',
  },
  Error: { value: 'Error', meaning: 'Inconsistent calibration' },
  Calibrated: {
    value: 'Calibrated',
    meaning: 'Pixel spacing calibration in the image',
  },
  Unknown: { value: 'Unknown', meaning: 'Calibration unknown' },
  'US Region': { value: 'USRegion', meaning: 'US Region' },
  'ECG Region': { value: 'ECGRegion', meaning: 'ECG Region' },
};

/**
 * Splits the calibration type off a Cornerstone unit: "cm US Region" gives
 * `{ unit: 'cm', calibrationType: 'US Region' }`. A unit without a known
 * calibration type is returned unchanged.
 */
export function splitCalibrationType(unit: unknown): {
  unit: unknown;
  calibrationType?: string;
} {
  if (typeof unit !== 'string') {
    return { unit };
  }
  const space = unit.indexOf(' ');
  const calibrationType = space > 0 ? unit.slice(space + 1) : undefined;
  return CALIBRATION_CODES[calibrationType]
    ? { unit: unit.slice(0, space), calibrationType }
    : { unit };
}

const firstCode = (sequence) => toArray(sequence)[0];

/**
 * The calibration type of a NUM content item, from its HAS CONCEPT MOD item
 * (`CalibrationType`, `99CS3D`), or undefined when it has none.
 */
export function getCalibrationType(numItem): string | undefined {
  const modifier = toArray(numItem?.ContentSequence).find((item) => {
    const name = firstCode(item.ConceptNameCodeSequence);
    return (
      item.RelationshipType === 'HAS CONCEPT MOD' &&
      name?.CodingSchemeDesignator === CALIBRATION_TYPE_CODE.schemeDesignator &&
      name?.CodeValue === CALIBRATION_TYPE_CODE.value
    );
  });
  const code = firstCode(modifier?.ConceptCodeSequence);
  if (!code) {
    return;
  }
  return (
    Object.keys(CALIBRATION_CODES).find(
      (type) => CALIBRATION_CODES[type].value === code.CodeValue
    ) ?? code.CodeMeaning
  );
}

function calibrationModifier(calibrationType: string) {
  const { value, meaning } = CALIBRATION_CODES[calibrationType];
  return {
    RelationshipType: 'HAS CONCEPT MOD',
    ValueType: 'CODE',
    ConceptNameCodeSequence: addAccessors({
      CodeValue: CALIBRATION_TYPE_CODE.value,
      CodingSchemeDesignator: CALIBRATION_TYPE_CODE.schemeDesignator,
      CodeMeaning: CALIBRATION_TYPE_CODE.meaning,
    }),
    ConceptCodeSequence: addAccessors({
      CodeValue: value,
      CodingSchemeDesignator: CS3D_DESIGNATOR,
      CodeMeaning: meaning,
    }),
  };
}

/**
 * Wraps a dcmjs TID 300 class so that the SR keeps the calibration type of a
 * unit. The unit is the UCUM unit ("cm"), and the calibration type
 * ("US Region") is a HAS CONCEPT MOD item of each NUM that is not an
 * intensity value (PS3.16 section 6.2.4 allows a modifier on any content
 * item). Without the split, dcmjs codes "cm US Region" as `cm` and loses the
 * calibration type. `modalityUnit` is never split.
 */
export function withCalibrationType(Representation) {
  if (!Representation || Representation.withCalibrationType) {
    return Representation;
  }
  return class extends Representation {
    static withCalibrationType = true;

    constructor(args) {
      const plainArgs = { ...args };
      let calibrationType: string;
      for (const key of Object.keys(plainArgs)) {
        if (
          key === 'modalityUnit' ||
          !(key === 'unit' || key.endsWith('Unit'))
        ) {
          continue;
        }
        const split = splitCalibrationType(plainArgs[key]);
        plainArgs[key] = split.unit;
        calibrationType ||= split.calibrationType;
      }
      super(plainArgs);
      this.calibrationType = calibrationType;
    }

    contentItem(...rest) {
      const items = super.contentItem(...rest);
      if (!this.calibrationType || !Array.isArray(items)) {
        return items;
      }
      for (const item of items) {
        const name = firstCode(item.ConceptNameCodeSequence)?.CodeMeaning;
        if (item.ValueType === 'NUM' && !INTENSITY_METRICS.has(name)) {
          item.ContentSequence = [
            ...toArray(item.ContentSequence),
            calibrationModifier(this.calibrationType),
          ];
        }
      }
      return items;
    }
  };
}
