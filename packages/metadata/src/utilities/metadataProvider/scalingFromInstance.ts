/**
 * Typed provider for scalingModule. Expects instance or natural data in the
 * chain's data field (via dataLookup). Data is assumed to use upper camel case
 * for all tags (DICOM keyword style). Uses NATURAL in the default setup
 * (multiframe, no per-frame scaling). PT: the Units say what the factor needs
 * (see getPTScalingFactors), and @cornerstonejs/calculate-suv calculates it from
 * the injected dose; RTDOSE: returns DoseGridScaling etc.
 */

import { addTypedProvider } from '../../metaData';
import type { TypedProvider } from '../../metaData';
import { MetadataModules } from '../../enums';
import {
  asArrayFirst,
  asMultiValueArray,
  getPrivateTagValue,
} from '@cornerstonejs/utils';
import { calculateSUVScalingFactors } from '@cornerstonejs/calculate-suv';
import type { InstanceMetadata } from '@cornerstonejs/calculate-suv';

function timeToString(v: unknown): string {
  if (typeof v === 'string') return v;
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const t = v as {
      hours?: number;
      minutes?: number;
      seconds?: number;
      fractionalSeconds?: number;
    };
    const hours = `${t?.hours ?? '00'}`.padStart(2, '0');
    const minutes = `${t?.minutes ?? '00'}`.padStart(2, '0');
    const seconds = `${t?.seconds ?? '00'}`.padStart(2, '0');
    const fractionalSeconds = `${t?.fractionalSeconds ?? '000000'}`.padEnd(
      6,
      '0'
    );
    return `${hours}${minutes}${seconds}.${fractionalSeconds}`;
  }
  return v as string;
}

function dateToString(v: unknown): string {
  if (typeof v === 'string') return v;
  if (v && typeof v === 'object' && !Array.isArray(v) && 'year' in v) {
    const d = v as { year: number; month: number; day: number };
    const month = `${d.month}`.padStart(2, '0');
    const day = `${d.day}`.padStart(2, '0');
    return `${d.year}${month}${day}`;
  }
  return v as string;
}

function parseNumber(v: unknown): number | undefined {
  if (typeof v === 'number' && !Number.isNaN(v)) return v;
  if (typeof v === 'string') {
    const n = Number(v);
    return Number.isNaN(n) ? undefined : n;
  }
  return undefined;
}

/** First item of RadiopharmaceuticalInfo (sequence); supports array or array-like (e.g. makeArrayLike). */
function getRadiopharmaceuticalInfo(
  data: Record<string, unknown>
): Record<string, unknown> | undefined {
  const ri = data.RadiopharmaceuticalInfo;
  if (ri == null || typeof ri !== 'object') return undefined;
  const first = Array.isArray(ri)
    ? ri[0]
    : ((ri as { 0?: unknown; length?: number })[0] ?? ri);
  return first && typeof first === 'object' && !Array.isArray(first)
    ? (first as Record<string, unknown>)
    : undefined;
}

/**
 * Build InstanceMetadata for calculate-suv from data. Data is assumed to use
 * upper camel case for all tags (Modality, SeriesDate, PatientWeight, etc.).
 */
function buildPTInstanceMetadataFromData(
  data: Record<string, unknown>
): InstanceMetadata | null {
  if (data.Modality !== 'PT') return null;

  const {
    SeriesDate: seriesDate,
    SeriesTime: seriesTime,
    AcquisitionDate: acquisitionDate,
    AcquisitionTime: acquisitionTime,
    PatientWeight: patientWeight,
    CorrectedImage: correctedImage,
    Units: units,
    DecayCorrection: decayCorrection,
  } = data;

  const ri = getRadiopharmaceuticalInfo(data);
  if (!ri) return null;
  const radionuclideTotalDose = parseNumber(ri.RadionuclideTotalDose);
  const radionuclideHalfLife = parseNumber(ri.RadionuclideHalfLife);
  const radiopharmaceuticalStartDateTime =
    ri.RadiopharmaceuticalStartDateTime as string | undefined;
  const radiopharmaceuticalStartTime = ri.RadiopharmaceuticalStartTime as
    | string
    | undefined;

  const patientWeightNum = parseNumber(patientWeight);
  if (
    seriesDate === undefined ||
    seriesTime === undefined ||
    patientWeightNum === undefined ||
    acquisitionDate === undefined ||
    acquisitionTime === undefined ||
    correctedImage === undefined ||
    units === undefined ||
    decayCorrection === undefined ||
    radionuclideTotalDose === undefined ||
    radionuclideHalfLife === undefined
  ) {
    return null;
  }

  const toDate = (v: unknown): string =>
    typeof v === 'string'
      ? v
      : v && typeof v === 'object' && 'year' in v
        ? dateToString(v as { year: number; month: number; day: number })
        : (v as string);
  const toTime = (v: unknown): string =>
    typeof v === 'string'
      ? v
      : v && typeof v === 'object'
        ? timeToString(v as Parameters<typeof timeToString>[0])
        : (v as string);

  const instanceMetadata: InstanceMetadata = {
    CorrectedImage: asMultiValueArray(correctedImage as string | string[]),
    Units: units as string,
    RadionuclideHalfLife: radionuclideHalfLife,
    RadionuclideTotalDose: radionuclideTotalDose,
    DecayCorrection: decayCorrection as string,
    PatientWeight: patientWeightNum,
    SeriesDate: dateToString(seriesDate),
    SeriesTime: timeToString(seriesTime),
    AcquisitionDate: dateToString(acquisitionDate),
    AcquisitionTime: timeToString(acquisitionTime),
  };

  if (radiopharmaceuticalStartDateTime !== undefined) {
    instanceMetadata.RadiopharmaceuticalStartDateTime = dateToString(
      radiopharmaceuticalStartDateTime
    );
  }
  if (radiopharmaceuticalStartTime !== undefined) {
    instanceMetadata.RadiopharmaceuticalStartTime = timeToString(
      radiopharmaceuticalStartTime
    );
  }

  if (data.PatientSex !== undefined)
    instanceMetadata.PatientSex = data.PatientSex as string;
  if (data.PatientSize !== undefined)
    instanceMetadata.PatientSize = data.PatientSize as number;

  return instanceMetadata;
}

type SUVFactors = ReturnType<typeof calculateSUVScalingFactors>[number];

/** The factors of Bq/mL from the injected dose, undefined when it is not known. */
function calculateFactors(
  data: Record<string, unknown>
): SUVFactors | undefined {
  const instanceMetadata = buildPTInstanceMetadataFromData(data);
  if (!instanceMetadata) {
    return undefined;
  }
  try {
    const [factors] = calculateSUVScalingFactors([instanceMetadata]);
    // A weight, dose or half life of 0 gives a factor of 0 or Infinity.
    return Number.isFinite(factors?.suvbw) && factors.suvbw > 0
      ? factors
      : undefined;
  } catch {
    return undefined;
  }
}

/** A factor of the private group of a Philips PET, undefined without one. */
function getPhilipsFactor(
  data: Record<string, unknown>,
  element: string
): number | undefined {
  let value = asArrayFirst<unknown>(
    getPrivateTagValue(data, '7053', 'Philips PET Private Group', element)
  );
  // An implicit VR file does not tell the type of a private tag, and a server
  // can leave it unknown (UN). The text of the number then comes as bytes.
  const { InlineBinary } = Object(value);
  if (InlineBinary) {
    value = atob(InlineBinary);
  } else if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
    value = new TextDecoder().decode(value);
  }
  const factor = parseNumber(value);
  return factor > 0 ? factor : undefined;
}

/**
 * The factors that take the values of a PET image to SUV, by its Units
 * (0054,1001):
 *
 * - GML: the values are SUV. They need no dose.
 * - CNTS of a Philips scanner: its private group has the factor to SUV
 *   (7053,1000), which needs no dose, or else the one to Bq/mL (7053,1009).
 * - Otherwise from the injected dose.
 */
function getPTScalingFactors(
  data: Record<string, unknown>
): SUVFactors | undefined {
  const corrections = asMultiValueArray(data.CorrectedImage as string[]);
  if (!corrections.includes('ATTN') || !corrections.includes('DECY')) {
    return undefined;
  }

  // Without an SUV Type (0054,1006) it is by body weight.
  if (data.Units === 'GML' && (data.SUVType ?? 'BW') === 'BW') {
    return { suvbw: 1 };
  }
  if (data.Units !== 'CNTS') {
    return calculateFactors(data);
  }

  const suvbw = getPhilipsFactor(data, '00');
  if (suvbw) {
    return { suvbw };
  }
  const toBqml = getPhilipsFactor(data, '09');
  const factors = toBqml && calculateFactors({ ...data, Units: 'BQML' });
  if (!factors) {
    return undefined;
  }
  for (const name of Object.keys(factors)) {
    factors[name] *= toBqml;
  }
  return factors;
}

function scalingFromInstanceProvider(
  next: (query: string, data?: unknown, options?: unknown) => unknown,
  query: string,
  data?: unknown,
  options?: unknown
): unknown {
  if (data == null || typeof data !== 'object') {
    return next(query, data, options);
  }

  const d = data as Record<string, unknown>;

  if (d.Modality === 'RTDOSE') {
    const doseGridScaling = parseNumber(d.DoseGridScaling);
    const { DoseSummation, DoseType, DoseUnit } = d;
    if (
      doseGridScaling !== undefined ||
      DoseSummation !== undefined ||
      DoseType !== undefined ||
      DoseUnit !== undefined
    ) {
      return {
        DoseGridScaling: doseGridScaling,
        DoseSummation,
        DoseType,
        DoseUnit,
      };
    }
  }

  if (d.Modality === 'PT') {
    return getPTScalingFactors(d) ?? next(query, undefined, options);
  }

  return next(query, undefined, options);
}

export function registerScalingFromInstanceProvider(): void {
  addTypedProvider(
    MetadataModules.SCALING,
    scalingFromInstanceProvider as TypedProvider,
    { priority: 0, isDefault: true }
  );
}
